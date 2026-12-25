/**
 * The new claim types of BackendOtherClaims (migration 020, QUIRKS #59): customer returns refunded but never sent back, removal orders with units
 * that never arrived, and storage fees charged on Amazon's larger measurements. Parsers are pure; the detectors run on real MySQL.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newFeeProtector, newPersonTokens, type FeeProtector } from '../../src/db/schema/entities.js';
import { parseCustomerReturns, parseFeeEvents, parseOrderReimbursements, parseRefundEvents, parseSaleLines, type ReturnEvent } from '../../src/repositories/returnEventsRepository.js';
import { parseStorageFees, storageClaims } from '../../src/repositories/backendOtherClaimsRepository.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, uid, type Kit } from './kit.js';

const NL = '\r\n';
const tsv = (...rows: string[][]) => rows.map((r) => r.join('\t')).join(NL);
const P = U(1), TOK = U(10);

describe('parsers', () => {
  it('refunds (Finances API): one event per order item, the refunded principal as a positive amount, tax and fees left out; NextToken carried', () => {
    const { events, nextToken } = parseRefundEvents({
      NextToken: 'N2',
      FinancialEvents: { RefundEventList: [
        { AmazonOrderId: 'o-1', PostedDate: '2025-12-20T12:00:00Z', ShipmentItemAdjustmentList: [
          { SellerSKU: 'sku-a', OrderAdjustmentItemId: 'adj-1', QuantityShipped: 2, ItemChargeAdjustmentList: [
            { ChargeType: 'Principal', ChargeAmount: { CurrencyCode: 'USD', CurrencyAmount: -29.99 } }, { ChargeType: 'Tax', ChargeAmount: { CurrencyCode: 'USD', CurrencyAmount: -2.4 } }] },
          { SellerSKU: '', OrderAdjustmentItemId: 'adj-x' }] },
        { AmazonOrderId: '', PostedDate: '2025-12-21T00:00:00Z', ShipmentItemAdjustmentList: [{ SellerSKU: 'sku-b' }] },
      ] },
    });
    expect(nextToken).toBe('N2');
    expect(events).toEqual([{ eventType: 'refund', orderId: 'o-1', sku: 'sku-a', eventKey: 'adj-1', fnSku: null, asin: null, eventDate: new Date('2025-12-20T12:00:00Z'), quantity: 2, amount: 29.99, currency: 'USD', detail: null }]);
    expect(parseRefundEvents(undefined)).toEqual({ events: [], nextToken: null });
  });

  it('refunds: the referral fee refunded with the principal is taken off (what Amazon pays for a unit never returned, before the fulfillment fee)', () => {
    const { events } = parseRefundEvents({ FinancialEvents: { RefundEventList: [
      { AmazonOrderId: 'o-1', PostedDate: '2026-10-11T00:00:00Z', ShipmentItemAdjustmentList: [
        { SellerSKU: 'sku-a', OrderAdjustmentItemId: 'adj-1', QuantityShipped: 1,
          ItemChargeAdjustmentList: [{ ChargeType: 'Principal', ChargeAmount: { CurrencyCode: 'USD', CurrencyAmount: -39.95 } }],
          ItemFeeAdjustmentList: [{ FeeType: 'Commission', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: 5.99 } }, { FeeType: 'RefundCommission', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: -1.2 } }] }] },
    ] } });
    expect(events[0]).toMatchObject({ amount: 33.96, detail: 'principal 39.95, referral 5.99' });
  });

  it('fee events: re-measurement credits by order (0 skipped, keyed by window and place), FBA lines kept only for orders with a measured product', () => {
    const fba = (sku: string, id: string, qty: number, fee: number) => ({ SellerSKU: sku, OrderItemId: id, QuantityShipped: qty, ItemFeeList: [
      { FeeType: 'Commission', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: -5.99 } }, { FeeType: 'FBAPerUnitFulfillmentFee', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: -fee } }] });
    const credit = (orderId: string, amount: number) => ({ AmazonOrderId: orderId, FeeReason: 'WeightDimensionChange', FeeList: [
      { FeeType: 'FBAPerUnitFulfillmentFee', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: amount } }, { FeeType: 'FBAWeightBasedFee', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: 0 } }] });
    const win = new Date('2026-10-01T00:00:00Z');
    const seen = new Map<string, number>();
    const payload = { FinancialEvents: {
      ShipmentEventList: [
        { AmazonOrderId: 'o-1', PostedDate: '2026-10-05T00:00:00Z', ShipmentItemList: [fba('s1', 'i1', 1, 6.1), fba('s2', 'i2', 2, 11.2)] }, // s1 measured: both lines kept
        { AmazonOrderId: 'o-2', PostedDate: '2026-10-06T00:00:00Z', ShipmentItemList: [fba('s2', 'i3', 1, 5.6)] }, // no measured product
        { AmazonOrderId: 'o-3', PostedDate: '2026-10-07T00:00:00Z', ShipmentItemList: [{ SellerSKU: 's1', OrderItemId: 'i4', QuantityShipped: 1, ItemFeeList: [] }] }, // seller-fulfilled
      ],
      ServiceFeeEventList: [credit('o-1', 0.17), credit('o-1', 0.15), credit('o-2', 0), { AmazonOrderId: 'o-9', FeeList: [], FeeDescription: 'FBA Inbound Placement Service Fee' }],
    } };
    const { sales, credits } = parseFeeEvents(payload, new Set(['s1']), win, seen);
    expect(sales.map((e) => [e.eventType, e.orderId, e.sku, e.eventKey, e.quantity, e.amount])).toEqual([['sale', 'o-1', 's1', 'i1', 1, 6.1], ['sale', 'o-1', 's2', 'i2', 2, 11.2]]);
    expect(credits.map((e) => [e.eventType, e.orderId, e.sku, e.eventKey, e.amount, e.eventDate])).toEqual([
      ['fee_credit', 'o-1', '', 'wdc:2026-10-01T00:00:00.000Z:0', 0.17, win], ['fee_credit', 'o-1', '', 'wdc:2026-10-01T00:00:00.000Z:1', 0.15, win]]);
    // the next page of the same window carries on counting
    expect(parseFeeEvents({ FinancialEvents: { ServiceFeeEventList: [credit('o-1', 0.4)] } }, new Set(['s1']), win, seen).credits[0]!.eventKey).toBe('wdc:2026-10-01T00:00:00.000Z:2');
  });

  it('sale lines: FBA lines of every order with their fulfillment fee; an order named with no FBA line is still listed', () => {
    const line = (sku: string, fee: number | null, qty = 1) => ({ SellerSKU: sku, OrderItemId: 'i-' + sku, QuantityShipped: qty,
      ItemFeeList: fee === null ? [{ FeeType: 'Commission', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: -2 } }] : [{ FeeType: 'FBAPerUnitFulfillmentFee', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: -fee } }] });
    const r = parseSaleLines({ FinancialEvents: { ShipmentEventList: [
      { AmazonOrderId: 'o-1', PostedDate: '2025-11-20T10:00:00Z', ShipmentItemList: [line('a', 12.2, 2)] },
      { AmazonOrderId: 'o-2', PostedDate: '2025-11-21T10:00:00Z', ShipmentItemList: [line('b', null)] }, // shipped by the seller
    ] } });
    expect(r.sales.map((e) => [e.orderId, e.sku, e.quantity, e.amount, e.eventKey])).toEqual([['o-1', 'a', 2, 12.2, 'i-a']]);
    expect([...r.orders]).toEqual(['o-1', 'o-2']);
  });

  it('customer returns report: one event per returned unit line, keyed by license plate', () => {
    const events = parseCustomerReturns(tsv(['return-date', 'order-id', 'sku', 'asin', 'fnsku', 'quantity', 'detailed-disposition', 'reason', 'status', 'license-plate-number'],
      ['2025-12-28T00:00:00+00:00', 'o-1', 'sku-a', 'A1', 'FN1', '1', 'SELLABLE', 'DEFECTIVE', 'Unit returned to inventory', 'LPN1'], ['', '', 'sku-a', '', '', '1', '', '', '', '']));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventType: 'return', orderId: 'o-1', sku: 'sku-a', eventKey: 'LPN1', fnSku: 'FN1', quantity: 1, detail: 'SELLABLE / Unit returned to inventory / DEFECTIVE' });
  });

  it('reimbursements report: only customer-order reasons, a reversal of one counts back', () => {
    const events = parseOrderReimbursements(tsv(['approval-date', 'reimbursement-id', 'amazon-order-id', 'reason', 'original-reimbursement-type', 'sku', 'fnsku', 'asin', 'amount-total', 'quantity-reimbursed-total', 'currency-unit'],
      ['2026-01-05', 'r1', 'o-3', 'CustomerReturn', '', 'sku-a', 'FN1', 'A1', '15', '1', 'USD'],
      ['2026-01-06', 'r2', 'o-4', 'Reimbursement_Reversal', 'CustomerServiceIssue', 'sku-a', 'FN1', 'A1', '-15', '-1', 'USD'],
      ['2026-01-07', 'r3', 'o-5', 'Lost_Warehouse', '', 'sku-a', 'FN1', 'A1', '15', '1', 'USD'],
      ['2026-01-08', 'r4', 'o-6', 'Reimbursement_Reversal', 'Lost_Warehouse', 'sku-a', 'FN1', 'A1', '-15', '-1', 'USD']));
    expect(events.map((e) => [e.orderId, e.quantity])).toEqual([['o-3', 1], ['o-4', -1]]);
  });

  it('storage fees: the fee above what the seller\'s measurements would cost, per FNSKU and month, dated the 7th of the next month', () => {
    const lines = parseStorageFees(tsv(['asin', 'fnsku', 'month_of_charge', 'longest_side', 'median_side', 'shortest_side', 'measurement_units', 'average_quantity_on_hand', 'estimated_monthly_storage_fee', 'currency'],
      ['A1', 'FN1', '2026-01', '10', '10', '10', 'inches', '3', '2.00', 'USD'], ['A1', 'FN1', '2026-01', '10', '10', '10', 'inches', '1', '2.00', 'USD'],
      ['A2', 'FN2', '2026-01', '10', '10', '10', 'inches', '5', '9.00', 'USD'], ['A3', 'FN3', '2026-01', '10', '10', '10', 'inches', '5', '9.00', 'USD']));
    expect(lines).toHaveLength(4);
    const fp = (fnSKU: string, l: number, m: number, s: number): FeeProtector => newFeeProtector({ fnSKU, sku: 'sku-' + fnSKU, asin: '', longest: l, median: m, shortest: s, dimensionUnits: 'inches', feeProtectorType: 'Actual' });
    // FN1 is half Amazon's volume; FN2 is not smaller; FN3 has no measurements of the seller
    const actual = new Map([['FN1', fp('FN1', 10, 10, 5)], ['FN2', fp('FN2', 10, 10, 10)]]);
    const claims = storageClaims(lines, actual, new Map());
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ claimKey: 'FN1|2026-01', fnSKU: 'FN1', sku: 'sku-FN1', orderId: '2026-01', units: 4, unitValue: 0.5, basis: 'fee', currency: 'USD', eventDate: new Date('2026-02-07T00:00:00Z') });
  });
});

describe.skipIf(!TEST_MYSQL_URL)('BackendOtherClaims detectors (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const token = () => newPersonTokens({ id: TOK, personId: P, region: 'USA' });
  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  const ev = (eventType: ReturnEvent['eventType'], orderId: string, day: string, quantity: number, amount: number | null = null): ReturnEvent => ({
    eventType, orderId, sku: 'sku-a', eventKey: `${eventType}-${orderId}-${day}-${quantity}`, fnSku: eventType === 'refund' ? null : 'FN1', asin: null,
    eventDate: new Date(`${day}T12:00:00Z`), quantity, amount, currency: amount === null ? null : 'USD', detail: null,
  });
  const claims = () => raw('SELECT ClaimType t, OrderId o, FnSKU f, Units u, UnitValue v, ExpectedAmount x, ValuationBasis b, ClaimStatus s, CaseId c, IsActive a FROM BackendOtherClaims ORDER BY OrderId');

  it('returns: refunded units neither sent back nor reimbursed, once the refund is 60 days old; a later return removes the claim unless a case was filed', async () => {
    // today is 4 Mar 2026
    await k.repos.returnEvents.store([
      ev('refund', 'o-1', '2025-12-20', 2, 30), ev('return', 'o-1', '2025-12-28', 1), // 1 of 2 back: 1 to claim at 15
      ev('refund', 'o-2', '2026-02-01', 1, 9), // refunded 31 days ago: too early
      ev('refund', 'o-3', '2025-12-21', 1, 12), ev('reimbursement', 'o-3', '2026-01-05', 1), // Amazon paid it already
      ev('refund', 'o-4', '2025-12-22', 1, 20), ev('reimbursement', 'o-4', '2026-01-05', 1), ev('reimbursement', 'o-4', '2026-01-09', -1), // paid, then taken back
      ev('refund', 'o-5', '2025-09-01', 1, 5), // older than the look-back
    ], token());
    expect(await k.repos.backendOtherClaims.detectReturns(token())).toEqual({ inserted: 2, updated: 0, removed: 0 });
    expect(await claims()).toEqual([
      { t: 'returns', o: 'o-1', f: 'FN1', u: 1, v: 15, x: 15, b: 'refund', s: 'open', c: '', a: 1 },
      { t: 'returns', o: 'o-4', f: 'FN1', u: 1, v: 20, x: 20, b: 'refund', s: 'open', c: '', a: 1 },
    ]);

    // a case is filed for o-4; then both orders come back
    await raw("UPDATE BackendOtherClaims SET CaseId = 'C-9' WHERE OrderId = 'o-4'");
    await k.repos.returnEvents.store([ev('return', 'o-1', '2026-03-01', 1), ev('return', 'o-4', '2026-03-01', 1)], token());
    expect(await k.repos.backendOtherClaims.detectReturns(token())).toEqual({ inserted: 0, updated: 0, removed: 1 });
    expect((await claims()).filter((c) => c.a === 1).map((c) => [c.o, c.c])).toEqual([['o-4', 'C-9']]);
  });

  it('returns: a return or reimbursement under another SKU of the same order still settles the refund (Amazon\'s reports name other SKUs)', async () => {
    await k.repos.returnEvents.store([
      { ...ev('refund', 'o-1', '2025-12-20', 1, 28), sku: 'BUE-1018 FBA' }, { ...ev('reimbursement', 'o-1', '2026-01-05', 1), sku: 'BUE-1018' }, // paid under another SKU
      { ...ev('refund', 'o-2', '2025-12-20', 1, 28), sku: 'BUE-1016 FBA' }, { ...ev('reimbursement', 'o-2', '2026-01-05', 1), sku: '2B-3KII-5VV4' },
      { ...ev('refund', 'o-3', '2025-12-20', 1, 10), sku: 'a' }, { ...ev('refund', 'o-3', '2025-12-20', 1, 20), sku: 'b' }, { ...ev('return', 'o-3', '2026-01-02', 1), sku: 'b' },
      { ...ev('refund', 'o-4', '2025-12-20', 2, 40), sku: 'c' }, { ...ev('reimbursement', 'o-4', '2026-01-05', 1), sku: 'other' }, // 1 of 2 paid
    ], token());
    await k.repos.backendOtherClaims.detectReturns(token());
    expect(await raw('SELECT OrderId o, SKU s, Units u FROM BackendOtherClaims WHERE IsActive = 1 ORDER BY OrderId, SKU')).toEqual([
      { o: 'o-3', s: 'a', u: 1 }, // the return was of SKU b: a is still owed
      { o: 'o-4', s: 'c', u: 1 },
    ]);
  });

  it('returns: valued as Amazon pays them, the refund less referral (in the refund amount) less the fulfillment fee from the fees report', async () => {
    await k.repos.feeProtector.insertRange([newFeeProtector({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', sku: 'sku-a', fnSKU: 'FN1', asin: 'A1', feeProtectorType: 'Amazon', category: 'Other', longest: 6, median: 6, shortest: 2, dimensionUnits: 'inches', weight: 1.5, weightUnits: 'pounds', fees: 11.6, feesCurrency: 'USD', fulfillmentFee: 5.61, unitsSold: 0, moneyLost: 0 })], P);
    await k.repos.returnEvents.store([ev('refund', 'o-1', '2025-12-20', 1, 33.96), { ...ev('refund', 'o-2', '2025-12-20', 2, 40), sku: 'sku-b' }], token());
    await k.repos.backendOtherClaims.detectReturns(token());
    expect(await raw('SELECT OrderId o, UnitValue v, ExpectedAmount x, Details d FROM BackendOtherClaims ORDER BY OrderId')).toEqual([
      { o: 'o-1', v: 28.35, x: 28.35, d: "refunded 1, returned 0, reimbursed 0; refund less referral fee and fulfillment fee 5.61 from today's fee report" },
      { o: 'o-2', v: 20, x: 40, d: 'refunded 2, returned 0, reimbursed 0; refund less referral fee (fulfillment fee unknown)' },
    ]);
  });

  it('returns: the fulfillment fee Amazon charged on the order wins over the fee report; an order shipped by the seller is not claimed', async () => {
    await k.repos.feeProtector.insertRange([newFeeProtector({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', sku: 'sku-a', fnSKU: 'FN1', asin: 'A1', feeProtectorType: 'Amazon', category: 'Other', longest: 6, median: 6, shortest: 2, dimensionUnits: 'inches', weight: 1.5, weightUnits: 'pounds', fees: 11.6, feesCurrency: 'USD', fulfillmentFee: 5.61, unitsSold: 0, moneyLost: 0 })], P);
    const checked = (orderId: string, detail: string): ReturnEvent => ({ eventType: 'order_checked', orderId, sku: '', eventKey: 'order', fnSku: null, asin: null, eventDate: new Date(), quantity: 0, amount: null, currency: null, detail });
    await k.repos.returnEvents.store([
      ev('refund', 'o-1', '2025-12-20', 1, 33.96), { ...ev('sale', 'o-1', '2025-11-20', 2, 12.2), eventKey: 'item-1' }, // Amazon charged 6.10 a unit (peak) on this order
      ev('refund', 'o-2', '2025-12-20', 1, 33.96), checked('o-2', 'not FBA'), // the seller shipped it
      ev('refund', 'o-3', '2025-12-20', 1, 33.96), checked('o-3', 'no sale found'), // Amazon gave no sale: the fee report's fee
    ], token());
    expect(await k.repos.returnEvents.refundedOrdersToRead(TOK, new Date('2025-01-01'), 10)).toEqual([]); // all three already read
    await k.repos.backendOtherClaims.detectReturns(token());
    expect(await raw('SELECT OrderId o, UnitValue v, Details d FROM BackendOtherClaims ORDER BY OrderId')).toEqual([
      { o: 'o-1', v: 27.86, d: 'refunded 1, returned 0, reimbursed 0; refund less referral fee and fulfillment fee 6.1 from the order' },
      { o: 'o-3', v: 28.35, d: "refunded 1, returned 0, reimbursed 0; refund less referral fee and fulfillment fee 5.61 from today's fee report" },
    ]);
  });

  it('returns: refunded orders still to read by order, newest first, at most the limit', async () => {
    await k.repos.returnEvents.store([
      ev('refund', 'o-1', '2025-12-20', 1, 10), ev('refund', 'o-2', '2025-12-22', 1, 10), ev('refund', 'o-3', '2025-12-21', 1, 10),
      ev('refund', 'o-4', '2025-12-23', 1, 10), { ...ev('sale', 'o-4', '2025-12-01', 1, 5), eventKey: 'item' }, // already has its sale line
      ev('refund', 'o-5', '2025-06-01', 1, 10), // before `since`
    ], token());
    expect(await k.repos.returnEvents.refundedOrdersToRead(TOK, new Date('2025-10-01'), 2)).toEqual(['o-2', 'o-3']);
  });

  it('removals: units of a completed Return order neither cancelled, shipped, disposed nor in process, valued at the seller\'s cost', async () => {
    await raw('INSERT INTO ProductCosts (Id, PersonId, PersonTokenId, Region, SKU, FnSKU, ASIN, Cost, Currency, CreatedOn, ModifiedOn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())',
      [uid(), P, TOK.toLowerCase(), 'USA', 'sku-a', 'FN1', null, 8, 'USD']);
    const hdr = ['request-date', 'order-id', 'order-type', 'order-status', 'last-updated-date', 'sku', 'fnsku', 'disposition', 'requested-quantity', 'cancelled-quantity', 'disposed-quantity', 'shipped-quantity', 'in-process-quantity', 'removal-fee', 'currency'];
    await k.repos.removalOrders.storeTabbedData(tsv(hdr,
      ['2026-01-10T00:00:00+00:00', 'r-1', 'Return', 'Completed', '2026-01-20T00:00:00+00:00', 'sku-a', 'FN1', 'Sellable', '5', '1', '0', '2', '0', '1', 'USD'], // 2 missing, at cost
      ['2026-01-10T00:00:00+00:00', 'r-2', 'Return', 'Completed', '2026-01-20T00:00:00+00:00', 'sku-b', 'FN2', 'Sellable', '3', '0', '0', '2', '0', '1', 'USD'], // 1 missing, no cost
      ['2026-01-10T00:00:00+00:00', 'r-3', 'Return', 'Pending', '2026-01-20T00:00:00+00:00', 'sku-a', 'FN1', 'Sellable', '3', '0', '0', '0', '0', '1', 'USD'], // still open
      ['2026-01-10T00:00:00+00:00', 'r-4', 'Disposal', 'Completed', '2026-01-20T00:00:00+00:00', 'sku-a', 'FN1', 'Sellable', '3', '0', '1', '0', '0', '1', 'USD'], // a disposal order
    ), token());
    await k.repos.backendOtherClaims.detectRemovals(token());
    expect((await claims()).map((c) => [c.o, c.u, c.v, c.x, c.b])).toEqual([['r-1', 2, 8, 16, 'cost'], ['r-2', 1, null, null, 'amazon_estimate']]);
  });

  it('removals: listed only 15 days after the last update; the 75 days count from the request date', async () => {
    const hdr = ['request-date', 'order-id', 'order-type', 'order-status', 'last-updated-date', 'sku', 'fnsku', 'disposition', 'requested-quantity', 'cancelled-quantity', 'disposed-quantity', 'shipped-quantity', 'in-process-quantity', 'removal-fee', 'currency'];
    k.clock.now = new Date('2026-03-04T10:00:00Z');
    await k.repos.removalOrders.storeTabbedData(tsv(hdr,
      ['2026-01-10T00:00:00+00:00', 'r-old', 'Return', 'Completed', '2026-02-10T00:00:00+00:00', 'sku-a', 'FN1', 'Sellable', '2', '0', '0', '1', '0', '1', 'USD'], // last update 22 days ago
      ['2026-02-01T00:00:00+00:00', 'r-new', 'Return', 'Completed', '2026-02-25T00:00:00+00:00', 'sku-a', 'FN1', 'Sellable', '2', '0', '0', '1', '0', '1', 'USD'], // 7 days ago: too early
    ), token());
    await k.repos.backendOtherClaims.detectRemovals(token());
    const rows = await raw(`SELECT OrderId o, DATE_FORMAT(EventDate, '%Y-%m-%d') e, DATE_FORMAT(ClaimableUntil, '%Y-%m-%d') u FROM BackendOtherClaims WHERE ClaimType = 'removals' AND IsActive = 1`);
    expect(rows.map((r) => [r.o, r.e, r.u])).toEqual([['r-old', '2026-01-10', '2026-03-26']]);
  });
});

describe.skipIf(!TEST_MYSQL_URL)('removal orders that came back damaged or wrongly graded (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const Q = U(2), TOK_AU = U(11), TOKQ = U(12);
  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  const hdr = ['request-date', 'order-id', 'order-type', 'order-status', 'last-updated-date', 'sku', 'fnsku', 'disposition', 'requested-quantity', 'cancelled-quantity', 'disposed-quantity', 'shipped-quantity', 'in-process-quantity', 'removal-fee', 'currency'];
  const us = newPersonTokens({ id: TOK, personId: P, region: 'USA', sellerName: 'US shop', isActive: true });
  const au = newPersonTokens({ id: TOK_AU, personId: P, region: 'AUS', sellerName: 'AU shop', isActive: true });
  const seed = async () => {
    await k.repos.personTokens.insertRange([us, au, newPersonTokens({ id: TOKQ, personId: Q, region: 'USA', isActive: true })], P);
    await raw('INSERT INTO ProductCosts (Id, PersonId, PersonTokenId, Region, SKU, FnSKU, ASIN, Cost, Currency, CreatedOn, ModifiedOn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())',
      [uid(), P, TOK.toLowerCase(), 'USA', 'sku-a', 'FN1', null, 8, 'USD']);
    await k.repos.removalOrders.storeTabbedData(tsv(hdr,
      ['2026-01-10T00:00:00+00:00', 'r-1', 'Return', 'Completed', '2026-01-20T00:00:00+00:00', 'sku-a', 'FN1', 'Sellable', '3', '0', '0', '3', '0', '1', 'USD'],
      ['2026-01-10T00:00:00+00:00', 'r-1', 'Return', 'Completed', '2026-01-20T00:00:00+00:00', 'sku-a', 'FN1', 'Unsellable', '1', '0', '0', '1', '0', '1', 'USD'],
      ['2026-01-10T00:00:00+00:00', 'd-1', 'Disposal', 'Completed', '2026-01-20T00:00:00+00:00', 'sku-a', 'FN1', 'Sellable', '2', '0', '2', '0', '0', '1', 'USD'], // never reaches the seller
    ), us);
    await k.repos.removalOrders.storeTabbedData(tsv(hdr,
      ['2026-01-05T00:00:00+00:00', 'a-1', 'Return', 'Completed', '2026-01-15T00:00:00+00:00', 'sku-z', 'FNZ', 'Sellable', '2', '0', '0', '2', '0', '1', 'AUD'],
    ), au);
  };
  const claims = () => raw(`SELECT ClaimType t, OrderId o, Units u, UnitValue v, ExpectedAmount x, ValuationBasis b, ClaimStatus s,
    DATE_FORMAT(EventDate, '%Y-%m-%d') e, DATE_FORMAT(ClaimableUntil, '%Y-%m-%d') until FROM BackendOtherClaims WHERE IsActive = 1 ORDER BY OrderId, ClaimType`);
  const report = (over: Record<string, unknown>) => ({ personTokenId: TOK, orderId: 'r-1', fnSku: 'FN1', problemType: 'damaged', units: 1, ...over });

  it('lists the orders shipped back to the seller (every disposition together), never a disposal or another person\'s', async () => {
    await seed();
    const rows = await k.repos.removalProblems.list(P);
    expect(rows.map((r) => [r.sellerName, r.orderId, r.fnSku, r.shipped, r.requestDate, r.lastUpdatedDate, r.problems])).toEqual([
      ['US shop', 'r-1', 'FN1', 4, '2026-01-10', '2026-01-20', []],
      ['AU shop', 'a-1', 'FNZ', 2, '2026-01-05', '2026-01-15', []],
    ]);
    expect(await k.repos.removalProblems.list(Q)).toEqual([]);
  });

  it('a report becomes a claim at the seller\'s cost: damaged counts 60 days from the day received (US), the day defaults to the last update', async () => {
    await seed(); // today is 4 Mar 2026
    await k.repos.removalProblems.save(P, report({ units: 2, receivedDate: '2026-01-25', note: 'box crushed' }));
    await k.repos.removalProblems.save(P, report({ problemType: 'grading', units: 1 }));
    expect(await claims()).toEqual([
      { t: 'removal_damaged', o: 'r-1', u: 2, v: 8, x: 16, b: 'cost', s: 'open', e: '2026-01-25', until: '2026-03-26' },
      { t: 'removal_grading', o: 'r-1', u: 1, v: 8, x: 8, b: 'cost', s: 'open', e: '2026-01-20', until: '2026-03-21' },
    ]);
    const listed = (await k.repos.removalProblems.list(P, TOK))[0]!;
    expect(listed.problems).toEqual([
      { problemType: 'damaged', units: 2, receivedDate: '2026-01-25', note: 'box crushed' },
      { problemType: 'grading', units: 1, receivedDate: '2026-01-20', note: '' },
    ]);
    expect((await raw(`SELECT Details d FROM BackendOtherClaims WHERE ClaimType = 'removal_damaged'`))[0].d).toBe("arrived damaged: 2 of 4 shipped, received 2026-01-25; seller's note: box crushed; no photos yet");
    // units 0 removes the report and its claim
    await k.repos.removalProblems.save(P, report({ units: 0 }));
    expect((await claims()).map((c) => c.t)).toEqual(['removal_grading']);
    // reported again: the removed row comes back (its key is still taken), no duplicate
    const idOf = async (t: string) => (await raw(`SELECT Id i, IsActive a FROM BackendOtherClaims WHERE ClaimType = '${t}'`)) as { i: string; a: number }[];
    const before = await idOf('removal_damaged');
    await k.repos.removalProblems.save(P, report({ units: 3 }));
    expect(await idOf('removal_damaged')).toEqual([{ i: before[0]!.i, a: 1 }]);
    expect((await claims()).find((c) => c.t === 'removal_damaged')!.u).toBe(3);
    // deleted by the team in the back office: stays deleted when the seller changes the report
    const row = (await k.repos.backendOtherClaims.get((c) => c.claimType === 'removal_grading'))[0]!;
    await k.repos.backendOtherClaims.delete(row, U(99));
    await k.repos.removalProblems.save(P, report({ problemType: 'grading', units: 2 }));
    expect(await idOf('removal_grading')).toEqual([{ i: row.id, a: 0 }]);
  });

  it('Australia: 120 days; grading counts from the removal date (the order\'s request date)', async () => {
    await seed();
    await k.repos.removalProblems.save(P, report({ personTokenId: TOK_AU, orderId: 'a-1', fnSku: 'FNZ', problemType: 'grading', units: 2, receivedDate: '2026-02-01' }));
    await k.repos.removalProblems.save(P, report({ personTokenId: TOK_AU, orderId: 'a-1', fnSku: 'FNZ', problemType: 'damaged', units: 1, receivedDate: '2026-02-01' }));
    expect((await claims()).map((c) => [c.t, c.e, c.until, c.b])).toEqual([
      ['removal_damaged', '2026-02-01', '2026-06-01', 'amazon_estimate'],
      ['removal_grading', '2026-01-05', '2026-05-05', 'amazon_estimate'],
    ]);
  });

  it('photos: JPEG, PNG or PDF (read from the bytes), at most 10 MB and 10 per line; the claim counts them; only the seller and the back office in scope see them', async () => {
    await seed();
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a png')]);
    const photo = (over: Record<string, unknown> = {}) => ({ personTokenId: TOK, orderId: 'r-1', fnSku: 'FN1', fileName: 'C:\\pics\\box.png', data: PNG.toString('base64'), ...over });
    await k.repos.removalProblems.save(P, report({ units: 1 }));
    const added = await k.repos.removalProblems.addPhoto(P, photo());
    expect([added.fileName, added.contentType]).toEqual(['box.png', 'image/png']);
    expect((await k.repos.removalProblems.list(P, TOK))[0]!.photos.map((f) => f.fileName)).toEqual(['box.png']);
    const details = async () => (await raw(`SELECT Details d FROM BackendOtherClaims WHERE ClaimType = 'removal_damaged'`))[0].d as string;
    expect(await details()).toMatch(/; 1 photo$/);
    // the seller downloads it; another person cannot
    expect((await k.repos.removalProblems.photo(P, added.id))!.data.equals(PNG)).toBe(true);
    expect(await k.repos.removalProblems.photo(Q, added.id)).toBeNull();
    // the back office, by claim
    const claimId = (await raw(`SELECT Id FROM BackendOtherClaims WHERE ClaimType = 'removal_damaged'`))[0].Id as string;
    expect((await k.repos.removalProblems.photosOfClaim(claimId)).map((f) => f.id)).toEqual([added.id]);
    const none = { all: false as const, personIds: new Set<string>(), tokenIds: new Set<string>() };
    const granted = { all: false as const, personIds: new Set([P.toLowerCase()]), tokenIds: new Set([TOK.toLowerCase()]) };
    expect(await k.repos.removalProblems.photosOfClaim(claimId, none)).toEqual([]);
    expect(await k.repos.removalProblems.photoForAdmin(added.id, none)).toBeNull();
    expect((await k.repos.removalProblems.photoForAdmin(added.id, granted))!.contentType).toBe('image/png');
    // refused
    const refused = (over: Record<string, unknown>) => expect(k.repos.removalProblems.addPhoto(P, photo(over))).rejects.toThrow(RangeError);
    await refused({ data: Buffer.from('just text').toString('base64') });
    await refused({ data: '' });
    await refused({ data: Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]).toString('base64') });
    await refused({ personTokenId: TOKQ });
    await refused({ orderId: 'd-1' });
    for (let i = 0; i < 9; i++) await k.repos.removalProblems.addPhoto(P, photo({ fileName: `p${i}.pdf`, data: Buffer.from('%PDF-1.4 x').toString('base64') }));
    await refused({});
    // removing: only the seller's own
    expect(await k.repos.removalProblems.deletePhoto(Q, added.id)).toBe(false);
    expect(await k.repos.removalProblems.deletePhoto(P, added.id)).toBe(true);
    expect(await details()).toMatch(/; 9 photos$/);
  });

  it('refuses: another person\'s account, an order not on the account, a disposal order, more units than shipped, an unknown problem, a bad or future date', async () => {
    await seed();
    const refused = (over: Record<string, unknown>) => expect(k.repos.removalProblems.save(P, report(over))).rejects.toThrow(RangeError);
    await refused({ personTokenId: TOKQ });
    await refused({ orderId: 'nope' });
    await refused({ orderId: 'd-1' });
    await refused({ units: 5 });
    await refused({ units: 1.5 });
    await refused({ problemType: 'lost' });
    await refused({ receivedDate: '25/01/2026' });
    await refused({ receivedDate: '2026-04-01' });
    expect(await raw('SELECT * FROM RemovalProblems')).toEqual([]);
  });
});
