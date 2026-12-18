import request from 'supertest';
import { createApp } from '../../src/http/app.js';
import { AdminRepositories } from '../../src/admin/repositories/index.js';
import type { AdminDeps } from '../../src/admin/deps.js';
import { EmailService } from '../../src/services/emailService.js';
import { MemoryOtpStore } from '../../src/services/otpStore.js';
import { MemoryRateLimiter } from '../../src/http/rateLimit.js';
import { EmailCommon, type EmailTransport, type OutgoingEmail } from '../../src/integrations/ses.js';
import type { LwaClient } from '../../src/integrations/lwa.js';
import type { StripeApi } from '../../src/integrations/stripeGateway.js';
import { argon2Hasher } from '../../src/common/passwordHash.js';
import { loadEnv } from '../../src/config/env.js';
import { newBackendPersons, newPersons } from '../../src/db/schema/entities.js';
import { crypto, uid, type Kit } from '../repositories/kit.js';
import type { GridCache } from '../../src/cache/gridCache.js';

export const ADMIN_BASE = '/admin/api';
export const APP_BASE = '/app/api';

export class FakeTransport implements EmailTransport {
  sent: OutgoingEmail[] = [];
  async send(m: OutgoingEmail) { this.sent.push(m); }
}

const env = loadEnv({
  DB_HOST: 'x', DB_USER: 'x', DB_PASSWORD: '', DB_NAME: 'x', REDIS_URL: 'redis://x', SESSION_SECRET: 's',
  IS_EMAIL_SEND: 'true', EMAIL_TOGGLE_SendPersonForgotPinEmail: 'true', EMAIL_TOGGLE_SendEmailForTicket: 'true', EMAIL_TOGGLE_SendVerifyEmail: 'true',
});

/**
 * One Express app with BOTH doors (/app customer, /admin back office) over the real MySQL test database and fake e-mail / OTP / rate limiter.
 * Use `adminAgent()` / `customerAgent()` (supertest agents keep their own cookies).
 */
export interface SeedInit { email?: string; password?: string; isAdmin?: boolean; isActive?: boolean; name?: string }
export function makeApps(k: Kit, opts: { cache?: GridCache } = {}) {
  const transport = new FakeTransport();
  const otp = new MemoryOtpStore();
  const limiter = new MemoryRateLimiter();
  const repoDeps = { db: k.t.db, crypto, now: () => k.clock.now, stripe: k.stripe, images: k.images };
  const admin = new AdminRepositories(repoDeps, k.repos);
  // the admin forgot-password test reads the PIN from the mail: the old sign-in mails are sent here (production default: skipped)
  const email = new EmailService({ repos: k.repos, env, common: new EmailCommon(transport, env), sendSignInMails: true });
  const adminDeps: AdminDeps = { env, repos: k.repos, admin, email, otp, limiter, now: () => k.clock.now, cache: opts.cache };
  const lwa: LwaClient = { getAccessToken: async () => ({ accessToken: 'AT', refreshToken: 'RT' }) };
  const stripe: StripeApi = {
    createCustomer: async () => ({ id: 'cus_1' }), getPaymentIntent: async () => ({ paymentMethodId: null }), getPaymentMethod: async () => null,
    attachPaymentMethod: async () => undefined, createPaymentIntent: async () => ({ clientSecret: 'secret_1' }),
  };
  const app = createApp(
    { env, repos: k.repos, otp, lwa, stripe, limiter, now: () => k.clock.now, lwaCredentials: { clientId: 'c', clientSecret: 's' }, email, cache: opts.cache },
    { sessionSecret: 's', admin: { deps: adminDeps } },
  );
  return {
    app, admin, adminDeps, transport, otp, limiter,
    adminAgent: () => request.agent(app),
    customerAgent: () => request.agent(app),
    /** Inserts an admin-tool account with an argon2id hash; returns its id. */
    async seedAdmin(init: SeedInit = {}) {
      const id = uid();
      const p = newBackendPersons({
        id, name: init.name ?? 'Ada Admin', email: init.email ?? `${id}@admin.test`, password: Buffer.alloc(0),
        passwordHash: await argon2Hasher.hash(init.password ?? 'Adm1n!pass'), isAdmin: init.isAdmin ?? true,
      });
      await admin.backendPersons.insert(p, id);
      if (init.isActive === false) { p.isActive = false; await admin.backendPersons.update(p, id); }
      return { id, email: p.email, password: init.password ?? 'Adm1n!pass' };
    },
    /** Signs an admin in and returns the agent. */
    async loginAdmin(init: SeedInit = {}): Promise<{ agent: ReturnType<typeof request.agent>; id: string; email: string; password: string }> {
      const a = request.agent(app);
      const acc = await this.seedAdmin(init);
      await a.post(`${ADMIN_BASE}/Authentication/perform/login`).send({ email: acc.email, password: acc.password, rememberMe: false }).expect(200);
      return { agent: a, ...acc };
    },
    /** Inserts a customer (Persons row) and signs it in through the customer door. */
    async loginCustomer() {
      const id = uid();
      const email = `${id}@customer.test`;
      await k.repos.persons.insert(newPersons({ id, name: 'Cust', email, password: Buffer.alloc(0), passwordHash: await argon2Hasher.hash('Cust0mer!pw') }), id);
      const a = request.agent(app);
      await a.post(`${APP_BASE}/Authentication/perform/login`).send({ email, password: 'Cust0mer!pw', rememberMe: false }).expect(200);
      return { agent: a, id, email };
    },
  };
}
export type Apps = ReturnType<typeof makeApps>;
