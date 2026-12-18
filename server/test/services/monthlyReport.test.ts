import { describe, expect, it } from 'vitest';
import { renderMonthlyReportPdf, takeaway, monthlyReportFilename } from '../../src/services/monthlyReport/renderPdf.js';
import { monthlyReportEmailHtml, monthlyReportEmailText, monthlyReportSubject } from '../../src/services/monthlyReport/email.js';
import { MoneyBag, formatMoney, formatMoneyList, monthPeriod, previousMonth, currencyOf } from '../../src/services/monthlyReport/money.js';
import { fixture } from './monthlyReportFixture.js';
import { buildRawMime } from '../../src/integrations/ses.js';

const period = monthPeriod('2026-11');

describe('monthly report: periods and money', () => {
  it('the period is a whole calendar month, and the report covers the month before today', () => {
    expect(period.label).toBe('November 2026');
    expect(period.start.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(period.end.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(previousMonth(new Date(Date.UTC(2026, 0, 6))).key).toBe('2025-12');
    expect(() => monthPeriod('2026-13')).toThrow();
  });

  it('never adds across currencies, and formats each in its own', () => {
    const b = new MoneyBag().add('USD', 10.005).add('EUR', 5).add('USD', 20).add('GBP', 0);
    expect(b.list()).toEqual([{ currency: 'USD', amount: 30.01 }, { currency: 'EUR', amount: 5 }]);
    expect(formatMoneyList(b.list(), 0)).toBe('$30 + €5');
    expect(formatMoney({ currency: 'AED', amount: 1200 }, 0)).toBe('AED 1,200');
    expect(formatMoneyList([])).toBe('-');
    expect(currencyOf('GBR', null)).toBe('GBP'); // BackendFees: no currency column, the marketplace's
    expect(currencyOf('USA', ' eur ')).toBe('EUR');
    expect(currencyOf('XXX', null)).toBe('');
  });
});

describe('monthly report: PDF and e-mail', () => {
  it('renders a PDF for a full month and for a client with nothing at all', async () => {
    const pdf = await renderMonthlyReportPdf(fixture());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(20_000); // the logo and fonts are embedded
    // summary, three sections, accounts + cases, rest of the cases: four pages and no empty one (a page break inside a kept-together
    // section used to add a blank page)
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(4);

    const empty = fixture({
      marketplaces: [], amazon: { rows: [], totals: [], units: 0, pending: 0 }, cases: { rows: [], total: 0 },
      lifetime: { recovered: [], casesFiled: 0, casesResolved: 0, recoveryRate: null },
      trend: { currency: 'USD', months: ['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'].map((label) => ({ label, value: null })) },
    });
    expect((await renderMonthlyReportPdf(empty)).subarray(0, 5).toString()).toBe('%PDF-');
    expect(monthlyReportFilename(empty)).toBe('eStoreFactory-Recovery-Report-2026-11.pdf');
  });

  it('the takeaway sums up the month and asks for a reconnect when an account is broken', () => {
    const t = takeaway(fixture());
    expect(t).toContain('worked 5 cases');
    expect(t).toContain('Amazon reimbursed $1,235');
    expect(t).toContain('4 cases are waiting on Amazon');
    expect(t).toContain('Amazon.de needs to be reconnected');
    expect(takeaway(fixture({ work: { ...fixture().work, worked: 0 } }))).toContain('No cases needed action');
  });

  it('the e-mail is the eStore Factory layout, escapes every value and lists the headline figures', () => {
    const d = fixture();
    const html = monthlyReportEmailHtml(d, 'https://members.refunzo.com/app');
    expect(monthlyReportSubject(d)).toBe('Your eStore Factory monthly recovery report: November 2026');
    // only the eStore Factory logo (inline cid image), the red-and-white look, no product name outside link targets
    expect(html).toContain('<img src="cid:esf-logo@estorefactory" width="200" alt="eStore Factory"');
    expect(html).not.toMatch(/>by eStore Factory|#1F3864|refunzo_icon/i);
    expect(html.replace(/(?:href|src)="[^"]*"/g, '')).not.toMatch(/refunzo/i);
    expect(monthlyReportEmailText(d, 'https://x')).not.toMatch(/refunzo/i);
    expect(html).toContain('border-top:4px solid #B3261E');
    expect(html).toContain('background:#B3261E;color:#FFFFFF'); // the button
    expect(html).toContain('Hello Asha,');
    expect(html).not.toContain('<b>Rao</b>');
    expect(html).toContain('$1,234.50');
    expect(html).toContain('$15,000.00 + €210.00');
    expect(html).toContain('Please reconnect your Amazon account');
    expect(html).toContain('href="https://members.refunzo.com/app"');
    expect(html).toContain('&copy; eStore Factory</td>');
    expect(monthlyReportEmailText(d, 'https://x')).toContain('- Cases worked by our team: 5');
    const pending = fixture({ amazon: { rows: [], totals: [], units: 0, pending: 2 } });
    expect(monthlyReportEmailHtml(pending, 'u')).toContain('Amazon&#39;s report is not in yet');
  });
});

describe('raw MIME for an e-mail with an attachment', () => {
  it('holds a text and an HTML part and the base64 attachment, with encoded non-ASCII headers', () => {
    const pdf = Buffer.from('%PDF-1.7 ' + 'x'.repeat(300));
    const mime = buildRawMime({
      source: 'eStore Factory <reports@estorefactory.com>', toAddresses: ['José Ñu <jose@example.com>', 'plain@example.com'], replyToAddresses: ['info@refunzo.com'],
      subject: 'Report: November 2026 – done', html: '<p>Hi €</p>', text: 'Hi €', attachments: [{ filename: 'report 11/2026.pdf', contentType: 'application/pdf', content: pdf }],
    }, 'seed');
    const lines = mime.split('\r\n');
    expect(lines).toContain('From: "eStore Factory" <reports@estorefactory.com>');
    expect(lines).toContain(`To: =?UTF-8?B?${Buffer.from('José Ñu').toString('base64')}?= <jose@example.com>, plain@example.com`);
    expect(lines).toContain(`Subject: =?UTF-8?B?${Buffer.from('Report: November 2026 – done').toString('base64')}?=`);
    expect(lines).toContain('Content-Type: multipart/mixed; boundary="mixed_seed"');
    expect(lines).toContain('Content-Type: multipart/alternative; boundary="alt_seed"');
    expect(lines).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(lines).toContain('Content-Type: text/html; charset=UTF-8');
    expect(lines).toContain('Content-Disposition: attachment; filename="report 11_2026.pdf"');
    expect(lines.at(-2)).toBe('--mixed_seed--');
    expect(lines.every((l) => l.length <= 998)).toBe(true);
    // the attachment decodes back to the same bytes
    const start = lines.indexOf('Content-Disposition: attachment; filename="report 11_2026.pdf"') + 3;
    const b64 = lines.slice(start, lines.indexOf('--mixed_seed--')).join('');
    expect(Buffer.from(b64, 'base64').equals(pdf)).toBe(true);
    expect(lines.slice(start, start + 4).every((l) => l.length <= 76)).toBe(true);
  });
});
