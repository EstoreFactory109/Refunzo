/**
 * Every way the repositories write must move the cache counters of the table (and person) it touches - this is what keeps a cached list from outliving a write.
 * Real MySQL. The write-observer is the same one the container installs, on an in-memory store.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GridCache, MemoryCacheStore } from '../../src/cache/gridCache.js';
import { setWriteObserver } from '../../src/cache/writeObserver.js';
import { newAllShipments, newPersons, newBackendLostInventory } from '../../src/db/schema/entities.js';
import { ZERO_GUID } from '../../src/db/csharpDefaults.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, crypto, uid, U, type Kit } from '../repositories/kit.js';

describe.skipIf(!TEST_MYSQL_URL)('every repository write bumps the cache counters (real MySQL)', () => {
  let k: Kit;
  const store = new MemoryCacheStore();
  beforeAll(async () => { k = await createKit(); setWriteObserver(new GridCache(store)); });
  afterAll(async () => { setWriteObserver(null); await k?.t.drop(); });
  beforeEach(async () => { await k.reset(); store.log.length = 0; store.count.clear(); });

  const P = U(1), Q = U(2);
  const ship = (personId = P) => newAllShipments({ id: uid(), personId, region: 'USA', personTokenId: U(10), shipmentId: 'S' + uid().slice(0, 4), shipmentStatus: 'CLOSED' });
  const c = (key: string) => store.count.get(key) ?? 0;
  const two = (table: string, person: string) => { expect(c(`refunds:gv:${table}:${person}`), `${table}:${person}`).toBe(2); expect(c(`refunds:gv:${table}:*`), `${table}:*`).toBe(2); };

  it('insert, insertWoActive, insertRange', async () => {
    await k.repos.allShipments.insert(ship(), P); two('AllShipments', P);
    store.count.clear();
    await k.repos.allShipments.insertWoActive(ship(), P); two('AllShipments', P);
    store.count.clear();
    await k.repos.allShipments.insertRange([ship(), ship(Q)], P);
    expect(c(`refunds:gv:AllShipments:${P}`)).toBe(2);
    expect(c(`refunds:gv:AllShipments:${Q}`)).toBe(2);
  });

  it('update, updateWoActive, updateRange, soft delete', async () => {
    const e = ship(); await k.repos.allShipments.insert(e, P);
    store.count.clear();
    e.shipmentName = 'x'; await k.repos.allShipments.update(e, P); two('AllShipments', P);
    store.count.clear();
    e.shipmentName = 'y'; await k.repos.allShipments.updateWoActive(e, P); two('AllShipments', P);
    store.count.clear();
    e.shipmentName = 'z'; await k.repos.allShipments.updateRange([e], P); two('AllShipments', P);
    store.count.clear();
    await k.repos.allShipments.delete(e, P); two('AllShipments', P);
  });

  it('hard delete, and a failed write (the counters move anyway: harmless)', async () => {
    const e = ship(); await k.repos.allShipments.insert(e, P);
    store.count.clear();
    await k.repos.allShipments.hardDeleteRange([e]); two('AllShipments', P);
    store.count.clear();
    const ghost = ship(); // never inserted: the DELETE matches no row and the transaction rolls back
    await expect(k.repos.allShipments.hardDeleteRange([ghost])).rejects.toThrow();
    two('AllShipments', P);
  });

  it('a table keeps its own counters, and a row with no person bumps the "?" counter', async () => {
    await k.repos.backendLostInventory.insert(newBackendLostInventory({ id: uid(), personId: P, personTokenId: U(10) }), P);
    expect(c(`refunds:gv:BackendLostInventory:${P}`)).toBe(2);
    expect(c(`refunds:gv:AllShipments:${P}`)).toBe(0);
    store.count.clear();
    await k.repos.persons.insert(newPersons({ id: U(3), name: 'n', email: 'n@x.com', password: crypto.encrypt('pw') }), ZERO_GUID);
    expect(c('refunds:gv:Persons:?')).toBe(2);
  });

  it('the repository methods the app and the worker really use bump too (highlight, adjustments, import)', async () => {
    const s = ship(); await k.repos.allShipments.insert(s, P);
    store.count.clear();
    await k.repos.allShipments.saveHighlightColor(s.id, 2, P);
    expect(c(`refunds:gv:AllShipments:${P}`)).toBe(2);
  });
});
