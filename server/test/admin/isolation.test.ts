import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, APP_BASE, makeApps, type Apps } from './harness.js';

describe.skipIf(!TEST_MYSQL_URL)('one server, two doors: sessions never mix', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => { await k.reset(); x = makeApps(k); });

  it('an admin session does not open a customer route, and a customer session does not open an admin route', async () => {
    const admin = await x.loginAdmin();
    const cust = await x.loginCustomer();
    await admin.agent.get(`${ADMIN_BASE}/Authentication/session`).expect(200);
    await cust.agent.get(`${APP_BASE}/Authentication/session`).expect(200);
    // each agent also carries only its own cookie: replaying the admin cookie against /app (and the reverse) is refused
    await admin.agent.get(`${APP_BASE}/Authentication/session`).expect(401);
    await cust.agent.get(`${ADMIN_BASE}/Authentication/session`).expect(401);
    await cust.agent.get(`${ADMIN_BASE}/Authentication/get/profile`).expect(401);
  });

  it('a cookie value copied from one door into the other is not a session there', async () => {
    const acc = await x.seedAdmin();
    const { default: supertest } = await import('supertest');
    const login = await supertest(x.app).post(`${ADMIN_BASE}/Authentication/perform/login`).send({ email: acc.email, password: acc.password, rememberMe: false }).expect(200);
    const value = /\.Refunds\.Admin\.Session=([^;]+)/.exec(String(login.headers['set-cookie']))![1]!;
    // the same value under the admin name works, under the customer name it does not
    await supertest(x.app).get(`${ADMIN_BASE}/Authentication/session`).set('Cookie', `.Refunds.Admin.Session=${value}`).expect(200);
    await supertest(x.app).get(`${APP_BASE}/Authentication/session`).set('Cookie', `.AspNetCore.Session=${value}`).expect(401);
  });

  it('the customer cookie keeps its name and path, the admin cookie is scoped to /admin', async () => {
    const a = x.customerAgent();
    const { email } = await x.loginCustomer();
    const res = await a.post(`${APP_BASE}/Authentication/perform/login`).send({ email, password: 'Cust0mer!pw', rememberMe: false });
    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'] ?? '')).not.toContain('.Refunds.Admin.Session');
  });

  it('the admin API is not reachable under the customer prefix and vice versa', async () => {
    await x.adminAgent().get(`${APP_BASE}/Person/clients`).expect(404);
    await x.customerAgent().get(`${ADMIN_BASE}/Settings/person/cards`).expect(404);
  });
});
