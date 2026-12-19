import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { newAmazonRegions, newBackendShipments, newPersons, newShipmentUploads } from '../../src/db/schema/entities.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';

const S = `${ADMIN_BASE}/Shipment`;
const INVOICE = 'Invoices / Proof of Ownership', BOL = 'Proof of Delivery / Bill of Lading';

describe.skipIf(!TEST_MYSQL_URL)('admin API: shipments (real MySQL)', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => {
    await k.reset(); x = makeApps(k);
    await k.generic('amazonRegions').insert(newAmazonRegions({ id: uid(), region: 'USA', visibleName: 'United States', sellerCentralUrl: 'https://sellercentral.amazon.com', apiEndpoint: 'x', marketPlaceId: 'M', requestSignedBy: 'NA' }), uid());
  });

  const shipment = async (personId: string, shipmentId: string, over: Partial<ReturnType<typeof newBackendShipments>> = {}) => {
    const id = uid(), tokenId = uid();
    const row = newBackendShipments({ id, personId, personTokenId: tokenId, region: 'USA', shipmentId, shipmentName: `name-${shipmentId}`, shippedQuantity: 10, locatedQuantity: 7, discrepancyQuantity: 3, expectedAmount: 12.345, currency: 'USD', reimbursedAmount: null, ...over });
    await k.repos.backendShipments.insert(row, personId);
    if (over.isActive === false) { row.isActive = false; await k.repos.backendShipments.update(row, personId); }
    return { id, tokenId };
  };
  const upload = async (personId: string, shipmentId: string, type: string, name: string, data = 'bytes') => {
    const id = uid();
    await k.repos.shipmentUploads.insert(newShipmentUploads({ id, personId, allShipmentId: uid(), region: 'USA', personTokenId: uid(), shipmentId, documentType: type, originalFileName: name, documentData: Buffer.from(data) }), personId);
    return id;
  };
  const row = async (id: string) => (await k.repos.backendShipments.get((r) => r.id === id))[0]!;

  it.each([['get', 'grid/view/model'], ['get', `download/file/${uid()}`], ['post', 'update/case/information'], ['post', 'highlight/S1/1'], ['delete', 'delete/S1']] as const)('%s %s needs an admin session', async (verb, route) => {
    await x.adminAgent()[verb](`${S}/${route}`).send({}).expect(401);
    const c = await x.loginCustomer();
    await c.agent[verb](`${S}/${route}`).send({}).expect(401);
  });
  it('a data-only person\'s shipments are not listed', async () => {
    const client = uid(), dataOnly = uid();
    await k.repos.persons.insert(newPersons({ id: dataOnly, name: 'D', email: `${dataOnly}@example.com`, password: Buffer.from('x'), dataOnly: true }), dataOnly);
    const a = await shipment(client, 'FBA1');
    await shipment(dataOnly, 'FBA2');
    const { agent } = await x.loginAdmin();
    const list = (await agent.get(`${S}/grid/view/model`).expect(200)).body as Record<string, unknown>[];
    expect(list.map((r) => r.personTokenId)).toEqual([a.tokenId]);
  });
  it('highlight is POST only', async () => {
    const { agent } = await x.loginAdmin();
    await agent.get(`${S}/highlight/S1/1`).expect(404);
  });

  it('grid: all clients, rounded money, seller-central URL by region, files per shipment AND client (no blobs), inactive rows hidden', async () => {
    const p1 = uid(), p2 = uid();
    const a = await shipment(p1, 'FBA1', { reimbursedAmount: 2.675, caseId: 'C-1', caseStatus: 'Open' });
    const b = await shipment(p2, 'FBA1', { region: 'ZZZ', expectedAmount: null });
    await shipment(p1, 'FBA9', { isActive: false });
    const f1 = await upload(p1, 'FBA1', INVOICE, 'inv.pdf'), f2 = await upload(p1, 'FBA1', BOL, 'bol.pdf'), f3 = await upload(p2, 'FBA1', INVOICE, 'other-client.pdf');
    await upload(p1, 'FBA1', 'Something else', 'x.bin');
    const { agent } = await x.loginAdmin();
    const list = (await agent.get(`${S}/grid/view/model`).expect(200)).body as Record<string, unknown>[];
    expect(list).toHaveLength(2);
    const r1 = list.find((r) => r.personTokenId === a.tokenId)!, r2 = list.find((r) => r.personTokenId === b.tokenId)!;
    expect(r1).toMatchObject({ personId: p1, shipmentId: 'FBA1', shipmentName: 'name-FBA1', shippedQuantity: 10, locatedQuantity: 7, discrepancyQuantity: 3, expectedAmount: 12.35, currency: 'USD',
      reimbursedAmount: 2.68, caseId: 'C-1', caseStatus: 'Open', highlightColor: 0, sellerCentralUrl: 'https://sellercentral.amazon.com' });
    expect(r1.invoiceFiles).toEqual([{ fileName: 'inv.pdf', fileGuid: f1 }]);
    expect(r1.bolFiles).toEqual([{ fileName: 'bol.pdf', fileGuid: f2 }]);
    expect(r2).toMatchObject({ expectedAmount: 0, reimbursedAmount: null, sellerCentralUrl: '' });
    expect(r2.invoiceFiles).toEqual([{ fileName: 'other-client.pdf', fileGuid: f3 }]);
    expect(r2.bolFiles).toEqual([]);
  });

  it('download/file: the stored bytes with the original name; unknown id is 404', async () => {
    const p = uid();
    const id = await upload(p, 'FBA1', INVOICE, 'inv 1.pdf', 'PDF-BYTES');
    const { agent } = await x.loginAdmin();
    const res = await agent.get(`${S}/download/file/${id}`).buffer(true).parse((r, cb) => { const ch: Buffer[] = []; r.on('data', (d: Buffer) => ch.push(d)); r.on('end', () => cb(null, Buffer.concat(ch))); }).expect(200);
    expect(res.body.toString()).toBe('PDF-BYTES');
    expect(res.headers['content-type']).toMatch(/application\/octet-stream/);
    expect(res.headers['content-disposition']).toContain('inv');
    await agent.get(`${S}/download/file/${uid()}`).expect(404);
  });

  it('update/case/information: stores the case, stamps the admin, notifies the client; wording per status, amount with 2 decimals + currency (ADMIN_QUIRKS 20)', async () => {
    const p = uid();
    const a = await shipment(p, 'FBA1');
    const admin = await x.loginAdmin();
    const send = (caseStatus: string | null, reimbursedAmount: number | null) =>
      admin.agent.post(`${S}/update/case/information`).send({ shipmentId: 'FBA1', personTokenId: a.tokenId, caseId: 'CASE-9', caseStatus, reimbursedAmount }).expect(200);
    await send('Open', null); await send('Pending', 1); await send('Resolved', 7.5);
    expect(await row(a.id)).toMatchObject({ caseId: 'CASE-9', caseStatus: 'Resolved', reimbursedAmount: 7.5, modifiedBy: admin.id });
    expect((await row(a.id)).caseLastSavedOn).toBeInstanceOf(Date);
    const msgs = (await k.repos.notifications.get((n) => n.personId === p)).map((n) => n.notificationMessage).sort();
    expect(msgs).toEqual([
      'A case with this Id is resolved for Shipment Id: FBA1. You got 7.50 USD refund.',
      'A case with this Id is updated for Shipment Id: FBA1.',
      'A new case with this Id has been opened for Shipment Id: FBA1',
    ]);
    const n = (await k.repos.notifications.get((q) => q.personId === p))[0]!;
    expect(n).toMatchObject({ backendPersonId: admin.id, region: 'USA', personTokenId: a.tokenId, notificationId: 'CASE-9', highlightColor: 1, isDismissed: false });
  });

  it('a ShipmentId shared by two clients: personTokenId picks the right one and is required (fix ADMIN_QUIRKS 22)', async () => {
    const p1 = uid(), p2 = uid();
    const a = await shipment(p1, 'SAME'), b = await shipment(p2, 'SAME');
    const [first] = [a, b].sort((m, n) => (m.id < n.id ? -1 : 1));
    const admin = await x.loginAdmin();
    await admin.agent.post(`${S}/update/case/information`).send({ shipmentId: 'SAME', personTokenId: b.tokenId, caseId: 'C-B', caseStatus: 'Open', reimbursedAmount: null }).expect(200);
    expect(await row(b.id)).toMatchObject({ caseId: 'C-B' });
    expect((await row(a.id)).caseId).toBeNull();
    await admin.agent.post(`${S}/highlight/SAME/2`).query({ personTokenId: a.tokenId }).expect(200);
    expect((await row(a.id)).highlightColor).toBe(2);
    expect((await row(b.id)).highlightColor).toBe(0);
    await admin.agent.post(`${S}/highlight/SAME/3`).expect(400); // no merchant: refused (it used to hit the first row in table order)
    await admin.agent.delete(`${S}/delete/SAME`).expect(400);
    await admin.agent.post(`${S}/update/case/information`).send({ shipmentId: 'SAME', caseId: 'X', caseStatus: 'Open', reimbursedAmount: null }).expect(400);
    expect((await row(first!.id)).highlightColor).not.toBe(3);
    await admin.agent.delete(`${S}/delete/SAME`).query({ personTokenId: b.tokenId }).expect(200);
    expect(await row(b.id)).toMatchObject({ isActive: false });
    expect((await row(a.id)).isActive).toBe(true);
  });

  it('unknown / inactive shipments and a missing id are quiet no-ops', async () => {
    const gone = await shipment(uid(), 'GONE', { isActive: false });
    const admin = await x.loginAdmin();
    const t = { personTokenId: gone.tokenId };
    await admin.agent.post(`${S}/update/case/information`).send({ shipmentId: 'GONE', ...t, caseId: 'C', caseStatus: 'Open', reimbursedAmount: 1 }).expect(200);
    await admin.agent.post(`${S}/update/case/information`).send({ shipmentId: null, ...t, caseId: 'C', caseStatus: 'Open' }).expect(200);
    await admin.agent.post(`${S}/update/case/information`).send({ shipmentId: 'GONE', ...t, caseId: 'C', caseStatus: 'Whatever' }).expect(400); // status validated (ADMIN_QUIRKS 20)
    await admin.agent.post(`${S}/highlight/NOPE/1`).query(t).expect(200);
    await admin.agent.delete(`${S}/delete/NOPE`).query(t).expect(200);
    expect(await k.repos.notifications.get(() => true)).toHaveLength(0);
    expect(await row(gone.id)).toMatchObject({ caseId: null });
  });

  it('delete is a soft delete: the row leaves the grid and stays in the table', async () => {
    const a = await shipment(uid(), 'FBA1'), b = await shipment(uid(), 'FBA2');
    const admin = await x.loginAdmin();
    await admin.agent.delete(`${S}/delete/FBA1`).query({ personTokenId: a.tokenId }).expect(200);
    expect(await row(a.id)).toMatchObject({ isActive: false, modifiedBy: admin.id });
    expect(((await admin.agent.get(`${S}/grid/view/model`)).body as Record<string, unknown>[]).map((r) => r.personTokenId)).toEqual([b.tokenId]);
  });
});
