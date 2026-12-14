/**
 * Commission usage for eStore Factory (scheduler job `esf-usage-push`, every 15 minutes in the worker).
 *
 * Each month, from the 4th, the fetch stores an 'FBA Reimbursements' Reports row per seller connection for the month before, whose
 * TotalReimbursedAmount counts only the cases Refunzo filed. For people eStore Factory bills, each such row is sent once to
 * POST <eStore Factory>/internal/v1/billing/refunzo/usage; eStore Factory charges the commission (15%) on the card it holds.
 * eStore Factory stores a report once (by reportId), so sending one again is harmless; Redis only saves the repeat calls.
 */
import { regionToCurrency } from '../common/countryCurrency.js';
import type { Repositories } from '../repositories/index.js';
import type { JobState } from '../workers/jobs.js';
import { EsfCallError, type EsfCall } from './platform.js';

const SENT = 'esf:usage-sent';
const REFUSED = 'esf:usage-refused';
const LOOK_BACK_DAYS = 60;
const REMEMBER_SECONDS = 120 * 86400;

export interface UsagePushDeps {
  repos: Pick<Repositories, 'reports'>;
  call: EsfCall;
  state: JobState;
  now: () => Date;
  log: (message: string) => void;
}

const periodOf = (d: Date) => d.toISOString().slice(0, 7);

export async function pushUsage(d: UsagePushDeps): Promise<{ sent: number; refused: number }> {
  const since = new Date(d.now().getTime() - LOOK_BACK_DAYS * 86400_000);
  const reports = await d.repos.reports.reimbursementReportsForEsf(since);
  let sent = 0;
  let refused = 0;
  for (const r of reports) {
    if ((await d.state.has(SENT, r.id)) || (await d.state.has(REFUSED, r.id))) continue;
    let currency: string;
    try {
      currency = regionToCurrency(r.region);
    } catch {
      d.log(`eStore Factory usage: no currency for region ${r.region} (report ${r.id}), not sent`);
      await d.state.add(REFUSED, r.id, REMEMBER_SECONDS);
      refused++;
      continue;
    }
    try {
      await d.call('POST', '/billing/refunzo/usage', {
        sfUserId: r.sfUserId, period: periodOf(r.startDate), region: r.region.trim().toUpperCase(), currency, reportId: r.id,
        totalReimbursed: Math.round(r.amount * 100) / 100,
      });
      await d.state.add(SENT, r.id, REMEMBER_SECONDS);
      sent++;
    } catch (error) {
      const status = error instanceof EsfCallError ? error.status : 0;
      if (status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) {
        // eStore Factory will never take this one (unknown person, bad data): say so once and move on
        d.log(`eStore Factory usage: report ${r.id} refused (${status} ${(error as Error).message})`);
        await d.state.add(REFUSED, r.id, REMEMBER_SECONDS);
        refused++;
        continue;
      }
      // eStore Factory down or not accepting Refunzo's token: stop this round, the next one tries again
      d.log(`eStore Factory usage: stopped after ${sent} sent (${(error as Error).message})`);
      break;
    }
  }
  if (sent || refused) d.log(`eStore Factory usage: ${sent} report(s) sent, ${refused} refused`);
  return { sent, refused };
}
