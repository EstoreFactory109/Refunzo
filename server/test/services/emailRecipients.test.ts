import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { EmailService, parseRecipients } from '../../src/services/emailService.js';
import { EmailCommon, type OutgoingEmail } from '../../src/integrations/ses.js';

const base = { DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: '', DB_NAME: 'n', REDIS_URL: 'r', SESSION_SECRET: 's', IS_EMAIL_SEND: 'true', EMAIL_TOGGLE_SendInternalAdminEmail: 'true', EMAIL_TOGGLE_SendInternalEmail: 'true' };

describe('configurable recipients (were hard-coded)', () => {
  it('parses "Name <address>" lists', () => {
    expect(parseRecipients('A B <a@x.com>, c@x.com ,')).toEqual({ names: ['A B', ''], emails: ['a@x.com', 'c@x.com'] });
  });

  it('empty settings fall back to the original addresses; set values replace them', async () => {
    const sent: OutgoingEmail[] = [];
    const mk = (env: Record<string, string>) => {
      const e = loadEnv({ ...base, ...env });
      return new EmailService({ repos: {} as never, env: e, common: new EmailCommon({ send: async (m) => { sent.push(m); } }, e) });
    };
    await mk({ EMAIL_ADMIN_RECIPIENTS: '' }).sendInternalAdminEmail('C', 'c@c.com', 'SP');
    expect(sent[0]!.toAddresses).toEqual(['Brijesh Singha <brijesh@estorefactory.com>', 'Jimi Patel <jimi@estorefactory.com>', 'Umang Patel <umang@estorefactory.com>', 'Hello eStore <hello@estorefactory.com>']);
    await mk({ EMAIL_SUPPORT_RECIPIENTS: 'Desk <desk@example.com>' }).sendInternalEmail('C', 'c@c.com', 'SP');
    expect(sent[1]!.toAddresses).toEqual(['Desk <desk@example.com>']);
  });
});

describe('EmailCommon (fix #51)', () => {
  it('pairs names and addresses up to the shorter list, and logs a failed send instead of throwing', async () => {
    const env = loadEnv(base);
    const logs: string[] = [];
    const sent: OutgoingEmail[] = [];
    const ok = new EmailCommon({ send: async (m) => { sent.push(m); } }, env, (m) => logs.push(m));
    expect(await ok.trySendingEmail(['A', 'B', 'C'], ['a@x.com', 'b@x.com'], 'S', 'body')).toBe('');
    expect(sent[0]!.toAddresses).toEqual(['A <a@x.com>', 'B <b@x.com>']);
    const failing = new EmailCommon({ send: async () => { throw new Error('throttled'); } }, env, (m) => logs.push(m));
    expect(await failing.trySendingEmail(['A'], ['a@x.com'], 'Subj', 'body')).toBe('throttled');
    expect(logs[0]).toContain('Subj');
  });
});
