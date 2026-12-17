import { randomBytes } from 'node:crypto';
import { SESClient, SendEmailCommand, SendRawEmailCommand } from '@aws-sdk/client-ses';
import type { Env } from '../config/env.js';
import { withEsfFromName } from '../common/emailBrand.js';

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
}

/** Extras of one message: a plain-text part, attachments, a sender other than EMAIL_FROM. */
export interface EmailExtras {
  text?: string;
  attachments?: EmailAttachment[];
  from?: string;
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
 * The whole message as MIME (for SES SendRawEmail): multipart/mixed holding a multipart/alternative (text + HTML) and one base64 part
 * per attachment. Every body part is base64, so no line-length or 8-bit rules can bite.
 */
export function buildRawMime(m: OutgoingEmail, boundarySeed = randomBytes(12).toString('hex')): string {
  const mixed = `mixed_${boundarySeed}`, alt = `alt_${boundarySeed}`;
  const text = m.text ?? m.html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim();
  const lines = [
    `From: ${encodeAddress(m.source)}`,
    `To: ${m.toAddresses.map(encodeAddress).join(', ')}`,
    ...(m.replyToAddresses.length ? [`Reply-To: ${m.replyToAddresses.map(encodeAddress).join(', ')}`] : []),
    `Subject: ${encodeWord(m.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    '',
    `--${mixed}`,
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
  for (const a of m.attachments ?? []) {
    const name = safeFilename(a.filename);
    lines.push(
      `--${mixed}`,
      `Content-Type: ${a.contentType}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(a.content),
    );
  }
  lines.push(`--${mixed}--`, '');
  return lines.join(CRLF);
}

/** The one call EmailCommon makes: AmazonSimpleEmailServiceClient.SendEmailAsync. */
export interface EmailTransport {
  send(message: OutgoingEmail): Promise<void>;
}

/** SES v1 in the configured region (us-west-2 in production): SendEmail, or SendRawEmail when the message carries attachments. */
export function createSesTransport(env: Pick<Env, 'SES_REGION' | 'SES_ACCESS_KEY_ID' | 'SES_SECRET_ACCESS_KEY'>): EmailTransport {
  const client = new SESClient({
    region: env.SES_REGION,
    ...(env.SES_ACCESS_KEY_ID ? { credentials: { accessKeyId: env.SES_ACCESS_KEY_ID, secretAccessKey: env.SES_SECRET_ACCESS_KEY } } : {}),
  });
  return {
    async send(m) {
      if (m.attachments?.length) {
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
    private readonly env: Pick<Env, 'EMAIL_FROM' | 'EMAIL_REPLY_TO'>,
    private readonly log: (message: string) => void = (m) => console.error(m),
  ) {}

  async trySendingEmail(emailNames: string[], emailTo: string[], emailSubject: string, emailBody: string, extras: EmailExtras = {}): Promise<string> {
    const toAddresses: string[] = [];
    const n = Math.min(emailNames.length, emailTo.length);
    for (let count = 0; count < n; count++) toAddresses.push(emailNames[count] ? `${emailNames[count]} <${emailTo[count]}>` : emailTo[count]!);
    if (toAddresses.length === 0) return 'no recipients';
    try {
      await this.transport.send({
        // every message is sent FROM "eStore Factory": only the display name is forced, the address stays as configured
        source: withEsfFromName(extras.from || this.env.EMAIL_FROM),
        toAddresses,
        replyToAddresses: [this.env.EMAIL_REPLY_TO],
        subject: emailSubject,
        html: emailBody,
        ...(extras.text !== undefined ? { text: extras.text } : {}),
        ...(extras.attachments?.length ? { attachments: extras.attachments } : {}),
      });
      return '';
    } catch (exc) {
      const message = exc instanceof Error ? exc.message : String(exc);
      this.log(`E-mail "${emailSubject}" to ${toAddresses.join(', ')} failed: ${message}`);
      return message;
    }
  }
}
