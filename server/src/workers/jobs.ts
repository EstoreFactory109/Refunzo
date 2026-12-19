/**
 * Scheduler jobs of the former Windows service, as plain functions that BullMQ (src/queues) calls on a timer:
 *   daily-plan    <- WindowsBackgroundService main loop   (now src/workers/fetchEngine.ts planDay: the day's stage tasks)
 *   new-client    <- NewClientThreadProc                  (every 30 minutes)
 *   weekly-status <- WeeklyStatusEmailThreadProc          (Mondays)
 *   monthly-report   (new) the monthly PDF report to every active client (MONTHLY_REPORT_CRON, the 6th)
 */
import { guidEq } from '../common/guid.js';
import type { PersonTokens } from '../db/schema/entities.js';
import type { EmailService } from '../services/emailService.js';
import { newAmazonRegionViewModel, type AmazonRegionViewModel } from '../models/viewModels.js';
import type { Repositories } from '../repositories/index.js';
import { lwaCredentialsFor, type AppLwaCredentials, type LwaClient } from '../integrations/lwa.js';
import { toLowerNet } from '../common/titleCase.js';
import { initialTasks } from './stages.js';
import { previousMonth, type ReportPeriod } from '../services/monthlyReport/index.js';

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
  lwaCredentials: AppLwaCredentials;
  state: JobState;
  /** The person's first fetch waits for SellerQI's (src/esf/accounts.ts); absent: never waits. */
  firstFetchWaiting?: (personId: string) => Promise<boolean>;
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
  for (const t of found) {
    if (await d.state.has(processedKey, t.id.toLowerCase())) continue;
    // not marked processed: a later poll (or the release message) starts it
    if (await d.firstFetchWaiting?.(t.personId)) { d.log(`New Client ${t.sellerName} ${t.sellerPartnerId} waits for SellerQI's first fetch`); continue; }
    newTokens.push(t);
  }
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
    // a data-only person (central fetch) is not told: they did not sign up for Refunzo
    if ((await d.repos.persons.getPersonById(personId))?.dataOnly) continue;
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
  // data-only people (eStore Factory's central fetch) are fetched like clients but are not clients: no mail to them or about them
  const dataOnly = await repos.persons.dataOnlyIds();
  const isClient = (t: PersonTokens) => !dataOnly.has(t.personId.toLowerCase());
  for (const token of (await repos.personTokens.getAllTokensWithoutError()).filter(isClient)) {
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
        const t = await d.lwa.getAccessToken({ grantType: 'refresh_token', ...lwaCredentialsFor(er, d.lwaCredentials), refreshToken: er.refreshToken });
        if (!guidEq(er.personId, '00000000-0000-0000-0000-000000000000')) {
          await repos.personTokens.storeToken(er.personId, er.region, t.refreshToken, t.accessToken, er.sellerPartnerId, er.credentialSet);
          completed.push(er);
        }
      } catch (exc) {
        failed.push(er);
        log('Generate Access Token via Refresh Token error message: ' + (exc instanceof Error ? exc.message : String(exc)));
      }
      await d.sleep(1000);
    }
    await email.sendAdminWeeklyDoneProcessTokenSummaryEmail(failed.filter(isClient), 'failed while process');
    await email.sendAdminWeeklyDoneProcessTokenSummaryEmail(completed.filter(isClient), 'completed while process');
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

/**
 * The monthly report: each active client with an Amazon account gets the PDF of the month before. A client is marked in JobState only once the
 * mail went out, so a re-run (a restart, a retry, a manual run) sends to nobody twice and retries only the ones that failed. Failures are reported
 * to the ops recipients.
 */
export async function monthlyReport(d: JobDeps, o: { period?: ReportPeriod; personIds?: string[]; to?: string; force?: boolean } = {}): Promise<{ period: string; sent: number; failed: number; skipped: number }> {
  const period = o.period ?? previousMonth(d.today());
  const sentKey = `monthly-report:${period.key}`;
  const all = await d.repos.monthlyReport.recipients();
  const wanted = o.personIds?.map((p) => p.toLowerCase());
  const people = wanted ? all.filter((p) => wanted.includes(p.id)) : all;
  d.log(`Monthly report ${period.key}: ${people.length} client(s)`);
  let sent = 0, skipped = 0;
  const failed: string[] = [];
  for (const p of people) {
    if (!o.force && !o.to && (await d.state.has(sentKey, p.id))) { skipped++; continue; }
    let r: Awaited<ReturnType<typeof d.email.sendClientMonthlyReportEmail>>;
    try {
      r = await d.email.sendClientMonthlyReportEmail(p.id, period, o.to ? { to: o.to } : {});
    } catch (exc) {
      r = { status: 'failed', error: exc instanceof Error ? exc.message : String(exc) }; // e.g. a query or the PDF failed: the others still go out
    }
    if (r.status === 'disabled') { d.log('Monthly report: EMAIL_TOGGLE_SendClientMonthlyReportEmail (or IS_EMAIL_SEND) is off; nothing sent'); return { period: period.key, sent, failed: 0, skipped: people.length }; }
    if (r.status === 'sent') {
      sent++;
      if (!o.to) await d.state.add(sentKey, p.id, 40 * 86400); // a test send to another address does not count as the client's
    } else if (r.status === 'failed') {
      failed.push(`${p.name} <${p.email}>: ${r.error ?? 'unknown error'}`);
      d.log(`Monthly report for ${p.name} failed: ${r.error ?? ''}`);
    } else skipped++;
    await d.sleep(1000);
  }
  d.log(`Monthly report ${period.key}: ${sent} sent, ${failed.length} failed, ${skipped} skipped`);
  if (failed.length) {
    await d.email.sendOpsAlert(`Monthly report ${period.key}: ${failed.length} failed`,
      `The monthly report for ${period.label} could not be sent to:<br>${failed.map((f) => f.replace(/&/g, '&amp;').replace(/</g, '&lt;')).join('<br>')}<br><br>Run the monthly-report job again to retry only these.`);
  }
  return { period: period.key, sent, failed: failed.length, skipped };
}
