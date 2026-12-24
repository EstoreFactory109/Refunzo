import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/http/app.js';
import { EmailService } from '../../src/services/emailService.js';
import { MemoryOtpStore } from '../../src/services/otpStore.js';
import { MemoryRateLimiter } from '../../src/http/rateLimit.js';
import { EmailCommon, type EmailTransport, type OutgoingEmail } from '../../src/integrations/ses.js';
import type { LwaClient } from '../../src/integrations/lwa.js';
import type { StripeApi } from '../../src/integrations/stripeGateway.js';
import { loadEnv } from '../../src/config/env.js';
import { newAmazonRegions, newPersons, newReports, type Persons } from '../../src/db/schema/entities.js';
import { createEsfPlatform, ESF_SYSTEM_ID, EsfCallError } from '../../src/esf/platform.js';
import { MemoryEsfStore } from '../../src/esf/store.js';
import { pushUsage } from '../../src/esf/usage.js';
import type { JobState } from '../../src/workers/jobs.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { fakeEsf } from './fakeEsf.js';

const env = loadEnv({
  DB_HOST: 'x', DB_USER: 'x', DB_PASSWORD: '', DB_NAME: 'x', REDIS_URL: 'redis://x', SESSION_SECRET: 's', IS_EMAIL_SEND: 'true',
  APP_PUBLIC_URL: 'https://refunzo.example.com/app', ESF_BASE_URL: 'https://app.example.com', ESF_SHARED_LOGIN: 'true',
  EMAIL_TOGGLE_SendAccountConfirmationEmailToClient: 'true',
});

class FakeTransport implements EmailTransport {
  sent: OutgoingEmail[] = [];
  async send(m: OutgoingEmail) { this.sent.push(m); }
}
const lwa: LwaClient = { getAccessToken: async () => ({ accessToken: 'AT', refreshToken: 'RT' }) };
const stripe: StripeApi = {
  createCustomer: async () => ({ id: 'cus_1' }), getPaymentIntent: async () => ({ paymentMethodId: null }), getPaymentMethod: async () => null,
  attachPaymentMethod: async () => undefined, createPaymentIntent: async () => ({ clientSecret: 'secret_1' }),
};

class MemoryJobState implements JobState {
  sets = new Map<string, Set<string>>();
  async has(k: string, m: string) { return this.sets.get(k)?.has(m) ?? false; }
  async add(k: string, m: string) { (this.sets.get(k) ?? this.sets.set(k, new Set()).get(k)!).add(m); }
  async members(k: string) { return [...(this.sets.get(k) ?? [])]; }
  async remove(k: string, m: string) { this.sets.get(k)?.delete(m); }
}

const SF = '11111111-1111-4111-8111-111111111111';
const SF2 = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://refunzo.example.com';

describe.skipIf(!TEST_MYSQL_URL)('eStore Factory integration (real MySQL)', () => {
  let k: Kit;
  let app: ReturnType<typeof createApp>;
  let store: MemoryEsfStore;
  let kicks: number;
  let transport: FakeTransport;
  const esf = fakeEsf();
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => {
    await k.reset();
    store = new MemoryEsfStore();
    kicks = 0;
    transport = new FakeTransport();
    const platform = createEsfPlatform(env, esf.fetchImpl)!;
    app = createApp({
      env, repos: k.repos, otp: new MemoryOtpStore(), lwa, stripe, limiter: new MemoryRateLimiter(), now: () => k.clock.now, lwaCredentials: { clientId: 'c', clientSecret: 's', sellerQiOld: { clientId: 'sqi', clientSecret: 'sqi-s' } },
      email: new EmailService({ repos: k.repos, env, common: new EmailCommon(transport, env) }),
      esf: { platform, store, kickNewClients: async () => { kicks++; } },
    }, { sessionSecret: 's' });
    for (const [region, mp] of [['USA', 'ATVPDKIKX0DER'], ['GBR', 'A1F83G8C2ARO7P']] as const) {
      await k.generic('amazonRegions').insert(newAmazonRegions({ id: uid(), region, visibleName: region, sellerCentralUrl: 'https://sc', apiEndpoint: 'x', marketPlaceId: mp, requestSignedBy: 'NA' }), uid());
    }
  });

  const body = (overrides: Record<string, unknown> = {}) => ({
    user: { sfUserId: SF, email: 'jane@example.com', firstName: 'jane', lastName: 'DOE', phone: '+15551234567' },
    amazon: {
      spApi: [
        { marketplaceId: 'ATVPDKIKX0DER', country: 'US', region: 'NA', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|na', sellerName: 'Shop' },
        { marketplaceId: 'A1F83G8C2ARO7P', country: 'GB', region: 'EU', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|eu', sellerName: 'Shop' },
        { marketplaceId: 'A1VC38T7YXB528', country: 'JP', region: 'FE', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|fe', sellerName: 'Shop' },
      ],
      ads: [{ profileId: '1' }],
    },
    ...overrides,
  });
  const provision = (payload: unknown = body(), token = esf.service('accounts:write')) =>
    request(app).post('/internal/v1/accounts').set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/json').send(JSON.stringify(payload));
  const billing = (payload: Record<string, unknown>) =>
    request(app).post('/internal/v1/billing-state').set('Authorization', `Bearer ${esf.service('billing:write')}`).set('Content-Type', 'application/json').send(JSON.stringify(payload));
  const person = async () => (await k.repos.persons.getBySfUserId(SF))!;

  it('refuses calls without eStore Factory\'s token or with the wrong scope', async () => {
    await request(app).post('/internal/v1/accounts').send('{}').expect(401);
    await provision(body(), esf.service('billing:write')).expect(403);
    await provision(body(), esf.user(SF)).expect(401);
    await request(app).get('/internal/v1/ping').set('Authorization', `Bearer ${esf.service('system:ping')}`).expect(200, { data: { app: 'refunzo', received: null } });
    await request(app).post('/internal/v1/nope').set('Authorization', `Bearer ${esf.service('system:ping')}`).expect(404);
  });

  it('creates the person with a token per known marketplace and starts the first fetch, once', async () => {
    const res = await provision().expect(200);
    const p = await person();
    expect(res.body.data).toEqual({ appUserRef: p.id, created: true, linked: false, regions: ['USA', 'GBR'], skipped: ['A1VC38T7YXB528'] });
    expect(p).toMatchObject({ name: 'Jane Doe', email: 'jane@example.com', isActive: true, isClient: 1, passwordHash: null, mobileNumber: '+15551234567' });
    const tokens = await k.repos.personTokens.getTokensForPerson(p.id);
    expect(tokens.map((t) => [t.region, t.sellerPartnerId, t.refreshToken]).sort()).toEqual([['GBR', 'A1SELLER', 'Atzr|eu'], ['USA', 'A1SELLER', 'Atzr|na']]);
    expect(kicks).toBe(1);
    expect(transport.sent.length).toBeGreaterThan(0);

    // eStore Factory sends it again (a retry, or the person reconnected Amazon): same person, tokens updated, no new fetch
    const again = await provision(body({ amazon: { spApi: [{ marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|new' }] } })).expect(200);
    expect(again.body.data).toMatchObject({ appUserRef: p.id, created: false, regions: ['USA'] });
    expect((await k.repos.personTokens.getTokensForPerson(p.id)).find((t) => t.region === 'USA')!.refreshToken).toBe('Atzr|new');
    expect(kicks).toBe(1);
  });

  it('data-only (central fetch): fetched but not a client, until eStore Factory says they started Refunzo', async () => {
    await provision({ ...body(), dataOnly: true }).expect(200);
    const p = await person();
    expect(p.dataOnly).toBe(true);
    expect(kicks).toBe(1); // their data is fetched
    expect(transport.sent).toEqual([]); // but nobody is told
    const linkedAt = p.sfLinkedAt;
    // a commission state for them changes nothing (it could pause their fetch)
    const st = await billing({ sfUserId: SF, seq: 1, status: 'payment_failed', unpaid: [] }).expect(200);
    expect(st.body.data.applied).toBe(false);
    expect((await person()).isClient).toBe(1);
    expect((await k.repos.persons.dataOnlyIds()).has(p.id.toLowerCase())).toBe(true);

    k.clock.now = new Date(k.clock.now.getTime() + 86_400_000);
    const res = await provision().expect(200); // no dataOnly: they started Refunzo
    expect(res.body.data.activated).toBe(true);
    const after = await person();
    expect(after.dataOnly).toBe(false);
    expect(after.sfLinkedAt!.getTime()).toBeGreaterThan(linkedAt!.getTime()); // commission only from now
    expect(transport.sent.length).toBeGreaterThan(0); // the welcome notices, once
    const mailed = transport.sent.length;
    await provision().expect(200);
    expect(transport.sent.length).toBe(mailed);
    // a client is never turned back into a data-only person
    await provision({ ...body(), dataOnly: true }).expect(200);
    expect((await person()).dataOnly).toBe(false);
  });

  it('closes a data-only person eStore Factory deleted (tokens and person switched off, nothing deleted), never a client', async () => {
    const close = (sfUserId: string) => request(app).post('/internal/v1/accounts/close').set('Authorization', `Bearer ${esf.service('accounts:write')}`)
      .send({ sfUserId });
    expect((await close(SF).expect(200)).body.data).toEqual({ closed: false, reason: 'unknown' });
    await provision({ ...body(), dataOnly: true }).expect(200);
    const p = await person();
    expect((await k.repos.personTokens.getTokensForPerson(p.id)).length).toBeGreaterThan(0);
    const res = await close(SF).expect(200);
    expect(res.body.data.closed).toBe(true);
    expect(await k.repos.personTokens.getTokensForPerson(p.id)).toEqual([]);
    expect((await k.repos.persons.getBySfUserId(SF))!.isActive).toBe(false);
    expect((await close(SF).expect(200)).body.data.closed).toBe(true); // twice is fine

    const client = body();
    await provision({ ...client, user: { ...client.user, sfUserId: SF2, email: 'joe@example.com' } }).expect(200); // a Refunzo client
    expect((await close(SF2).expect(200)).body.data).toEqual({ closed: false, reason: 'client' });
    expect((await k.repos.persons.getBySfUserId(SF2))!.isActive).toBe(true);
  });

  it('served marks: unknown person is no error, served lifts the one-time pause, a pushed connection lifts it too', async () => {
    const served = (payload: unknown) => request(app).post('/internal/v1/accounts/served').set('Authorization', `Bearer ${esf.service('accounts:write')}`)
      .set('Content-Type', 'application/json').send(JSON.stringify(payload));
    expect((await served({ sfUserId: SF, served: true }).expect(200)).body.data).toEqual({ applied: false, reason: 'unknown' });
    await served({ sfUserId: SF }).expect(400);
    await provision().expect(200);
    const id = (await person()).id;
    const pause = () => k.t.pool.query('UPDATE Persons SET FetchPausedAt = UTC_TIMESTAMP() WHERE Id = ?', [id]);
    const pausedAt = async () => (((await k.t.pool.query('SELECT FetchPausedAt AS v FROM Persons WHERE Id = ?', [id])) as any)[0][0].v);

    await pause();
    expect((await served({ id: 'm1', type: 'account.served', data: { sfUserId: SF, served: true } }).expect(200)).body.data).toEqual({ applied: true, changed: true });
    expect(await pausedAt()).toBeNull();
    expect((await person()).esfServedAt).not.toBeNull();
    expect((await served({ sfUserId: SF, served: false }).expect(200)).body.data).toEqual({ applied: true, changed: true });
    expect((await person()).esfServedAt).toBeNull();

    await pause();
    await provision().expect(200); // eStore Factory pushing the connection again is a reconnect
    expect(await pausedAt()).toBeNull();
  });

  it('holds the first fetch while SellerQI\'s own runs, and starts it at the release message', async () => {
    const waitBody = body();
    (waitBody.amazon as Record<string, unknown>).waitForSellerQi = true;
    await provision(waitBody).expect(200);
    const p = await person();
    expect(kicks).toBe(0);
    expect(await store.firstFetchWaiting(p.id)).toBe(true);
    const release = (sfUserId: string) => request(app).post('/internal/v1/accounts/first-fetch-release').set('Authorization', `Bearer ${esf.service('accounts:write')}`)
      .set('Content-Type', 'application/json').send(JSON.stringify({ id: 'x', type: 'first-fetch.release', seq: 1, data: { sfUserId } }));
    expect((await release(SF).expect(200)).body.data).toEqual({ released: true });
    expect(kicks).toBe(1);
    expect(await store.firstFetchWaiting(p.id)).toBe(false);
    // sent again, or for a person Refunzo does not know: nothing to do
    expect((await release(SF).expect(200)).body.data).toEqual({ released: false });
    expect((await release('11111111-2222-3333-4444-555555555555').expect(200)).body.data).toEqual({ released: false });
    expect(kicks).toBe(1);
  });

  it('stores which client made each token: old = SellerQI\'s original, new = Refunzo\'s own; a reconnect moves it', async () => {
    await provision(body({ amazon: { spApi: [
      { marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|na', credentials: 'old' },
      { marketplaceId: 'A1F83G8C2ARO7P', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|eu', credentials: 'new' },
    ] } })).expect(200);
    const p = await person();
    const sets = async () => Object.fromEntries((await k.repos.personTokens.getTokensForPerson(p.id)).map((t) => [t.region, t.credentialSet]));
    expect(await sets()).toEqual({ USA: 'sellerqi-old', GBR: 'refunzo' });
    // no mark = old (SellerQI's connections made before the marks)
    await provision(body({ amazon: { spApi: [{ marketplaceId: 'A1F83G8C2ARO7P', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|eu2' }] } })).expect(200);
    expect(await sets()).toEqual({ USA: 'sellerqi-old', GBR: 'sellerqi-old' });
    // the person reconnects in SellerQI with the new client
    await provision(body({ amazon: { spApi: [{ marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|na2', credentials: 'new' }] } })).expect(200);
    expect(await sets()).toEqual({ USA: 'refunzo', GBR: 'sellerqi-old' });
  });

  it('refuses old tokens with 503, writing nothing, when SellerQI\'s original client is not set', async () => {
    const platform = createEsfPlatform(env, esf.fetchImpl)!;
    app = createApp({
      env, repos: k.repos, otp: new MemoryOtpStore(), lwa, stripe, limiter: new MemoryRateLimiter(), now: () => k.clock.now, lwaCredentials: { clientId: 'c', clientSecret: 's' },
      email: new EmailService({ repos: k.repos, env, common: new EmailCommon(transport, env) }),
      esf: { platform, store, kickNewClients: async () => { kicks++; } },
    }, { sessionSecret: 's' });
    const res = await provision().expect(503);
    expect(res.body.error ?? res.body.message ?? JSON.stringify(res.body)).toMatch(/SELLERQI_OLD_LWA_CLIENT_ID/);
    expect(await k.repos.persons.getBySfUserId(SF)).toBeNull();
    // new tokens alone are fine
    await provision(body({ amazon: { spApi: [{ marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|na', credentials: 'new' }] } })).expect(200);
  });

  it('links a Refunzo account with the same e-mail instead of creating a second one, and refuses the ambiguous cases', async () => {
    const existing = newPersons({ id: uid(), name: 'Jane Old', email: 'JANE@example.com', password: Buffer.alloc(0), passwordHash: 'x', countryCode: '+1', mobileNumber: '1' });
    await k.repos.persons.insert(existing, uid());
    const res = await provision().expect(200);
    expect(res.body.data).toMatchObject({ appUserRef: existing.id, created: false, linked: true });
    expect((await person()).name).toBe('Jane Old');
    // another eStore Factory person with that e-mail
    await provision(body({ user: { sfUserId: SF2, email: 'jane@example.com' } })).expect(409);
    // bad data
    const bad = await provision({ user: { sfUserId: 'nope', email: 'x' } }).expect(400);
    expect(bad.body.error).toMatch(/sfUserId/);
    await request(app).post('/internal/v1/accounts').set('Authorization', `Bearer ${esf.service('accounts:write')}`).send('{oops').expect(400);
  });

  it('takes the request out of eStore Factory\'s outbox wrapper ({ id, type, seq, createdAt, data })', async () => {
    const wrap = (type: string, data: unknown) => ({ id: 'm1', type, seq: 7, createdAt: new Date().toISOString(), data });
    const sfUserId = '0b6c9a3e-4f1d-4c2b-9a77-5d3e2f1a0c11';
    const res = await request(app).post('/internal/v1/accounts').set('Authorization', `Bearer ${esf.service('accounts:write')}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(wrap('account.provision', { user: { sfUserId, email: 'wrapped@example.com', firstName: 'Wra', lastName: 'Pped' }, amazon: { spApi: [] } })))
      .expect(200);
    expect(res.body.data.appUserRef).toBeTruthy();
    await request(app).post('/internal/v1/billing-state').set('Authorization', `Bearer ${esf.service('billing:write')}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(wrap('billing.state', { sfUserId, seq: 1, status: 'active', unpaid: [] })))
      .expect(200);
  });

  it('pauses the person when the commission is unpaid and resumes them once paid, ignoring older messages', async () => {
    await provision().expect(200);
    const unpaid = [{ invoiceId: 'i1', period: '2026-02', currency: 'USD', amount: 185.18, hostedUrl: 'https://pay', lastError: 'declined' }];
    expect((await billing({ sfUserId: SF, seq: 10, status: 'payment_failed', unpaid }).expect(200)).body.data).toEqual({ applied: true, isClient: 2 });
    const paused = await person();
    expect(paused.isClient).toBe(2);
    expect(paused.modifiedBy).toBe(ESF_SYSTEM_ID);
    // a late copy of an older message changes nothing
    expect((await billing({ sfUserId: SF, seq: 9, status: 'active' }).expect(200)).body.data.applied).toBe(false);
    expect((await person()).isClient).toBe(2);
    await billing({ sfUserId: SF, seq: 11, status: 'active' }).expect(200);
    expect((await person()).isClient).toBe(1);
    await billing({ sfUserId: SF2, seq: 12, status: 'active' }).expect(404);
  });

  it('never resumes someone an admin deactivated, nor someone eStore Factory did not pause', async () => {
    await provision().expect(200);
    await billing({ sfUserId: SF, seq: 1, status: 'payment_failed' }).expect(200);
    await k.repos.persons.setClientStatus(await person(), 3, uid()); // admin: Inactive
    await billing({ sfUserId: SF, seq: 2, status: 'active' }).expect(200);
    expect((await person()).isClient).toBe(3);

    const p = await person();
    await k.repos.persons.setClientStatus(p, 2, uid()); // admin: PartiallyInactive, for their own reasons
    await billing({ sfUserId: SF, seq: 3, status: 'active' }).expect(200);
    expect((await person()).isClient).toBe(2);
  });

  it('sends a new sign-up to eStore Factory once self-serve is closed, and leaves it alone otherwise', async () => {
    const signup = { name: 'new person', email: 'new@example.com', password: 'S3cret!xy', countryCode: '+1', mobileNumber: '555' };
    const open = await request(app).post('/app/api/Authentication/account/create').send(signup).expect(400); // the usual OTP rule
    expect(open.body.code).toBeUndefined();
    const closed = createApp({
      env, repos: k.repos, otp: new MemoryOtpStore(), lwa, stripe, limiter: new MemoryRateLimiter(), now: () => k.clock.now, lwaCredentials: { clientId: 'c', clientSecret: 's' },
      email: new EmailService({ repos: k.repos, env, common: new EmailCommon(transport, env) }),
      esf: { platform: createEsfPlatform({ ...env, ESF_SELF_SERVE_CLOSED: true }, esf.fetchImpl)!, store, kickNewClients: async () => undefined },
    }, { sessionSecret: 's' });
    const res = await request(closed).post('/app/api/Authentication/account/create').send(signup).expect(403);
    expect(res.body).toEqual({ code: 'SELF_SERVE_CLOSED', message: 'New Refunzo accounts are created on eStore Factory.', url: 'https://app.example.com/sign-up/' });
    // the first step (the e-mail verification code) already goes there: no code is mailed
    const mailsBefore = transport.sent.length;
    const verify = await request(closed).post('/app/api/Authentication/Send/VerifyEmail').send({ email: 'new@example.com' }).expect(403);
    expect(verify.body.code).toBe('SELF_SERVE_CLOSED');
    expect(transport.sent).toHaveLength(mailsBefore);
  });

  describe('common login', () => {
    const exchange = (cookies: string[], o: { explicit?: boolean; origin?: string } = {}) => {
      const r = request(app).post('/app/api/esf/session').set('Origin', o.origin ?? ORIGIN).set('Cookie', cookies.join('; '));
      return o.explicit ? r.set('Content-Type', 'application/json').send(JSON.stringify({ explicit: true })) : r.send();
    };

    it('signs the provisioned person in from the eStore Factory cookie', async () => {
      const notYet = await exchange([`esf_at=${esf.user(SF)}`]).expect(404);
      expect(notYet.body.code).toBe('ESF_NOT_PROVISIONED');
      await provision().expect(200);
      const res = await exchange([`esf_at=${esf.user(SF)}`]).expect(200);
      expect(res.body).toMatchObject({ email: 'jane@example.com', tokenCount: 2, loginSource: 'esf' });
      const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('.AspNetCore.Session='))!.split(';')[0]!;
      const session = await request(app).get('/app/api/authentication/session').set('Cookie', cookie).expect(200);
      expect(session.body.esf).toEqual({
        accountUrl: 'https://app.example.com/account/', signInUrl: 'https://app.example.com/sign-in/?service=refunzo', refreshUrl: 'https://app.example.com/auth/refresh',
        forgotUrl: 'https://app.example.com/forgot-password/', servicesUrl: 'https://app.example.com/service-selection/', logoutUrl: 'https://app.example.com/auth/logout',
        sharedLogin: true, billing: { status: 'active', unpaid: [] }, loginSource: 'esf',
      });
    });

    it('answers why it could not sign in', async () => {
      await provision().expect(200);
      expect((await exchange([]).expect(401)).body).toMatchObject({ code: 'ESF_NO_SESSION', signInUrl: 'https://app.example.com/sign-in/?service=refunzo', refreshUrl: 'https://app.example.com/auth/refresh' });
      expect((await exchange([`esf_at=${esf.service('x')}`]).expect(401)).body.code).toBe('ESF_NO_SESSION');
      expect((await exchange([`esf_at=${esf.user(SF2)}`]).expect(404)).body.code).toBe('ESF_NOT_PROVISIONED');
      expect((await exchange([`esf_at=${esf.user(SF)}`], { origin: 'https://sellerqi.example.com' }).expect(403)).body.code).toBe('ESF_FORBIDDEN_ORIGIN');
      const p = await person();
      await k.repos.persons.delete(p, uid());
      expect((await exchange([`esf_at=${esf.user(SF)}`]).expect(403)).body.code).toBe('ESF_NOT_ALLOWED');
    });

    it('logout keeps the person out until they choose eStore Factory again', async () => {
      await provision().expect(200);
      const a = request.agent(app);
      await a.post('/app/api/esf/session').set('Origin', ORIGIN).set('Cookie', `esf_at=${esf.user(SF)}`).expect(200);
      const out = await a.post('/app/api/authentication/logout').set('Cookie', `esf_at=${esf.user(SF)}`).expect(200);
      expect(String(out.headers['set-cookie'])).toContain('rfz_signed_out=1');
      await a.get('/app/api/authentication/session').expect(401);
      expect((await exchange([`esf_at=${esf.user(SF)}`, 'rfz_signed_out=1']).expect(401)).body.code).toBe('ESF_SIGNED_OUT');
      const back = await exchange([`esf_at=${esf.user(SF)}`, 'rfz_signed_out=1'], { explicit: true }).expect(200);
      expect(String(back.headers['set-cookie'])).toMatch(/rfz_signed_out=;/);
    });

    it('check tells whether eStore Factory still has the same person signed in', async () => {
      await provision().expect(200);
      const a = request.agent(app);
      await a.post('/app/api/esf/session').set('Origin', ORIGIN).set('Cookie', `esf_at=${esf.user(SF)}`).expect(200);
      const check = (cookie: string | null, end = false) => {
        const r = a.post('/app/api/esf/check').set('Origin', ORIGIN);
        if (cookie) r.set('Cookie', cookie);
        return end ? r.set('Content-Type', 'application/json').send(JSON.stringify({ end: true })) : r.send();
      };
      expect((await check(`esf_at=${esf.user(SF)}`).expect(200)).body).toEqual({ state: 'same' });
      expect((await check(`esf_at=${esf.user(SF2)}`).expect(200)).body).toEqual({ state: 'switched' });
      expect((await check(null).expect(200)).body).toMatchObject({ state: 'no_session', refreshUrl: 'https://app.example.com/auth/refresh' });
      await a.get('/app/api/authentication/session').expect(200); // asking alone ends nothing
      const ended = await check(null, true).expect(200);
      expect(ended.body.state).toBe('ended');
      expect(String(ended.headers['set-cookie'] ?? '')).not.toContain('rfz_signed_out=1');
      await a.get('/app/api/authentication/session').expect(401);
      // no session: nothing to compare
      expect((await check(`esf_at=${esf.user(SF2)}`).expect(200)).body).toEqual({ state: 'same' });
    });

    it('people eStore Factory bills keep their card there: the old $0.50 card flow answers 409', async () => {
      await provision().expect(200);
      const a = request.agent(app);
      await a.post('/app/api/esf/session').set('Origin', ORIGIN).set('Cookie', `esf_at=${esf.user(SF)}`).expect(200);
      const res = await a.post('/app/api/settings/create/payment/intent').send({}).expect(409);
      expect(res.body).toEqual({ code: 'CARD_AT_ESF', message: 'Your card is managed on eStore Factory.', url: 'https://app.example.com/account/' });
      await a.post('/app/api/settings/store/credit/card').send({}).expect(409);
    });
  });

  describe('commission usage', () => {
    const report = async (p: Persons, region: string, amount: number, start: string) => {
      const r = newReports({ id: uid(), personId: p.id, region, personTokenId: uid(), reportName: 'FBA Reimbursements', startDate: new Date(start), endDate: new Date(start), totalReimbursedAmount: amount });
      await k.generic('reports').insert(r, p.id);
      return r.id;
    };

    it('sends each linked person\'s monthly reimbursements once, in the region\'s currency', async () => {
      await provision().expect(200);
      const p = await person();
      const us = await report(p, 'USA', 1234.567, '2026-02-01T00:00:00Z');
      const uk = await report(p, 'GBR', 0, '2026-02-01T00:00:00Z');
      await report(p, 'XYZ', 50, '2026-02-01T00:00:00Z'); // no currency known
      const other = newPersons({ id: uid(), name: 'Not linked', email: 'x@example.com', password: Buffer.alloc(0), countryCode: '', mobileNumber: '' });
      await k.repos.persons.insert(other, uid());
      await report(other, 'USA', 99, '2026-02-01T00:00:00Z');

      const calls: Record<string, unknown>[] = [];
      const state = new MemoryJobState();
      const deps = { repos: k.repos, state, now: () => k.clock.now, log: () => undefined, call: async (_m: string, _p: string, b?: Record<string, unknown>) => { calls.push(b!); return {}; } };
      expect(await pushUsage(deps)).toEqual({ sent: 2, refused: 1 });
      expect(calls).toEqual([
        { sfUserId: SF, period: '2026-02', region: 'USA', currency: 'USD', reportId: us.toLowerCase(), totalReimbursed: 1234.57 },
        { sfUserId: SF, period: '2026-02', region: 'GBR', currency: 'GBP', reportId: uk.toLowerCase(), totalReimbursed: 0 },
      ]);
      expect(await pushUsage(deps)).toEqual({ sent: 0, refused: 0 });
    });

    it('stops the round when eStore Factory is down and skips reports it refused for good', async () => {
      await provision().expect(200);
      const p = await person();
      await report(p, 'USA', 10, '2026-02-01T00:00:00Z');
      await report(p, 'GBR', 20, '2026-02-01T00:00:00Z');
      const state = new MemoryJobState();
      let calls = 0;
      const down = { repos: k.repos, state, now: () => k.clock.now, log: () => undefined, call: async () => { calls++; throw new EsfCallError(503, 'down'); } };
      expect(await pushUsage(down)).toEqual({ sent: 0, refused: 0 });
      expect(calls).toBe(1);
      const refuses = { ...down, call: async () => { calls++; throw new EsfCallError(404, 'Unknown person.'); } };
      expect(await pushUsage(refuses)).toEqual({ sent: 0, refused: 2 });
      expect(await pushUsage(refuses)).toEqual({ sent: 0, refused: 0 });
    });
  });
});
