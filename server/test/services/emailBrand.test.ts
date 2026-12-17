import { describe, expect, it } from 'vitest';
import { EMAIL_TOGGLE_NAMES, loadEnv } from '../../src/config/env.js';
import { EmailService } from '../../src/services/emailService.js';
import { EmailCommon, buildRawMime, type OutgoingEmail } from '../../src/integrations/ses.js';
import { ESF_BYLINE, ESF_FROM_NAME, brandHeaderHtml, logoUrl, withBrandHeader, withEsfFromName } from '../../src/common/emailBrand.js';
import { adminTicketMailBody } from '../../src/admin/services/adminTicketMail.js';
import { templates } from '../../src/services/emailTemplates.generated.js';
import type { Tickets } from '../../src/db/schema/entities.js';

const base: Record<string, string> = {
  DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: '', DB_NAME: 'n', REDIS_URL: 'r', SESSION_SECRET: 's', IS_EMAIL_SEND: 'true',
  APP_PUBLIC_URL: 'https://refunzo.example.com/app',
  ...Object.fromEntries(EMAIL_TOGGLE_NAMES.map((n) => [`EMAIL_TOGGLE_${n}`, 'true'])),
};

describe('eStore Factory branding of every Refunzo e-mail', () => {
  it('the From display name is forced, the address (and Reply-To) stay as configured', () => {
    expect(ESF_FROM_NAME).toBe('eStore Factory');
    expect(withEsfFromName('Refunzo Support <support@refunzo.com>')).toBe('eStore Factory <support@refunzo.com>');
    expect(withEsfFromName('eStore Factory <reports@estorefactory.com>')).toBe('eStore Factory <reports@estorefactory.com>');
    expect(withEsfFromName('bare@refunzo.com')).toBe('eStore Factory <bare@refunzo.com>');
  });

  it('every message EmailService builds is sent from "eStore Factory" with the Refunzo / by eStore Factory header', async () => {
    const sent: OutgoingEmail[] = [];
    // an old deployment still has the old display name in EMAIL_FROM: it must not leak out
    const env = loadEnv({ ...base, EMAIL_FROM: 'Refunzo Support <support@refunzo.com>', EMAIL_REPLY_TO: 'info@refunzo.com' });
    const common = new EmailCommon({ send: async (m) => { sent.push(m); } }, env);
    const person = { id: 'P1', name: 'Asha Rao', email: 'asha@example.com' };
    const repos = {
      persons: { getPersonById: async () => person },
      reports: { getClientEmailSummary: async () => ({ numberOfCasesOpened: 3, amountReimbursed: 1234.5 }) },
    };
    const svc = new EmailService({ repos: repos as never, env, common });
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

    expect(sent).toHaveLength(17); // every non-report method of EmailService
    for (const m of sent) {
      expect(m.source, m.subject).toBe('eStore Factory <support@refunzo.com>');
      expect(m.replyToAddresses).toEqual(['info@refunzo.com']);
      expect(m.html, m.subject).toContain('by eStore Factory');
      expect(m.html, m.subject).toContain('src="https://refunzo.example.com/app/images/refunzo_icon.png"');
      expect(m.html, m.subject).not.toMatch(/Team Refunzo|Refunzo Team/);
      expect(m.subject, 'subjects keep the product name').toMatch(/Refunzo/);
      // the byline sits directly under the logo wordmark
      expect(m.html, m.subject).toMatch(/>Refunzo<\/div><div[^>]*>by eStore Factory<\/div>/);
    }
  });

  it('the monthly report (own layout, sender address from MONTHLY_REPORT_FROM) is also sent from "eStore Factory"', async () => {
    const sent: OutgoingEmail[] = [];
    const env = loadEnv(base);
    const common = new EmailCommon({ send: async (m) => { sent.push(m); } }, env);
    await common.trySendingEmail(['A'], ['a@x.com'], 'S', 'b', { from: 'Reports <reports@estorefactory.com>' });
    await common.trySendingEmail(['A'], ['a@x.com'], 'S', 'b', { from: 'Reports <reports@estorefactory.com>', attachments: [{ filename: 'r.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1') }] });
    expect(sent.map((m) => m.source)).toEqual(['eStore Factory <reports@estorefactory.com>', 'eStore Factory <reports@estorefactory.com>']);
    expect(buildRawMime(sent[1]!)).toContain('From: "eStore Factory" <reports@estorefactory.com>');
  });

  it('the header helper: absolute logo URL, byline under the logo, readable colours on both backgrounds', () => {
    expect(logoUrl('https://h.example/app/')).toBe('https://h.example/app/images/refunzo_icon.png');
    const dark = brandHeaderHtml('https://h.example/app');
    expect(dark).toContain('background:#1F3864');
    expect(dark).toContain(`color:#D9E2F3;margin-top:3px;">${ESF_BYLINE}<`);
    const light = brandHeaderHtml('https://h.example/app', 'light');
    expect(light).toContain('color:#6B7280;margin-top:3px;">by eStore Factory<');
    // injected right after <body ...>, or in front of a plain-text body
    expect(withBrandHeader('<html><body class="x">HI</body></html>', 'https://h.example/app')).toMatch(/<body class="x">\n<table[\s\S]*<\/table>HI<\/body>/);
    expect(withBrandHeader('plain', 'https://h.example/app').endsWith('\nplain')).toBe(true);
  });

  it('sign-offs present the sender as eStore Factory, and the rendered HTML is balanced', () => {
    const everyTemplate = Object.values(templates).flat().map((t) => (typeof t === 'function' ? (t as (...a: unknown[]) => string)({ personName: 'x', createdOn: new Date() }, 'x', 'x', 'x') : t));
    for (const html of everyTemplate) expect(html).not.toMatch(/Team Refunzo|Refunzo Team/);
    expect(templates.SendVerifyEmail[0](1)).toContain('Thanks & Regards,<br/>The eStore Factory team');
    const ticket = adminTicketMailBody('Asha', 'Open', 'm', { id: 'T1', readableTicketId: 7, ticketSubject: 's' } as Tickets, 'https://x/app');
    expect(ticket).toContain('The eStore Factory team');
    expect(ticket).not.toContain('Refunzo Team');
    for (const tag of ['table', 'tr', 'td', 'div', 'body', 'html']) {
      const html = withBrandHeader(ticket, 'https://x/app');
      expect((html.match(new RegExp(`<${tag}[\\s>]`, 'gi')) ?? []).length, tag).toBe((html.match(new RegExp(`</${tag}>`, 'gi')) ?? []).length);
    }
  });
});
