import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InvalidOperationError } from '../../src/db/errors.js';
import {
  newAllShipments, newAmazonRegions, newBackendShipments, newNotifications, newPersonTokens, newPersons, newShipmentAdjustments, newShipmentItems,
  type AmazonRegions, type BackendShipments, type PersonTokens,
} from '../../src/db/schema/entities.js';
import { ZERO_GUID } from '../../src/db/csharpDefaults.js';
import {
  newCreateNewTicketViewModel, newEditTicketViewModel, newItemData, newPayloadShipment, newPayloadShipmentItems, newShipFromAddress, newShipmentAdjustRequestViewModel,
  newShipmentData, newShipmentItemsResponseViewModel, newShipmentResponseViewModel, newShipmentUploadViewModel, newStoreCreditCardRequest, newUpdateTicketViewModel,
} from '../../src/models/viewModels.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, crypto, U, at, uid, type Kit } from './kit.js';

describe.skipIf(!TEST_MYSQL_URL)('shipments / notifications / tickets / cards repositories (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  const P = U(1), Q = U(2), TOK = U(100);
  const person = async (id: string, email = `${id.slice(0, 8)}@x.com`, over = {}) => {
    const p = newPersons({ id, name: `Person ${id.slice(7, 8)}`, email, password: crypto.encrypt('pw'), ...over });
    await k.repos.persons.insert(p, ZERO_GUID);
    return p;
  };
  const token = (personId = P, over: Partial<PersonTokens> = {}) => newPersonTokens({ id: TOK, personId, region: 'USA', sellerPartnerId: 'SP', ...over });
  const backendPerson = (id: string, name: string) =>
    k.t.pool.query('INSERT INTO BackendPersons (Id, Name, Email, Password, IsAdmin, IsActive) VALUES (?, ?, ?, ?, 0, 1)', [id, name, `${name}@refunzo.com`, Buffer.alloc(0)]);

  describe('AmazonRegions', () => {
    const region = (r: string, name: string, over: Partial<AmazonRegions> = {}) => newAmazonRegions({ id: uid(), region: r, visibleName: name, sellerCentralUrl: `https://sc.${r}`, apiEndpoint: 'api', marketPlaceId: 'M' + r, requestSignedBy: 'NA', ...over });
    it('getAllRegions: active only, ordered by name (culture compare), view-model fields', async () => {
      for (const r of [region('USA', 'United States of America'), region('GBR', 'United Kingdom'), region('ARE', 'United Arab Emirates'), region('AUS', 'Australia'), region('XXX', 'Hidden', { isActive: false })]) {
        await k.repos.amazonRegions.insert(r, ZERO_GUID);
      }
      const hidden = (await k.repos.amazonRegions.get((x) => x.region === 'XXX'))[0]!;
      await k.repos.amazonRegions.delete(hidden, ZERO_GUID);
      const res = await k.repos.amazonRegions.getAllRegions();
      expect(res.map((r) => r.visibleName)).toEqual(['Australia', 'United Arab Emirates', 'United Kingdom', 'United States of America']);
      expect(res[0]).toMatchObject({ region: 'AUS', sellerCentralUrl: 'https://sc.AUS', marketPlaceId: 'MAUS', apiEndpoint: 'api', requestSignedBy: 'NA' });
    });
    it('getByRegion is case-insensitive (ToLower) and returns an empty model for an unknown region', async () => {
      await k.repos.amazonRegions.insert(region('USA', 'United States of America'), ZERO_GUID);
      expect((await k.repos.amazonRegions.getByRegion('usa')).region).toBe('USA');
      expect(await k.repos.amazonRegions.getByRegion('nope')).toMatchObject({ id: ZERO_GUID, region: '', visibleName: '' });
    });
  });

  describe('AllShipments', () => {
    const shipment = (shipmentId: string, over = {}) => newAllShipments({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId, shipmentName: 'N-' + shipmentId, shipmentStatus: 'CLOSED', fromAddressCity: 'Austin', fromAddressState: 'TX', destinationCentreId: 'DC1', ...over });
    const item = (shipmentId: string, sku: string, shipped: number, received: number, personId = P) => newShipmentItems({ id: uid(), personId, region: 'USA', personTokenId: TOK, shipmentId, sellerSKU: sku, fulfillmentNetworkSKU: 'FN-' + sku, quantityShipped: shipped, quantityReceived: received });
    const backend = (shipmentId: string, status: string | null, personId = P): BackendShipments => newBackendShipments({ id: uid(), personId, region: 'USA', personTokenId: TOK, shipmentId, caseStatus: status });

    it('grid: sums with adjustments, CLOSED-only discrepancy, N/A case status, no fan-out (fix #20), highest discrepancy first', async () => {
      await k.repos.amazonRegions.insert(newAmazonRegions({ id: U(900), region: 'USA', visibleName: 'USA', sellerCentralUrl: 'https://sellercentral.amazon.com', apiEndpoint: '', marketPlaceId: '', requestSignedBy: '' }), ZERO_GUID);
      const bs = k.generic<BackendShipments>('backendShipments');
      // S1: two items, the first adjusted, one backend row
      await k.repos.allShipments.insert(shipment('S1'), P);
      const i1 = item('S1', 'a', 10, 8), i2 = item('S1', 'b', 5, 5);
      await k.repos.shipmentItems.insertRange([i1, i2], P);
      await k.repos.shipmentAdjustments.insert(newShipmentAdjustments({ id: U(500), personId: P, shipmentItemId: i1.id, region: 'USA', personTokenId: TOK, shipmentId: 'S1', sku: 'a', fnSKU: 'FN-a', adjustedShipped: 9, adjustedReceived: 9 }), P);
      await bs.insert(backend('S1', 'OPEN'), P);
      // S2: not closed, null address parts, no backend row
      await k.repos.allShipments.insert(shipment('S2', { shipmentStatus: 'RECEIVING', fromAddressCity: null, fromAddressState: null }), P);
      await k.repos.shipmentItems.insert(item('S2', 'c', 20, 0), P);
      // S3: closed, discrepancy 3
      await k.repos.allShipments.insert(shipment('S3'), P);
      await k.repos.shipmentItems.insert(item('S3', 'd', 10, 7), P);
      // S4: closed, ONE item and TWO backend rows -> sums counted once (fix #20)
      await k.repos.allShipments.insert(shipment('S4'), P);
      await k.repos.shipmentItems.insert(item('S4', 'e', 3, 1), P);
      await bs.insertRange([backend('S4', 'A'), backend('S4', 'B')], P);
      // S5: no items at all; and another person's data that must not leak in
      await k.repos.allShipments.insert(shipment('S5'), P);
      await k.repos.allShipments.insert(shipment('S1', { personId: Q }), Q);
      await k.repos.shipmentItems.insert(item('S1', 'z', 99, 0, Q), Q);

      const grid = await k.repos.allShipments.getGridViewModel(P);
      const by = Object.fromEntries(grid.map((g) => [g.shipmentId, g]));
      expect(grid.map((g) => g.shipmentId)).toEqual(['S3', 'S4', 'S1', 'S5', 'S2']); // discrepancy 3,2,0,0,-1 (ties by group key)
      expect(by.S1).toMatchObject({ shippedQuantity: 14, receivedQuantity: 14, discrepancyQuantity: 0, caseStatus: 'OPEN', from: 'Austin, TX', to: 'DC1', region: 'USA', shipmentName: 'N-S1', shipmentUrlDomain: 'https://sellercentral.amazon.com', highlightColor: 0, personTokenId: TOK });
      expect(by.S2).toMatchObject({ shippedQuantity: 20, receivedQuantity: 0, discrepancyQuantity: -1, caseStatus: 'N/A', from: ', ' });
      expect(by.S3).toMatchObject({ shippedQuantity: 10, receivedQuantity: 7, discrepancyQuantity: 3 });
      expect(by.S4).toMatchObject({ shippedQuantity: 3, receivedQuantity: 1, discrepancyQuantity: 2, caseStatus: 'B' }); // not doubled any more (fix #20); MAX(CaseStatus)
      expect(by.S5).toMatchObject({ shippedQuantity: 0, receivedQuantity: 0, discrepancyQuantity: 0 });
      expect(grid).toHaveLength(5);
      expect(by.S1!.allShipmentId).toBeTruthy();
    });

    it('grid: AllShipmentId is MAX(Id) in SQL Server GUID order, not text order (PARITY-QUIRK 43)', async () => {
      const textMax = 'f0000000-0000-4000-8000-000000000001';
      const sqlMax = '1999f604-928c-472c-99bb-ffff6a3a4ad8'; // real production value; its last group beats every text-larger id
      await k.repos.allShipments.insert(shipment('S1', { id: textMax }), P);
      await k.repos.allShipments.insert(shipment('S1', { id: sqlMax }), P);
      const grid = await k.repos.allShipments.getGridViewModel(P);
      expect(grid).toHaveLength(1);
      expect(grid[0]!.allShipmentId).toBe(sqlMax);
    });

    it('grid: a shipment status test is case-insensitive in SQL (closed == CLOSED)', async () => {
      await k.repos.allShipments.insert(shipment('S1', { shipmentStatus: 'closed' }), P);
      await k.repos.shipmentItems.insert(item('S1', 'a', 4, 1), P);
      expect((await k.repos.allShipments.getGridViewModel(P))[0]!.discrepancyQuantity).toBe(3);
    });

    const payload = (...ships: Partial<ReturnType<typeof newShipmentData>>[]) => newShipmentResponseViewModel({ payload: newPayloadShipment({ shipmentData: ships.map((s) => newShipmentData(s)) }) });

    it('upsertShipments: inserts new ids, skips blank ids, falls back to empty strings, returns the new ids', async () => {
      await person(P);
      const res = await k.repos.allShipments.upsertShipments(
        payload(
          { shipmentId: 'FBA1', shipmentName: 'First', shipmentStatus: 'WORKING', shipFromAddress: newShipFromAddress({ city: 'Dallas', stateOrProvinceCode: 'TX', name: 'Warehouse' }), destinationFulfillmentCenterId: 'ABE2' },
          { shipmentId: '   ' },
          { shipmentId: null },
          { shipmentId: 'FBA2' },
        ),
        token(),
      );
      expect(res).toEqual(['FBA1', 'FBA2']);
      const rows = await raw('SELECT * FROM AllShipments ORDER BY ShipmentId');
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ PersonId: P, Region: 'USA', PersonTokenId: TOK, ShipmentId: 'FBA1', ShipmentName: 'First', ShipmentStatus: 'WORKING', FromAddressCity: 'Dallas', FromAddressState: 'TX', FromAddressName: 'Warehouse', DestinationCentreId: 'ABE2', HighlightColor: 0, IsActive: 1, CreatedBy: P });
      expect(rows[1]).toMatchObject({ ShipmentId: 'FBA2', ShipmentName: '', FromAddressCity: '', LablePrepType: '', BoxSource: '' });
    });

    it('upsertShipments: existing ids are updated in place (not reported as new), HighlightColor kept', async () => {
      await k.repos.allShipments.upsertShipments(payload({ shipmentId: 'FBA1', shipmentStatus: 'WORKING' }), token());
      const row = (await k.repos.allShipments.get((s) => s.shipmentId === 'FBA1'))[0]!;
      await k.repos.allShipments.saveHighlightColor(row.id, 3, P);
      const res = await k.repos.allShipments.upsertShipments(payload({ shipmentId: 'FBA1', shipmentStatus: 'CLOSED', shipmentName: 'Renamed' }), token());
      expect(res).toEqual([]);
      const rows = await raw('SELECT ShipmentStatus, ShipmentName, HighlightColor FROM AllShipments');
      expect(rows).toEqual([{ ShipmentStatus: 'CLOSED', ShipmentName: 'Renamed', HighlightColor: 3 }]);
    });

    it("an existing shipment id is matched within the person only: another person's row with the same id is left alone (fix #3)", async () => {
      await k.repos.allShipments.insert(shipment('SHARED', { personId: Q, shipmentName: 'Q row' }), Q);
      await k.repos.allShipments.insert(shipment('SHARED', { personId: P, shipmentName: 'P row' }), P);
      await k.repos.allShipments.upsertShipments(payload({ shipmentId: 'SHARED', shipmentName: 'from Amazon' }), token(P));
      const rows = await raw('SELECT PersonId, ShipmentName FROM AllShipments ORDER BY Id');
      expect(rows).toEqual([{ PersonId: Q, ShipmentName: 'Q row' }, { PersonId: P, ShipmentName: 'from Amazon' }]);
    });

    it('upsertShipments: the same existing shipment twice in one payload: the last one wins (fix #46)', async () => {
      await k.repos.allShipments.upsertShipments(payload({ shipmentId: 'DUP' }), token());
      await k.repos.allShipments.upsertShipments(payload({ shipmentId: 'DUP', shipmentName: 'a' }, { shipmentId: 'DUP', shipmentName: 'b' }), token());
      expect((await raw('SELECT ShipmentName FROM AllShipments'))[0].ShipmentName).toBe('b');
    });

    it('saveHighlightColor / getAllShipmentById (active only)', async () => {
      const s = shipment('H1');
      await k.repos.allShipments.insert(s, P);
      await k.repos.allShipments.saveHighlightColor(s.id, 4, P);
      expect((await k.repos.allShipments.getAllShipmentById(s.id))?.highlightColor).toBe(4);
      const fresh = (await k.repos.allShipments.get((x) => x.id === s.id))[0]!; // (deleting the stale local `s` would write its old HighlightColor back: full-row update)
      await k.repos.allShipments.delete(fresh, P);
      expect(await k.repos.allShipments.getAllShipmentById(s.id)).toBeNull();
      await k.repos.allShipments.saveHighlightColor(s.id, 9, P); // inactive: ignored
      expect((await raw('SELECT HighlightColor FROM AllShipments'))[0].HighlightColor).toBe(4);
    });
  });

  describe('shipment items / adjustments / uploads', () => {
    const itemsPayload = (...rows: Partial<ReturnType<typeof newItemData>>[]) => newShipmentItemsResponseViewModel({ payload: newPayloadShipmentItems({ itemData: rows.map((r) => newItemData(r)) }) });

    it('upsertShipmentItems updates existing items and stores an in-payload duplicate once, last one wins (fix #10)', async () => {
      const row = { shipmentId: 'S1', sellerSKU: 'a', fulfillmentNetworkSKU: 'FN-a', quantityShipped: 5, quantityReceived: 3, quantityInCase: 1 };
      await k.repos.shipmentItems.upsertShipmentItems(itemsPayload(row, { ...row, quantityReceived: 4 }), token());
      expect(await raw('SELECT QuantityReceived r FROM ShipmentItems')).toEqual([{ r: 4 }]);
      await k.repos.shipmentItems.upsertShipmentItems(itemsPayload({ ...row, quantityReceived: 99 }, { ...row, shipmentId: 'S2' }), token());
      const rows = await raw('SELECT ShipmentId, QuantityReceived FROM ShipmentItems ORDER BY ShipmentId, Id');
      expect(rows).toEqual([{ ShipmentId: 'S1', QuantityReceived: 99 }, { ShipmentId: 'S2', QuantityReceived: 3 }]);
      expect(await k.repos.shipmentItems.upsertShipmentItems(null, token())).toBeUndefined();
      await k.repos.shipmentItems.upsertShipmentItems(newShipmentItemsResponseViewModel(), token()); // no payload: no-op
    });

    const seedItem = async () => {
      const it = newShipmentItems({ id: U(300), personId: P, region: 'USA', personTokenId: TOK, shipmentId: 'S1', sellerSKU: 'a', fulfillmentNetworkSKU: 'FN-a', quantityShipped: 10, quantityReceived: 8 });
      await k.repos.shipmentItems.insert(it, P);
      return it;
    };

    it('getShipmentItemById: active only', async () => {
      const it = await seedItem();
      expect((await k.repos.shipmentItems.getShipmentItemById(it.id))).toMatchObject({ shipmentId: 'S1', sellerSKU: 'a', quantityShipped: 10, quantityReceived: 8, quantityInCase: 0 });
      await k.repos.shipmentItems.delete(it, P);
      expect(await k.repos.shipmentItems.getShipmentItemById(it.id)).toBeNull();
    });

    it('storeAdjustments: insert, then update the same row (lookup ignores Region), always writes a back-office notification', async () => {
      const it = await seedItem();
      const req = (shipped: number, received: number) => newShipmentAdjustRequestViewModel({ personId: P, shipmentItemId: it.id, region: 'IGNORED', shippedQuantity: shipped, receivedQuantity: received });
      await k.repos.shipmentAdjustments.storeAdjustments(req(9, 7));
      await k.repos.shipmentAdjustments.storeAdjustments(req(11, 11));
      const adj = await raw('SELECT * FROM ShipmentAdjustments');
      expect(adj).toHaveLength(1);
      expect(adj[0]).toMatchObject({ AdjustedShipped: 11, AdjustedReceived: 11, ShipmentId: 'S1', SKU: 'a', FnSKU: 'FN-a', Region: 'USA', PersonId: P });
      const notes = await raw('SELECT * FROM BackendNotifications');
      expect(notes).toHaveLength(2);
      expect(notes[0]).toMatchObject({ NotificationId: 'S1', NotificationMessage: 'Shipped Quantity adjusted for this Shipment Id for this SellerSKU: a', HighlightColor: 1, IsDismissed: 0, PersonId: P, Region: 'USA' });
      await k.repos.shipmentAdjustments.storeAdjustments(newShipmentAdjustRequestViewModel({ personId: P, shipmentItemId: U(404) })); // unknown item: nothing
      expect(await raw('SELECT COUNT(*) c FROM BackendNotifications')).toEqual([{ c: 2 }]);
    });

    it('getAdjustment returns null until an adjustment exists', async () => {
      const it = await seedItem();
      expect(await k.repos.shipmentAdjustments.getAdjustment(it.id)).toBeNull();
      await k.repos.shipmentAdjustments.storeAdjustments(newShipmentAdjustRequestViewModel({ personId: P, shipmentItemId: it.id, shippedQuantity: 9, receivedQuantity: 7 }));
      expect(await k.repos.shipmentAdjustments.getAdjustment(it.id)).toMatchObject({ shipmentItemId: it.id, adjustedShipped: 9, adjustedReceived: 7, sku: 'a', fnSKU: 'FN-a', region: 'USA' });
      expect(await k.repos.shipmentAdjustments.getAdjustment(U(404))).toBeNull();
    });

    it('uploads: store a file for any shipment id (no ownership check), list them, download, and notify', async () => {
      const ship = newAllShipments({ id: U(700), personId: Q, region: 'CAN', personTokenId: U(101), shipmentId: 'FBAX' });
      await k.repos.allShipments.insert(ship, Q);
      await k.repos.shipmentUploads.uploadShipmentFile(newShipmentUploadViewModel({ personId: P, allShipmentId: ship.id, documentType: 'Invoice', originalFileName: 'a.pdf', documentData: Buffer.from([1, 2, 3]) }));
      await k.repos.shipmentUploads.uploadShipmentFile(newShipmentUploadViewModel({ personId: P, allShipmentId: U(404), documentType: 'x', originalFileName: 'x' })); // unknown shipment: ignored
      const files = await k.repos.shipmentUploads.getUploadedFiles(ship.id);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({ originalFileName: 'a.pdf', documentType: 'Invoice' });
      const got = await k.repos.shipmentUploads.getActualFile(files[0]!.shipmentUploadId);
      expect(got.fileName).toBe('a.pdf');
      expect([...got.data]).toEqual([1, 2, 3]);
      expect(await k.repos.shipmentUploads.getActualFile(U(404))).toEqual({ fileName: '', data: Buffer.alloc(0) });
      const up = (await raw('SELECT * FROM ShipmentUploads'))[0];
      expect(up).toMatchObject({ PersonId: Q, Region: 'CAN', ShipmentId: 'FBAX', CreatedBy: P }); // owner's person id, uploader's stamp
      expect((await raw('SELECT * FROM BackendNotifications'))[0]).toMatchObject({ PersonId: Q, NotificationId: 'FBAX', NotificationMessage: 'Invoicing / Lading documents uploaded for this shipment id.' });
    });
  });

  describe('notifications', () => {
    it('grid: only this person, not dismissed, active, with a back-office author; dismiss + highlight', async () => {
      await backendPerson(U(50), 'Alice');
      const n = (id: string, over = {}) => newNotifications({ id, personId: P, backendPersonId: U(50), region: 'USA', personTokenId: TOK, notificationId: 'N-' + id.slice(7, 8), notificationMessage: 'msg', notificationDate: at('2026-03-01T00:00:00Z'), ...over });
      const a = n(U(1)), b = n(U(2), { personId: Q }), c = n(U(3), { backendPersonId: U(404) }), d = n(U(4), { notificationMessage: null, notificationId: null });
      for (const x of [a, b, c, d]) await k.repos.notifications.insertNotification(x);
      const grid = await k.repos.notifications.getNotificationGridData(P);
      expect(grid.map((g) => g.id)).toEqual([a.id, d.id]); // b: other person, c: author unknown (inner join)
      expect(grid[0]).toMatchObject({ backendPersonName: 'Alice', notificationId: 'N-1', notificattionMessage: 'msg', isDismissed: false });
      expect(grid[1]).toMatchObject({ notificationId: '', notificattionMessage: '' });
      await k.repos.notifications.updateDismissStatus(a.id, P);
      await k.repos.notifications.saveHighlightColor(d.id, 5, P);
      const after = await k.repos.notifications.getNotificationGridData(P);
      expect(after.map((g) => g.id)).toEqual([d.id]);
      expect(after[0]!.highlightColor).toBe(5);
      expect((await raw('SELECT CreatedBy FROM Notifications WHERE Id = ?', [a.id]))[0].CreatedBy).toBe(U(50)); // stamped with the author
    });
  });

  describe('tickets', () => {
    const create = (over = {}) => newCreateNewTicketViewModel({ personId: P, ticketSubject: 'Where is my refund?', ticketConversation: 'Please help', attachment: Buffer.from([7]), fileName: 'f.png', ...over });

    it('createNewTicket: ticket NEW + first message + back-office notification carrying the generated readable number', async () => {
      await person(P);
      const t1 = await k.repos.tickets.createNewTicket(create());
      const t2 = await k.repos.tickets.createNewTicket(create({ fileName: '   ', attachment: Buffer.alloc(0) }));
      expect(t1.readableTicketId).toBeGreaterThan(0);
      expect(t2.readableTicketId).toBe((t1.readableTicketId as number) + 1);
      const tk = (await raw('SELECT * FROM Tickets ORDER BY ReadableTicketId'))[0];
      expect(tk).toMatchObject({ Status: 'NEW', TicketSubject: 'Where is my refund?', IsArchivedByUser: 0, IsArchivedByAdmin: 0, PersonId: P, CreatedBy: P, IsActive: 1 });
      const details = await raw('SELECT * FROM TicketDetails ORDER BY CreatedOn, Id');
      expect(details).toHaveLength(2);
      expect(details[0]).toMatchObject({ TicketId: t1.id, PersonId: P, TicketConversation: 'Please help', FileName: 'f.png', BackendPersonId: null });
      expect(details[1]!.FileName).toBeNull(); // blank file name stored as NULL
      const notes = await raw('SELECT * FROM BackendNotifications ORDER BY NotificationId');
      expect(notes.map((x) => x.NotificationId)).toEqual([String(t1.readableTicketId), String(t2.readableTicketId)]);
      expect(notes[0]).toMatchObject({ NotificationMessage: 'A ticket with this number is created / updated by customer.', Region: '', PersonTokenId: ZERO_GUID, HighlightColor: 1, PersonId: P });
    });

    it('lists: active vs archived by IsArchivedByUser (NULL belongs to neither), newest first', async () => {
      await person(P);
      const mk = async (subject: string, created: string, archived: boolean | null) => {
        const t = await k.repos.tickets.createNewTicket(create({ ticketSubject: subject }));
        await k.t.pool.query('UPDATE Tickets SET CreatedOn = ?, IsArchivedByUser = ? WHERE Id = ?', [created, archived === null ? null : archived ? 1 : 0, t.id]);
        return t;
      };
      await mk('old active', '2026-01-01 10:00:00', false);
      await mk('new active', '2026-02-01 10:00:00', false);
      await mk('archived', '2026-01-15 10:00:00', true);
      await mk('null flag', '2026-01-20 10:00:00', null);
      const active = await k.repos.tickets.getMyActiveTickets(P);
      expect(active.map((t) => t.ticketSubject)).toEqual(['new active', 'old active']);
      expect(active.every((t) => t.isArchived === false && t.readableTicketId > 0 && t.status === 'NEW')).toBe(true);
      expect((await k.repos.tickets.getMyArchivedTickets(P)).map((t) => t.ticketSubject)).toEqual(['archived']);
      expect(await k.repos.tickets.getMyActiveTickets(Q)).toEqual([]);
    });

    it('archive / unarchive / highlight / edit details; unknown ids give null', async () => {
      await person(P);
      const t = await k.repos.tickets.createNewTicket(create());
      expect((await k.repos.tickets.makeTicketArchived(t.id, P))?.isArchivedByUser).toBe(true);
      expect((await k.repos.tickets.getMyArchivedTickets(P))).toHaveLength(1);
      expect((await k.repos.tickets.makeTicketUnarchived(t.id, P))?.isArchivedByUser).toBe(false);
      expect((await k.repos.tickets.saveHighlightColor(t.id, 6, P))?.highlightColor).toBe(6);
      expect(await k.repos.tickets.makeTicketArchived(U(404), P)).toBeNull();
      expect(await k.repos.tickets.getEditDetails(t.id)).toMatchObject({ ticketId: t.id, readableTicketId: t.readableTicketId, ticketSubject: 'Where is my refund?', status: 'NEW' });
      expect(await k.repos.tickets.getEditDetails(U(404))).toMatchObject({ ticketId: ZERO_GUID, readableTicketId: 0, status: '' });
    });

    it('appendExistingTicket: a message re-opens or closes the ticket and notifies with its readable number', async () => {
      await person(P);
      const t = await k.repos.tickets.createNewTicket(create());
      const upd = (over = {}) => newUpdateTicketViewModel({ ticketId: t.id, personId: P, conversation: 'follow-up', attachmentData: Buffer.alloc(0), fileName: '', ...over });
      await k.repos.ticketDetails.appendExistingTicket(upd());
      expect((await k.repos.tickets.appendExistingTicket(upd({ isClosed: true })))?.status).toBe('CLOSED');
      expect((await k.repos.tickets.appendExistingTicket(upd({ isClosed: false })))?.status).toBe('OPEN');
      expect(await k.repos.tickets.appendExistingTicket(upd({ ticketId: U(404) }))).toBeNull();
      const missing = upd({ ticketId: U(404) });
      await k.repos.ticketDetails.appendExistingTicket(missing); // unknown ticket: message still stored, number reads 0
      const notes = await raw('SELECT NotificationId FROM BackendNotifications ORDER BY CreatedOn, Id');
      expect(notes.map((n) => n.NotificationId)).toEqual([String(t.readableTicketId), String(t.readableTicketId), '0']);
    });

    it('conversation view: names from the person or the back-office user, attachment flag, file name, oldest first (ties by creation order)', async () => {
      await person(P, 'cust@x.com', { name: 'Customer Carl' });
      await backendPerson(U(50), 'Admin Amy');
      const t = await k.repos.tickets.createNewTicket(create({ ticketConversation: 'first', attachment: Buffer.from([1]), fileName: 'a.png' }));
      const add = async (over: object) => k.repos.ticketDetails.insert(
        (await import('../../src/db/schema/entities.js')).newTicketDetails({ id: undefined as never, ticketId: t.id, ...over } as never) , P);
      void add; // (see direct inserts below: they need an admin message with PersonId NULL)
      await k.t.pool.query('INSERT INTO TicketDetails (Id, TicketId, PersonId, BackendPersonId, TicketConversation, Attachment, IsActive, CreatedBy, CreatedOn, ModifiedBy, ModifiedOn, FileName) VALUES (?, ?, NULL, ?, ?, ?, 1, ?, ?, ?, ?, NULL)',
        [U(901), t.id, U(50), 'admin reply', Buffer.alloc(0), U(50), '2026-03-04 10:00:00', U(50), '2026-03-04 10:00:00']);
      await k.t.pool.query('INSERT INTO TicketDetails (Id, TicketId, PersonId, BackendPersonId, TicketConversation, Attachment, IsActive, CreatedBy, CreatedOn, ModifiedBy, ModifiedOn, FileName) VALUES (?, ?, ?, NULL, NULL, NULL, 1, ?, ?, ?, ?, NULL)',
        [U(902), t.id, P, P, '2026-03-04 10:00:00', P, '2026-03-04 10:00:00']);
      await k.t.pool.query("UPDATE TicketDetails SET CreatedOn = '2026-03-04 09:59:00' WHERE TicketConversation = 'first'");
      const vm = await k.repos.ticketDetails.getEditDetails(newEditTicketViewModel({ ticketId: t.id }));
      expect(vm.ticketDetails.map((d) => d.message)).toEqual(['first', 'admin reply', '']); // same-minute rows keep creation (Id) order
      expect(vm.ticketDetails[0]).toMatchObject({ messageFrom: 'Customer Carl', isUser: true, isAttchment: true, fileName: 'a.png' });
      expect(vm.ticketDetails[1]).toMatchObject({ messageFrom: 'Admin Amy', isUser: false, isAttchment: false, fileName: '' });
      expect(vm.ticketDetails[2]).toMatchObject({ messageFrom: 'Customer Carl', isUser: true, isAttchment: false, message: '' }); // NULL attachment -> false
      const empty = await k.repos.ticketDetails.getEditDetails(newEditTicketViewModel({ ticketId: U(404) }));
      expect(empty.ticketDetails).toEqual([]);
    });

    it('getAttachmentData: null for unknown/inactive, FileName may be null', async () => {
      await person(P);
      const t = await k.repos.tickets.createNewTicket(create({ fileName: null }));
      const d = (await k.repos.ticketDetails.get((x) => x.ticketId === t.id))[0]!;
      const got = await k.repos.ticketDetails.getAttachmentData(d.id);
      expect(got?.fileName).toBeNull();
      expect([...(got?.attachment ?? [])]).toEqual([7]);
      expect(await k.repos.ticketDetails.getAttachmentData(U(404))).toBeNull();
    });
  });

  describe('credit cards (Stripe faked)', () => {
    it('getCustomerIdFromPerson creates the Stripe customer once and stores a blank placeholder row', async () => {
      const p = await person(P, 'card@x.com', { name: 'Cardy' });
      expect(await k.repos.personCreditCards.getCustomerIdFromPerson(U(404))).toBe('');
      expect(await k.repos.personCreditCards.getCustomerIdFromPerson(p.id)).toBe('cus_1');
      expect(await k.repos.personCreditCards.getCustomerIdFromPerson(p.id)).toBe('cus_1'); // second call reads it back
      expect(k.stripe.customersCreated).toEqual([{ name: 'Cardy', email: 'card@x.com', description: 'Client for Refunzo' }]);
      const rows = await raw('SELECT * FROM PersonCreditCards');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ CustomerStripeId: 'cus_1', PaymentIntentId: ' ', Last4Digits: ' ', ExpiryDate: ' ', CardBrand: '  ', CardCountry: '  ' });
      expect(await k.repos.personCreditCards.getAllPersonCards(p.id)).toEqual([]); // the placeholder is hidden
    });

    it('storeCreditCard: fills the placeholder, then adds further cards; card / bank / link / other payment-method types', async () => {
      const p = await person(P, 'card@x.com');
      const customer = await k.repos.personCreditCards.getCustomerIdFromPerson(p.id);
      const req = (pi: string) => newStoreCreditCardRequest({ personId: p.id, customerId: customer, paymentIntentId: pi, clientSecretId: 'sec-' + pi });
      k.stripe.intents.set('pi_1', 'pm_card'); k.stripe.intents.set('pi_2', 'pm_bank'); k.stripe.intents.set('pi_3', 'pm_link'); k.stripe.intents.set('pi_4', 'pm_sepa');
      k.stripe.methods.set('pm_card', { type: 'card', card: { last4: '4242', expMonth: 12, expYear: 2030, brand: 'visa', country: 'US' } });
      k.stripe.methods.set('pm_bank', { type: 'us_bank_account', usBankAccount: { last4: '6789', accountType: 'checking', bankName: 'STRIPE TEST BANK' } });
      k.stripe.methods.set('pm_link', { type: 'link' });
      k.stripe.methods.set('pm_sepa', { type: 'sepa_debit' });
      for (const pi of ['pi_1', 'pi_2', 'pi_3', 'pi_4']) await k.repos.personCreditCards.storeCreditCard(req(pi));
      expect(k.stripe.attached.map((a) => a.pm)).toEqual(['pm_card', 'pm_bank', 'pm_link', 'pm_sepa']);
      const rows = await raw('SELECT PaymentIntentId, PaymentClientSecretId, Last4Digits, ExpiryDate, CardBrand, CardCountry FROM PersonCreditCards ORDER BY CreatedOn, Id');
      expect(rows).toEqual([
        { PaymentIntentId: 'pi_1', PaymentClientSecretId: 'sec-pi_1', Last4Digits: '4242', ExpiryDate: '12/2030', CardBrand: 'visa', CardCountry: 'US' }, // placeholder updated in place
        { PaymentIntentId: 'pi_2', PaymentClientSecretId: 'sec-pi_2', Last4Digits: '6789', ExpiryDate: 'checking', CardBrand: 'STRIPE TEST BANK', CardCountry: 'USA' },
        { PaymentIntentId: 'pi_3', PaymentClientSecretId: 'sec-pi_3', Last4Digits: 'LINK', ExpiryDate: 'LINK', CardBrand: 'LINK', CardCountry: 'LINK' },
        { PaymentIntentId: 'pi_4', PaymentClientSecretId: 'sec-pi_4', Last4Digits: '', ExpiryDate: '', CardBrand: '', CardCountry: '' },
      ]);
      const cards = await k.repos.personCreditCards.getAllPersonCards(p.id);
      expect(cards.map((c) => c.last4Digits)).toEqual(['4242', '6789', 'LINK']); // the blank-last4 'other' row is hidden
      const notes = await raw('SELECT NotificationId, NotificationMessage FROM BackendNotifications ORDER BY CreatedOn, Id');
      expect(notes.map((n) => n.NotificationId)).toEqual(['4242', '6789', 'LINK', '']);
      expect(notes[0]!.NotificationMessage).toBe('A new credit card has been added by customer with this last 4 digits.');
    });

    it('storeCreditCard with an unknown payment method still attaches but stores nothing', async () => {
      const p = await person(P);
      k.stripe.intents.set('pi_x', 'pm_missing');
      await k.repos.personCreditCards.storeCreditCard(newStoreCreditCardRequest({ personId: p.id, customerId: 'cus_9', paymentIntentId: 'pi_x', clientSecretId: 's' }));
      expect(k.stripe.attached).toEqual([{ pm: 'pm_missing', customer: 'cus_9' }]);
      expect(await raw('SELECT COUNT(*) c FROM PersonCreditCards')).toEqual([{ c: 0 }]);
    });
  });
});
