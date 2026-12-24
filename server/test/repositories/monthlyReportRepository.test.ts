import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { EmailCommon, type OutgoingEmail } from '../../src/integrations/ses.js';
import { EmailService } from '../../src/services/emailService.js';
import { monthPeriod } from '../../src/services/monthlyReport/money.js';
import { monthlyReport, type JobDeps, type JobState } from '../../src/workers/jobs.js';
import {
  newAmazonRegions, newBackendFees, newBackendLostInventory, newNotifications, newPersonTokens, newPersons, newReports, newTickets,
} from '../../src/db/schema/entities.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, uid, type Kit } from './kit.js';

const NOV = monthPeriod('2026-11');
const ADMIN = U(9);

class MemState implements JobState {
  sets = new Map<string, Set<string>>();
  async has(k: string, m: string) { return this.sets.get(k)?.has(m) ?? false; }
  async add(k: string, m: string) { (this.sets.get(k) ?? this.sets.set(k, new Set()).get(k)!).add(m); }
  async members(k: string) { return [...(this.sets.get(k) ?? [])]; }
  async remove(k: string, m: string) { this.sets.get(k)?.delete(m); }
}

describe.skipIf(!TEST_MYSQL_URL)('monthly client report (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const q = (sql: string, args: unknown[] = []) => k.t.pool.query(sql, args);
  const P = U(101), T_US = U(201), T_DE = U(202);

  /**
   * One client, two accounts: Amazon.com (USD) and Germany (EUR, authorisation broken).
   *   lost (USA)  C1 resolved in Nov (filed in Oct), C2 filed in Nov and saved twice, one item found in Oct and not claimed
   *   fees (DEU)  C3 pending since Oct, one item found in Nov and not claimed (no Currency column: EUR from the marketplace)
   */
  async function seed() {
    await k.generic('amazonRegions').insert(newAmazonRegions({ id: uid(), region: 'USA', visibleName: 'Amazon.com', isActive: true }), ADMIN);
    await k.repos.persons.insert(newPersons({ id: P, name: 'Asha Rao', email: 'asha@example.com', password: Buffer.from('x'), isClient: 1 }), ADMIN);
    await k.repos.persons.insert(newPersons({ id: U(102), name: 'Paused', email: 'paused@example.com', password: Buffer.from('x'), isClient: 2 }), ADMIN);
    await k.repos.persons.insert(newPersons({ id: U(103), name: 'No Amazon', email: 'none@example.com', password: Buffer.from('x'), isClient: 1 }), ADMIN);
    await k.repos.personTokens.insert(newPersonTokens({ id: T_US, personId: P, region: 'USA', refreshToken: 'RT', sellerPartnerId: 'A1', sellerName: 'Asha Goods' }), P);
    await k.repos.personTokens.insert(newPersonTokens({ id: T_DE, personId: P, region: 'DEU', refreshToken: 'RT', sellerPartnerId: 'A2', sellerName: '', isInError: true }), P);
    await k.repos.personTokens.insert(newPersonTokens({ id: U(203), personId: U(102), region: 'USA', refreshToken: 'RT', sellerPartnerId: 'B1' }), U(102));

    const lost = (o: object) => k.repos.backendLostInventory.insert(newBackendLostInventory({ id: uid(), personId: P, personTokenId: T_US, region: 'USA', currency: 'USD', ...o }), ADMIN);
    await lost({ caseId: 'C1', caseStatus: 'Resolved', expectedAmount: 100, reimbursedAmount: 80, caseLastSavedOn: new Date('2026-11-10T09:00:00Z') });
    await lost({ caseId: 'C2', caseStatus: 'Open', expectedAmount: 50, caseLastSavedOn: new Date('2026-11-20T09:00:00Z') });
    await lost({ caseId: '', expectedAmount: 30 });
    await lost({ caseId: 'OLD', caseStatus: 'Resolved', expectedAmount: 10, reimbursedAmount: 0 });
    await q(`UPDATE BackendLostInventory SET IsActive = 0 WHERE CaseId = 'OLD'`); // removed: never counts (insert always stores an active row)
    const fee = (o: object) => k.repos.backendFees.insert(newBackendFees({ id: uid(), personId: P, personTokenId: T_DE, region: 'DEU', ...o }), ADMIN);
    await fee({ caseId: 'C3', caseStatus: 'Pending', expectedAmount: 20, caseLastSavedOn: new Date('2026-10-15T09:00:00Z') });
    await fee({ caseId: ' ', expectedAmount: 10 });
    // when each row was found by the audit
    await q(`UPDATE BackendLostInventory SET CreatedOn = '2026-09-01' WHERE CaseId = 'C1'`);
    await q(`UPDATE BackendLostInventory SET CreatedOn = '2026-11-05' WHERE CaseId = 'C2'`);
    await q(`UPDATE BackendLostInventory SET CreatedOn = '2026-10-01' WHERE CaseId = ''`);
    await q(`UPDATE BackendFees SET CreatedOn = '2026-10-01' WHERE CaseId = 'C3'`);
    await q(`UPDATE BackendFees SET CreatedOn = '2026-11-02' WHERE CaseId = ' '`);

    const note = (caseId: string, message: string, date: string, o: object = {}) => k.repos.notifications.insertNotification(newNotifications({
      id: uid(), backendPersonId: ADMIN, personId: P, personTokenId: caseId === 'C3' ? T_DE : T_US, region: 'USA', notificationId: caseId,
      notificationMessage: message, notificationDate: new Date(date), isDismissed: false, highlightColor: 1, ...o,
    }));
    await note('C1', 'A new case with this Id has been opened for ASIN: B0', '2026-10-01T10:00:00Z');
    await note('C1', 'A case with this Id is resolved for ASIN: B0. You got 80.00 USD refund.', '2026-11-10T09:00:00Z');
    await note('C2', 'A new case with this Id has been opened for ASIN: B1', '2026-11-05T10:00:00Z');
    await note('C2', 'A new case with this Id has been opened for ASIN: B1', '2026-11-20T09:00:00Z'); // saved again while still Open
    await note('C3', 'A new case with this Id has been opened for ASIN: B2', '2026-10-15T09:00:00Z');
    await note('C2', 'A case with this Id is updated for ASIN: B1.', '2026-12-02T09:00:00Z'); // after the month
    await note('ZZ', 'A new case with this Id has been opened for ASIN: B9', '2026-11-07T09:00:00Z'); // no such case any more
    await note('C1', 'Client-side message', '2026-11-11T09:00:00Z', { backendPersonId: null }); // not our team's

    const report = (token: string, start: string, amount: number, units: number) => k.repos.reports.insert(newReports({
      id: uid(), personId: P, personTokenId: token, region: 'USA', reportName: 'FBA Reimbursements', startDate: new Date(start), endDate: new Date(start),
      totalReimbursedAmount: amount, totalInventoryReimbursed: units,
    }), P);
    await report(T_US, '2026-11-01T00:00:00Z', 75.5, 3);
    await report(T_US, '2026-09-01T00:00:00Z', 40, 1);
    await report(T_US, '2026-05-01T00:00:00Z', 999, 9); // before the six months of the chart

    await k.repos.tickets.insert(newTickets({ id: uid(), personId: P, ticketSubject: 'Where is my money', status: 'OPEN' }), P);
    await k.repos.tickets.insert(newTickets({ id: uid(), personId: P, ticketSubject: 'Old one', status: 'CLOSED' }), P);
    await q(`UPDATE Tickets SET CreatedOn = '2026-11-03' WHERE TicketSubject = 'Where is my money'`);
    await q(`UPDATE Tickets SET CreatedOn = '2026-08-01', ModifiedOn = '2026-11-25' WHERE TicketSubject = 'Old one'`);

    await q(`INSERT INTO FetchTasks (Id, RunDate, PersonTokenId, PersonId, Stage, Status, StartedAt, FinishedAt) VALUES
      (?, '2026-12-05', ?, ?, 'fees', 'done', '2026-12-05 01:00:00', '2026-12-05 02:30:00'),
      (?, '2026-12-05', ?, ?, 'lost', 'failed', '2026-12-05 01:00:00', '2026-12-05 09:00:00')`, [uid(), T_US.toLowerCase(), P, uid(), T_US.toLowerCase(), P]);
  }

  it('only active clients with an Amazon account get the report', async () => {
    await seed();
    expect((await k.repos.monthlyReport.recipients()).map((r) => r.email)).toEqual(['asha@example.com']);
  });

  it('gathers the month: accounts, Amazon reimbursements, our work, the pipeline, lifetime figures, the trend and the cases', async () => {
    await seed();
    const d = (await k.repos.monthlyReport.buildMonthlyReport(P, NOV, new Date('2026-12-06T08:00:00Z')))!;

    expect(d.mainCurrency).toBe('USD');
    expect(d.marketplaces.map((m) => [m.marketplace, m.sellerName, m.currency, m.health, m.lastRefresh?.toISOString() ?? null])).toEqual([
      ['Amazon.com', 'Asha Goods', 'USD', 'ok', '2026-12-05T02:30:00.000Z'], // the last DONE task, not the failed one after it
      ['DEU', 'A2', 'EUR', 'reconnect', null], // unknown region and blank seller name fall back to the codes
    ]);

    expect(d.amazon.rows.map((r) => [r.marketplace, r.amount, r.units])).toEqual([['Amazon.com', 75.5, 3], ['DEU', null, null]]);
    expect(d.amazon).toMatchObject({ totals: [{ currency: 'USD', amount: 75.5 }], units: 3, pending: 1 });

    const lost = d.work.byType.find((w) => w.key === 'lost')!;
    expect(lost).toMatchObject({ opened: 1, resolved: 1, worked: 2, recovered: [{ currency: 'USD', amount: 80 }] }); // C1 was opened in October
    expect(d.work).toMatchObject({ opened: 1, resolved: 1, worked: 2, tickets: { opened: 1, closed: 1 } });

    const lp = d.pipeline.byType.find((p) => p.key === 'lost')!;
    expect(lp).toMatchObject({ openCount: 1, openExpected: [{ currency: 'USD', amount: 50 }], unfiledCount: 1, unfiledExpected: [{ currency: 'USD', amount: 30 }], newCount: 1 });
    const fp = d.pipeline.byType.find((p) => p.key === 'fee')!;
    expect(fp).toMatchObject({ openCount: 1, openExpected: [{ currency: 'EUR', amount: 20 }], unfiledCount: 1, unfiledExpected: [{ currency: 'EUR', amount: 10 }], newCount: 1 });
    expect(d.pipeline.openExpected).toEqual([{ currency: 'USD', amount: 50 }, { currency: 'EUR', amount: 20 }]); // side by side, never added

    expect(d.lifetime).toEqual({ recovered: [{ currency: 'USD', amount: 80 }], casesFiled: 3, casesResolved: 1, recoveryRate: 80 });
    expect(d.trend).toEqual({ currency: 'USD', months: [
      { label: 'Jun', value: null }, { label: 'Jul', value: null }, { label: 'Aug', value: null },
      { label: 'Sep', value: 40 }, { label: 'Oct', value: null }, { label: 'Nov', value: 75.5 },
    ] });
    expect(d.cases.total).toBe(2);
    expect(d.cases.rows.map((c) => [c.caseId, c.type, c.status, c.reimbursed])).toEqual([['C2', 'Lost inventory', 'Open', 0], ['C1', 'Lost inventory', 'Resolved', 80]]);
  });

  it('a client with no activity still gets a report, and an unknown person gets none', async () => {
    await k.repos.persons.insert(newPersons({ id: P, name: 'Quiet', email: 'q@example.com', password: Buffer.from('x'), isClient: 1 }), ADMIN);
    const d = (await k.repos.monthlyReport.buildMonthlyReport(P, NOV, new Date()))!;
    expect(d).toMatchObject({ marketplaces: [], cases: { rows: [], total: 0 }, work: { worked: 0 }, lifetime: { recoveryRate: null } });
    expect(await k.repos.monthlyReport.buildMonthlyReport(U(999), NOV, new Date())).toBeNull();
  });

  describe('the monthly-report job', () => {
    const env = (toggle: string) => loadEnv({
      DB_HOST: 'x', DB_USER: 'x', DB_PASSWORD: '', DB_NAME: 'x', REDIS_URL: 'redis://x', SESSION_SECRET: 's', IS_EMAIL_SEND: 'true',
      EMAIL_TOGGLE_SendClientMonthlyReportEmail: toggle, EMAIL_TOGGLE_OpsAlert: 'true', MONTHLY_REPORT_FROM: 'eStore Factory <reports@estorefactory.com>',
    });
    function make(toggle = 'true', failFor?: string) {
      const sent: OutgoingEmail[] = [];
      const e = env(toggle);
      const common = new EmailCommon({ send: async (m) => { if (failFor && m.toAddresses.some((a) => a.includes(failFor))) throw new Error('SES says no'); sent.push(m); } }, e, () => undefined);
      const deps = { repos: k.repos, email: new EmailService({ repos: k.repos, env: e, common }), state: new MemState(), today: () => new Date('2026-12-06T00:00:00Z'), sleep: async () => undefined, log: () => undefined } as unknown as JobDeps;
      return { deps, sent };
    }

    it('sends each client the month before with the PDF attached, once', async () => {
      await seed();
      const h = make();
      expect(await monthlyReport(h.deps)).toEqual({ period: '2026-11', sent: 1, failed: 0, skipped: 0 });
      expect(h.sent).toHaveLength(1);
      const m = h.sent[0]!;
      expect(m).toMatchObject({ source: 'eStore Factory <support@estorefactory.com>', toAddresses: ['Asha Rao <asha@example.com>'], subject: 'Your eStore Factory monthly recovery report: November 2026' });
      expect(m.attachments).toHaveLength(1);
      expect(m.attachments![0]!).toMatchObject({ filename: 'eStoreFactory-Recovery-Report-2026-11.pdf', contentType: 'application/pdf' });
      expect(m.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-');
      expect(m.html).toContain('$75.50');
      expect(m.text).toContain('Reimbursed by Amazon: $75.50');

      expect(await monthlyReport(h.deps)).toEqual({ period: '2026-11', sent: 0, failed: 0, skipped: 1 }); // a re-run sends nothing twice
      expect(h.sent).toHaveLength(1);
      // a test send to another address goes out anyway and does not count as the client's
      expect((await monthlyReport(h.deps, { to: 'me@estorefactory.com' })).sent).toBe(1);
      expect(h.sent[1]!.toAddresses).toEqual(['Asha Rao <me@estorefactory.com>']);
    }, 30_000);

    it('a failed send is not marked as sent, is retried next run, and the ops recipients hear about it', async () => {
      await seed();
      const h = make('true', 'asha@');
      expect(await monthlyReport(h.deps)).toMatchObject({ sent: 0, failed: 1 });
      expect(h.sent.map((m) => m.subject)).toEqual(['[eStore Factory alert] Monthly report 2026-11: 1 failed']);
      expect(h.sent[0]!.html).toContain('SES says no');
      expect((h.deps.state as MemState).sets.get('monthly-report:2026-11')).toBeUndefined();
    }, 30_000);

    it('sends nothing while EMAIL_TOGGLE_SendClientMonthlyReportEmail is off', async () => {
      await seed();
      const h = make('false');
      expect(await monthlyReport(h.deps)).toMatchObject({ sent: 0, failed: 0 });
      expect(h.sent).toEqual([]);
    });
  });
});
