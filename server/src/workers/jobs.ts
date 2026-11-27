/**
 * Scheduler jobs of the former Windows service, as plain functions that BullMQ (src/queues) calls on a timer:
 *   daily-plan    <- WindowsBackgroundService main loop   (now src/workers/fetchEngine.ts planDay: the day's stage tasks)
 *   new-client    <- NewClientThreadProc                  (every 30 minutes)
 *   weekly-status <- WeeklyStatusEmailThreadProc          (Mondays)
 */
import { guidEq } from '../common/guid.js';
import type { PersonTokens } from '../db/schema/entities.js';
import type { EmailService } from '../services/emailService.js';
import { newAmazonRegionViewModel, type AmazonRegionViewModel } from '../models/viewModels.js';
import type { Repositories } from '../repositories/index.js';
import type { LwaClient } from '../integrations/lwa.js';
import { toLowerNet } from '../common/titleCase.js';
import { initialTasks } from './stages.js';

/** Set-valued memory that survives restarts (the original kept these lists in process memory). */
export interface JobState {
  has(key: string, member: string): Promise<boolean>;
  add(key: string, member: string, ttlSeconds?: number): Promise<void>;
  members(key: string): Promise<string[]>;
  remove(key: string, member: string): Promise<void>;
}

export interface JobDeps {
  repos: Repositories;
  email: EmailService;
  lwa: LwaClient;
  lwaCredentials: { clientId: string; clientSecret: string };
  state: JobState;
  today: () => Date;
  sleep: (ms: number) => Promise<void>;
  log: (message: string) => void;
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);
const WAITING = 'newclient:waiting';

/** `allregions.Where(a => a.Region.ToLower() == token.Region.ToLower()).FirstOrDefault() ?? new AmazonRegionViewModel()` */
export function regionFor(all: AmazonRegionViewModel[], token: PersonTokens): AmazonRegionViewModel {
  const wanted = toLowerNet(token.region);
  return all.find((a) => toLowerNet(a.region) === wanted) ?? newAmazonRegionViewModel();
}

/**
 * New clients (tokens created within the last day): each gets its own run of today's stage tasks once per day. The "your data has arrived" mail
 * goes out (once per person per 4 days) when every task of that run is finished, on a later poll: nothing waits in between.
 */
export async function newClientPoll(d: JobDeps): Promise<{ started: number; emailed: number }> {
  const today = dateKey(d.today());
  const processedKey = `newclient:processed:${today}`;
  d.log('Starting new clients search...');
  const found = await d.repos.personTokens.getNewClientTokens();
  const newTokens: PersonTokens[] = [];
  for (const t of found) if (!(await d.state.has(processedKey, t.id.toLowerCase()))) newTokens.push(t);
  d.log(`Found ${newTokens.length} New Clients...`);
  for (const token of newTokens) {
    d.log(`Executing New Client ${token.sellerName} ${token.sellerPartnerId} ...`);
    await d.repos.fetch.addTasks(initialTasks(token, today));
    await d.state.add(processedKey, token.id.toLowerCase(), 2 * 86400);
    await d.state.add(WAITING, `${token.id.toLowerCase()}|${today}|${token.personId.toLowerCase()}`, 4 * 86400);
  }

  let emailed = 0;
  for (const entry of await d.state.members(WAITING)) {
    const [tokenId, runDate, personId] = entry.split('|') as [string, string, string];
    const tasks = await d.repos.fetch.tasksOfSeller(runDate, tokenId);
    if (tasks.some((t) => t.status === 'pending' || t.status === 'queued' || t.status === 'running')) continue;
    await d.state.remove(WAITING, entry);
    if (!(await d.state.has('newclient:emailsent', personId))) {
      await d.email.sendEmailAfterDataArrived(personId);
      await d.state.add('newclient:emailsent', personId, 4 * 86400);
      emailed++;
    }
  }
  return { started: newTokens.length, emailed };
}

/**
 * Monday run, blocks in the original order: client summaries, then the error-token recovery, the no-Amazon and the no-card reminders.
 * (Fix #42 / #55: the error-token query used to throw here and abort the rest of the job every Monday.)
 */
export async function weeklyStatus(d: JobDeps): Promise<void> {
  const { repos, email, log } = d;
  for (const token of await repos.personTokens.getAllTokensWithoutError()) {
    log(`Sending weekly status email for: ${token.sellerName} - ${token.sellerPartnerId}`);
    await email.sendClientWeeklySummaryEmail(token);
    await d.sleep(1000);
  }

  const allErrorTokens = await repos.personTokens.getAllTokensWithError();
  const allErrorTokensForEmail = await repos.personTokens.getAllErrorTokensForEmail();
  if (allErrorTokens.length > 0) {
    await email.sendAdminWeeklyIsInErrorTokenSummaryEmail(allErrorTokensForEmail);
    const completed: PersonTokens[] = [];
    const failed: PersonTokens[] = [];
    for (const er of allErrorTokens) {
      log(`Generate Access Token via Refresh Token for: ${er.sellerName} - ${er.sellerPartnerId}`);
      try {
        const t = await d.lwa.getAccessToken({ grantType: 'refresh_token', clientId: d.lwaCredentials.clientId, clientSecret: d.lwaCredentials.clientSecret, refreshToken: er.refreshToken });
        if (!guidEq(er.personId, '00000000-0000-0000-0000-000000000000')) {
          await repos.personTokens.storeToken(er.personId, er.region, t.refreshToken, t.accessToken, er.sellerPartnerId);
          completed.push(er);
        }
      } catch (exc) {
        failed.push(er);
        log('Generate Access Token via Refresh Token error message: ' + (exc instanceof Error ? exc.message : String(exc)));
      }
      await d.sleep(1000);
    }
    await email.sendAdminWeeklyDoneProcessTokenSummaryEmail(failed, 'failed while process');
    await email.sendAdminWeeklyDoneProcessTokenSummaryEmail(completed, 'completed while process');
  }
  const noSeller = await repos.personTokens.getNullSellerPartnerId();
  if (noSeller.length > 0) {
    log('Send mail for no seller details persons.');
    await email.sendAdminWeeklyNoSellerDetailsSummaryEmail(noSeller);
  }

  for (const per of await repos.persons.getPersonsWithoutAnyToken()) {
    log(`Sending weekly email for Non-Amazon client: ${per.name}`);
    await email.sendWeeklyEmailForNonAmazonClients(per);
    await d.sleep(1000);
  }
  for (const per of await repos.persons.getPersonsWithoutCreditCards()) {
    log(`Sending weekly email for Non-CC client: ${per.name}`);
    await email.sendWeeklyEmailForNonCCClients(per);
    await d.sleep(1000);
  }
}
