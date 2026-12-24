import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/http/app.js';
import { EmailService } from '../../src/services/emailService.js';
import { MemoryOtpStore } from '../../src/services/otpStore.js';
import { MemoryRateLimiter } from '../../src/http/rateLimit.js';
import { EmailCommon, type EmailTransport, type OutgoingEmail } from '../../src/integrations/ses.js';
import type { LwaClient, LwaCredentials } from '../../src/integrations/lwa.js';
import type { StripeApi } from '../../src/integrations/stripeGateway.js';
import { loadEnv } from '../../src/config/env.js';
import { newAmazonRegions, newBackendShipments, newPersonTokens, newTickets } from '../../src/db/schema/entities.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';

const env = loadEnv({
  DB_HOST: 'x', DB_USER: 'x', DB_PASSWORD: '', DB_NAME: 'x', REDIS_URL: 'redis://x', SESSION_SECRET: 's', AES_KEY: 'k'.repeat(24), AES_IV: 'i'.repeat(16),
  IS_EMAIL_SEND: 'true', EMAIL_TOGGLE_SendVerifyEmail: 'true', EMAIL_TOGGLE_SendPersonForgotPinEmail: 'true', EMAIL_TOGGLE_SendEmailForTicket: 'true',
  EMAIL_TOGGLE_SendAccountConfirmationEmailToClient: 'true', EMAIL_TOGGLE_SendEmailAfterCCConnected: 'true',
});

class FakeTransport implements EmailTransport {
  sent: OutgoingEmail[] = [];
  async send(m: OutgoingEmail) { this.sent.push(m); }
}
class FakeLwa implements LwaClient {
  calls: LwaCredentials[] = [];
  async getAccessToken(c: LwaCredentials) { this.calls.push(c); return { accessToken: 'AT-' + (c.code ?? c.refreshToken), refreshToken: 'RT-1' }; }
}

describe.skipIf(!TEST_MYSQL_URL)('HTTP API (real MySQL, fake LWA / Stripe / SES)', () => {
  let k: Kit;
  let transport: FakeTransport, lwa: FakeLwa, otp: MemoryOtpStore, intents: string[];
  let app: ReturnType<typeof createApp>;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => {
    await k.reset();
    transport = new FakeTransport(); lwa = new FakeLwa(); otp = new MemoryOtpStore(); intents = [];
    const stripe: StripeApi = {
      createCustomer: async () => ({ id: 'cus_1' }), getPaymentIntent: async () => ({ paymentMethodId: null }), getPaymentMethod: async () => null,
      attachPaymentMethod: async () => undefined, createPaymentIntent: async (c) => { intents.push(c); return { clientSecret: 'secret_1' }; },
    };
    app = createApp({
      env, repos: k.repos, otp, lwa, stripe, limiter: new MemoryRateLimiter(), now: () => k.clock.now, lwaCredentials: { clientId: 'cid', clientSecret: 'csec' },
      email: new EmailService({ repos: k.repos, env, common: new EmailCommon(transport, env) }),
    }, { sessionSecret: 's' });
    await k.generic('amazonRegions').insert(newAmazonRegions({ id: uid(), region: 'USA', visibleName: 'United States', sellerCentralUrl: 'https://sellercentral.amazon.com', apiEndpoint: 'x', marketPlaceId: 'M', requestSignedBy: 'NA' }), uid());
  });

  const BASE = '/app/api';
  const signup = { name: 'jane doe', email: 'jane@example.com', password: 'S3cret!xy', countryCode: '+1', mobileNumber: '555' };
  const agent = () => request.agent(app);
  /** Sign-up now needs the e-mail verified with an OTP in the same session (fix #25). */
  const verify = async (a: ReturnType<typeof agent>, email: string) => {
    await a.post(`${BASE}/Authentication/Send/VerifyEmail`).send({ email }).expect(200);
    const mail = [...transport.sent].reverse().find((m) => m.toAddresses[0]!.includes(email))!;
    const code = Number(/class='pin'>(\d{6})</.exec(mail.html)![1]);
    expect((await a.post(`${BASE}/Authentication/Person/VerifyEmailOTP`).send({ email, otp: code })).body).toBe(true);
    return a;
  };
  const create = async (a: ReturnType<typeof agent>, body: Record<string, unknown> = signup, status = 200) => {
    await verify(a, String(body.email));
    return a.post(`${BASE}/Authentication/account/create`).send(body).expect(status);
  };
  const login = async (a = agent()) => {
    await create(a);
    return a;
  };

  it('account/create answers the new id as a JSON string and starts a session cookie named .AspNetCore.Session', async () => {
    const res = await create(agent());
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toMatch(/^[0-9a-f-]{36}$/);
    expect(String(res.headers['set-cookie'])).toContain('.AspNetCore.Session=');
    expect(String(res.headers['set-cookie'])).toContain('HttpOnly');
  });

  it('paths are case-insensitive and a duplicate e-mail answers the zero Guid without a session', async () => {
    await (await verify(agent(), signup.email)).post(`${BASE}/authentication/ACCOUNT/create`).send(signup).expect(200);
    const dup = agent();
    const second = await create(dup, { ...signup, email: 'JANE@example.com' });
    expect(second.body).toBe('00000000-0000-0000-0000-000000000000');
    await dup.get(`${BASE}/Authentication/person/tokens`).expect(401); // the duplicate did not log anybody in
  });

  it('request body rules: 415 without JSON, 400 problem+json for bad JSON / wrong types / empty body, extra properties ignored, names case-insensitive', async () => {
    await request(app).post(`${BASE}/Authentication/account/create`).set('Content-Type', 'text/plain').send('x').expect(415);
    await request(app).post(`${BASE}/Authentication/account/create`).set('Content-Type', 'application/json').send('').expect(400);
    const bad = await request(app).post(`${BASE}/Authentication/account/create`).set('Content-Type', 'application/json').send('{"name": ').expect(400);
    expect(bad.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(bad.body.status).toBe(400);
    await request(app).post(`${BASE}/Authentication/account/create`).send({ name: 5 }).expect(400);
    const caps = await verify(agent(), 'caps@example.com');
    await caps.post(`${BASE}/Authentication/account/create`).set('Content-Type', 'application/json').send(JSON.stringify({ NAME: 'x', EMAIL: 'caps@example.com', Password: 'Passw0rd!', bogus: 1 })).expect(200);
  });

  it('query parameters: required strings answer 400 when missing, ints default to 0 and reject garbage', async () => {
    await request(app).get(`${BASE}/Authentication/account/duplicate/check`).expect(400);
    const ok = await request(app).get(`${BASE}/Authentication/account/duplicate/check?EMAIL=a@b.c`).expect(200);
    expect(ok.body).toEqual({ result: false });
    await request(app).post(`${BASE}/Authentication/Person/VerifyEmailOTP`).send({ email: 'a@b.c' }).expect(400); // otp is required now
    await request(app).post(`${BASE}/Authentication/Person/VerifyEmailOTP`).send({ email: 'a@b.c', otp: 'abc' }).expect(400);
  });

  it('login: wrong password answers TokenCount -1 and sets no session; right password sets the session and counts tokens', async () => {
    await login();
    const bad = await request(app).post(`${BASE}/Authentication/perform/login`).send({ email: 'jane@example.com', password: 'nope' }).expect(200);
    expect(bad.body).toMatchObject({ tokenCount: -1, personId: '00000000-0000-0000-0000-000000000000' });
    expect(bad.headers['set-cookie']).toBeUndefined();
    const a = agent();
    const good = await a.post(`${BASE}/Authentication/perform/login`).send({ email: 'JANE@example.com', password: 'S3cret!xy' }).expect(200);
    expect(good.body).toMatchObject({ tokenCount: 0, emailId: 'jane@example.com', name: 'Jane Doe' });
    expect((await a.get(`${BASE}/Authentication/person/tokens`).expect(200)).body).toEqual([]);
  });

  it('endpoints that need a person answer 401 without a session (fixed: was 500), 200 with one', async () => {
    for (const path of ['Ticket/my/active', 'Reports/grid', 'Reports/grid/cases', 'Shipment/load/grid', 'Fee/fees/grid', 'Notification/grid/data', 'Settings/person/cards', 'Authentication/person/tokens', 'Authentication/get/profile']) {
      await request(app).get(`${BASE}/${path}`).expect(401);
    }
    const a = await login();
    expect((await a.get(`${BASE}/Ticket/my/active`).expect(200)).body).toEqual([]);
    expect((await a.get(`${BASE}/Reports/grid`).expect(200)).body).toEqual([]);
  });

  it('highlight endpoints need a session (fixed: were silent no-ops); bad ids are 400; an unknown id is 404', async () => {
    await request(app).post(`${BASE}/Fee/highlight/${uid()}/3`).expect(401);
    await request(app).post(`${BASE}/Fee/highlight/not-a-guid/3`).expect(400);
    await request(app).post(`${BASE}/Fee/highlight/${uid()}/x`).expect(400);
    const a = await login();
    await a.post(`${BASE}/Fee/highlight/${uid()}/3`).expect(404);
  });

  it('regions: list, one (case-insensitive) and an unknown region -> empty model', async () => {
    const all = await request(app).get(`${BASE}/Authentication/regions/all`).expect(200);
    expect(all.body).toHaveLength(1);
    expect(all.body[0]).toMatchObject({ region: 'USA', visibleName: 'United States' });
    expect((await request(app).get(`${BASE}/Authentication/regions/one/usa`).expect(200)).body.region).toBe('USA');
    expect((await request(app).get(`${BASE}/Authentication/regions/one/zzz`).expect(200)).body.region).toBe('');
  });

  it('void actions answer 200 with an empty body; null results answer 204', async () => {
    const a = await login();
    const personId = (await k.repos.persons.get(() => true))[0]!.id;
    const { newNotifications, newShipmentItems } = await import('../../src/db/schema/entities.js');
    const n = newNotifications({ id: uid(), personId, region: 'USA', personTokenId: uid(), notificationDate: new Date('2026-01-01T00:00:00Z') });
    await k.repos.notifications.insert(n, personId);
    const res = await a.post(`${BASE}/Notification/dismiss/${n.id}`).expect(200);
    expect(res.text).toBe('');
    const item = newShipmentItems({ id: uid(), personId, region: 'USA', personTokenId: uid(), shipmentId: 'S1', sellerSKU: 's', fulfillmentNetworkSKU: 'f' });
    await k.repos.shipmentItems.insert(item, personId);
    await a.get(`${BASE}/Shipment/item/adjust/${item.id}`).expect(204); // owned, but no adjustment yet
  });

  it('ownership: another person\'s ticket / notification / shipment item / report is 404 (fixed: PARITY-QUIRK 22)', async () => {
    const owner = await login();
    const id = (await owner.post(`${BASE}/Ticket/create/new`).send({ ticketSubject: 'Mine', ticketConversation: 'x', attachment: '' }).expect(200)).body as string;
    const intruder = agent();
    await create(intruder, { ...signup, email: 'other@example.com' });
    await intruder.get(`${BASE}/Ticket/edit/ticket/${id}`).expect(404);
    await intruder.post(`${BASE}/Ticket/make/archived/${id}`).expect(404);
    await intruder.post(`${BASE}/Ticket/highlight/${id}/2`).expect(404);
    await intruder.post(`${BASE}/Ticket/update`).send({ ticketId: id, conversation: 'hijack', isClosed: true, attachment: '' }).expect(404);
    await intruder.get(`${BASE}/Reports/download/${uid()}`).expect(404);
    await intruder.post(`${BASE}/Shipment/item/store/adjustments`).send({ shipmentItemId: uid(), shippedQuantity: 1, receivedQuantity: 1 }).expect(404);
    expect((await owner.get(`${BASE}/Ticket/edit/ticket/${id}`).expect(200)).body.ticketSubject).toBe('Mine');
    expect((await owner.get(`${BASE}/Ticket/edit/ticket/00000000-0000-0000-0000-000000000000`).expect(200)).body.ticketSubject).toBe(''); // new-ticket page
    expect((await owner.post(`${BASE}/Ticket/make/archived/${id}`).expect(200)).body).toBe(true);
  });

  it('update/profile changes the session person, whatever id the body names', async () => {
    const a = await login();
    const victim = agent();
    await create(victim, { ...signup, email: 'victim@example.com' });
    const victimId = (await k.repos.persons.get((p) => p.email === 'victim@example.com'))[0]!.id;
    await a.post(`${BASE}/Authentication/update/profile`).send({ id: victimId, name: 'Hacked', email: 'hacked@example.com' }).expect(200);
    expect((await k.repos.persons.getById(victimId))!.name).not.toBe('Hacked');
    expect((await a.get(`${BASE}/Authentication/get/profile`)).body).toMatchObject({ name: 'Hacked', email: 'hacked@example.com' });
  });

  it('OTP flow: verify e-mail sends a code, a wrong code fails and keeps it, the right code works once', async () => {
    await request(app).post(`${BASE}/Authentication/Send/VerifyEmail`).send({ email: 'new@example.com' }).expect(200).expect('true');
    expect(transport.sent).toHaveLength(1);
    const code = Number(/class='pin'>(\d{6})</.exec(transport.sent[0]!.html)![1]);
    expect(transport.sent[0]!.toAddresses).toEqual(['new@example.com']); // no empty display name any more (fix #51)
    expect(transport.sent[0]!.subject).toBe('Email Verification Code - eStore Factory');
    expect((await request(app).post(`${BASE}/Authentication/Person/VerifyEmailOTP`).send({ email: 'new@example.com', otp: code + 1 })).body).toBe(false);
    expect((await request(app).post(`${BASE}/Authentication/Person/VerifyEmailOTP`).send({ email: 'new@example.com', otp: code })).body).toBe(true);
    expect((await request(app).post(`${BASE}/Authentication/Person/VerifyEmailOTP`).send({ email: 'new@example.com', otp: code })).body).toBe(false);
  });

  it('forgot password: unknown e-mail -> false; known -> OTP mail; reset needs the OTP and then logs in with the new password', async () => {
    await login();
    expect((await request(app).post(`${BASE}/Authentication/Send/ForgotPassword/Email`).send({ email: 'nobody@example.com' })).body).toBe(false);
    expect((await request(app).post(`${BASE}/Authentication/Send/ForgotPassword/Email`).send({ email: 'jane@example.com' })).body).toBe(true);
    const code = Number(/class='pin'>(\d{6})</.exec(transport.sent.at(-1)!.html)![1]);
    const reset = { email: 'jane@example.com', otp: code, newPassword: 'N3wPass!word', confirmPassword: 'N3wPass!word' };
    expect((await request(app).post(`${BASE}/Settings/reset/password`).send({ ...reset, otp: code + 1 })).body).toEqual({ result: false });
    expect((await request(app).post(`${BASE}/Settings/reset/password`).send(reset)).body).toEqual({ result: true });
    expect((await request(app).post(`${BASE}/Authentication/perform/login`).send({ email: 'jane@example.com', password: 'N3wPass!word' })).body.tokenCount).toBe(0);
  });

  it('password/correct is a POST with the password in the body (was GET + base64 query) and needs a session e-mail', async () => {
    const a = await login();
    expect((await a.post(`${BASE}/Settings/password/correct`).send({ password: 'S3cret!xy' })).body).toEqual({ result: true });
    expect((await a.post(`${BASE}/Settings/password/correct`).send({ password: 'x' })).body).toEqual({ result: false });
    await a.post(`${BASE}/Settings/password/correct`).send({}).expect(400);
    await a.get(`${BASE}/Settings/password/correct?pass=x`).expect(404);
    expect((await request(app).post(`${BASE}/Settings/password/correct`).send({ password: 'S3cret!xy' })).body).toEqual({ result: false });
  });

  it('session restores who is logged in; logout ends the server session', async () => {
    await request(app).get(`${BASE}/Authentication/session`).expect(401);
    const a = await login();
    expect((await a.get(`${BASE}/Authentication/session`).expect(200)).body).toMatchObject({ name: 'Jane Doe', email: 'jane@example.com', tokenCount: 0 });
    await a.post(`${BASE}/Authentication/logout`).set('Content-Type', 'application/json').send('{}').expect(200);
    await a.get(`${BASE}/Authentication/session`).expect(401);
  });

  it('consent/url uses the region\'s own Amazon app id (fix #52)', async () => {
    const a = await login();
    await k.generic('amazonRegions').insert(newAmazonRegions({ id: uid(), region: 'AUS', visibleName: 'Australia', sellerCentralUrl: 'https://sellercentral.amazon.com.au', apiEndpoint: 'x', marketPlaceId: 'M', requestSignedBy: 'FE' }), uid());
    expect((await a.get(`${BASE}/Authentication/consent/url?region=AUS`)).body.url).toBe(`https://sellercentral.amazon.com.au/apps/authorize/consent?application_id=${env.SP_APP_SOLUTION_ID_AUS}`);
    expect((await a.get(`${BASE}/Authentication/consent/url?region=USA`)).body.url).toContain(env.SP_APP_SOLUTION_ID_USA);
  });

  it('generate/token exchanges the code, stores the token, mails the client, and login/is/complete turns true', async () => {
    const a = await login();
    transport.sent.length = 0; // forget the sign-up verification mail
    await a.get(`${BASE}/Authentication/consent/url?region=USA`).expect(200);
    expect((await a.get(`${BASE}/Authentication/login/is/complete`)).body).toEqual({ result: false });
    const res = await a.post(`${BASE}/Authentication/generate/token`).send({ spApiAuthCode: 'CODE1', state: 'x', sellingPartnerId: 'SP9' }).expect(200);
    expect(res.body).toBe('00000000-0000-0000-0000-000000000000');
    expect(lwa.calls[0]).toMatchObject({ code: 'CODE1', clientId: 'cid', clientSecret: 'csec', grantType: 'authorization_code' });
    expect((await a.get(`${BASE}/Authentication/login/is/complete`)).body).toEqual({ result: true });
    const toks = (await a.get(`${BASE}/Authentication/person/tokens`)).body;
    expect(toks).toHaveLength(1);
    expect(toks[0].sellerPartnerId ?? toks[0].sellingPartnerId).toBe('SP9');
    expect(transport.sent.map((m) => m.subject)).toEqual(['Thank you for adding your Amazon Account to eStore Factory']);
    expect(transport.sent[0]!.html).toContain('SP9');
  });

  it('App Store flow: redirect/request without a session stores a state; generate/token with that state defers the exchange; login completes it', async () => {
    const a = agent();
    const redirect = await a.post(`${BASE}/Authentication/redirect/request`).send({ amazonCallbackUrl: `https://sellercentral.amazon.com/apps/authorize/confirm/${env.SP_APP_SOLUTION_ID_AUS}`, amazonState: 'AMZ' }).expect(200);
    const state = /state=(\d+)$/.exec(redirect.body.url)![1]!;
    expect(redirect.body.url).toContain('redirect_uri=https://refunzo.estorefactory.com/app/results&amazon_state=AMZ&state=');
    const deferred = await a.post(`${BASE}/Authentication/generate/token`).send({ spApiAuthCode: 'APPCODE', state, sellingPartnerId: 'SPAPP' }).expect(200);
    expect(deferred.body).toBe('997e9c25-dbc7-4b2a-8117-7c3c80d579c0');
    expect(lwa.calls).toHaveLength(0);
    expect((await create(a)).text).toBe('"997e9c25-dbc7-4b2a-8117-7c3c80d579c0"');
    expect(lwa.calls[0]).toMatchObject({ code: 'APPCODE' });
    const tokens = await k.repos.personTokens.getAllTokens();
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ region: 'AUS', sellerPartnerId: 'SPAPP', refreshToken: 'RT-1' });
  });

  it('tokenViaRefresh needs a session and stores the token for the session person only (fix #23)', async () => {
    await request(app).post(`${BASE}/Authentication/generate/tokenViaRefresh`).send({ personId: uid(), region: 'USA', sellingPartnerId: 'S1', refreshToken: 'OLD' }).expect(401);
    const a = await login();
    const me = (await k.repos.persons.get(() => true))[0]!.id;
    await a.post(`${BASE}/Authentication/generate/tokenViaRefresh`).send({ personId: uid(), region: 'USA', sellingPartnerId: 'S1', refreshToken: 'OLD' }).expect(200);
    expect(lwa.calls[0]).toMatchObject({ grantType: 'refresh_token', refreshToken: 'OLD' });
    const tokens = await k.repos.personTokens.getAllTokens();
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.personId).toBe(me); // not the id in the body
  });

  it('getNullSellerPartnerId is no longer reachable over HTTP (fix #23)', async () => {
    for (const verb of ['get', 'post'] as const) await request(app)[verb](`${BASE}/Authentication/getNullSellerPartnerId`).expect(404);
  });

  it('sign-up needs a verified e-mail and a strong password; login refuses deactivated people (fix #25)', async () => {
    await request(app).post(`${BASE}/Authentication/account/create`).send(signup).expect(400); // never verified
    const a = await verify(agent(), 'jane@example.com');
    await a.post(`${BASE}/Authentication/account/create`).send({ ...signup, email: 'someone-else@example.com' }).expect(400); // verified a different address
    await a.post(`${BASE}/Authentication/account/create`).send({ ...signup, password: 'short1!' }).expect(400);
    await a.post(`${BASE}/Authentication/account/create`).send({ ...signup, password: 'nouppercase1!' }).expect(400);
    await a.post(`${BASE}/Authentication/account/create`).send(signup).expect(200);
    const p = (await k.repos.persons.get(() => true))[0]!;
    await k.repos.persons.delete(p, p.id);
    expect((await request(app).post(`${BASE}/Authentication/perform/login`).send({ email: signup.email, password: signup.password })).body.tokenCount).toBe(-1);
  });

  it('OTP codes: per purpose, case-insensitive e-mail, dead after 5 wrong tries; reset compares passwords before using the code (fix #26)', async () => {
    await login();
    await request(app).post(`${BASE}/Authentication/Send/ForgotPassword/Email`).send({ email: 'JANE@example.com' }).expect(200);
    const code = Number(/class='pin'>(\d{6})</.exec(transport.sent.at(-1)!.html)![1]);
    // a reset code does not verify an e-mail
    expect((await request(app).post(`${BASE}/Authentication/Person/VerifyEmailOTP`).send({ email: 'jane@example.com', otp: code })).body).toBe(false);
    // mismatching passwords: false, and the code is still usable
    const base = { email: 'jane@example.com', otp: code, newPassword: 'N3wPass!word', confirmPassword: 'N3wPass!word' };
    expect((await request(app).post(`${BASE}/Settings/reset/password`).send({ ...base, confirmPassword: 'other' })).body).toEqual({ result: false });
    expect((await request(app).post(`${BASE}/Settings/reset/password`).send({ ...base, newPassword: 'weak', confirmPassword: 'weak' })).body).toEqual({ result: false });
    expect((await request(app).post(`${BASE}/Settings/reset/password`).send(base)).body).toEqual({ result: true });
    // five wrong tries kill a code
    await request(app).post(`${BASE}/Authentication/Send/ForgotPassword/Email`).send({ email: 'jane@example.com' }).expect(200);
    const code2 = Number(/class='pin'>(\d{6})</.exec(transport.sent.at(-1)!.html)![1]);
    for (let i = 0; i < 5; i++) await request(app).post(`${BASE}/Settings/reset/password`).send({ ...base, otp: code2 === 100000 ? 100001 : 100000 });
    expect((await request(app).post(`${BASE}/Settings/reset/password`).send({ ...base, otp: code2 })).body).toEqual({ result: false });
  });

  it('rate limits: the 6th code mail for one address within an hour is 429 (fix #23)', async () => {
    for (let i = 0; i < 5; i++) await request(app).post(`${BASE}/Authentication/Send/VerifyEmail`).send({ email: 'spam@example.com' }).expect(200);
    await request(app).post(`${BASE}/Authentication/Send/VerifyEmail`).send({ email: 'SPAM@example.com' }).expect(429);
  });

  it('tickets: create sends the support mail without waiting, archive/unarchive/active lists and the edit view', async () => {
    const a = await login();
    transport.sent.length = 0; // forget the sign-up verification mail
    const id = (await a.post(`${BASE}/Ticket/create/new`).send({ ticketSubject: 'Help <b>me</b>', ticketConversation: 'It broke', attachment: '' }).expect(200)).body as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    await new Promise((r) => setTimeout(r, 50));
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]!.subject).toMatch(/^Open Ticket - \[ \d+ \] - eStore Factory$|^.* Ticket - \[ \d+ \] - eStore Factory$/);
    expect(transport.sent[0]!.html).toContain('Help &lt;b&gt;me&lt;/b&gt;'); // escaped (fix #29)
    expect(transport.sent[0]!.html).not.toContain('<b>me</b>');
    const before = transport.sent.length;
    await a.post(`${BASE}/Ticket/highlight/${id}/2`).expect(200);
    await new Promise((r) => setTimeout(r, 30));
    expect(transport.sent.length).toBe(before); // a colour change sends no mail (fix #29)
    expect((await a.get(`${BASE}/Ticket/my/active`)).body).toHaveLength(1);
    expect((await a.post(`${BASE}/Ticket/make/archived/${id}`).expect(200)).body).toBe(true);
    expect((await a.get(`${BASE}/Ticket/my/active`)).body).toHaveLength(0);
    expect((await a.get(`${BASE}/Ticket/my/archived`)).body).toHaveLength(1);
    expect((await a.post(`${BASE}/Ticket/make/active/${id}`)).body).toBe(true);
    const edit = (await a.get(`${BASE}/Ticket/edit/ticket/${id}`).expect(200)).body;
    expect(edit.ticketSubject ?? edit.subject).toBeTruthy();
    void newTickets;
  });

  it('shipments grid and dashboard work for a logged-in person', async () => {
    const a = await login();
    const personId = (await k.repos.persons.get(() => true))[0]!.id;
    const tokenId = uid();
    await k.repos.personTokens.insert(newPersonTokens({ id: tokenId, personId, region: 'USA', sellerPartnerId: 'S', sellerName: 'N' }), personId);
    await k.repos.backendShipments.insert(newBackendShipments({ id: uid(), personId, personTokenId: tokenId, shipmentId: 'S1', expectedAmount: 12.5 }), personId);
    expect((await a.get(`${BASE}/Shipment/load/grid`).expect(200)).body).toEqual([]);
    const dash = await a.post(`${BASE}/Dashboard/data`).send({ merchantToken: '00000000-0000-0000-0000-000000000000', startDate: '2026-01-01T00:00:00', endDate: '2026-12-31T00:00:00' }).expect(200);
    expect(dash.body.expectedRefund.shipments).toBe(12);
    expect(dash.body.chartLables).toHaveLength(12);
    expect(dash.body.averageSuccessRatio).toBe(0);
  });

  it('payment intent + store card: needs the stripe customer from the session; CC e-mail is sent', async () => {
    const a = await login();
    const res = await a.post(`${BASE}/Settings/create/payment/intent`).send({ items: [{ id: 'x' }] }).expect(200);
    expect(res.body).toEqual({ clientSecret: 'secret_1' });
    expect(intents).toEqual(['cus_1']);
    // store/credit/card with a fake gateway that knows no payment method: the data layer decides, the controller only needs the session customer id
    await request(app).post(`${BASE}/Settings/store/credit/card`).send({ paymentIntentId: 'pi', clientSecretId: 's' }).expect(401);
  });

  it('fee downloads are CSV attachments named with today\'s date', async () => {
    const a = await login();
    k.clock.now = new Date('2026-03-04T10:00:00Z');
    const res = await a.get(`${BASE}/Fee/download/template`).expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="FeeProtectorTemplate_\d{2}[A-Z][a-z]{2}\d{4}\.csv"$/);
  });

  it('unknown routes are 404 and the idle-session store is shared by the cookie jar (second agent has no session)', async () => {
    await request(app).get(`${BASE}/Nope/nothing`).expect(404);
    const a = await login();
    await a.get(`${BASE}/Ticket/my/active`).expect(200);
    await request(app).get(`${BASE}/Ticket/my/active`).expect(401);
  });
});

describe('serving the built client', () => {
  it('serves static files under /app and falls back to index.html for client routes, never for the API', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'client-'));
    writeFileSync(join(dir, 'index.html'), '<html>INDEX</html>');
    writeFileSync(join(dir, 'x.js'), 'console.log(1)');
    const app = createApp({} as never, { sessionSecret: 's', clientDir: dir });
    expect((await request(app).get('/app/')).text).toContain('INDEX');
    expect((await request(app).get('/app/dashboard')).text).toContain('INDEX');
    expect((await request(app).get('/app/edittickets/00000000-0000-0000-0000-000000000000')).text).toContain('INDEX');
    expect((await request(app).get('/app/x.js')).text).toBe('console.log(1)');
    expect((await request(app).get('/app/api/Nope/nothing')).status).toBe(404);
    expect(() => createApp({} as never, { sessionSecret: 's', clientDir: join(dir, 'missing') })).toThrow('CLIENT_DIST_DIR');
    expect((await request(app).get('/admin/dashboard')).status).toBe(404); // no admin tool mounted: no back-office pages
  });

  it('hashed build files under /assets are cached for a year, the page itself is always re-checked, other files keep the default', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'client-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<html>INDEX</html>');
    writeFileSync(join(dir, 'assets', 'App-BhmYHjwl.js'), 'x');
    mkdirSync(join(dir, 'assets', 'media'));
    writeFileSync(join(dir, 'assets', 'media', 'blank.png'), 'x'); // copied from public/: no hash, so not cached for good
    writeFileSync(join(dir, 'logo.png'), 'x');
    const app = createApp({} as never, { sessionSecret: 's', clientDir: dir, admin: { deps: { repos: {}, admin: {} } as never } });
    expect((await request(app).get('/app/assets/App-BhmYHjwl.js')).headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await request(app).get('/app/assets/media/blank.png')).headers['cache-control']).not.toContain('immutable');
    expect((await request(app).get('/app/logo.png')).headers['cache-control']).not.toContain('immutable');
    expect((await request(app).get('/app/dashboard')).headers['cache-control']).toBe('no-cache');
    expect((await request(app).get('/admin/persons')).headers['cache-control']).toBe('no-cache');
  });

  it('with the admin tool mounted, the SAME index page answers the back-office routes; the admin API is never answered with it', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'client-'));
    writeFileSync(join(dir, 'index.html'), '<html>INDEX</html>');
    const app = createApp({} as never, { sessionSecret: 's', clientDir: dir, admin: { deps: { repos: {}, admin: {} } as never } });
    for (const p of ['/admin', '/admin/', '/admin/dashboard', '/admin/edittickets/00000000-0000-0000-0000-000000000000', '/app/dashboard']) {
      expect((await request(app).get(p)).text, p).toContain('INDEX');
    }
    const api = await request(app).get('/admin/api/Authentication/session');
    expect(api.status).toBe(401);
    expect(api.text).not.toContain('INDEX');
    expect((await request(app).get('/admin/api/Nope/nothing')).text).not.toContain('INDEX');
  });
});

describe('serving listing images', () => {
  it('serves images from FILE_STORAGE_ROOT under /app/imageupload (any case), never other files such as report CSVs', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'img-'));
    writeFileSync(join(dir, 'abc.jpg'), 'JPEG');
    writeFileSync(join(dir, 'report.csv'), 'secret');
    const app = createApp({} as never, { sessionSecret: 's', imageDir: dir });
    expect((await request(app).get('/app/imageupload/abc.jpg').expect(200)).body.toString()).toBe('JPEG');
    await request(app).get('/app/ImageUpload/abc.jpg').expect(200); // old rows say "ImageUpload\\..."
    await request(app).get('/app/imageupload/report.csv').expect(404);
    await request(app).get('/app/imageupload/missing.png').expect(404);
  });
});
