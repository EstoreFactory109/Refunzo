import { randomBytes } from 'node:crypto';
import { SESClient, SendEmailCommand, SendRawEmailCommand } from '@aws-sdk/client-ses';
import type { Env } from '../config/env.js';
import { ESF_FROM_EMAIL, ESF_LOGO_SRC, ESF_SENDER, esfLogoInlineImage, type InlineImage } from '../common/emailBrand.js';

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface OutgoingEmail {
  source: string;
  toAddresses: string[];
  replyToAddresses: string[];
  subject: string;
  html: string;
  /** plain-text alternative; only sent with a raw (attachment-carrying) message */
  text?: string;
  attachments?: EmailAttachment[];
  /** images the HTML shows by `cid:` (the eStore Factory logo); they go out in a multipart/related part next to the HTML */
  inlineImages?: InlineImage[];
}

/** Extras of one message: a plain-text part, attachments, a Reply-To other than the eStore Factory support address (e.g. a staff mail answered to the customer). */
export interface EmailExtras {
  text?: string;
  attachments?: EmailAttachment[];
  replyTo?: string[];
}

const CRLF = '\r\n';
/** RFC 2047 encoded-word for a header value that is not plain ASCII. */
const encodeWord = (v: string): string => (/^[\x20-\x7E]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`);
/** `Name <address>` with the name encoded when needed (the address itself must be ASCII). */
function encodeAddress(a: string): string {
  const m = /^(.*)<([^>]+)>\s*$/.exec(a);
  if (!m) return a.trim();
  const name = m[1]!.trim().replace(/^"|"$/g, '');
  if (!name) return `<${m[2]!.trim()}>`;
  return /^[\x20-\x7E]*$/.test(name) ? `"${name.replace(/["\\]/g, '')}" <${m[2]!.trim()}>` : `${encodeWord(name)} <${m[2]!.trim()}>`;
}
/** base64 in lines of 76 characters (RFC 2045). */
const base64Lines = (b: Buffer): string => (b.toString('base64').match(/.{1,76}/g) ?? []).join(CRLF);
/** A filename safe inside a quoted MIME parameter. */
const safeFilename = (f: string): string => f.replace(/[^\w.\- ]/g, '_');

/**
 * The whole message as MIME (for SES SendRawEmail). Every body part is base64, so no line-length or 8-bit rules can bite:
 *
 *   multipart/mixed                      (only when there are attachments)
 *     multipart/related                  (only when there are inline images)
 *       multipart/alternative            text/plain + text/html
 *       image/png  Content-ID: <...>     one per inline image, Content-Disposition: inline
 *     application/pdf ...                one per attachment
 */
export function buildRawMime(m: OutgoingEmail, boundarySeed = randomBytes(12).toString('hex')): string {
  const mixed = `mixed_${boundarySeed}`, related = `related_${boundarySeed}`, alt = `alt_${boundarySeed}`;
  const text = m.text ?? m.html.replace(/<(style|title)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&copy;/g, '\u00A9').replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const images = m.inlineImages ?? [];
  const attachments = m.attachments ?? [];

  const alternative = [
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    `--${alt}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(text, 'utf8')),
    `--${alt}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(m.html, 'utf8')),
    `--${alt}--`,
  ];
  let body = alternative;
  if (images.length) {
    body = [`Content-Type: multipart/related; type="multipart/alternative"; boundary="${related}"`, '', `--${related}`, ...alternative];
    for (const img of images) {
      const name = safeFilename(img.filename);
      body.push(
        `--${related}`,
        `Content-Type: ${img.contentType}; name="${name}"`,
        `Content-ID: <${img.contentId}>`,
        `Content-Disposition: inline; filename="${name}"`,
        'Content-Transfer-Encoding: base64',
        '',
        base64Lines(img.content),
      );
    }
    body.push(`--${related}--`);
  }
  if (attachments.length) {
    const outer = [`Content-Type: multipart/mixed; boundary="${mixed}"`, '', `--${mixed}`, ...body];
    for (const a of attachments) {
      const name = safeFilename(a.filename);
      outer.push(
        `--${mixed}`,
        `Content-Type: ${a.contentType}; name="${name}"`,
        `Content-Disposition: attachment; filename="${name}"`,
        'Content-Transfer-Encoding: base64',
        '',
        base64Lines(a.content),
      );
    }
    outer.push(`--${mixed}--`);
    body = outer;
  }
  const lines = [
    `From: ${encodeAddress(m.source)}`,
    `To: ${m.toAddresses.map(encodeAddress).join(', ')}`,
    ...(m.replyToAddresses.length ? [`Reply-To: ${m.replyToAddresses.map(encodeAddress).join(', ')}`] : []),
    `Subject: ${encodeWord(m.subject)}`,
    'MIME-Version: 1.0',
    ...body,
    '',
  ];
  return lines.join(CRLF);
}

/** True when the message needs SendRawEmail (anything beyond one HTML body). */
export const needsRawMime = (m: OutgoingEmail): boolean => !!(m.attachments?.length || m.inlineImages?.length);

/** The one call EmailCommon makes: AmazonSimpleEmailServiceClient.SendEmailAsync. */
export interface EmailTransport {
  send(message: OutgoingEmail): Promise<void>;
}

/** SES v1 in the configured region (us-west-2 in production): SendRawEmail when the message carries attachments or inline images (every branded mail), else SendEmail. */
export function createSesTransport(env: Pick<Env, 'SES_REGION' | 'SES_ACCESS_KEY_ID' | 'SES_SECRET_ACCESS_KEY'>): EmailTransport {
  const client = new SESClient({
    region: env.SES_REGION,
    ...(env.SES_ACCESS_KEY_ID ? { credentials: { accessKeyId: env.SES_ACCESS_KEY_ID, secretAccessKey: env.SES_SECRET_ACCESS_KEY } } : {}),
  });
  return {
    async send(m) {
      if (needsRawMime(m)) {
        await client.send(new SendRawEmailCommand({
          Source: m.source,
          Destinations: m.toAddresses,
          RawMessage: { Data: Buffer.from(buildRawMime(m), 'utf8') },
        }));
        return;
      }
      await client.send(new SendEmailCommand({
        Source: m.source,
        Destination: { ToAddresses: m.toAddresses },
        ReplyToAddresses: m.replyToAddresses,
        Message: { Subject: { Data: m.subject }, Body: { Html: { Charset: 'UTF-8', Data: m.html } } },
      }));
    },
  };
}

/**
 * EmailCommon.TrySendingEmail: one message to every (name, address) pair as `Name <address>`. A send error never breaks the caller: its message is
 * returned (empty string on success) and logged (fix #51: the original swallowed it silently). Names and addresses are paired up to the shorter
 * list (fix #51: a longer name list threw).
 */
export class EmailCommon {
  constructor(
    private readonly transport: EmailTransport,
    /** kept for the callers' sake: From and Reply-To no longer come from EMAIL_FROM / EMAIL_REPLY_TO / MONTHLY_REPORT_FROM, they are ESF_SENDER */
    _env: unknown,
    private readonly log: (message: string) => void = (m) => console.error(m),
  ) {}

  async trySendingEmail(emailNames: string[], emailTo: string[], emailSubject: string, emailBody: string, extras: EmailExtras = {}): Promise<string> {
    const toAddresses: string[] = [];
    const n = Math.min(emailNames.length, emailTo.length);
    for (let count = 0; count < n; count++) toAddresses.push(emailNames[count] ? `${emailNames[count]} <${emailTo[count]}>` : emailTo[count]!);
    if (toAddresses.length === 0) return 'no recipients';
    try {
      await this.transport.send({
        // every message is sent FROM "eStore Factory" <support@estorefactory.com> (ESF_FROM_EMAIL) and answered to the same address
        source: ESF_SENDER,
        toAddresses,
        replyToAddresses: extras.replyTo?.length ? extras.replyTo : [ESF_FROM_EMAIL],
        subject: emailSubject,
        html: emailBody,
        ...(extras.text !== undefined ? { text: extras.text } : {}),
        ...(extras.attachments?.length ? { attachments: extras.attachments } : {}),
        // the eStore Factory logo rides along inside the message wherever the HTML shows it
        ...(emailBody.includes(ESF_LOGO_SRC) ? { inlineImages: [esfLogoInlineImage()] } : {}),
      });
      return '';
    } catch (exc) {
      const message = exc instanceof Error ? exc.message : String(exc);
      this.log(`E-mail "${emailSubject}" to ${toAddresses.join(', ')} failed: ${message}`);
      return message;
    }
  }
}
