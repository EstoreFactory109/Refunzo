import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
import type { Env } from '../config/env.js';

export interface OutgoingEmail {
  source: string;
  toAddresses: string[];
  replyToAddresses: string[];
  subject: string;
  html: string;
}

/** The one call EmailCommon makes: AmazonSimpleEmailServiceClient.SendEmailAsync. */
export interface EmailTransport {
  send(message: OutgoingEmail): Promise<void>;
}

/** SES v1 (SendEmail) in the configured region (us-west-2 in production). */
export function createSesTransport(env: Pick<Env, 'SES_REGION' | 'SES_ACCESS_KEY_ID' | 'SES_SECRET_ACCESS_KEY'>): EmailTransport {
  const client = new SESClient({
    region: env.SES_REGION,
    ...(env.SES_ACCESS_KEY_ID ? { credentials: { accessKeyId: env.SES_ACCESS_KEY_ID, secretAccessKey: env.SES_SECRET_ACCESS_KEY } } : {}),
  });
  return {
    async send(m) {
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

  async trySendingEmail(emailNames: string[], emailTo: string[], emailSubject: string, emailBody: string): Promise<string> {
    const toAddresses: string[] = [];
    const n = Math.min(emailNames.length, emailTo.length);
    for (let count = 0; count < n; count++) toAddresses.push(emailNames[count] ? `${emailNames[count]} <${emailTo[count]}>` : emailTo[count]!);
    if (toAddresses.length === 0) return 'no recipients';
    try {
      await this.transport.send({
        source: this.env.EMAIL_FROM,
        toAddresses,
        replyToAddresses: [this.env.EMAIL_REPLY_TO],
        subject: emailSubject,
        html: emailBody,
      });
      return '';
    } catch (exc) {
      const message = exc instanceof Error ? exc.message : String(exc);
      this.log(`E-mail "${emailSubject}" to ${toAddresses.join(', ')} failed: ${message}`);
      return message;
    }
  }
}
