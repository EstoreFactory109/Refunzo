import { describe, expect, it } from 'vitest';
import { EMAIL_TOGGLE_NAMES, loadEnv } from '../../src/config/env.js';
import { EmailService } from '../../src/services/emailService.js';
import { EmailCommon, buildRawMime, needsRawMime, type OutgoingEmail } from '../../src/integrations/ses.js';
import {
  ESF_FROM_EMAIL, ESF_FROM_NAME, ESF_LOGO_CID, ESF_LOGO_SRC, ESF_SENDER, brandHeaderHtml, esfLogoInlineImage, esfTemplateText, withBrandHeader,
} from '../../src/common/emailBrand.js';
import { adminTicketMailBody } from '../../src/admin/services/adminTicketMail.js';
import { templates } from '../../src/services/emailTemplates.generated.js';
import { monthPeriod } from '../../src/services/monthlyReport/money.js';
import { fixture } from './monthlyReportFixture.js';
import type { Tickets } from '../../src/db/schema/entities.js';

const base: Record<string, string> = {
  DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: '', DB_NAME: 'n', REDIS_URL: 'r', SESSION_SECRET: 's', IS_EMAIL_SEND: 'true',
  APP_PUBLIC_URL: 'https://refunzo.example.com/app',
  ...Object.fromEntries(EMAIL_TOGGLE_NAMES.map((n) => [`EMAIL_TOGGLE_${n}`, 'true'])),
};

/** The text a reader sees: the HTML without its link / image targets (those keep working URLs). */
const visible = (html: string) => html.replace(/\b(?:href|src)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
/** Pictographs, dingbats, check/cross/star marks and the emoji variation selector, as characters or as HTML numeric entities. */
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2705}\u{2728}\u{274C}\u{2B50}\u{FE0F}]/u;
const hasEmoji = (s: string) => EMOJI.test(s) || [...s.matchAll(/&#(x[0-9a-f]+|\d+);/gi)].some((m) => EMOJI.test(String.fromCodePoint(m[1]!.toLowerCase().startsWith('x') ? parseInt(m[1]!.slice(1), 16) : parseInt(m[1]!, 10))));
const OLD_LOOK = /#1F3864|#D9E2F3|refunzo_icon|>by eStore Factory|#0056b3|#dc3545|#333333/i;

/** Every mail EmailService can send, built with a capturing transport; old deployments still have product addresses in EMAIL_FROM etc. */
async function everyMail(o: { sendSignInMails?: boolean } = {}) {
  const sent: OutgoingEmail[] = [];
  const logs: string[] = [];
  const env = loadEnv({ ...base, EMAIL_FROM: 'Refunzo Support <support@refunzo.com>', EMAIL_REPLY_TO: 'info@refunzo.com', MONTHLY_REPORT_FROM: 'Reports <reports@refunzo.com>' });
  const common = new EmailCommon({ send: async (m) => { sent.push(m); } }, env);
  const person = { id: 'P1', name: 'Asha Rao', email: 'asha@example.com' };
  const repos = {
    persons: { getPersonById: async () => person },
    reports: { getClientEmailSummary: async () => ({ numberOfCasesOpened: 3, amountReimbursed: 1234.5 }) },
    monthlyReport: { buildMonthlyReport: async () => fixture() },
  };
  const svc = new EmailService({ repos: repos as never, env, common, log: (m) => logs.push(m), ...o });
  const token = { personId: 'P1' } as never;
  const ticket = { id: 'T1', readableTicketId: 77, ticketSubject: 'Subj' } as Tickets;
  const tokenRow = { personName: 'A', sellerPartnerId: 'SP', sellerName: 'S' } as never;

  await svc.sendOpsAlert('disk full', 'details');
  await svc.sampleTestEMail('hello');
  await svc.sendInternalEmail('C', 'c@c.com', 'SP1');
  await svc.sendInternalAdminEmail('C', 'c@c.com', 'SP1');
  await svc.sendAdminWeeklyIsInErrorTokenSummaryEmail([tokenRow]);
  await svc.sendAdminWeeklyDoneProcessTokenSummaryEmail([tokenRow], 'reconnected');
  await svc.sendAdminWeeklyNoSellerDetailsSummaryEmail([{ sellerPartnerId: 'SP', sellerName: 'S', name: 'N', email: 'n@x.com', createdOn: new Date('2026-01-02T03:04:05Z') } as never]);
  await svc.sendAccountConfirmationEmailToClient('Asha', 'asha@example.com', 'SP1');
  await svc.sendClientWeeklySummaryEmail(token);
  await svc.sendWeeklyEmailForNonAmazonClients(person as never);
  await svc.sendWeeklyEmailForNonCCClients(person as never);
  await svc.sendEmailAfterDataArrived('P1');
  await svc.sendEmailAfterCCConnected('P1');
  await svc.sendPersonForgotPinEmail('Asha', 'asha@example.com', 123456);
  await svc.sendVerifyEmail('asha@example.com', 654321);
  await svc.sendAdminTicketEmailToClient('Asha', 'asha@example.com', 'Open', 'msg', ticket, 'https://refunzo.example.com/app');
  await svc.sendEmailForTicket('Asha', 'asha@example.com', 'Open', 'msg', ticket);
  expect(await svc.sendClientMonthlyReportEmail('P1', monthPeriod('2026-11'))).toEqual({ status: 'sent' });
  return { sent, logs };
}

describe('eStore Factory branding of every e-mail', () => {
  it('every message is sent from "eStore Factory" <support@estorefactory.com>, answered to the same address, whatever EMAIL_FROM / MONTHLY_REPORT_FROM say', async () => {
    expect(ESF_FROM_NAME).toBe('eStore Factory');
    expect(ESF_FROM_EMAIL).toBe(process.env.ESF_FROM_EMAIL || 'support@estorefactory.com');
    expect(ESF_SENDER).toBe(`eStore Factory <${ESF_FROM_EMAIL}>`);
    const { sent } = await everyMail();
    expect(sent).toHaveLength(16); // 15 framed mails + the monthly report; the 2 sign-in mails are skipped
    for (const m of sent) {
      expect(m.source, m.subject).toBe(ESF_SENDER);
      expect(m.replyToAddresses, m.subject).toEqual([ESF_FROM_EMAIL]);
      expect(buildRawMime(m)).toContain(`From: "eStore Factory" <${ESF_FROM_EMAIL}>`);
    }
    // a staff mail may still be answered to someone else
    const one: OutgoingEmail[] = [];
    await new EmailCommon({ send: async (m) => { one.push(m); } }, null).trySendingEmail(['A'], ['a@x.com'], 'S', 'b', { replyTo: ['client@x.com'] });
    expect(one[0]).toMatchObject({ source: ESF_SENDER, replyToAddresses: ['client@x.com'] });
  });

  it('no mail names the product: not in the subject, the visible HTML, the plain text or the attachment name', async () => {
    const { sent } = await everyMail();
    for (const m of sent) {
      expect(m.subject).not.toMatch(/refunzo/i);
      expect(visible(m.html), m.subject).not.toMatch(/refunzo/i);
      const raw = buildRawMime(m);
      const text = Buffer.from(raw.split('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1]!.split('\r\n--')[0]!.replace(/\r\n/g, ''), 'base64').toString('utf8');
      expect(text, m.subject).not.toMatch(/refunzo/i);
      for (const a of m.attachments ?? []) expect(a.filename).not.toMatch(/refunzo/i);
      expect(m.html, m.subject).not.toMatch(/Team Refunzo|Refunzo Team/);
    }
    // the shown contact addresses are eStore Factory's
    const welcome = sent.find((m) => m.subject.startsWith('Thank you for adding'))!;
    expect(welcome.html).toContain(`or email on ${ESF_FROM_EMAIL}.`);
    expect(sent.find((m) => m.subject.endsWith('One Last Step!'))!.html).toContain(`Please note that ${ESF_FROM_EMAIL} is your designated email`);
  });

  it('no mail contains an emoji: not in the subject, the HTML or the plain text; neither do the templates', async () => {
    expect(hasEmoji('Done \u2705')).toBe(true);
    expect(hasEmoji('Done &#128202;')).toBe(true);
    expect(hasEmoji('Done &#x1F4CA;')).toBe(true);
    expect(hasEmoji('Done &#39; \u2192 \u2713')).toBe(false);
    const { sent } = await everyMail({ sendSignInMails: true });
    for (const m of sent) {
      expect(hasEmoji(m.subject), m.subject).toBe(false);
      expect(hasEmoji(m.html), m.subject).toBe(false);
      expect(hasEmoji(m.text ?? ''), m.subject).toBe(false);
      const raw = buildRawMime(m);
      expect(hasEmoji(Buffer.from(raw.split('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1]!.split('\r\n--')[0]!.replace(/\r\n/g, ''), 'base64').toString('utf8')), m.subject).toBe(false);
    }
    const every = Object.values(templates).flat().map((t) => (typeof t === 'function' ? (t as (...a: unknown[]) => string)({ personName: 'x', createdOn: new Date() }, 'x', 'x', 'x') : t));
    for (const html of every) expect(hasEmoji(html)).toBe(false);
  });

  it('every mail carries only the eStore Factory logo, as an inline cid image, in the red-and-white frame', async () => {
    const { sent } = await everyMail();
    for (const m of sent) {
      expect(m.html, m.subject).toContain(`<img src="${ESF_LOGO_SRC}" width="200" alt="eStore Factory" style="display:block;border:0;`);
      expect((m.html.match(/<img\b/g) ?? []).length, m.subject).toBe(1);
      expect(m.html, m.subject).not.toMatch(OLD_LOOK);
      expect(m.html, m.subject).toContain('border-top:4px solid #B3261E');
      expect(m.html, m.subject).toContain('&copy; eStore Factory</td>');
      expect(m.inlineImages, m.subject).toEqual([esfLogoInlineImage()]);
      expect(needsRawMime(m), m.subject).toBe(true);
    }
    expect(sent.at(-1)!.attachments).toHaveLength(1); // the monthly report keeps its PDF
  });

  it('the PIN and verification mails are not sent any more (eStore Factory sends them); the switch brings them back', async () => {
    const { sent, logs } = await everyMail();
    expect(sent.map((m) => m.subject)).not.toContain('Password Reset Code - eStore Factory');
    expect(sent.map((m) => m.subject)).not.toContain('Email Verification Code - eStore Factory');
    expect(logs).toEqual(['E-mail SendPersonForgotPinEmail skipped: handled by eStore Factory', 'E-mail SendVerifyEmail skipped: handled by eStore Factory']);
    const back = await everyMail({ sendSignInMails: true });
    expect(back.sent).toHaveLength(18);
    const pin = back.sent.find((m) => m.subject === 'Password Reset Code - eStore Factory')!;
    expect(pin.html).toContain("<p class='pin'>123456</p>");
    expect(pin.html).toContain(ESF_LOGO_SRC);
    expect(visible(pin.html)).not.toMatch(/refunzo/i);
  });

  it('raw MIME: multipart/related with the logo part whose Content-ID matches the cid, nested inside multipart/mixed when there is an attachment', () => {
    const logo = esfLogoInlineImage();
    expect(logo.content.subarray(1, 4).toString()).toBe('PNG');
    const html = withBrandHeader('<p>Hi</p>');
    const plain: OutgoingEmail = { source: ESF_SENDER, toAddresses: ['a@x.com'], replyToAddresses: [ESF_FROM_EMAIL], subject: 'S', html, inlineImages: [logo] };
    const lines = buildRawMime(plain, 'seed').split('\r\n');
    expect(lines).toContain('Content-Type: multipart/related; type="multipart/alternative"; boundary="related_seed"');
    expect(lines).not.toContain('Content-Type: multipart/mixed; boundary="mixed_seed"');
    expect(lines).toContain(`Content-ID: <${ESF_LOGO_CID}>`);
    expect(lines).toContain('Content-Disposition: inline; filename="esf-logo.png"');
    expect(lines).toContain('Content-Type: image/png; name="esf-logo.png"');
    expect(html).toContain(`src="cid:${ESF_LOGO_CID}"`);
    const start = lines.indexOf(`Content-ID: <${ESF_LOGO_CID}>`) + 4;
    expect(Buffer.from(lines.slice(start, lines.indexOf('--related_seed--')).join(''), 'base64').equals(logo.content)).toBe(true);
    expect(lines.at(-2)).toBe('--related_seed--');

    const withPdf = buildRawMime({ ...plain, attachments: [{ filename: 'r.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1') }] }, 'seed').split('\r\n');
    const at = (l: string) => withPdf.indexOf(l);
    expect(at('Content-Type: multipart/mixed; boundary="mixed_seed"')).toBeLessThan(at('Content-Type: multipart/related; type="multipart/alternative"; boundary="related_seed"'));
    expect(at('--related_seed--')).toBeLessThan(at('Content-Disposition: attachment; filename="r.pdf"'));
    expect(withPdf.at(-2)).toBe('--mixed_seed--');
    expect(withPdf.every((l) => l.length <= 998)).toBe(true);
    // a message without inline images or attachments still goes as a simple SendEmail
    expect(needsRawMime({ ...plain, inlineImages: [] })).toBe(false);
  });

  it('the frame: logo header only, a document body keeps its <head>, a fragment is wrapped, the HTML is balanced', () => {
    const header = brandHeaderHtml();
    expect(header).toContain(ESF_LOGO_SRC);
    expect(header).not.toMatch(/Refunzo|by eStore Factory/);
    const doc = withBrandHeader("<html><head><title>T</title><style>th { color: red; }</style></head><body class='x'>HI</body></html>");
    expect(doc).toMatch(/<head>.*<title>T<\/title><style>th \{ color: red; \}<\/style>/s);
    expect(doc).toMatch(/>HI<\/td>/);
    expect(withBrandHeader('plain')).toMatch(/^<!DOCTYPE html>[\s\S]*>plain<\/td>[\s\S]*<\/html>$/);
    const ticket = withBrandHeader(adminTicketMailBody('Asha', 'Open', 'm', { id: 'T1', readableTicketId: 7, ticketSubject: 's' } as Tickets, 'https://x/app'));
    for (const tag of ['table', 'tr', 'td', 'div', 'body', 'html', 'head']) {
      expect((ticket.match(new RegExp(`<${tag}[\\s>]`, 'gi')) ?? []).length, tag).toBe((ticket.match(new RegExp(`</${tag}>`, 'gi')) ?? []).length);
    }
    expect(ticket).toContain('background-color:#B3261E'); // the View Ticket button
    expect(ticket).not.toMatch(OLD_LOOK);
  });

  it('the templates went through the generator rules (wording, palette); the rules are idempotent', () => {
    const every = Object.values(templates).flat().map((t) => (typeof t === 'function' ? (t as (...a: unknown[]) => string)({ personName: 'x', createdOn: new Date() }, 'x', 'x', 'x') : t));
    for (const html of every) {
      expect(visible(html)).not.toMatch(/refunzo/i);
      expect(html).not.toMatch(OLD_LOOK);
      expect(esfTemplateText(html)).toBe(html);
    }
    expect(templates.SendVerifyEmail[0](1)).toContain('Thanks & Regards,<br/>The eStore Factory team');
    expect(esfTemplateText('Welcome to Refunzo. Team Refunzo. info@refunzo.com')).toBe(`Welcome to eStore Factory. The eStore Factory team. ${ESF_FROM_EMAIL}`);
  });
});
