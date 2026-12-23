/**
 * The columns of the customer lists, as the pages define them (client/src/pages/{Shipments,FeeProtector,Cases,Reports,Notifications,Tickets}.tsx): the key and caption,
 * which columns can be sorted / filtered / searched, the SORT value and the text the filter matches. Copied from those pages, not reinvented; the golden test
 * (test/golden/grids.json, produced by the client's own column definitions) fails when a copy drifts.
 */
import { guidEq } from '../../common/guid.js';
import { ZERO_GUID } from '../../db/csharpDefaults.js';
import type { GridQuery, GridSpec } from '../query.js';
import { formatDate, str } from '../format.js';
import { byDay, byMonth, dayOf } from '../dateWindow.js';
import { shipmentDay } from '../../repositories/claimDates.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

const s = (v: string | null | undefined) => v ?? '';
/** `HighlightColor == 0 ? "black" : ... : "green"` - the text the Action column filter matches. */
export const highlightName = (color: number): string => (color === 0 ? 'black' : color === 1 ? 'red' : color === 2 ? 'yellow' : 'green');
const SEP = '\u0000';

/** The seller select of the page: every row, or only the rows of one seller account (case-insensitive guid match). */
export function byToken(rows: Row[], q: GridQuery): Row[] {
  const t = q.extra['token'];
  if (t === undefined || t === ZERO_GUID) return rows;
  return rows.filter((r) => guidEq(r['personTokenId'], t));
}

/**
 * The shared date picker (dateWindow.ts) on each dated list: the date shown in that list's own table; a row without one always stays.
 * Fee Protector has no date (each row is a running balance), so it has no picker.
 */
export const casesByDate = byDay<Row>((r) => dayOf(r['lastUpdated']));
export const shipmentsByDate = byDay<Row>((r) => shipmentDay(r['shipmentName'] as string | null, r['region'] as string | null));
/** a report covers a whole month: kept when that month overlaps the range */
export const reportsByMonth = byMonth<Row>((r) => dayOf(r['startDate']));
export const notificationsByDate = byDay<Row>((r) => dayOf(r['notificationDate']));
export const ticketsByDate = byDay<Row>((r) => dayOf(r['creationDate']));

/** Fee Protector lists the Amazon rows only (the Actual rows are looked up beside them), then the seller filter. */
export const amazonRowsByToken = (rows: Row[], q: GridQuery): Row[] => byToken(rows.filter((r) => r['feeType'] === 'Amazon'), q);

export const shipmentsSpec: GridSpec<Row> = {
  name: 'shipments',
  columns: [
    { key: 'Region', caption: 'Region', value: (r) => r['region'] },
    { key: 'ShipmentName', caption: 'Name', value: (r) => r['shipmentName'] },
    { key: 'ShipmentId', caption: 'Shipment Id', value: (r) => r['shipmentId'] },
    { key: 'CaseStatus', caption: 'Case Status', value: (r) => r['caseStatus'] },
    { key: 'ShippedQuantity', caption: 'Shipped Qty', value: (r) => r['shippedQuantity'] },
    { key: 'ReceivedQuantity', caption: 'Received Qty', value: (r) => r['receivedQuantity'] },
    { key: 'DiscrepancyQuantity', caption: 'Discrepancy Qty', value: (r) => r['discrepancyQuantity'] },
    { key: 'HighlightColor', caption: 'Action', searchable: false, value: (r) => r['highlightColor'], filterText: (r) => highlightName(r['highlightColor']) },
  ],
};

export const feeProtectorSpec: GridSpec<Row> = {
  name: 'fees',
  columns: [
    { key: 'Region', caption: 'Region', value: (r) => r['region'] ?? '' },
    // ASIN, FnSKU and Category are columns of their own (sortable / filterable one by one); the Item column still matches all of them together, as it always did
    { key: 'Asin', caption: 'ASIN', value: (r) => r['asin'] ?? '' },
    { key: 'FnSku', caption: 'FnSKU', value: (r) => r['fnSKU'] ?? '' },
    { key: 'Category', caption: 'Category', value: (r) => r['category'] ?? '' },
    { key: 'Title', caption: 'Item', value: (r) => r['title'] ?? '', filterText: (r) => [r['title'], r['asin'], r['fnSKU'], r['category']].map(str).join(SEP) },
    {
      key: 'Cost', caption: 'Dimensions', value: (r) => r['cost'] ?? 0.0,
      filterText: (r) => [r['longest'], r['median'], r['shortest'], r['weight'], r['cost']].map((v) => (v === null ? '' : String(v))).concat([r['dimensionUnits'], r['weightUnits'], r['currency']].map(str)).join(SEP),
    },
    { key: 'UnitsSold', caption: 'Sold Units', value: (r) => r['unitsSold'] },
    { key: 'MoneyLost', caption: 'Money Lost', value: (r) => r['moneyLost'] },
    { key: 'HighlightColor', caption: 'Action', searchable: false, value: (r) => r['highlightColor'], filterText: (r) => highlightName(r['highlightColor']) },
  ],
};

export const casesSpec: GridSpec<Row> = {
  name: 'cases',
  columns: [
    { key: 'Region', caption: 'Region', value: (r) => s(r['region']) },
    { key: 'LastUpdated', caption: 'Last Updated', value: (r) => r['lastUpdated'], filterText: (r) => (r['lastUpdated'] ? formatDate(r['lastUpdated'], 'dd-MMM-yyyy') : '') },
    { key: 'CaseId', caption: 'Case Id', value: (r) => s(r['caseId']) },
    { key: 'CaseSource', caption: 'Type', value: (r) => s(r['caseSource']) },
    { key: 'Discrepancy', caption: 'Discrepancy', value: (r) => r['discrepancy'], filterText: (r) => str(r['discrepancy']) },
    { key: 'Expected', caption: 'Expected', value: (r) => r['expected'], filterText: (r) => str(r['expected']) },
    { key: 'Reimbursed', caption: 'Reimbursed', value: (r) => r['reimbursed'], filterText: (r) => str(r['reimbursed']) },
    { key: 'CaseStatus', caption: 'Status', value: (r) => s(r['caseStatus']) },
    { key: 'Id', caption: 'Action', filterable: false, sortable: false, searchable: false },
  ],
};

export const reportsSpec: GridSpec<Row> = {
  name: 'reports',
  columns: [
    { key: 'Region', caption: 'Region', value: (r) => s(r['region']) },
    { key: 'Department', caption: 'Department', value: (r) => s(r['department']) },
    { key: 'StartDate', caption: 'Report Month', value: (r) => r['startDate'], filterText: (r) => formatDate(r['startDate'], 'MMM, yyyy') },
    { key: 'CreationDate', caption: 'Created Date', value: (r) => r['creationDate'], filterText: (r) => formatDate(r['creationDate'], 'dd-MMM-yyyy') },
    { key: 'TotalAmount', caption: 'Amount Reimbursed', value: (r) => r['totalAmount'], filterText: (r) => str(r['totalAmount']) },
    { key: 'TotalItems', caption: 'Items Reimbursed', value: (r) => r['totalItems'], filterText: (r) => str(r['totalItems']) },
    { key: 'ReportsId', caption: 'Action', filterable: false, sortable: false, searchable: false },
  ],
};

export const notificationsSpec: GridSpec<Row> = {
  name: 'notifications',
  columns: [
    { key: 'Region', caption: 'Region', value: (r) => s(r['region']) },
    { key: 'BackendPersonName', caption: 'Created By', value: (r) => s(r['backendPersonName']) },
    { key: 'NotificationId', caption: 'Concerned Id', value: (r) => s(r['notificationId']) },
    { key: 'NotificattionMessage', caption: 'Message', value: (r) => s(r['notificattionMessage']) },
    { key: 'NotificationDate', caption: 'UTC Time', value: (r) => r['notificationDate'], filterText: (r) => formatDate(r['notificationDate'], 'dd-MMM-yyyy hh:mm tt') },
    { key: 'HighlightColor', caption: 'Action', searchable: false, value: (r) => r['highlightColor'], filterText: (r) => highlightName(r['highlightColor']) },
  ],
};

export const ticketsSpec: GridSpec<Row> = {
  name: 'tickets',
  columns: [
    { key: 'readableTicketId', caption: 'Ticket Id', value: (r) => r['readableTicketId'] },
    { key: 'creationDate', caption: 'Created Date', value: (r) => r['creationDate'], filterText: (r) => formatDate(r['creationDate'], 'dd-MMM-yyyy') },
    { key: 'ticketSubject', caption: 'Subject', value: (r) => r['ticketSubject'] },
    { key: 'status', caption: 'Status', value: (r) => r['status'] },
    { key: 'highlightColor', caption: 'Action', searchable: false, value: (r) => r['highlightColor'], filterText: (r) => highlightName(r['highlightColor']) },
  ],
};

/**
 * Fee Protector's page recomputed `moneyLost` of every Amazon row from the paired Actual row (same asin + fnSKU, strict equality) after loading
 * (client/src/pages/FeeProtector.tsx `loadGridAgain`). The paged answer does it here, before anything is filtered, sorted or cached.
 */
export function withMoneyLostFromActual(rows: Row[]): Row[] {
  const actual = new Map<string, Row>();
  for (const a of rows) {
    if (a['feeType'] !== 'Actual') continue;
    const k = JSON.stringify([a['asin'], a['fnSKU']]);
    if (!actual.has(k)) actual.set(k, a); // Array.find: the first Actual row of the pair
  }
  return rows.map((m) => (m['feeType'] === 'Amazon' ? { ...m, moneyLost: actual.get(JSON.stringify([m['asin'], m['fnSKU']]))?.['moneyLost'] ?? 0.0 } : m));
}

/**
 * The page keeps the whole list in memory (`all`) for three things: the Actual row shown beside an Amazon row, the Actual row edit mode copies, and the Save body, which
 * posts every row with the same fnSKU + asin. The paged answer sends those rows with the page: every row (any type, any seller) that shares fnSKU + asin with a shown row.
 * It also sends a `summary` of the products behind the page (after the seller select, before search and filters): how many there are, how many already have Actual
 * dimensions, how many are overcharged, and the money lost per currency (never added across currencies).
 */
export function relatedFeeRows(all: Row[], shown: Row[], base: Row[]): Record<string, unknown> {
  const wanted = new Set(shown.map((r) => JSON.stringify([r['fnSKU'], r['asin']])));
  const hasActual = new Set(all.filter((r) => r['feeType'] === 'Actual').map((r) => JSON.stringify([r['fnSKU'], r['asin']])));
  let withActual = 0, overcharged = 0;
  const byCurrency: Record<string, number> = {};
  for (const r of base) {
    if (!hasActual.has(JSON.stringify([r['fnSKU'], r['asin']]))) continue;
    withActual++;
    const lost = typeof r['moneyLost'] === 'number' ? r['moneyLost'] : 0;
    if (lost > 0 && (r['unitsSold'] ?? 0) > 0) {
      overcharged++;
      const cur = String(r['currency'] ?? '').trim().toUpperCase();
      byCurrency[cur] = Math.round(((byCurrency[cur] ?? 0) + lost) * 100) / 100;
    }
  }
  return {
    related: all.filter((r) => wanted.has(JSON.stringify([r['fnSKU'], r['asin']]))),
    summary: { products: base.length, withActual, overcharged, moneyLostByCurrency: byCurrency },
  };
}
