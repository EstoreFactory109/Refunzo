/**
 * Sends every e-mail Refunzo can send, one by one, to ONE test address (default ayanm102435@gmail.com), so the eStore Factory branding
 * (From "eStore Factory" <support@estorefactory.com>, the eStore Factory logo as an inline image, red-and-white frame, no product name) can be looked at in
 * a real inbox. The password-reset PIN and e-mail verification mails are not sent any more (eStore Factory sends them): they are listed as skipped.
 *
 *   npx tsx --env-file-if-exists=.env scripts/send-all-test-emails.ts            dry run: builds every mail (and its raw MIME), sends NOTHING
 *   npx tsx --env-file-if-exists=.env scripts/send-all-test-emails.ts --send     really sends through SES (SES_* from .env; sender ESF_FROM_EMAIL)
 *   ... --to someone@example.com                                                   other test address
 *   ... --out <dir>                                                                also writes every mail's HTML (logo inlined as a data: URL) and .eml there
 *
 * Safety: (1) every recipient list (ops / support / admin / monthly report) is set to the test address; (2) the transport under EmailCommon is wrapped,
 * so whatever destination the code asked for is REPLACED by the test address, and the script throws before sending if the result is anything else;
 * (3) no database: fixed sample data and stub repositories; (4) the SES credentials are used only to send these messages and are never printed.
 * Subjects are prefixed "[n/N key]". Reply-To and the sender address stay as configured (only the display name is forced by EmailCommon).
 */
import { EMAIL_TOGGLE_NAMES, loadEnv } from '../src/config/env.js';
import { EmailService } from '../src/services/emailService.js';
import { EmailCommon, buildRawMime, createSesTransport, needsRawMime, type EmailTransport, type OutgoingEmail } from '../src/integrations/ses.js';
import { ESF_LOGO_CID, ESF_LOGO_SRC, ESF_SENDER, withBrandHeader } from '../src/common/emailBrand.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { monthPeriod } from '../src/services/monthlyReport/money.js';
import { fixture } from '../test/services/monthlyReportFixture.js';
import type { Persons, PersonTokens, Tickets } from '../src/db/schema/entities.js';

const args = process.argv.slice(2);
const SEND = args.includes('--send');
const TO = (args.includes('--to') ? args[args.indexOf('--to') + 1] : undefined) ?? 'ayanm102435@gmail.com';
if (!/^[^\s@<>,;]+@[^\s@<>,;]+$/.test(TO)) throw new Error('--to must be one plain e-mail address');
const OUT = args.includes('--out') ? args[args.indexOf('--out') + 1] : undefined;
if (OUT) mkdirSync(OUT, { recursive: true });
const DELAY_MS = 1500;

// ---- environment: the repo's loader, with every recipient pointed at the test address and every toggle on (no .env value is printed)
const dummy = (k: string, v: string) => (process.env[k] ? {} : { [k]: v });
const toggles = Object.fromEntries(EMAIL_TOGGLE_NAMES.map((n) => [`EMAIL_TOGGLE_${n}`, 'true']));
const env = loadEnv({
  ...process.env,
  ...dummy('DB_HOST', 'unused'), ...dummy('DB_USER', 'unused'), ...dummy('DB_PASSWORD', ''), ...dummy('DB_NAME', 'unused'),
  ...dummy('REDIS_URL', 'redis://unused'), ...dummy('SESSION_SECRET', 'unused'),
  ...toggles,
  IS_EMAIL_SEND: 'true',
  EMAIL_SUPPORT_RECIPIENTS: `Test Support <${TO}>`,
  EMAIL_ADMIN_RECIPIENTS: `Test Admin <${TO}>`,
  EMAIL_OPS_RECIPIENTS: `Test Ops <${TO}>`,
  MONTHLY_REPORT_TEST_RECIPIENT: TO,
});

// ---- the guarded transport: nothing leaves except to TO
interface Row { key: string; status: 'sent' | 'failed' | 'dry-run' | 'skipped'; from: string; error?: string; asked: string }
const rows: Row[] = [];
let label = '';
let prefix = '';
let currentFrom = '';
let currentAsked = '';
let lastError = '';
const makeGuard = (inner: EmailTransport | null): EmailTransport => ({
  async send(m: OutgoingEmail) {
    currentAsked = m.toAddresses.join(', ');
    const safe: OutgoingEmail = { ...m, toAddresses: [TO], subject: `${prefix} ${m.subject}` };
    if (safe.toAddresses.length !== 1 || safe.toAddresses[0] !== TO) throw new Error('SAFETY: destination is not the test address');
    currentFrom = safe.source;
    checkMime(safe);
    if (OUT && label) {
      const file = path.join(OUT, label.replace(/[^\w.-]+/g, '_'));
      const logo = safe.inlineImages?.find((i) => i.contentId === ESF_LOGO_CID);
      writeFileSync(`${file}.html`, logo ? safe.html.replaceAll(ESF_LOGO_SRC, `data:image/png;base64,${logo.content.toString('base64')}`) : safe.html);
      writeFileSync(`${file}.eml`, buildRawMime(safe));
    }
    if (!inner) return;
    try { await inner.send(safe); } catch (e) { lastError = `${(e as Error).name}: ${(e as Error).message}`; throw e; }
  },
});
/** Every mail must carry the logo as an inline part whose Content-ID is the one its HTML references (checked on the real MIME, also in a dry run). */
function checkMime(m: OutgoingEmail): void {
  if (!m.html.includes(ESF_LOGO_SRC)) throw new Error('the HTML does not show the eStore Factory logo');
  if (!needsRawMime(m)) throw new Error('the mail would not go out as raw MIME (the logo would be missing)');
  const raw = buildRawMime(m);
  if (!raw.includes(`Content-ID: <${ESF_LOGO_CID}>`) || !raw.includes('Content-Type: multipart/related;')) throw new Error('the raw MIME has no inline logo part');
  if (/refunzo/i.test(m.subject)) throw new Error('the subject names the product');
}
const common = new EmailCommon(makeGuard(SEND ? createSesTransport(env) : null), env, () => undefined);

// self-test of the guard (nothing is sent): a message addressed to a stranger, with to/cc-like extras, must come out addressed to TO only
{
  const stranger = ['stranger@example.org', 'Other <other@example.net>'];
  let seen: string[] = [];
  const probe = makeGuard({ send: async (m) => { seen = m.toAddresses; } });
  await new EmailCommon(probe, env, () => undefined).trySendingEmail(['A', 'B'], stranger, 'probe', withBrandHeader('x'));
  if (seen.join() !== TO || currentAsked.includes(TO)) throw new Error('SAFETY self-test failed: recipients were not rewritten');
}

// ---- stub data (no database)
const person = { id: 'sample-person', name: 'Asha Rao', email: TO } as unknown as Persons;
const repos = {
  persons: { getPersonById: async () => person },
  reports: { getClientEmailSummary: async () => ({ numberOfCasesOpened: 3, amountReimbursed: 1234.5 }) },
  monthlyReport: { buildMonthlyReport: async () => fixture({ person: { id: 'sample-person', name: 'Asha Rao', email: TO } }) },
};
const svc = new EmailService({ repos: repos as never, env, common });
const token = { personId: 'sample-person' } as unknown as PersonTokens;
const tokenRow = { personName: 'Asha Rao', sellerPartnerId: 'A1SAMPLE', sellerName: 'Asha Goods' } as never;
const ticket = { id: 'sample-ticket', readableTicketId: 1042, ticketSubject: 'Missing units on shipment FBA15XYZ' } as unknown as Tickets;

/** Mails the code deliberately does not send any more: they must build nothing. */
const SKIPPED = new Set(['PersonForgotPin (not sent: eStore Factory)', 'VerifyEmail (not sent: eStore Factory)']);
const mails: [string, () => Promise<unknown>][] = [
  ['OpsAlert', () => svc.sendOpsAlert('disk 91% full on worker-1', 'Sample ops alert body.')],
  ['SampleTestEMail', () => svc.sampleTestEMail('Sample test e-mail body.')],
  ['SendInternalEmail', () => svc.sendInternalEmail('Asha Rao', TO, 'A1SAMPLE')],
  ['SendInternalAdminEmail', () => svc.sendInternalAdminEmail('Asha Rao', TO, 'A1SAMPLE')],
  ['AdminWeeklyIsInErrorTokenSummary', () => svc.sendAdminWeeklyIsInErrorTokenSummaryEmail([tokenRow])],
  ['AdminWeeklyDoneProcessTokenSummary', () => svc.sendAdminWeeklyDoneProcessTokenSummaryEmail([{ sellerPartnerId: 'A1SAMPLE', sellerName: 'Asha Goods' } as unknown as PersonTokens], 'reconnected')],
  ['AdminWeeklyNoSellerDetailsSummary', () => svc.sendAdminWeeklyNoSellerDetailsSummaryEmail([{ sellerPartnerId: 'A1SAMPLE', sellerName: 'Asha Goods', name: 'Asha Rao', email: TO, createdOn: new Date('2026-12-01T10:00:00Z') } as never])],
  ['AccountConfirmationToClient', () => svc.sendAccountConfirmationEmailToClient('Asha Rao', TO, 'A1SAMPLE')],
  ['ClientWeeklySummary', () => svc.sendClientWeeklySummaryEmail(token)],
  ['WeeklyEmailForNonAmazonClients', () => svc.sendWeeklyEmailForNonAmazonClients(person)],
  ['WeeklyEmailForNonCCClients', () => svc.sendWeeklyEmailForNonCCClients(person)],
  ['EmailAfterDataArrived', () => svc.sendEmailAfterDataArrived('sample-person')],
  ['EmailAfterCCConnected', () => svc.sendEmailAfterCCConnected('sample-person')],
  ['PersonForgotPin (not sent: eStore Factory)', () => svc.sendPersonForgotPinEmail('Asha Rao', TO, 123456)],
  ['VerifyEmail (not sent: eStore Factory)', () => svc.sendVerifyEmail(TO, 654321)],
  ['AdminTicketToClient', () => svc.sendAdminTicketEmailToClient('Asha Rao', TO, 'Closed', 'We recovered the missing units.', ticket, env.APP_PUBLIC_URL)],
  ['EmailForTicket(support)', () => svc.sendEmailForTicket('Asha Rao', TO, 'Open', 'Two units are missing from shipment FBA15XYZ.', ticket)],
  ['ClientMonthlyReport(PDF)', async () => {
    const r = await svc.sendClientMonthlyReportEmail('sample-person', monthPeriod('2026-11'), { to: TO });
    if (r.status !== 'sent') throw new Error(`monthly report: ${r.status}${r.error ? ` ${r.error}` : ''}`);
  }],
];

console.log(`${SEND ? 'SENDING for real' : 'DRY RUN (nothing is sent; add --send)'} - ${mails.length} mails, all to ${TO}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let aborted = false;
for (const [i, [key, run]] of mails.entries()) {
  if (aborted) { rows.push({ key, status: 'failed', from: '-', error: 'not attempted (stopped after the first SES refusal)', asked: '-' }); continue; }
  label = key; prefix = `[${i + 1}/${mails.length} ${label}]`; currentFrom = ''; currentAsked = ''; lastError = '';
  let error = '';
  try {
    await run();
    if (lastError) error = lastError;            // EmailCommon swallows send errors; the guarded transport kept it
    else if (SKIPPED.has(key)) { if (currentFrom) error = 'was built although it should be skipped'; }
    else if (!currentFrom) error = 'nothing was built (toggle off or no recipient)';
  } catch (e) { error = `${(e as Error).name}: ${(e as Error).message}`; }
  const status: Row['status'] = error ? 'failed' : SKIPPED.has(key) ? 'skipped' : SEND ? 'sent' : 'dry-run';
  rows.push({ key, status, from: currentFrom || '-', asked: currentAsked || '-', ...(error ? { error } : {}) });
  console.log(`${prefix} ${error ? `FAILED ${error}` : status === 'skipped' ? 'skipped (handled by eStore Factory)' : SEND ? 'sent' : 'built (logo inline part OK)'}`);
  if (error && SEND) { console.log('SES refused or errored: stopping, no retry.'); aborted = true; }
  if (SEND && status === 'sent' && i < mails.length - 1) await sleep(DELAY_MS);
}

console.log('\nkey'.padEnd(40) + 'status'.padEnd(10) + 'From header used');
for (const r of rows) console.log(r.key.padEnd(39) + ' ' + r.status.padEnd(9) + ' ' + r.from + (r.error ? `   <- ${r.error}` : ''));
const askedOther = rows.filter((r) => r.asked !== '-' && !r.asked.includes(TO));
console.log(`\nSAFETY: ${rows.filter((r) => r.from !== '-').length} messages built, every one delivered only to ${TO}; ${askedOther.length} had asked for another destination and were rewritten.`);
const froms = new Set(rows.map((r) => r.from).filter((f) => f !== '-'));
if ([...froms].some((f) => f !== ESF_SENDER)) { console.error(`From is not ${ESF_SENDER}`); process.exitCode = 1; }
if (rows.some((r) => r.status === 'failed')) process.exitCode = 1;
