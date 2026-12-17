/**
 * The e-mail that carries the monthly report PDF. A copy of the eStore Factory reports e-mail SellerQI sends (server/Emails/EsfReportsEmailTemplate.html
 * there): tables and inline styles only, because Outlook ignores <style> blocks; navy banner (the Refunzo logo with "by eStore Factory" under it), one row per headline figure, a navy button, grey footer.
 * Every interpolated value is HTML-escaped.
 */
import { s as esc } from '../emailTemplates.generated.js';
import { ESF_PRODUCT_LINE, brandHeaderHtml } from '../../common/emailBrand.js';
import { formatMoneyList, formatNumber } from './money.js';
import type { MonthlyReportData } from './types.js';

const FONT = 'Arial,Helvetica,sans-serif';
const TONE = { good: '#1E7E34', watch: '#C00000', plain: '#111' } as const;

interface Row { name: string; detail: string; value: string; tone: keyof typeof TONE }

export function monthlyReportSubject(d: MonthlyReportData): string {
  return `Your eStore Factory monthly recovery report: ${d.period.label}`;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

function rows(d: MonthlyReportData): Row[] {
  const out: Row[] = [];
  const pending = d.marketplaces.length > 0 && d.amazon.pending === d.marketplaces.length;
  out.push({
    name: 'Reimbursed by Amazon',
    detail: `${d.period.label} · on the cases we filed`,
    value: pending ? "Amazon's report is not in yet" : formatMoneyList(d.amazon.totals, 2, 'Nothing this month'),
    tone: d.amazon.totals.length ? 'good' : 'plain',
  });
  out.push({
    name: 'Cases worked by our team',
    detail: `${formatNumber(d.work.opened)} newly filed · ${formatNumber(d.work.resolved)} resolved`,
    value: formatNumber(d.work.worked),
    tone: 'plain',
  });
  out.push({
    name: 'Waiting on Amazon',
    detail: 'open cases and their expected value',
    value: d.pipeline.openCount ? `${formatNumber(d.pipeline.openCount)} · ${formatMoneyList(d.pipeline.openExpected, 0)}` : 'None',
    tone: 'plain',
  });
  out.push({
    name: 'Recovered to date',
    detail: `${formatNumber(d.lifetime.casesFiled)} cases filed since you joined`,
    value: formatMoneyList(d.lifetime.recovered, 2, '-'),
    tone: d.lifetime.recovered.length ? 'good' : 'plain',
  });
  const broken = d.marketplaces.filter((m) => m.health !== 'ok');
  if (broken.length) {
    out.push({ name: 'Action needed', detail: broken.map((m) => m.marketplace).join(', '), value: 'Please reconnect your Amazon account', tone: 'watch' });
  }
  return out;
}

function rowHtml(r: Row): string {
  return `
                <tr>
                  <td style="padding:11px 14px;border-bottom:1px solid #E6E9EE;">
                    <div style="font:600 14px ${FONT};color:#1F3864;">${esc(r.name)}</div>
                    <div style="font:12px ${FONT};color:#6B7280;margin-top:2px;">${esc(r.detail)}</div>
                  </td>
                  <td align="right" style="padding:11px 14px;border-bottom:1px solid #E6E9EE;font:bold 13px ${FONT};color:${TONE[r.tone]};">${esc(r.value)}</td>
                </tr>`;
}

export function monthlyReportEmailHtml(d: MonthlyReportData, portalUrl: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(monthlyReportSubject(d))}</title>
</head>
<body style="margin:0;padding:0;background:#F4F5F7;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F5F7;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#FFFFFF;border-radius:6px;overflow:hidden;">
          <tr>
            <td style="padding:0;">${brandHeaderHtml(portalUrl)}</td>
          </tr>
          <tr>
            <td style="background:#1F3864;padding:0 24px 18px;">
              <div style="font:italic 13px ${FONT};color:#D9E2F3;">Your monthly recovery report · ${esc(d.period.label)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 24px 8px;">
              <p style="margin:0 0 12px;font:15px ${FONT};color:#111;">Hello ${esc(firstName(d.person.name))},</p>
              <p style="margin:0 0 18px;font:14px/1.6 ${FONT};color:#374151;">
                Your Refunzo report for ${esc(d.period.label)} is attached to this email as a PDF. It covers what Amazon reimbursed, the cases our team
                worked for you, what is still in progress and the state of your Amazon data. Here are the headlines.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 24px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E6E9EE;border-radius:4px;">${rows(d).map(rowHtml).join('')}
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 24px 4px;">
              <a href="${esc(portalUrl)}" style="display:inline-block;background:#1F3864;color:#FFFFFF;text-decoration:none;font:bold 14px ${FONT};padding:12px 22px;border-radius:6px;">Open your dashboard</a>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px 24px;">
              <p style="margin:0;font:12px/1.6 ${FONT};color:#6B7280;">
                Amounts are shown in each marketplace's own currency. Your dashboard has the live figures and every case in full.
                Questions about this report? Just reply to this email.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background:#F9FAFB;border-top:1px solid #E6E9EE;padding:16px 24px;">
              <p style="margin:0;font:11px/1.6 ${FONT};color:#9CA3AF;">
                Sent by eStore Factory because your account is managed by our team.<br>
                &copy; ${ESF_PRODUCT_LINE}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** The plain-text part of the same e-mail. */
export function monthlyReportEmailText(d: MonthlyReportData, portalUrl: string): string {
  return `Hello ${firstName(d.person.name)},\n\n`
    + `Your Refunzo report for ${d.period.label} is attached as a PDF.\n\n`
    + rows(d).map((r) => `- ${r.name}: ${r.value} (${r.detail})`).join('\n')
    + `\n\nOpen your dashboard: ${portalUrl}\n\n${ESF_PRODUCT_LINE}\n`;
}
