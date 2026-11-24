import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import * as E from '../../src/db/schema/entities.js';
import { newAdminBackendPersonsTokenAccessViewModel as grant } from '../../src/admin/models/viewModels.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';

/** Fix of ADMIN_QUIRKS 19: a back-office user without IsAdmin only sees and changes the clients / merchants granted to them. */
describe.skipIf(!TEST_MYSQL_URL)('admin API: per-client permissions are enforced on the data (real MySQL)', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });

  interface Client { id: string; token: string; lost: string; shipment: string; upload: string; ticket: string; detail: string; note: string }
  let A: Client, B: Client;
  const makeClient = async (name: string): Promise<Client> => {
    const id = uid(), token = uid(), lost = uid(), upload = uid(), ticket = uid(), detail = uid(), note = uid();
    const shipment = `FBA-${name}`;
    await k.repos.persons.insert(E.newPersons({ id, name, email: `${name}@c.test`, password: Buffer.alloc(0), isClient: 1 }), id);
    await k.repos.personTokens.insert(E.newPersonTokens({ id: token, personId: id, region: 'USA', sellerPartnerId: `P-${name}`, sellerName: `${name} Shop` }), id);
    await k.generic('backendLostInventory').insert(E.newBackendLostInventory({ id: lost, personId: id, personTokenId: token, region: 'USA', sku: 'S', fnSKU: `FN-${name}`, asin: `AS-${name}`, expectedAmount: 10, currency: 'USD' }) as never, id);
    await k.repos.backendShipments.insert(E.newBackendShipments({ id: uid(), personId: id, personTokenId: token, region: 'USA', shipmentId: shipment, expectedAmount: 5, currency: 'USD' }), id);
    await k.repos.shipmentUploads.insert(E.newShipmentUploads({ id: upload, personId: id, personTokenId: token, allShipmentId: uid(), region: 'USA', shipmentId: shipment, documentType: 'Invoices / Proof of Ownership', originalFileName: `${name}.pdf`, documentData: Buffer.from(name) }), id);
    await k.repos.tickets.insert(E.newTickets({ id: ticket, personId: id, ticketSubject: `T-${name}`, status: 'NEW', isArchivedByAdmin: false, isArchivedByUser: false }), id);
    await k.repos.ticketDetails.insert(E.newTicketDetails({ id: detail, ticketId: ticket, personId: id, ticketConversation: 'hi', attachment: Buffer.from('att'), fileName: 'a.txt' }), id);
    await k.repos.backendNotifications.insertNotification(E.newBackendNotifications({ id: note, personId: id, region: 'USA', personTokenId: token, notificationId: '1', notificationMessage: `N-${name}`, notificationDate: new Date('2026-03-04T10:00:00Z'), isDismissed: false, highlightColor: 0 }));
    await k.generic('personCreditCards').insert(E.newPersonCreditCards({ id: uid(), personId: id, customerStripeId: 'cus', last4Digits: name === 'Alpha' ? '1111' : '2222', expiryDate: '1/2030' }) as never, id);
    return { id, token, lost, shipment, upload, ticket, detail, note };
  };

  beforeEach(async () => {
    await k.reset(); x = makeApps(k);
    k.clock.now = new Date('2026-03-10T12:00:00Z');
    A = await makeClient('Alpha'); B = await makeClient('Beta');
  });
  const staffWithAlpha = async () => {
    const staff = await x.loginAdmin({ isAdmin: false });
    await x.admin.backendPersonsTokenAccess.storeAccessTokens([grant({ id: uid(), backendPersonId: staff.id, personTokenId: A.token, personId: A.id, permissionGranted: true })], staff.id);
    return staff;
  };
  const get = async (agent: Awaited<ReturnType<Apps['loginAdmin']>>['agent'], path: string) => (await agent.get(`${ADMIN_BASE}/${path}`).expect(200)).body;

  it('reads: every grid, the pick lists, the persons / cards lists and the dashboard show only the granted client', async () => {
    const { agent } = await staffWithAlpha();
    expect((await get(agent, 'LostInventory/grid/view/model')).map((r: { asin: string }) => r.asin)).toEqual(['AS-Alpha']);
    expect((await get(agent, 'Shipment/grid/view/model')).map((r: { shipmentId: string }) => r.shipmentId)).toEqual(['FBA-Alpha']);
    expect((await get(agent, 'BackendNotification/grid/data')).map((r: { notificattionMessage: string }) => r.notificattionMessage)).toEqual(['N-Alpha']);
    expect((await get(agent, 'Ticket/my/active')).map((r: { ticketSubject: string }) => r.ticketSubject)).toEqual(['T-Alpha']);
    expect((await get(agent, 'Person/persons')).map((r: { name: string }) => r.name)).toEqual(['Alpha']);
    expect((await get(agent, 'Person/credit/cards')).map((r: { last4Digits: string }) => r.last4Digits)).toEqual(['1111']);
    expect((await get(agent, 'Person/clients')).map((r: { clientName: string }) => r.clientName)).toEqual(['Alpha']);
    expect((await get(agent, 'Person/merchants')).map((r: { merchantName: string }) => r.merchantName)).toEqual(['Alpha Shop (P-Alpha)']);
    const range = { startDate: '2026-01-01T00:00:00', endDate: '2026-12-31T00:00:00' };
    const all = (await agent.post(`${ADMIN_BASE}/Dashboard/data`).send({ ...range, personId: null, personTokenId: null }).expect(200)).body;
    expect(all.expectedRefund).toMatchObject({ lost: 10, shipments: 5, total: 15 }); // only Alpha's rows, not Beta's
    const other = (await agent.post(`${ADMIN_BASE}/Dashboard/data`).send({ ...range, personId: B.id, personTokenId: null }).expect(200)).body;
    expect(other.expectedRefund.total).toBe(0);
  });

  it('the other client\'s rows behave like rows that do not exist: changes are quiet no-ops, reads are empty / 404', async () => {
    const { agent } = await staffWithAlpha();
    await agent.post(`${ADMIN_BASE}/LostInventory/update/case/information`).send({ lostInventoryId: B.lost, caseId: 'X', caseStatus: 'Open', reimbursedAmount: null }).expect(200);
    await agent.post(`${ADMIN_BASE}/LostInventory/highlight/${B.lost}/3`).expect(200);
    await agent.delete(`${ADMIN_BASE}/LostInventory/delete/${B.lost}`).expect(200);
    const lostB = (await k.generic('backendLostInventory').get((r: { id: string }) => r.id === B.lost))[0] as unknown as { caseId: string | null; highlightColor: number; isActive: boolean };
    expect(lostB).toMatchObject({ caseId: null, highlightColor: 0, isActive: true });
    await agent.post(`${ADMIN_BASE}/Shipment/highlight/${B.shipment}/2`).query({ personTokenId: B.token }).expect(200);
    expect((await k.repos.backendShipments.get((r) => r.shipmentId === B.shipment))[0]!.highlightColor).toBe(0);
    await agent.get(`${ADMIN_BASE}/Shipment/download/file/${B.upload}`).expect(404);
    await agent.post(`${ADMIN_BASE}/Ticket/make/archived/${B.ticket}`).expect(200);
    expect((await k.repos.tickets.get((t) => t.id === B.ticket))[0]!.isArchivedByAdmin).toBe(false);
    expect((await get(agent, `Ticket/edit/ticket/${B.ticket}`)).ticketSubject).toBe('');
    await agent.get(`${ADMIN_BASE}/Ticket/download/attachment/${B.detail}`).expect(404);
    await agent.post(`${ADMIN_BASE}/Ticket/update`).send({ ticketId: B.ticket, conversation: 'x', attachmentData: '', isClosed: false, backendPersonId: uid(), fileName: null }).expect(400);
    await agent.post(`${ADMIN_BASE}/Ticket/create/new`).send({ personId: B.id, ticketSubject: 's', ticketConversation: 'c', attachment: '', fileName: null }).expect(400);
    await agent.post(`${ADMIN_BASE}/BackendNotification/dismiss/${B.note}`).expect(200);
    expect((await k.repos.backendNotifications.get((n) => n.id === B.note))[0]!.isDismissed).toBe(false);
    await agent.post(`${ADMIN_BASE}/Person/update/persons`).send({ id: B.id, isClient: 3 }).expect(200);
    expect((await k.repos.persons.get((p) => p.id === B.id))[0]!.isClient).toBe(1);
    expect(await k.repos.notifications.get(() => true)).toHaveLength(0); // nothing was sent to Beta
  });

  it('the granted client\'s rows can be changed as before', async () => {
    const { agent } = await staffWithAlpha();
    await agent.post(`${ADMIN_BASE}/LostInventory/update/case/information`).send({ lostInventoryId: A.lost, caseId: 'C-A', caseStatus: 'Open', reimbursedAmount: null }).expect(200);
    expect(((await k.generic('backendLostInventory').get((r: { id: string }) => r.id === A.lost))[0] as unknown as { caseId: string }).caseId).toBe('C-A');
    expect((await agent.get(`${ADMIN_BASE}/Ticket/download/attachment/${A.detail}`).expect(200)).headers['content-disposition']).toContain('a.txt');
    await agent.post(`${ADMIN_BASE}/Ticket/create/new`).send({ personId: A.id, ticketSubject: 's', ticketConversation: 'c', attachment: '', fileName: null }).expect(200);
  });

  it('a user with no grants sees nothing; IsAdmin sees everybody', async () => {
    const none = await x.loginAdmin({ isAdmin: false });
    expect(await get(none.agent, 'LostInventory/grid/view/model')).toEqual([]);
    expect(await get(none.agent, 'Ticket/my/active')).toEqual([]);
    expect(await get(none.agent, 'Person/persons')).toEqual([]);
    const boss = await x.loginAdmin({ isAdmin: true });
    expect((await get(boss.agent, 'LostInventory/grid/view/model')).map((r: { asin: string }) => r.asin).sort()).toEqual(['AS-Alpha', 'AS-Beta']);
    expect((await get(boss.agent, 'Ticket/my/active'))).toHaveLength(2);
  });

  it('revoking a grant (and re-granting a soft-deleted grant row, ADMIN_QUIRKS 2) takes effect at once', async () => {
    const staff = await staffWithAlpha();
    const [g] = await x.admin.backendPersonsTokenAccess.get((r) => r.backendPersonId === staff.id);
    g!.isActive = false;
    await x.admin.backendPersonsTokenAccess.update(g!, staff.id);
    expect(await get(staff.agent, 'LostInventory/grid/view/model')).toEqual([]);
    await x.admin.backendPersonsTokenAccess.storeAccessTokens([grant({ id: uid(), backendPersonId: staff.id, personTokenId: A.token, personId: A.id, permissionGranted: true })], staff.id);
    const rows = await x.admin.backendPersonsTokenAccess.get((r) => r.backendPersonId === staff.id);
    expect(rows).toHaveLength(1); // the old row came back, no duplicate
    expect(rows[0]).toMatchObject({ isActive: true, permissionGranted: true });
    expect((await get(staff.agent, 'LostInventory/grid/view/model'))).toHaveLength(1);
  });
});
