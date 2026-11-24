import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { newBackendNotifications, newPersonTokens, newPersons } from '../../src/db/schema/entities.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';

const N = `${ADMIN_BASE}/BackendNotification`;

describe.skipIf(!TEST_MYSQL_URL)('admin API: notifications (real MySQL)', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => { await k.reset(); x = makeApps(k); });

  const client = async (name: string) => {
    const id = uid();
    await k.repos.persons.insert(newPersons({ id, name, email: `${id}@c.test`, password: Buffer.alloc(0), isClient: 1 }), id);
    return id;
  };
  const note = async (personId: string, message: string, at: string, over: Partial<ReturnType<typeof newBackendNotifications>> = {}) => {
    k.clock.now = new Date(at);
    const row = newBackendNotifications({ id: uid(), personId, region: 'USA', personTokenId: '00000000-0000-0000-0000-000000000000', notificationId: '7', notificationMessage: message, notificationDate: new Date(at), isDismissed: false, highlightColor: 0, ...over });
    await k.repos.backendNotifications.insertNotification(row);
    return row;
  };

  it.each([['get', 'grid/data'], ['post', `dismiss/${uid()}`], ['post', `highlight/${uid()}/1`]] as const)('%s %s needs an admin session', async (verb, route) => {
    await x.adminAgent()[verb](`${N}/${route}`).send({}).expect(401);
    const c = await x.loginCustomer();
    await c.agent[verb](`${N}/${route}`).send({}).expect(401);
  });
  it('dismiss / highlight are POST only', async () => {
    const { agent } = await x.loginAdmin();
    await agent.get(`${N}/dismiss/${uid()}`).expect(404);
    await agent.get(`${N}/highlight/${uid()}/1`).expect(404);
  });

  it('grid/data: open notifications of every client, newest first, with client and merchant names (merchant empty without a token)', async () => {
    const a = await client('Alpha Co'), b = await client('Beta Co');
    const tokenId = uid();
    await k.repos.personTokens.insert(newPersonTokens({ id: tokenId, personId: b, region: 'USA', sellerPartnerId: 'PX1', sellerName: 'Beta Shop' }), b);
    const tokenNoName = uid();
    await k.repos.personTokens.insert(newPersonTokens({ id: tokenNoName, personId: a, region: 'USA', sellerPartnerId: 'PX2', sellerName: null }), a);
    await note(a, 'first', '2026-03-01T10:00:00Z');
    await note(b, 'second', '2026-03-02T10:00:00Z', { personTokenId: tokenId, highlightColor: 2, notificationId: null });
    await note(a, 'third', '2026-03-03T10:00:00Z', { personTokenId: tokenNoName });
    await note(a, 'dismissed', '2026-03-04T10:00:00Z', { isDismissed: true });
    const gone = await note(a, 'gone', '2026-03-05T10:00:00Z');
    gone.isActive = false; await k.repos.backendNotifications.update(gone, a);
    const { agent } = await x.loginAdmin();
    const list = (await agent.get(`${N}/grid/data`).expect(200)).body as Record<string, unknown>[];
    expect(list.map((r) => [r.notificattionMessage, r.clientName, r.merchantName])).toEqual([
      ['third', 'Alpha Co', 'PX2'], ['second', 'Beta Co', 'Beta Shop (PX1)'], ['first', 'Alpha Co', ''],
    ]);
    expect(list[1]).toMatchObject({ highlightColor: 2, notificationId: '', personTokenId: tokenId, region: 'USA', personId: b, isDismissed: false });
  });

  it('dismiss removes it from the grid (soft: row stays, stamped with the admin); highlight changes only the colour; unknown ids are quiet no-ops', async () => {
    const a = await client('Alpha Co');
    const n1 = await note(a, 'one', '2026-03-01T10:00:00Z'), n2 = await note(a, 'two', '2026-03-02T10:00:00Z');
    const admin = await x.loginAdmin();
    await admin.agent.post(`${N}/dismiss/${n1.id}`).expect(200);
    await admin.agent.post(`${N}/highlight/${n2.id}/3`).expect(200);
    await admin.agent.post(`${N}/dismiss/${uid()}`).expect(200);
    await admin.agent.post(`${N}/highlight/${uid()}/3`).expect(200);
    const rows = await k.repos.backendNotifications.get(() => true);
    expect(rows.find((r) => r.id === n1.id)).toMatchObject({ isDismissed: true, isActive: true, modifiedBy: admin.id });
    expect(rows.find((r) => r.id === n2.id)).toMatchObject({ isDismissed: false, highlightColor: 3, modifiedBy: admin.id });
    expect((await admin.agent.get(`${N}/grid/data`)).body.map((r: { notificattionMessage: string }) => r.notificattionMessage)).toEqual(['two']);
    await admin.agent.post(`${N}/dismiss/not-a-guid`).expect(400);
  });
});
