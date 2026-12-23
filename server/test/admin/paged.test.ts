/** The back-office lists answer a page when asked with `?page=`; permissions apply before anything is paged or cached. Real MySQL. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import * as E from '../../src/db/schema/entities.js';
import { newAdminBackendPersonsTokenAccessViewModel as grant } from '../../src/admin/models/viewModels.js';
import { GridCache, MemoryCacheStore } from '../../src/cache/gridCache.js';
import { setWriteObserver } from '../../src/cache/writeObserver.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';

describe.skipIf(!TEST_MYSQL_URL)('admin paged lists (real MySQL)', () => {
  let k: Kit, x: Apps, cache: GridCache;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { setWriteObserver(null); await k?.t.drop(); });

  interface Client { id: string; token: string }
  let A: Client, B: Client;
  const lostRows = 12;
  const makeClient = async (name: string): Promise<Client> => {
    const id = uid(), token = uid();
    await k.repos.persons.insert(E.newPersons({ id, name, email: `${name}@c.test`, password: Buffer.alloc(0), isClient: 1 }), id);
    await k.repos.personTokens.insert(E.newPersonTokens({ id: token, personId: id, region: 'USA', sellerPartnerId: `P-${name}`, sellerName: `${name} Shop` }), id);
    for (let i = 1; i <= lostRows; i++) {
      await k.generic('backendLostInventory').insert(E.newBackendLostInventory({ id: uid(), personId: id, personTokenId: token, region: 'USA', sku: 'S', fnSKU: `FN-${name}-${String(i).padStart(2, '0')}`, asin: `AS-${i}`, expectedAmount: 10 + i, currency: 'USD', lostUnits: i }) as never, id);
    }
    return { id, token };
  };
  beforeEach(async () => {
    await k.reset();
    cache = new GridCache(new MemoryCacheStore());
    setWriteObserver(cache);
    x = makeApps(k, { cache });
    k.clock.now = new Date('2026-03-10T12:00:00Z');
    A = await makeClient('Alpha'); B = await makeClient('Beta');
  });
  const page = async (agent: Awaited<ReturnType<Apps['loginAdmin']>>['agent'], path: string, qs = '') => (await agent.get(`${ADMIN_BASE}/${path}?${qs}`).expect(200)).body;

  it('without `page` the old bare array; with it a page of the same list, and the client / merchant pre-filter works as the page always did', async () => {
    const { agent } = await x.loginAdmin();
    const all = await page(agent, 'LostInventory/grid/view/model');
    expect(all).toHaveLength(2 * lostRows);
    const p = await page(agent, 'LostInventory/grid/view/model', 'page=2&pageSize=5');
    expect(p).toMatchObject({ total: 24, unfiltered: 24, page: 2, pageSize: 5 });
    expect(p.rows).toEqual(all.slice(5, 10));
    const a = await page(agent, 'LostInventory/grid/view/model', `page=1&pageSize=25&personId=${A.id.toUpperCase()}`);
    expect(a).toMatchObject({ total: lostRows, unfiltered: lostRows });
    expect(a.rows.every((r: { personId: string }) => r.personId === A.id)).toBe(true);
    const merchantAlone = await page(agent, 'LostInventory/grid/view/model', `page=1&pageSize=5&personTokenId=${A.token}`);
    expect(merchantAlone.total).toBe(24); // a merchant alone is ignored (ReconciliationPage OnReadData)
    const both = await page(agent, 'LostInventory/grid/view/model', `page=1&pageSize=5&personId=${B.id}&personTokenId=${B.token}&sort=lost&dir=desc`);
    expect(both.total).toBe(lostRows);
    expect(both.rows.map((r: { lost: number }) => r.lost)).toEqual([12, 11, 10, 9, 8]);
    const found = await page(agent, 'LostInventory/grid/view/model', 'page=1&pageSize=25&f.fnSKU=fn-beta-1');
    expect(found.rows.map((r: { fnSKU: string }) => r.fnSKU).sort()).toEqual(['FN-Beta-10', 'FN-Beta-11', 'FN-Beta-12']);
  });

  it('permissions come first: a user without IsAdmin pages only the granted client, in every list, and never gets another user\'s cached list', async () => {
    const staff = await x.loginAdmin({ isAdmin: false });
    await x.admin.backendPersonsTokenAccess.storeAccessTokens([grant({ id: uid(), backendPersonId: staff.id, personTokenId: A.token, personId: A.id, permissionGranted: true })], staff.id);
    const boss = await x.loginAdmin();
    const forBoss = await page(boss.agent, 'LostInventory/grid/view/model', 'page=1&pageSize=5');
    expect(forBoss.total).toBe(24);
    const forStaff = await page(staff.agent, 'LostInventory/grid/view/model', 'page=1&pageSize=5');
    expect(forStaff.total).toBe(lostRows);
    expect(forStaff.rows.every((r: { personId: string }) => r.personId === A.id)).toBe(true);
    expect((await page(staff.agent, 'Person/persons', 'page=1')).rows.map((r: { name: string }) => r.name)).toEqual(['Alpha']);
    // a different grant gives a different list (the cache key carries the scope)
    await x.admin.backendPersonsTokenAccess.storeAccessTokens([grant({ id: uid(), backendPersonId: staff.id, personTokenId: B.token, personId: B.id, permissionGranted: true })], staff.id);
    expect((await page(staff.agent, 'LostInventory/grid/view/model', 'page=1&pageSize=5')).total).toBe(24);
  });

  it('the reconciliation lists are paged by SQL, never cached (ADMIN_QUIRKS 27); a case update through the API shows on the very next page; the real-time lists are not cached either', async () => {
    const { agent } = await x.loginAdmin();
    const stats = () => ({ ...cache.stats });
    const before = stats();
    const first = await page(agent, 'LostInventory/grid/view/model', 'page=1&pageSize=25&personId=' + A.id);
    await page(agent, 'LostInventory/grid/view/model', 'page=2&pageSize=5');
    await page(agent, 'Shipment/grid/view/model', 'page=1&pageSize=5');
    expect(stats()).toEqual(before); // no cache read, no cache write
    const target = first.rows.find((r: { fnSKU: string }) => r.fnSKU === 'FN-Alpha-01');
    expect(target.caseStatus ?? '').toBe('');
    await agent.post(`${ADMIN_BASE}/LostInventory/update/case/information`).send({ lostInventoryId: target.lostInventoryId, caseId: '777', caseStatus: 'Open', reimbursedAmount: 3 }).expect(200);
    const after = await page(agent, 'LostInventory/grid/view/model', 'page=1&pageSize=25&personId=' + A.id);
    expect(after.rows.find((r: { fnSKU: string }) => r.fnSKU === 'FN-Alpha-01')).toMatchObject({ caseId: '777', caseStatus: 'Open', reimbursedAmount: 3 });
    // tickets / persons / notifications / cards are read live
    const misses = stats().misses;
    await page(agent, 'Person/persons', 'page=1'); await page(agent, 'Person/credit/cards', 'page=1'); await page(agent, 'BackendNotification/grid/data', 'page=1');
    await page(agent, 'Ticket/my/active', 'page=1'); await page(agent, 'Ticket/my/archived', 'page=1');
    expect(stats().misses).toBe(misses);
  });

  it('bad query parameters are 400; the Action column of the Persons list cannot be searched (searchable:false) but is filterable', async () => {
    const { agent } = await x.loginAdmin();
    await agent.get(`${ADMIN_BASE}/LostInventory/grid/view/model?page=1&sort=nope`).expect(400);
    await agent.get(`${ADMIN_BASE}/Person/persons?page=1&pageSize=3`).expect(400);
    await agent.get(`${ADMIN_BASE}/Person/persons?page=1&f.isClient=1`).expect(200);
  });
});
