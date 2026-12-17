/**
 * The e-mail brand of Refunzo: every message is sent FROM "eStore Factory" and the Refunzo logo in the header carries the line "by eStore Factory"
 * directly under it. The one place for that wording and markup; the sender address and Reply-To are NOT decided here (EMAIL_FROM / EMAIL_REPLY_TO).
 */

/** Display name of every outgoing message (the address comes from EMAIL_FROM, or MONTHLY_REPORT_FROM for the monthly report). */
export const ESF_FROM_NAME = 'eStore Factory';
/** The line under the Refunzo logo. */
export const ESF_BYLINE = 'by eStore Factory';
/** "Refunzo by eStore Factory": the sign-off / footer wording. */
export const ESF_PRODUCT_LINE = `Refunzo ${ESF_BYLINE}`;
/** Sign-off of the mails that are written as the company ("The Refunzo team" before). */
export const ESF_TEAM = 'The eStore Factory team';

/** `Name <address>` or a bare address -> `eStore Factory <address>`. The address itself is untouched. */
export function withEsfFromName(source: string): string {
  const m = /<([^>]+)>\s*$/.exec(source);
  const address = (m ? m[1]! : source).trim();
  return `${ESF_FROM_NAME} <${address}>`;
}

const FONT = 'Arial,Helvetica,sans-serif';
const escAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Absolute URL of the Refunzo logo (the app icon the web app shows), from APP_PUBLIC_URL (https://host/app); mail clients need an absolute URL. */
export const logoUrl = (appPublicUrl: string): string => `${appPublicUrl.replace(/\/+$/, '')}/images/refunzo_icon.png`;

/**
 * The header block: the Refunzo logo (icon + wordmark) with "by eStore Factory" directly under the wordmark. Tables and inline styles only (Outlook).
 * `dark` (default) is a navy band with white text; `light` is for a white page.
 */
export function brandHeaderHtml(appPublicUrl: string, tone: 'dark' | 'light' = 'dark'): string {
  const dark = tone === 'dark';
  const band = dark ? 'background:#1F3864;' : 'background:#FFFFFF;border-bottom:1px solid #E6E9EE;';
  const word = dark ? '#FFFFFF' : '#1F3864';
  const by = dark ? '#D9E2F3' : '#6B7280';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${band}"><tr><td style="padding:16px 24px;">`
    + `<table role="presentation" cellpadding="0" cellspacing="0"><tr>`
    + `<td valign="middle" style="padding-right:12px;"><img src="${escAttr(logoUrl(appPublicUrl))}" alt="Refunzo" width="40" height="40" style="display:block;border:0;width:40px;height:40px;"></td>`
    + `<td valign="middle"><div style="font:bold 22px ${FONT};color:${word};letter-spacing:.3px;line-height:1.1;">Refunzo</div>`
    + `<div style="font:12px ${FONT};color:${by};margin-top:3px;">${ESF_BYLINE}</div></td>`
    + `</tr></table></td></tr></table>`;
}

/** Puts the brand header at the top of an e-mail body: right after the <body> tag when there is one, else in front of the text. */
export function withBrandHeader(body: string, appPublicUrl: string): string {
  const header = brandHeaderHtml(appPublicUrl);
  const m = /<body\b[^>]*>/i.exec(body);
  if (!m) return `${header}\n${body}`;
  const at = m.index + m[0].length;
  return `${body.slice(0, at)}\n${header}${body.slice(at)}`;
}
