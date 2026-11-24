/**
 * The three schedulers of the original Windows service, as plain functions that BullMQ (src/queues) calls on a timer:
 *   daily-fanout  <- WindowsBackgroundService main loop   (one token job per eligible token, once a day)
 *   new-client    <- NewClientThreadProc                  (every 30 minutes)
 *   weekly-status <- WeeklyStatusEmailThreadProc          (Mondays)
 * Token jobs run through src/workers/tokenPipeline.ts.
 */
import { guidEq } from '../common/guid.js';
import type { PersonTokens } from '../db/schema/entities.js';
import type { EmailService } from '../services/emailService.js';
import { newAmazonRegionViewModel, type AmazonRegionViewModel } from '../models/viewModels.js';
import type { Repositories } from '../repositories/index.js';
import type { LwaClient } from '../integrations/lwa.js';
import { toLowerNet } from '../common/titleCase.js';

/** A token job that was queued; `done` settles when the pipeline finished (or failed). */
export interface QueuedToken { done: Promise<void> }

/** Set-valued memory that survives restarts (the original kept these lists in process memory). */
export interface JobState {
  has(key: string, member: string): Promise<boolean>;
  add(key: string, member: string, ttlSeconds?: number): Promise<void>;
}

export interface JobDeps {
  repos: Repositories;
  email: EmailService;
  lwa: LwaClient;
  lwaCredentials: { clientId: string; clientSecret: string };
  state: JobState;
  /** Queue one pipeline run. `kind` only changes the job id, so a daily run and a new-client run of the same token can coexist in the queue. */
  enqueueToken(token: PersonTokens, kind: 'daily' | 'newclient'): Promise<QueuedToken>;
  today: () => Date;
  sleep: (ms: number) => Promise<void>;
  log: (message: string) => void;
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);

/** `allregions.Where(a => a.Region.ToLower() == token.Region.ToLower()).FirstOrDefault() ?? new AmazonRegionViewModel()` */
export function regionFor(all: AmazonRegionViewModel[], token: PersonTokens): AmazonRegionViewModel {
  const wanted = toLowerNet(token.region);
  return all.find((a) => toLowerNet(a.region) === wanted) ?? newAmazonRegionViewModel();
}

/** Daily run: every active, error-free client token that is at least 2 days old. */
export async function dailyFanout(d: JobDeps): Promise<number> {
  const allTokens = await d.repos.personTokens.getAllTokensWithoutError();
  d.log(`Got Total Tokens = ${allTokens.length}`);
  for (const token of allTokens) await d.enqueueToken(token, 'daily');
  return allTokens.length;
}

/**
 * New clients (tokens created within the last day): run each once per day, then send the "your data has arrived" mail once per person per 4 days.
 * PARITY-QUIRK(30): the original could run the same token in this thread and in the main loop at the same time; the queue serialises them per token.
 */
export async function newClientPoll(d: JobDeps): Promise<{ started: number; emailed: number }> {
  const today = dateKey(d.today());
  const processedKey = `newclient:processed:${today}`;
  d.log('Starting new clients search...');
  const found = await d.repos.personTokens.getNewClientTokens();
  const newTokens: PersonTokens[] = [];
  for (const t of found) if (!(await d.state.has(processedKey, t.id.toLowerCase()))) newTokens.push(t);
  d.log(`Found ${newTokens.length} New Clients...`);
  let emailed = 0;
  if (newTokens.length > 0) {
    const queued: QueuedToken[] = [];
    for (const token of newTokens) {
      d.log(`Executing New Client ${token.sellerName} ${token.sellerPartnerId} ...`);
      queued.push(await d.enqueueToken(token, 'newclient'));
      await d.state.add(processedKey, token.id.toLowerCase(), 2 * 86400);
    }
    await Promise.all(queued.map((q) => q.done.catch(() => undefined))); // Task.WaitAll
    for (const perId of newTokens.map((t) => t.personId)) {
      if (!(await d.state.has('newclient:emailsent', perId.toLowerCase()))) {
        await d.email.sendEmailAfterDataArrived(perId);
        await d.state.add('newclient:emailsent', perId.toLowerCase(), 4 * 86400);
        emailed++;
      }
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
