/**
 * The e-mail that carries the monthly report PDF. A copy of the eStore Factory reports e-mail SellerQI sends (server/Emails/EsfReportsEmailTemplate.html
 * there): tables and inline styles only, because Outlook ignores <style> blocks; the eStore Factory frame (white card, red accent rule, the eStore Factory
 * logo as an inline image, "© eStore Factory" footer: src/common/emailBrand.ts), one row per headline figure, a red button.
 * Every interpolated value is HTML-escaped.
 */
import { s as esc } from '../emailTemplates.generated.js';
import { ESF_COLORS as C, ESF_FOOTER, brandFrameHtml } from '../../common/emailBrand.js';
import { formatMoneyList, formatNumber } from './money.js';
import type { MonthlyReportData } from './types.js';

const FONT = 'Arial,Helvetica,sans-serif';
const TONE = { good: '#1E7E34', watch: C.red, plain: C.heading } as const;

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
                  <td style="padding:11px 14px;border-bottom:1px solid ${C.border};">
                    <div style="font:600 14px ${FONT};color:${C.heading};">${esc(r.name)}</div>
                    <div style="font:12px ${FONT};color:${C.muted};margin-top:2px;">${esc(r.detail)}</div>
                  </td>
                  <td align="right" style="padding:11px 14px;border-bottom:1px solid ${C.border};font:bold 13px ${FONT};color:${TONE[r.tone]};">${esc(r.value)}</td>
                </tr>`;
}

export function monthlyReportEmailHtml(d: MonthlyReportData, portalUrl: string): string {
  const content = `
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:0;">
          <tr>
            <td style="padding:22px 28px 0;">
              <div style="font:bold 12px ${FONT};color:${C.red};letter-spacing:.6px;text-transform:uppercase;">Your monthly recovery report · ${esc(d.period.label)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:14px 28px 8px;">
              <p style="margin:0 0 12px;font:15px ${FONT};color:${C.heading};">Hello ${esc(firstName(d.person.name))},</p>
              <p style="margin:0 0 18px;font:14px/1.6 ${FONT};color:${C.body};">
                Your eStore Factory recovery report for ${esc(d.period.label)} is attached to this email as a PDF. It covers what Amazon reimbursed, the cases our team
                worked for you, what is still in progress and the state of your Amazon data. Here are the headlines.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${C.border};border-left:3px solid ${C.redBright};border-radius:4px;">${rows(d).map(rowHtml).join('')}
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 28px 4px;">
              <a href="${esc(portalUrl)}" style="display:inline-block;background:${C.red};color:#FFFFFF;text-decoration:none;font:bold 14px ${FONT};padding:12px 22px;border-radius:6px;">Open your dashboard</a>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px 24px;">
              <p style="margin:0;font:12px/1.6 ${FONT};color:${C.muted};">
                Amounts are shown in each marketplace's own currency. Your dashboard has the live figures and every case in full.
                Questions about this report? Just reply to this email.
              </p>
            </td>
          </tr>
          </table>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(monthlyReportSubject(d))}</title>
</head>
<body style="margin:0;padding:0;background:${C.page};">
${brandFrameHtml(content, { padded: false, footerNote: 'Sent by eStore Factory because your account is managed by our team.' })}
</body>
</html>`;
}

/**
 * The plain-text part of the same e-mail. It does not print the dashboard URL: a plain-text URL is visible text and the portal's host names the
 * product; the HTML part links it behind "Open your dashboard".
 */
export function monthlyReportEmailText(d: MonthlyReportData, _portalUrl: string): string {
  return `Hello ${firstName(d.person.name)},\n\n`
    + `Your eStore Factory recovery report for ${d.period.label} is attached as a PDF.\n\n`
    + rows(d).map((r) => `- ${r.name}: ${r.value} (${r.detail})`).join('\n')
    + `\n\nYour dashboard, opened from your eStore Factory account, has the live figures and every case in full.\n\n${ESF_FOOTER}\n`;
}
