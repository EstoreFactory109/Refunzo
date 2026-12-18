/**
 * The e-mail brand: every message Refunzo sends reads as eStore Factory's. It is sent FROM "eStore Factory" <support@estorefactory.com> (Reply-To the
 * same address), carries ONLY the eStore Factory logo, uses the eStore Factory red-and-white look (the colours of the eStore Factory site) and never names
 * the product. The one place for that sender, wording, palette and markup (EMAIL_FROM / EMAIL_REPLY_TO / MONTHLY_REPORT_FROM are no longer used for mail).
 *
 * The logo travels inside the message as an inline image (Content-ID `esf-logo@estorefactory`, referenced as `cid:esf-logo@estorefactory`), so it shows
 * in Gmail/Outlook without hosting it anywhere: EmailCommon.trySendingEmail attaches it to every HTML body that references it (SES SendRawEmail).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Display name of every outgoing message. */
export const ESF_FROM_NAME = 'eStore Factory';
/** Sender address AND Reply-To of every message, and the contact address shown in mail text. The domain must be verified in SES. */
export const ESF_FROM_EMAIL = process.env.ESF_FROM_EMAIL || 'support@estorefactory.com';
/** The From header of every message. */
export const ESF_SENDER = `${ESF_FROM_NAME} <${ESF_FROM_EMAIL}>`;
/** Sign-off of the mails that are written as the company ("The Refunzo team" before). */
export const ESF_TEAM = 'The eStore Factory team';
/** Footer line of every mail. */
export const ESF_FOOTER = '© eStore Factory';

/** The eStore Factory site palette: red and white, grey text. */
export const ESF_COLORS = Object.freeze({
  red: '#B3261E', // primary: buttons, links, accent border, highlights
  redBright: '#CF2A21', // secondary accent
  heading: '#1F2937',
  body: '#4B5563',
  muted: '#6B7280',
  border: '#E5E7EB',
  page: '#F5F5F5',
  white: '#FFFFFF',
});

/**
 * Old colours of the mail templates -> the eStore Factory palette. Applied by scripts/gen-email-templates.ts to the text of the C# templates (and by
 * hand to the admin ticket mail); kept here so both stay in step. Case-insensitive, whole colour tokens only.
 */
export const ESF_RECOLOR: readonly (readonly [RegExp, string])[] = Object.freeze([
  [/#0056b3\b/gi, ESF_COLORS.red], // the OTP / PIN figure
  [/#dc3545\b/gi, ESF_COLORS.red], // the admin ticket button
  [/#333333\b/gi, ESF_COLORS.body],
  [/#888888\b/gi, ESF_COLORS.muted],
  [/#dddddd\b/gi, ESF_COLORS.border],
  [/#ddd\b/gi, ESF_COLORS.border],
  [/#f9f9f9\b/gi, ESF_COLORS.white],
  [/#f2f2f2\b/gi, ESF_COLORS.page],
  [/1px solid black/gi, `1px solid ${ESF_COLORS.border}`],
] as const);
export const esfRecolor = (html: string): string => ESF_RECOLOR.reduce((s, [re, to]) => s.replace(re, to), html);

/**
 * The product name appears nowhere in a mail: every mail reads as eStore Factory's. Product addresses shown as text become the eStore Factory support
 * address, then any remaining product name becomes the company name. Applied by scripts/gen-email-templates.ts.
 */
export const ESF_REWORD: readonly (readonly [RegExp, string])[] = Object.freeze([
  [/Team Refunzo|Refunzo Team/g, ESF_TEAM],
  [/\b(?:info|support)@refunzo\.com\b/gi, ESF_FROM_EMAIL],
  [/\bRefunzo\b/g, ESF_FROM_NAME],
] as const);

/** Every rule a mail template's text goes through: wording, the inner grey box dropped (the frame is the card), colours. */
export function esfTemplateText(text: string): string {
  const container = `.container { margin: 0; padding: 0; }\n                            h2 { margin: 0 0 12px; color: ${ESF_COLORS.heading}; }`;
  const worded = ESF_REWORD.reduce((s, [re, to]) => s.replace(re, to), text);
  return esfRecolor(worded.replace(/\.container \{ width: 80%;[^}]*\}/g, container));
}

// ---------------------------------------------------------------- the logo (inline CID image)

export const ESF_LOGO_CID = 'esf-logo@estorefactory';
export const ESF_LOGO_SRC = `cid:${ESF_LOGO_CID}`;
/** server/assets/brand/esf-logo-email.png (1200 x 175, transparent): from src/common (tsx, tests) and dist/common (production) alike. */
export const ESF_LOGO_FILE = fileURLToPath(new URL('../../assets/brand/esf-logo-email.png', import.meta.url));

export interface InlineImage {
  contentId: string;
  filename: string;
  contentType: string;
  content: Buffer;
}

let logoBytes: Buffer | undefined;
/** The logo as an inline MIME part (read once). */
export function esfLogoInlineImage(): InlineImage {
  logoBytes ??= readFileSync(ESF_LOGO_FILE);
  return { contentId: ESF_LOGO_CID, filename: 'esf-logo.png', contentType: 'image/png', content: logoBytes };
}

// ---------------------------------------------------------------- markup

const FONT = 'Arial,Helvetica,sans-serif';
const C = ESF_COLORS;
/**
 * Every layout cell states its border, padding and alignment inline: some templates carry a <style> with `table, th, td { border: ... }` and
 * `th, td { padding: 10px; text-align: left; }` meant for their own data table, and an inline style is what keeps those rules off the frame.
 */
const CELL = 'border:0;text-align:left;';
const TABLE = `border:0;border-collapse:separate;border-spacing:0;`;

/** The header block: the eStore Factory logo (and nothing else) on white. Tables and inline styles only (Outlook). */
export function brandHeaderHtml(): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${TABLE}width:100%;background:${C.white};">`
    + `<tr><td style="${CELL}padding:22px 28px 18px;border-bottom:1px solid ${C.border};">`
    + `<img src="${ESF_LOGO_SRC}" width="200" alt="eStore Factory" style="display:block;border:0;outline:none;text-decoration:none;width:200px;max-width:200px;height:auto;">`
    + `</td></tr></table>`;
}

/** The footer block: "© eStore Factory". */
export function brandFooterHtml(note?: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${TABLE}width:100%;background:#FAFAFA;">`
    + `<tr><td style="${CELL}padding:16px 28px;border-top:1px solid ${C.border};font:11px/1.6 ${FONT};color:${C.muted};">`
    + (note ? `${note}<br>` : '')
    + `&copy; eStore Factory</td></tr></table>`;
}

/**
 * The whole page: grey background, a 600px white card with a red accent rule on top, the logo header, the content, the footer.
 * `content` is HTML that goes into the card as it is (the caller decides its own padding when `padded` is false).
 */
export function brandFrameHtml(content: string, o: { padded?: boolean; footerNote?: string } = {}): string {
  const padded = o.padded ?? true;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${TABLE}width:100%;background:${C.page};">`
    + `<tr><td align="center" style="border:0;text-align:center;padding:24px 12px;">`
    + `<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="${TABLE}width:100%;max-width:600px;margin:0 auto;background:${C.white};border:1px solid ${C.border};border-top:4px solid ${C.red};border-radius:6px;">`
    + `<tr><td style="${CELL}padding:0;">${brandHeaderHtml()}</td></tr>`
    + `<tr><td style="${CELL}${padded ? 'padding:24px 28px;' : 'padding:0;'}font:14px/1.6 ${FONT};color:${C.body};">${content}</td></tr>`
    + `<tr><td style="${CELL}padding:0;">${brandFooterHtml(o.footerNote)}</td></tr>`
    + `</table></td></tr></table>`;
}

/**
 * Puts a mail body into the eStore Factory frame. A full HTML document keeps its <head> (title, <style>) and gives the inside of its <body>; anything
 * else (a fragment, plain text) is the content as it is. The result is one complete HTML document.
 */
export function withBrandHeader(body: string): string {
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(body)?.[1] ?? '';
  const b = /<body\b[^>]*>([\s\S]*?)(?:<\/body>|$)/i.exec(body);
  const inner = b ? b[1]! : body.replace(/<!DOCTYPE[^>]*>|<\/?html\b[^>]*>/gi, '');
  const meta = /<meta\b[^>]*charset/i.test(head) ? '' : '<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">';
  return `<!DOCTYPE html>\n<html lang="en">\n<head>${meta}${head}<style>a{color:${C.red};}</style></head>\n`
    + `<body style="margin:0;padding:0;background:${C.page};">${brandFrameHtml(inner)}</body>\n</html>`;
}
