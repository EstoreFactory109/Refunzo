import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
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
import { newAmazonRegions, newBackendPersons, newPersons, newReports } from '../../src/db/schema/entities.js';
import { createEsfPlatform } from '../../src/esf/platform.js';
import { MemoryEsfStore } from '../../src/esf/store.js';
import { dataStateOf, DELAYED_AFTER_MS } from '../../src/esf/dataStatus.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, crypto, uid, type Kit } from '../repositories/kit.js';
import { fakeEsf } from './fakeEsf.js';

const at = (iso: string) => new Date(iso);

describe('dataStateOf (first Amazon fetch in yet?)', () => {
  const now = at('2026-03-10T12:00:00Z');
  const fresh = at('2026-03-10T08:00:00Z');
  const old = new Date(now.getTime() - DELAYED_AFTER_MS - 60_000);
  it('is loading until every token has a finished first run', () => {
    expect(dataStateOf([], now, fresh)).toEqual({ state: 'loading', done: 0, total: 0 });
    expect(dataStateOf([{ createdOn: fresh, run: null }], now)).toEqual({ state: 'loading', done: 0, total: 0 });
    expect(dataStateOf([{ createdOn: fresh, run: { total: 4, open: 1, done: 3 } }], now)).toEqual({ state: 'loading', done: 3, total: 4 });
    expect(dataStateOf([{ createdOn: fresh, run: { total: 4, open: 0, done: 3 } }, { createdOn: fresh, run: null }], now).state).toBe('loading');
  });
  it('is ready when nothing is open (failed and skipped tasks count as finished)', () => {
    expect(dataStateOf([{ createdOn: fresh, run: { total: 4, open: 0, done: 2 } }, { createdOn: old, run: { total: 1, open: 0, done: 1 } }], now))
      .toEqual({ state: 'ready', done: 3, total: 5 });
  });
  it('is delayed after 48 hours without it', () => {
    expect(dataStateOf([{ createdOn: old, run: { total: 4, open: 2, done: 2 } }], now).state).toBe('delayed');
    expect(dataStateOf([{ createdOn: old, run: null }], now).state).toBe('delayed');
    expect(dataStateOf([], now, old).state).toBe('delayed');
  });
});

const env = loadEnv({
  DB_HOST: 'x', DB_USER: 'x', DB_PASSWORD: '', DB_NAME: 'x', REDIS_URL: 'redis://x', SESSION_SECRET: 's', IS_EMAIL_SEND: 'true',
  APP_PUBLIC_URL: 'https://refunzo.example.com/app', ESF_BASE_URL: 'https://app.example.com', ESF_SHARED_LOGIN: 'true',
  EMAIL_TOGGLE_SendPersonForgotPinEmail: 'true',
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
const SF = '11111111-1111-4111-8111-111111111111';
const SF2 = '22222222-2222-4222-8222-222222222222';

describe.skipIf(!TEST_MYSQL_URL)('eStore Factory: data status, the move and admin sign-in (real MySQL)', () => {
  let k: Kit;
  let app: ReturnType<typeof createApp>;
  let admin: AdminRepositories;
  let adminPersonId = '';
  let transport: FakeTransport;
  const esf = fakeEsf();
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });

  const build = () => {
    transport = new FakeTransport();
    const platform = createEsfPlatform(env, esf.fetchImpl)!;
    admin = new AdminRepositories({ db: k.t.db, crypto, now: () => k.clock.now, stripe: k.stripe, images: k.images }, k.repos);
    const email = new EmailService({ repos: k.repos, env, common: new EmailCommon(transport, env) });
    const limiter = new MemoryRateLimiter();
    const otp = new MemoryOtpStore();
    const adminDeps: AdminDeps = { env, repos: k.repos, admin, email, otp, limiter, now: () => k.clock.now, esf: { platform, adminPersonId } };
    app = createApp({
      env, repos: k.repos, otp, lwa, stripe, limiter, now: () => k.clock.now, email,
      lwaCredentials: { clientId: 'c', clientSecret: 's', sellerQiOld: { clientId: 'sqi', clientSecret: 'sqi-s' } },
      esf: { platform, store: new MemoryEsfStore(), kickNewClients: async () => undefined },
    }, { sessionSecret: 's', admin: { deps: adminDeps } });
  };
  beforeEach(async () => {
    await k.reset();
    k.clock.now = at('2026-03-04T10:00:31.000Z');
    adminPersonId = '';
    build();
    for (const [region, mp] of [['USA', 'ATVPDKIKX0DER'], ['GBR', 'A1F83G8C2ARO7P']] as const) {
      await k.generic('amazonRegions').insert(newAmazonRegions({ id: uid(), region, visibleName: region, sellerCentralUrl: 'https://sc', apiEndpoint: 'x', marketPlaceId: mp, requestSignedBy: 'NA' }), uid());
    }
  });

  const post = (path: string, payload: unknown, scope: string) =>
    request(app).post(`/internal/v1${path}`).set('Authorization', `Bearer ${esf.service(scope)}`).set('Content-Type', 'application/json').send(JSON.stringify(payload));
  const provision = () => post('/accounts', {
    user: { sfUserId: SF, email: 'jane@example.com', firstName: 'jane', lastName: 'doe', phone: '+15551234567' },
    amazon: { spApi: [
      { marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|na', sellerName: 'Shop', credentials: 'new' },
      { marketplaceId: 'A1F83G8C2ARO7P', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|eu', sellerName: 'Shop', credentials: 'old' },
    ] },
  }, 'accounts:write').expect(200);
  const addTask = (tokenId: string, personId: string, runDate: string, stage: string, status: string) =>
    k.t.db.execute(sql`INSERT INTO FetchTasks (Id, RunDate, PersonTokenId, PersonId, Stage, Status) VALUES (${uid()}, ${runDate}, ${tokenId.toLowerCase()}, ${personId.toLowerCase()}, ${stage}, ${status})`);
  const customer = async (init: { email: string; password?: string; hashed?: boolean; isClient?: number; sfUserId?: string; aes?: string; dataOnly?: boolean }) => {
    const id = uid();
    await k.repos.persons.insert(newPersons({
      id, name: 'Cust', email: init.email, password: init.aes ? crypto.encrypt(init.aes) : Buffer.alloc(0), isActive: true, isClient: init.isClient ?? 1, sfUserId: init.sfUserId ?? null, dataOnly: init.dataOnly === true,
      passwordHash: init.hashed === false ? null : await argon2Hasher.hash(init.password ?? 'Cust0mer!pw'),
    }), id);
    return id;
  };

  describe('POST /internal/v1/accounts/data-status', () => {
    it('needs accounts:read and a known person', async () => {
      await post('/accounts/data-status', { sfUserId: SF }, 'accounts:write').expect(403);
      await post('/accounts/data-status', { sfUserId: SF }, 'accounts:read').expect(404);
      await post('/accounts/data-status', {}, 'accounts:read').expect(400);
    });

    it('stays loading until every connection\'s first run is finished, then is ready', async () => {
      await provision();
      const person = (await k.repos.persons.getBySfUserId(SF))!;
      const [us, eu] = await k.repos.personTokens.getTokensForPerson(person.id);
      expect((await post('/accounts/data-status', { sfUserId: SF }, 'accounts:read').expect(200)).body.data).toEqual({ state: 'loading', done: 0, total: 0, amazon: 'ok' });

      await addTask(us!.id, person.id, '2026-03-04', 'shipments', 'done');
      await addTask(us!.id, person.id, '2026-03-04', 'reimbursements', 'running');
      await addTask(eu!.id, person.id, '2026-03-04', 'shipments', 'failed');
      expect((await post('/accounts/data-status', { sfUserId: SF }, 'accounts:read').expect(200)).body.data).toEqual({ state: 'loading', done: 1, total: 3, amazon: 'ok' });

      await k.t.db.execute(sql`UPDATE FetchTasks SET Status = 'skipped' WHERE Status = 'running'`);
      await addTask(us!.id, person.id, '2026-03-05', 'shipments', 'pending'); // the next nightly run does not matter
      expect((await post('/accounts/data-status', { sfUserId: SF }, 'accounts:read').expect(200)).body.data).toEqual({ state: 'ready', done: 1, total: 3, amazon: 'ok' });
    });

    it('says reconnect once no connection works, and ok again when a new one is sent', async () => {
      await provision();
      const person = (await k.repos.persons.getBySfUserId(SF))!;
      const [us, eu] = await k.repos.personTokens.getTokensForPerson(person.id);
      const amazon = async () => (await post('/accounts/data-status', { sfUserId: SF }, 'accounts:read').expect(200)).body.data.amazon;
      await k.repos.fetch.markNoAccess(us!.id, 'A1SELLER: 403 on shipments and reports');
      expect(await amazon()).toBe('ok'); // the EU connection still works
      await k.t.db.execute(sql`UPDATE PersonTokens SET IsInError = 1 WHERE Id = ${eu!.id}`);
      expect(await amazon()).toBe('reconnect');

      // eStore Factory sends a working connection for the US: it replaces the refused one and clears its no-access mark
      await post('/accounts', {
        user: { sfUserId: SF, email: 'jane@example.com', firstName: 'jane', lastName: 'doe' },
        amazon: { spApi: [{ marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|fresh', credentials: 'new' }] },
      }, 'accounts:write').expect(200);
      expect((await k.repos.fetch.noAccessSellers()).map((x) => x.personTokenId)).not.toContain(us!.id.toLowerCase());
      expect(await amazon()).toBe('ok');
    });

    it('says none while the person has no connection', async () => {
      await customer({ email: 'none@example.com', sfUserId: SF });
      expect((await post('/accounts/data-status', { sfUserId: SF }, 'accounts:read').expect(200)).body.data.amazon).toBe('none');
    });

    it('says delayed 48 hours after the connection arrived', async () => {
      await provision();
      const person = (await k.repos.persons.getBySfUserId(SF))!;
      const [us] = await k.repos.personTokens.getTokensForPerson(person.id);
      await addTask(us!.id, person.id, '2026-03-04', 'shipments', 'pending');
      k.clock.now = new Date(k.clock.now.getTime() + DELAYED_AFTER_MS + 3600_000);
      expect((await post('/accounts/data-status', { sfUserId: SF }, 'accounts:read').expect(200)).body.data.state).toBe('delayed');
    });
  });

  describe('the move: export, link, connections', () => {
    it('a customer with only the old AES password gets a hash made for the export; their row is not changed', async () => {
      const c = await customer({ email: 'c@example.com', hashed: false, aes: 'Old!Pass1' });
      const out = (await post('/accounts/export', {}, 'accounts:export').expect(200)).body.data.accounts[0];
      expect(out.passwordHash).toMatch(/^\$argon2id\$/);
      expect(await argon2Hasher.verify(out.passwordHash, 'Old!Pass1')).toBe(true);
      const row = (await k.repos.persons.getById(c))!;
      expect(row.passwordHash).toBeNull();
      expect(row.password.length).toBeGreaterThan(0);
    });

    it('exports active customers with their argon2id hash only, paged by id', async () => {
      const a = await customer({ email: 'a@example.com' });
      const b = await customer({ email: 'b@example.com', hashed: false, isClient: 2 });
      await customer({ email: 'lead@example.com', isClient: 0 });
      await post('/accounts/export', {}, 'accounts:write').expect(403);
      const all = (await post('/accounts/export', {}, 'accounts:export').expect(200)).body.data;
      expect(all.nextAfterId).toBeNull();
      expect(all.accounts.map((x: { email: string }) => x.email).sort()).toEqual(['a@example.com', 'b@example.com']);
      const byEmail = Object.fromEntries(all.accounts.map((x: { email: string }) => [x.email, x]));
      expect(byEmail['a@example.com'].passwordHash).toMatch(/^\$argon2id\$/);
      expect(byEmail['b@example.com'].passwordHash).toBeNull();
      expect(byEmail['a@example.com'].id).toBe(a.toLowerCase());

      const first = (await post('/accounts/export', { limit: 1 }, 'accounts:export').expect(200)).body.data;
      expect(first.accounts).toHaveLength(1);
      const second = (await post('/accounts/export', { limit: 1, afterId: first.nextAfterId }, 'accounts:export').expect(200)).body.data;
      expect(second.accounts.map((x: { id: string }) => x.id)).not.toContain(first.accounts[0].id);
      expect([a, b].map((x) => x.toLowerCase()).sort()).toEqual([first.accounts[0].id, second.accounts[0].id].sort());
    });

    it('links only on a matching e-mail, once, and never over another link', async () => {
      const id = await customer({ email: 'Jane@Example.com' });
      await customer({ email: 'other@example.com', sfUserId: SF2 });
      await post('/accounts/link', { appUserRef: id, email: 'jane@example.com', sfUserId: SF }, 'accounts:export').expect(403);
      await post('/accounts/link', { appUserRef: id, email: 'nope@example.com', sfUserId: SF }, 'accounts:write').expect(409);
      await post('/accounts/link', { appUserRef: id, email: 'jane@example.com', sfUserId: SF2 }, 'accounts:write').expect(409);
      await post('/accounts/link', { appUserRef: id, email: 'jane@example.com', sfUserId: SF }, 'accounts:write').expect(200, { data: { appUserRef: id.toLowerCase(), linked: true } });
      const linked = (await k.repos.persons.getPersonById(id))!;
      expect(linked.sfUserId).toBe(SF);
      expect(linked.sfLinkedAt).toEqual(k.clock.now);
      k.clock.now = new Date(k.clock.now.getTime() + 86400_000);
      await post('/accounts/link', { appUserRef: id, email: 'jane@example.com', sfUserId: SF }, 'accounts:write').expect(200);
      expect((await k.repos.persons.getPersonById(id))!.sfLinkedAt).toEqual(linked.sfLinkedAt); // the first link time stays
      await post('/accounts/link', { appUserRef: id, email: 'jane@example.com', sfUserId: SF2 }, 'accounts:write').expect(409);
    });

    it('gives the linked person\'s working Seller Central tokens with the set that made them', async () => {
      await provision();
      const person = (await k.repos.persons.getBySfUserId(SF))!;
      await k.repos.personTokens.storeToken(person.id, 'GBR', 'Atzr|broken', '', 'A2OTHER', 'refunzo');
      const broken = (await k.repos.personTokens.getTokensForPerson(person.id)).find((t) => t.sellerPartnerId === 'A2OTHER')!;
      await k.repos.personTokens.storeTokenInError(broken, person.id);
      await post('/accounts/connections', { appUserRef: person.id, sfUserId: SF2 }, 'accounts:export').expect(404);
      const data = (await post('/accounts/connections', { appUserRef: person.id, sfUserId: SF }, 'accounts:export').expect(200)).body.data;
      expect(data.ads).toEqual([]);
      expect(data.spApi).toEqual([
        { marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1SELLER', sellerName: null, refreshToken: 'Atzr|na', credentials: 'new', isPrimary: true, needsReconnect: false },
        { marketplaceId: 'A1F83G8C2ARO7P', sellingPartnerId: 'A1SELLER', sellerName: null, refreshToken: 'Atzr|eu', credentials: 'old', isPrimary: false, needsReconnect: false },
      ]);
    });

    it('sends eStore Factory only the reimbursement reports made after the link', async () => {
      const id = await customer({ email: 'jane@example.com' });
      const report = async (start: string) => {
        const r = newReports({ id: uid(), personId: id, region: 'USA', personTokenId: uid(), reportName: 'FBA Reimbursements', startDate: at(start), endDate: at(start), totalReimbursedAmount: 10, isActive: true });
        await k.generic('reports').insert(r, id);
        return r.id.toLowerCase();
      };
      const before = await report('2026-02-01T00:00:00Z');
      k.clock.now = at('2026-03-05T10:00:00.000Z');
      await post('/accounts/link', { appUserRef: id, email: 'jane@example.com', sfUserId: SF }, 'accounts:write').expect(200);
      k.clock.now = at('2026-04-04T10:00:00.000Z');
      const after = await report('2026-03-01T00:00:00Z');
      const sent = (await k.repos.reports.reimbursementReportsForEsf(at('2026-01-01T00:00:00Z'))).map((r) => r.id);
      expect(sent).toEqual([after]);
      expect(sent).not.toContain(before);
    });
  });

  describe('linked customers sign in on eStore Factory', () => {
    it('answers 409 USE_ESF_SIGN_IN after the password check, and sends no reset code', async () => {
      await customer({ email: 'jane@example.com', sfUserId: SF });
      await request(app).post('/app/api/Authentication/perform/login').send({ email: 'jane@example.com', password: 'wrong-Pass1', rememberMe: false }).expect(200);
      const res = await request(app).post('/app/api/Authentication/perform/login').send({ email: 'jane@example.com', password: 'Cust0mer!pw', rememberMe: false }).expect(409);
      expect(res.body).toMatchObject({ code: 'USE_ESF_SIGN_IN', url: 'https://app.example.com/sign-in/?service=refunzo' });
      const forgot = await request(app).post('/app/api/Authentication/Send/ForgotPassword/Email').send({ email: 'jane@example.com' }).expect(200);
      expect(forgot.body).toBe(false);
      expect(transport.sent).toHaveLength(0);
    });

    it('a data-only person has no Refunzo sign-in: a right password reads as a wrong one, and no reset code is sent', async () => {
      await customer({ email: 'data@example.com', sfUserId: SF, dataOnly: true });
      const res = await request(app).post('/app/api/Authentication/perform/login').send({ email: 'data@example.com', password: 'Cust0mer!pw', rememberMe: false }).expect(200);
      expect(res.body).toMatchObject({ tokenCount: -1 });
      const forgot = await request(app).post('/app/api/Authentication/Send/ForgotPassword/Email').send({ email: 'data@example.com' }).expect(200);
      expect(forgot.body).toBe(false);
      expect(transport.sent).toHaveLength(0);
    });

    it('leaves people who are not linked on the password form', async () => {
      await customer({ email: 'solo@example.com' });
      await request(app).post('/app/api/Authentication/perform/login').send({ email: 'solo@example.com', password: 'Cust0mer!pw', rememberMe: false }).expect(200);
    });
  });

  describe('POST /admin/api/esf/session (eStore Factory admin opens the back office)', () => {
    const seedAdmin = async (email: string, isAdmin = true) => {
      const id = uid();
      await admin.backendPersons.insert(newBackendPersons({ id, name: 'Ada', email, password: Buffer.alloc(0), passwordHash: await argon2Hasher.hash('Adm1n!pass'), isAdmin }), id);
      return id;
    };
    const exchange = (agent: ReturnType<typeof request.agent>, cookie?: string) =>
      agent.post('/admin/api/esf/session').set('Origin', 'https://refunzo.example.com').set(cookie ? { Cookie: `esf_at=${cookie}` } : {});

    it('signs eStore Factory\'s admin in as the Refunzo admin with the same e-mail', async () => {
      const id = await seedAdmin('boss@example.com');
      const agent = request.agent(app);
      await agent.get('/admin/api/Authentication/session').expect(401);
      const res = await exchange(agent, esf.user(SF, { role: 'admin', email: 'Boss@example.com' })).expect(200);
      expect(res.body).toMatchObject({ personId: id.toLowerCase(), isAdmin: true });
      const session = await agent.get('/admin/api/Authentication/session').expect(200);
      expect(session.body).toMatchObject({ email: 'boss@example.com', isAdmin: true });
    });

    it('refuses customers, unknown admins and other pages', async () => {
      await seedAdmin('staff@example.com', false);
      const agent = request.agent(app);
      expect((await exchange(agent).expect(401)).body.code).toBe('ESF_NO_SESSION');
      expect((await exchange(agent, esf.user(SF, { email: 'boss@example.com' })).expect(403)).body.code).toBe('ESF_NOT_ADMIN');
      expect((await exchange(agent, esf.user(SF, { role: 'admin', email: 'nobody@example.com' })).expect(403)).body.code).toBe('ESF_ADMIN_NOT_LINKED');
      expect((await exchange(agent, esf.user(SF, { role: 'admin', email: 'staff@example.com' })).expect(403)).body.code).toBe('ESF_ADMIN_NOT_LINKED');
      await agent.post('/admin/api/esf/session').set('Origin', 'https://evil.example.com').set('Cookie', `esf_at=${esf.user(SF, { role: 'admin' })}`).expect(403);
      await agent.get('/admin/api/Authentication/session').expect(401);
    });

    it('GET /admin/api/esf/links: where the back office sends a signed-out admin (eStore Factory sign-out and sign-in, no ?service=)', async () => {
      const res = await request(app).get('/admin/api/esf/links').expect(200);
      expect(res.body.logoutUrl).toMatch(/\/auth\/logout$/);
      expect(res.body.signInUrl).toMatch(/\/sign-in\/$/);
    });

    it('uses ESF_ADMIN_PERSON_ID when the e-mails differ', async () => {
      adminPersonId = await seedAdmin('refunzo-admin@example.com');
      build();
      const agent = request.agent(app);
      await exchange(agent, esf.user(SF, { role: 'admin', email: 'boss@example.com' })).expect(200);
      expect((await agent.get('/admin/api/Authentication/session').expect(200)).body.email).toBe('refunzo-admin@example.com');
    });
  });
});
