import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import * as E from '../../src/db/schema/entities.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';
import { newPersons } from '../../src/db/schema/entities.js';

interface Type {
  path: string; idKey: string; updateIdKey: string; label: 'ASIN' | 'FnSKU'; table: keyof typeof import('../../src/db/schema/meta.js').tableMeta;
  make: (id: string, personId: string, tokenId: string, over?: Record<string, unknown>) => Record<string, unknown>;
  /** the grid fields we expect for the row built with `make` and its 12.345 expected amount */
  gridExtra: Record<string, unknown>;
}
const base = (id: string, personId: string, tokenId: string) => ({ id, personId, personTokenId: tokenId, region: 'USA', asin: 'B00ASIN', fnSKU: 'X00FNSKU', expectedAmount: 12.345, reimbursedAmount: 1.005, currency: 'USD', caseId: null, caseStatus: null });
const inv = (f: (o: Record<string, unknown>) => unknown) => (id: string, p: string, t: string, over: Record<string, unknown> = {}) => f({ ...base(id, p, t), referenceId: null, reasonCode: 'R1', disposition: null, discrepancyUnits: null, dateAndTime: new Date('2026-02-01T00:00:00Z'), ...over }) as Record<string, unknown>;
const TYPES: Type[] = [
  { path: 'LostInventory', idKey: 'lostInventoryId', updateIdKey: 'lostInventoryId', label: 'ASIN', table: 'backendLostInventory', gridExtra: { lost: 0, found: 0, reimbursed: 0, discrepancy: 0, sku: 'SKU1' },
    make: (id, p, t, o = {}) => E.newBackendLostInventory({ ...base(id, p, t), sku: 'SKU1', lostUnits: null, foundUnits: null, reimbursedUnits: null, discrepancyUnits: null, ...o }) as never },
  { path: 'DamagedInventory', idKey: 'damagedInventoryId', updateIdKey: 'damagedInventoryId', label: 'FnSKU', table: 'backendDamagedInventory', gridExtra: { referenceId: '', reason: 'R1', disposition: '', discrepancy: 0 }, make: inv((o) => E.newBackendDamagedInventory(o as never)) },
  { path: 'DisposedInventory', idKey: 'disposedInventoryId', updateIdKey: 'disposedInventoryId', label: 'FnSKU', table: 'backendDisposedInventory', gridExtra: { referenceId: '', reason: 'R1', disposition: '', discrepancy: 0 }, make: inv((o) => E.newBackendDisposedInventory(o as never)) },
  { path: 'MissingInventory', idKey: 'missingInventoryId', updateIdKey: 'missingInventoryId', label: 'FnSKU', table: 'backendMissingInventory', gridExtra: { referenceId: '', reason: 'R1', disposition: '', discrepancy: 0 }, make: inv((o) => E.newBackendMissingInventory(o as never)) },
  { path: 'Underpaid', idKey: 'underpaidId', updateIdKey: 'underpaidId', label: 'ASIN', table: 'backendUnderpaid', gridExtra: { reimbursementId: '', reason: 'R1', amountPerUnit: 0, amountActual: 0, sku: 'SKU1' },
    make: (id, p, t, o = {}) => E.newBackendUnderpaid({ ...base(id, p, t), sku: 'SKU1', reimbursementId: null, reasonCode: 'R1', amountPerUnitReimbursed: null, amountPerUnitActual: null, reimbursedUnits: 3, reimbursedDate: null, ...o }) as never },
  { path: 'Fees', idKey: 'feesId', updateIdKey: 'feesId', label: 'ASIN', table: 'backendFees', gridExtra: { quantity: 2, chargedFee: 0, actualFee: 0, differenceInFees: 0 },
    make: (id, p, t, o = {}) => E.newBackendFees({ ...base(id, p, t), sku: 'SKU1', quantity: 2, chargedFee: null, actualFee: null, differenceInFees: null, ...o }) as never },
];

describe.skipIf(!TEST_MYSQL_URL)('admin API: reconciliation grids (Lost / Damaged / Disposed / Missing / Underpaid / Fees; real MySQL)', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => { await k.reset(); x = makeApps(k); });

  const put = async (ty: Type, personId: string, over: Record<string, unknown> = {}) => {
    const id = uid();
    const row = ty.make(id, personId, uid(), over) as never;
    const repo = k.generic(ty.table);
    await repo.insert(row, personId);
    if (over.isActive === false) { (row as { isActive: boolean }).isActive = false; await repo.update(row, personId); }
    return id;
  };
  const rowOf = async (ty: Type, id: string) => (await k.generic<E.BackendFees & Record<string, unknown>>(ty.table).get((r: { id: string }) => r.id === id))[0] as Record<string, unknown>;

  describe.each(TYPES)('$path', (ty) => {
    const P = `${ADMIN_BASE}/${ty.path}`;

    it('every route needs an admin session; highlight is POST only', async () => {
      const id = uid();
      await x.adminAgent().get(`${P}/grid/view/model`).expect(401);
      await x.adminAgent().post(`${P}/update/case/information`).send({}).expect(401);
      await x.adminAgent().post(`${P}/highlight/${id}/1`).expect(401);
      await x.adminAgent().delete(`${P}/delete/${id}`).expect(401);
      const c = await x.loginCustomer();
      await c.agent.get(`${P}/grid/view/model`).expect(401);
      const a = await x.loginAdmin();
      await a.agent.get(`${P}/highlight/${id}/1`).expect(404);
    });

    it('grid: every active row of every client with rounded money and defaults for NULLs; inactive rows are not listed', async () => {
      const p1 = uid(), p2 = uid();
      const a = await put(ty, p1), b = await put(ty, p2);
      await put(ty, p1, { isActive: false });
      const { agent } = await x.loginAdmin();
      const list = (await agent.get(`${P}/grid/view/model`).expect(200)).body as Record<string, unknown>[];
      expect(list.map((r) => r[ty.idKey]).sort()).toEqual([a, b].sort());
      const row = list.find((r) => r[ty.idKey] === a)!;
      expect(row).toMatchObject({ personId: p1, expectedAmount: 12.35, reimbursedAmount: 1, caseId: null, caseStatus: null, highlightColor: 0, ...ty.gridExtra });
      expect(row.personTokenId).toBeTruthy();
    });

    it('a data-only person (eStore Factory fetches only, never started Refunzo) is not listed', async () => {
      const client = uid(), dataOnly = uid();
      await k.repos.persons.insert(newPersons({ id: dataOnly, name: 'D', email: `${dataOnly}@example.com`, password: Buffer.from('x'), dataOnly: true }), dataOnly);
      const a = await put(ty, client);
      await put(ty, dataOnly);
      const { agent } = await x.loginAdmin();
      const list = (await agent.get(`${P}/grid/view/model`).expect(200)).body as Record<string, unknown>[];
      expect(list.map((r) => r[ty.idKey])).toEqual([a]);
    });

    it('update/case/information: stores the case, stamps the admin and tells the client; wording follows the status', async () => {
      const p = uid();
      const id = await put(ty, p);
      const admin = await x.loginAdmin();
      const send = (caseId: string | null, caseStatus: string | null, reimbursedAmount: number | null) =>
        admin.agent.post(`${P}/update/case/information`).send({ [ty.updateIdKey]: id, caseId, caseStatus, reimbursedAmount }).expect(200);
      const name = ty.label === 'ASIN' ? 'B00ASIN' : 'X00FNSKU';
      await send('CASE-1', 'Open', null);
      expect(await rowOf(ty, id)).toMatchObject({ caseId: 'CASE-1', caseStatus: 'Open', reimbursedAmount: null, modifiedBy: admin.id });
      expect((await rowOf(ty, id)).caseLastSavedOn).toBeInstanceOf(Date);
      await send('CASE-1', 'Pending', 5);
      await send('CASE-1', 'Resolved', 12.5);
      const notes = (await k.repos.notifications.get((n) => n.personId === p)).sort((a, b) => a.notificationMessage!.localeCompare(b.notificationMessage!));
      expect(notes.map((n) => n.notificationMessage)).toEqual([
        `A case with this Id is resolved for ${ty.label}: ${name}. You got 12.50${ty.table === 'backendFees' ? '' : ' USD'} refund.`, // 2 decimals + currency (Fees has none)
        `A case with this Id is updated for ${ty.label}: ${name}.`,
        `A new case with this Id has been opened for ${ty.label}: ${name}`,
      ]);
      expect(notes[0]).toMatchObject({ backendPersonId: admin.id, region: 'USA', notificationId: 'CASE-1', highlightColor: 1, isDismissed: false });
      expect(notes[0]!.personTokenId).toBe((await rowOf(ty, id)).personTokenId);
    });

    it('update/case/information: an unknown / inactive row does nothing (no notification)', async () => {
      const p = uid();
      const gone = await put(ty, p, { isActive: false });
      const admin = await x.loginAdmin();
      for (const target of [uid(), gone]) await admin.agent.post(`${P}/update/case/information`).send({ [ty.updateIdKey]: target, caseId: 'C', caseStatus: 'Open', reimbursedAmount: 1 }).expect(200);
      expect(await k.repos.notifications.get(() => true)).toHaveLength(0);
      await admin.agent.post(`${P}/update/case/information`).send({ caseId: 'C', caseStatus: 'Open' }).expect(200); // missing id = zero Guid: nothing found
      await admin.agent.post(`${P}/update/case/information`).send({ [ty.updateIdKey]: gone, caseId: 'C', caseStatus: 'open-ish' }).expect(400); // status validated (ADMIN_QUIRKS 20)
    });

    it('highlight sets the colour; delete is a soft delete that removes the row from the grid', async () => {
      const p = uid();
      const id = await put(ty, p), other = await put(ty, p);
      const admin = await x.loginAdmin();
      await admin.agent.post(`${P}/highlight/${id}/3`).expect(200);
      expect(await rowOf(ty, id)).toMatchObject({ highlightColor: 3, modifiedBy: admin.id });
      await admin.agent.delete(`${P}/delete/${id}`).expect(200);
      expect(await rowOf(ty, id)).toMatchObject({ isActive: false, modifiedBy: admin.id });
      const list = (await admin.agent.get(`${P}/grid/view/model`).expect(200)).body as Record<string, unknown>[];
      expect(list.map((r) => r[ty.idKey])).toEqual([other]);
      await admin.agent.delete(`${P}/delete/${uid()}`).expect(200);
      await admin.agent.post(`${P}/highlight/${uid()}/2`).expect(200);
      await admin.agent.delete(`${P}/delete/nope`).expect(400);
    });
  });

  it('LostInventory grid hides rows without an expected amount > 0 (the other types list them)', async () => {
    const lost = TYPES[0]!, damaged = TYPES[1]!;
    const p = uid();
    const shown = await put(lost, p), zero = await put(lost, p, { expectedAmount: 0 }), none = await put(lost, p, { expectedAmount: null });
    const d = await put(damaged, p, { expectedAmount: 0 });
    const { agent } = await x.loginAdmin();
    const l = (await agent.get(`${ADMIN_BASE}/LostInventory/grid/view/model`)).body as Record<string, unknown>[];
    expect(l.map((r) => r.lostInventoryId)).toEqual([shown]);
    expect(l.map((r) => r.lostInventoryId)).not.toContain(zero);
    expect(l.map((r) => r.lostInventoryId)).not.toContain(none);
    expect(((await agent.get(`${ADMIN_BASE}/DamagedInventory/grid/view/model`)).body as Record<string, unknown>[]).map((r) => r.damagedInventoryId)).toEqual([d]);
  });
});
