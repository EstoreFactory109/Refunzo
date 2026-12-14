import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { newPersonCreditCards, newPersonTokens, newPersons } from '../../src/db/schema/entities.js';
import { newAdminBackendPersonsTokenAccessViewModel as grant } from '../../src/admin/models/viewModels.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';

const P = `${ADMIN_BASE}/Person`;

describe.skipIf(!TEST_MYSQL_URL)('admin API: persons, merchants, cards (real MySQL)', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => { await k.reset(); x = makeApps(k); });

  const person = async (name: string, over: Partial<ReturnType<typeof newPersons>> = {}) => {
    const id = uid();
    const row = newPersons({ id, name, email: `${name.toLowerCase().replace(/\W/g, '')}@c.test`, password: Buffer.alloc(0), isClient: 1, ...over });
    await k.repos.persons.insert(row, id); // insert always stamps IsActive = true
    if (over.isActive === false) { row.isActive = false; await k.repos.persons.update(row, id); }
    return id;
  };
  const token = async (personId: string, sellerName: string | null, partner: string, over: Partial<ReturnType<typeof newPersonTokens>> = {}) => {
    const id = uid();
    const row = newPersonTokens({ id, personId, region: 'USA', sellerPartnerId: partner, sellerName, ...over });
    await k.repos.personTokens.insert(row, personId);
    if (over.isActive === false) { row.isActive = false; await k.repos.personTokens.update(row, personId); }
    return id;
  };
  const card = async (personId: string, last4: string) => {
    await k.generic('personCreditCards').insert(newPersonCreditCards({ id: uid(), personId, customerStripeId: 'cus', last4Digits: last4, expiryDate: '1/2030', cardBrand: 'visa', cardCountry: null }), personId);
  };

  const routes = ['clients', 'merchants', 'credit/cards', 'persons'];
  it.each(routes)('GET %s needs an admin session', async (route) => {
    await x.adminAgent().get(`${P}/${route}`).expect(401);
    const c = await x.loginCustomer();
    await c.agent.get(`${P}/${route}`).expect(401); // a customer session is not an admin session
  });
  it('client/token, backend/persons, update/persons: 401 without a session, 403 for a non-IsAdmin user (the first two)', async () => {
    await x.adminAgent().get(`${P}/client/token`).query({ backendPersonId: uid() }).expect(401);
    await x.adminAgent().get(`${P}/backend/persons`).expect(401);
    await x.adminAgent().post(`${P}/update/persons`).send({ id: uid(), isClient: 2 }).expect(401);
    const staff = await x.loginAdmin({ isAdmin: false });
    await staff.agent.get(`${P}/client/token`).query({ backendPersonId: staff.id }).expect(403);
    await staff.agent.get(`${P}/backend/persons`).expect(403);
  });

  it('clients: IsAdmin sees every active client (IsClient 1) by lower-cased name; a non-admin only the granted ones among those (fix ADMIN_QUIRKS 13)', async () => {
    const zed = await person('Zed Co'), amy = await person('amy Co'), inactive = await person('Gone Co', { isActive: false });
    const lapsed = await person('Lapsed Co', { isClient: 3 });
    const boss = await x.loginAdmin({ isAdmin: true });
    expect((await boss.agent.get(`${P}/clients`).expect(200)).body.map((c: { clientName: string }) => c.clientName)).toEqual(['amy Co', 'Zed Co']);
    const staff = await x.loginAdmin({ isAdmin: false });
    expect((await staff.agent.get(`${P}/clients`).expect(200)).body).toEqual([]);
    await x.admin.backendPersonsTokenAccess.storeAccessTokens([
      grant({ id: uid(), backendPersonId: staff.id, personTokenId: uid(), personId: lapsed, permissionGranted: true }),
      grant({ id: uid(), backendPersonId: staff.id, personTokenId: uid(), personId: zed, permissionGranted: true }),
      grant({ id: uid(), backendPersonId: staff.id, personTokenId: uid(), personId: amy, permissionGranted: false }),
      grant({ id: uid(), backendPersonId: staff.id, personTokenId: uid(), personId: inactive, permissionGranted: true }),
    ], staff.id);
    const list = (await staff.agent.get(`${P}/clients`).expect(200)).body as { personId: string; clientName: string }[];
    expect(list.map((c) => c.clientName)).toEqual(['Zed Co']); // inactive (Gone) and non-client (Lapsed) grants are not offered
    expect(list[0]).toMatchObject({ personId: zed, isClient: 1 });
  });

  it('merchants: "Seller (partner)" for active tokens, all for IsAdmin, only granted ones otherwise, by lower-cased name', async () => {
    const a = await person('A Co'), b = await person('B Co');
    const t1 = await token(a, 'Zeta Store', 'P1'), t2 = await token(a, null, 'P2'), t3 = await token(b, 'alpha Shop', 'P3');
    await token(b, 'Dead Shop', 'P4', { isActive: false });
    const boss = await x.loginAdmin({ isAdmin: true });
    const all = (await boss.agent.get(`${P}/merchants`).expect(200)).body as { personId: string; personTokenId: string; merchantName: string; region: string }[];
    expect(all.map((m) => m.merchantName)).toEqual(['alpha Shop (P3)', 'P2', 'Zeta Store (P1)']); // no seller name: the partner id alone (ADMIN_QUIRKS 18)
    expect(all[2]).toMatchObject({ personId: a, personTokenId: t1, region: 'USA' });
    void t2;
    const staff = await x.loginAdmin({ isAdmin: false });
    await x.admin.backendPersonsTokenAccess.storeAccessTokens([
      grant({ id: uid(), backendPersonId: staff.id, personTokenId: t3, personId: b, permissionGranted: true }),
      grant({ id: uid(), backendPersonId: staff.id, personTokenId: t1, personId: a, permissionGranted: false }),
    ], staff.id);
    expect((await staff.agent.get(`${P}/merchants`).expect(200)).body.map((m: { merchantName: string }) => m.merchantName)).toEqual(['alpha Shop (P3)']);
  });

  it('client/token: active tokens of active clients with client name / e-mail, ordered by client, merchant, partner id (fix ADMIN_QUIRKS 14)', async () => {
    const a = await person('Beta Co'), b = await person('alpha Co');
    await token(a, 'S2', 'P9', { isInError: true }); await token(b, 'S1', 'P8'); await token(a, 'S1', 'P7', { isActive: false });
    const off = await person('Off Co', { isActive: false }); await token(off, 'S9', 'P0');
    const boss = await x.loginAdmin({ isAdmin: true });
    const target = await x.seedAdmin();
    const list = (await boss.agent.get(`${P}/client/token`).query({ backendPersonId: target.id }).expect(200)).body as Record<string, unknown>[];
    expect(list.map((t) => `${t.clientName}|${t.merchantName}|${t.sellerPartnerId}`)).toEqual(['alpha Co|S1|P8', 'Beta Co|S2|P9']);
    expect(list[1]).toMatchObject({ backendPersonId: target.id, isInError: true, clientEmail: 'betaco@c.test', region: 'USA' });
    await boss.agent.get(`${P}/client/token`).query({ backendPersonId: 'nope' }).expect(400);
  });

  it('backend/persons: active backend persons by name', async () => {
    await x.seedAdmin({ name: 'Zed' }); await x.seedAdmin({ name: 'Gone', isActive: false });
    const boss = await x.loginAdmin({ name: 'Amy' });
    expect((await boss.agent.get(`${P}/backend/persons`).expect(200)).body.map((p: { name: string }) => p.name)).toEqual(['Amy', 'Zed']);
  });

  it('persons: active persons ordered by IsClient with the distinct last-4 digits of all their cards joined by ", "', async () => {
    const a = await person('A Co', { isClient: 3 }), b = await person('B Co', { isClient: 1 });
    await person('Off Co', { isActive: false });
    await card(a, '4242'); await card(a, '4242'); await card(a, '1111');
    const boss = await x.loginAdmin();
    const list = (await boss.agent.get(`${P}/persons`).expect(200)).body as { id: string; name: string; isClient: number; last4Digits: string; modifiedBy: string }[];
    expect(list.map((p) => [p.name, p.isClient, p.last4Digits])).toEqual([['B Co', 1, ''], ['A Co', 3, '4242, 1111']]);
    expect(list[0]!.id).toBe(b);
  });

  it('update/persons: changes only IsClient (stamped with the ADMIN id), rejects values outside 1..3, ignores unknown ids', async () => {
    const id = await person('A Co');
    const boss = await x.loginAdmin();
    const before = (await k.repos.persons.get((p) => p.id === id))[0]!;
    await boss.agent.post(`${P}/update/persons`).send({ id, name: 'Hacked', email: 'h@x.test', isClient: 2 }).expect(200);
    const after = (await k.repos.persons.get((p) => p.id === id))[0]!;
    expect(after).toMatchObject({ isClient: 2, name: before.name, email: before.email, modifiedBy: boss.id });
    await boss.agent.post(`${P}/update/persons`).send({ id, isClient: 9 }).expect(400);
    await boss.agent.post(`${P}/update/persons`).send({ id: uid(), isClient: 2 }).expect(200);
    expect((await k.repos.persons.get((p) => p.id === id))[0]!.isClient).toBe(2);
  });

  it('reset/client/password: IsAdmin only, strong password only, stores an argon2 hash the client can log in with', async () => {
    const id = await person('A Co');
    await x.adminAgent().post(`${P}/reset/client/password`).send({ personId: id, newPassword: 'Newpass#1' }).expect(401);
    const staff = await x.loginAdmin({ isAdmin: false });
    await staff.agent.post(`${P}/reset/client/password`).send({ personId: id, newPassword: 'Newpass#1' }).expect(403);
    const boss = await x.loginAdmin({ isAdmin: true });
    await boss.agent.post(`${P}/reset/client/password`).send({ personId: id, newPassword: 'weak' }).expect(400);
    await boss.agent.post(`${P}/reset/client/password`).send({ personId: 'nope', newPassword: 'Newpass#1' }).expect(400);
    await boss.agent.post(`${P}/reset/client/password`).send({ personId: uid(), newPassword: 'Newpass#1' }).expect(404);
    await boss.agent.post(`${P}/reset/client/password`).send({ personId: id, newPassword: 'Newpass#1' }).expect(200);
    const row = (await k.repos.persons.get((p) => p.id === id))[0]!;
    expect(row.passwordHash).toMatch(/^\$argon2/);
    expect(row.modifiedBy).toBe(boss.id);
    expect(await k.repos.persons.checkPasswordIsCorrect(row.email!, 'Newpass#1')).toBe(true);
  });

  it('credit/cards: real cards only (blank hidden) with client name, brand / country defaulting to "", ordered by client name', async () => {
    const a = await person('b Co'), b = await person('A Co');
    await card(a, '4242'); await card(b, '1111'); await card(b, '   '); await card(b, '');
    const boss = await x.loginAdmin();
    const list = (await boss.agent.get(`${P}/credit/cards`).expect(200)).body as Record<string, unknown>[];
    expect(list.map((c) => `${c.clientName}|${c.last4Digits}`)).toEqual(['A Co|1111', 'b Co|4242']);
    expect(list[0]).toMatchObject({ expiryDate: '1/2030', cardBrand: 'visa', cardCountry: '', personId: b });
  });
});
