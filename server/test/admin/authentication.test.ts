import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';

const A = `${ADMIN_BASE}/Authentication`;

describe.skipIf(!TEST_MYSQL_URL)('admin API: authentication (real MySQL)', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => { await k.reset(); x = makeApps(k); });

  it('login: right password starts the admin session cookie (own name, path /admin), wrong / unknown answers the zero id', async () => {
    const acc = await x.seedAdmin({ email: 'ada@admin.test', password: 'Adm1n!pass', isAdmin: true });
    const a = x.adminAgent();
    const bad = await a.post(`${A}/perform/login`).send({ email: 'ada@admin.test', password: 'nope', rememberMe: false }).expect(200);
    expect(bad.body.personId).toBe('00000000-0000-0000-0000-000000000000');
    expect(bad.headers['set-cookie']).toBeUndefined();
    const ok = await a.post(`${A}/perform/login`).send({ email: 'ADA@admin.test', password: 'Adm1n!pass', rememberMe: false }).expect(200);
    expect(ok.body).toEqual({ personId: acc.id, name: 'Ada Admin', email: 'ada@admin.test', isAdmin: true });
    const cookie = String(ok.headers['set-cookie']);
    expect(cookie).toContain('.Refunds.Admin.Session=');
    expect(cookie).toContain('Path=/admin');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).not.toContain('.AspNetCore.Session');
    expect((await a.get(`${A}/session`).expect(200)).body).toMatchObject({ personId: acc.id, isAdmin: true });
  });

  it('a deactivated account cannot sign in (the original never checked IsActive)', async () => {
    const acc = await x.seedAdmin({ isActive: false });
    const res = await x.adminAgent().post(`${A}/perform/login`).send({ email: acc.email, password: acc.password, rememberMe: false }).expect(200);
    expect(res.body.personId).toBe('00000000-0000-0000-0000-000000000000');
  });

  it('login is rate-limited per ip + e-mail', async () => {
    const a = x.adminAgent();
    for (let i = 0; i < 10; i++) await a.post(`${A}/perform/login`).send({ email: 'x@y.test', password: 'bad', rememberMe: false }).expect(200);
    await a.post(`${A}/perform/login`).send({ email: 'x@y.test', password: 'bad', rememberMe: false }).expect(429);
  });

  it('session / logout: 401 before login and after logout; the server session is really gone', async () => {
    const { agent } = await x.loginAdmin();
    await agent.get(`${A}/session`).expect(200);
    await agent.post(`${A}/logout`).expect(200);
    await agent.get(`${A}/session`).expect(401);
    await x.adminAgent().get(`${A}/session`).expect(401);
  });

  it('an old AES-only account still signs in once and is upgraded to a hash', async () => {
    const id = uid();
    const { newBackendPersons } = await import('../../src/db/schema/entities.js');
    const { crypto } = await import('../repositories/kit.js');
    await x.admin.backendPersons.insert(newBackendPersons({ id, name: 'Old', email: 'old@admin.test', password: crypto.encrypt('Old!passw0rd'), isAdmin: false }), id);
    const res = await x.adminAgent().post(`${A}/perform/login`).send({ email: 'old@admin.test', password: 'Old!passw0rd', rememberMe: false }).expect(200);
    expect(res.body.personId).toBe(id);
    const row = (await x.admin.backendPersons.getByPersonId(id))!;
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.password.length).toBe(0);
  });

  it('change password: needs the session, the current password and the strength rule; password/correct is a POST', async () => {
    const { agent, email } = await x.loginAdmin({ password: 'Adm1n!pass' });
    await x.adminAgent().post(`${A}/change/password`).send({ existingPassword: 'Adm1n!pass', newPassword: 'New!passw0rd', confirmPassword: 'New!passw0rd' }).expect(401);
    expect((await agent.post(`${A}/password/correct`).send({ password: 'Adm1n!pass' })).body.result).toBe(true);
    expect((await agent.post(`${A}/password/correct`).send({ password: 'zzz' })).body.result).toBe(false);
    await agent.get(`${A}/password/correct`).query({ pass: 'x' }).expect(404); // the old GET with the password in the URL is gone
    const weak = await agent.post(`${A}/change/password`).send({ existingPassword: 'Adm1n!pass', newPassword: 'weak', confirmPassword: 'weak' }).expect(200);
    expect(weak.body.result).toBe(false);
    const wrongOld = await agent.post(`${A}/change/password`).send({ existingPassword: 'bad', newPassword: 'New!passw0rd', confirmPassword: 'New!passw0rd' }).expect(200);
    expect(wrongOld.body.result).toBe(false);
    const ok = await agent.post(`${A}/change/password`).send({ existingPassword: 'Adm1n!pass', newPassword: 'New!passw0rd', confirmPassword: 'New!passw0rd' }).expect(200);
    expect(ok.body.result).toBe(true);
    await x.adminAgent().post(`${A}/perform/login`).send({ email, password: 'New!passw0rd', rememberMe: false }).expect(200).then((r: { body: { personId: string } }) => expect(r.body.personId).not.toBe('00000000-0000-0000-0000-000000000000'));
  });

  it('forgot password -> OTP mail -> reset; the code works once, only for the admin reset, and dies after 5 wrong tries', async () => {
    const acc = await x.seedAdmin({ email: 'ada@admin.test', name: 'Ada Admin' });
    const a = x.adminAgent();
    expect((await a.post(`${A}/Send/ForgotPassword/Email`).send({ email: 'nobody@admin.test' }).expect(200)).body).toBe(true); // same answer for unknown e-mails (ADMIN_QUIRKS 6) ...
    expect(x.transport.sent).toHaveLength(0); // ... but no mail goes out
    expect((await a.post(`${A}/Send/ForgotPassword/Email`).send({ email: 'ada@admin.test' }).expect(200)).body).toBe(true);
    const mail = x.transport.sent.at(-1)!;
    const code = Number(/class='pin'>(\d{6})</.exec(mail.html)![1]);
    const body = (otp: number, pw = 'Reset!passw0rd') => ({ email: 'ada@admin.test', otp, newPassword: pw, confirmPassword: pw });
    expect((await a.post(`${A}/reset/password`).send(body(code + 1 > 999999 ? 100000 : code + 1)).expect(200)).body.result).toBe(false);
    expect((await a.post(`${A}/reset/password`).send({ ...body(code), confirmPassword: 'different' }).expect(200)).body.result).toBe(false);
    expect((await a.post(`${A}/reset/password`).send(body(code, 'weak')).expect(200)).body.result).toBe(false);
    expect((await a.get(`${A}/session`)).status).toBe(401); // a reset does not sign anybody in
    expect((await a.post(`${A}/reset/password`).send(body(code)).expect(200)).body.result).toBe(true);
    expect((await a.post(`${A}/reset/password`).send(body(code)).expect(200)).body.result).toBe(false); // consumed
    const res = await a.post(`${A}/perform/login`).send({ email: 'ada@admin.test', password: 'Reset!passw0rd', rememberMe: false }).expect(200);
    expect(res.body.personId).toBe(acc.id);
  });

  it('a customer verify / reset code does not reset an admin password (separate OTP namespace)', async () => {
    await x.seedAdmin({ email: 'both@x.test' });
    await x.otp.store('reset', 'both@x.test', 123456, 60_000);
    const res = await x.adminAgent().post(`${A}/reset/password`).send({ email: 'both@x.test', otp: 123456, newPassword: 'Reset!passw0rd', confirmPassword: 'Reset!passw0rd' }).expect(200);
    expect(res.body.result).toBe(false);
  });

  it('profile: reads and updates the SIGNED-IN account only (a foreign id in the body is ignored)', async () => {
    const { agent, id } = await x.loginAdmin({ email: 'ada@admin.test' });
    const other = await x.seedAdmin({ email: 'bob@admin.test', name: 'Bob' });
    expect((await agent.get(`${A}/get/profile`).expect(200)).body).toMatchObject({ id, email: 'ada@admin.test' });
    await agent.post(`${A}/update/profile`).send({ id: other.id, name: 'Hacked', email: 'hacked@x.test', isAdmin: false }).expect(200);
    expect((await x.admin.backendPersons.getByPersonId(other.id))!.email).toBe('bob@admin.test');
    expect((await x.admin.backendPersons.getByPersonId(id))!).toMatchObject({ name: 'Hacked', email: 'hacked@x.test' });
    await x.adminAgent().post(`${A}/update/profile`).send({ name: 'n', email: 'e@x.test' }).expect(401);
  });

  it('token access: IsAdmin only; save upserts per (backend person, token) and the list reads the grants back', async () => {
    const boss = await x.loginAdmin({ isAdmin: true });
    const staff = await x.loginAdmin({ isAdmin: false });
    const target = await x.seedAdmin({ isAdmin: false });
    const grants = [{ id: uid(), backendPersonId: target.id, personTokenId: uid(), personId: uid(), permissionGranted: true }]; // the JSON body may omit the display fields
    await staff.agent.post(`${A}/token/save/access`).send(grants).expect(403);
    await staff.agent.get(`${A}/token/access`).query({ backendPersonId: target.id }).expect(403);
    await x.adminAgent().get(`${A}/token/access`).query({ backendPersonId: target.id }).expect(401);
    await boss.agent.post(`${A}/token/save/access`).send(grants).expect(200);
    await boss.agent.post(`${A}/token/save/access`).send([{ ...grants[0], permissionGranted: false }]).expect(200);
    const list = (await boss.agent.get(`${A}/token/access`).query({ backendPersonId: target.id }).expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ backendPersonId: target.id, personTokenId: grants[0]!.personTokenId, permissionGranted: false });
  });

  it('GET lists active backend persons by name (used by the access page)', async () => {
    await x.seedAdmin({ name: 'Zed' });
    await x.seedAdmin({ name: 'Amy', isActive: false });
    const me = await x.loginAdmin({ name: 'Bea' });
    expect(me.id).toBeTruthy();
    // listed through the repository here; the HTTP route lives in the person controller
    expect((await x.admin.backendPersons.getAllBackendPersons()).map((p: { name: string }) => p.name)).toEqual(['Bea', 'Zed']);
  });
});
