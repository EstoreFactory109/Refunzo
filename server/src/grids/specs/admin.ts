/**
 * The columns of the back-office lists, as the admin pages define them (client/src/admin/pages/*): key, caption, what can be sorted / filtered / searched, the SORT value and
 * the FILTER text. Copied from those pages; test/golden/grids.json (produced by the client's own definitions in client/src/lib/gridSpecs/admin.ts) fails when a copy drifts.
 */
import { and, eq, type SQL } from 'drizzle-orm';
import type { AnyMySqlColumn } from 'drizzle-orm/mysql-core';
import { guidEq } from '../../common/guid.js';
import { ZERO_GUID } from '../../db/csharpDefaults.js';
import type { EngineColumn } from '../engine.js';
import type { GridQuery, GridSpec } from '../query.js';
import { formatDate, str } from '../format.js';
import type { Row } from './customer.js';

type Col = EngineColumn<Row>;
const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const date = (iso: string | null | undefined) => (iso ? formatDate(iso, 'dd-MMM-yyyy') : '');

// ---- the column helpers of ReconciliationPage (col.text / col.num / col.money / col.date)
const text = (key: string, caption: string): Col => ({ key, caption, value: (r) => s(r[key]) });
const num = (key: string, caption: string): Col => ({ key, caption, value: (r) => r[key] as number | null, filterText: (r) => s(r[key]) });
const money = num;
const dateCol = (key: string, caption: string): Col => ({ key, caption, value: (r) => s(r[key]), filterText: (r) => date(r[key] as string | null) });

const tail: Col[] = [
  text('claimStatus', 'Claim Status'), dateCol('claimableUntil', 'Claim By'), num('daysLeft', 'Days Left'), text('rule', 'Rule'), text('valuation', 'Valued At'),
  { key: 'reimbursedAmount', caption: 'Reimbursed', value: (r) => r['reimbursedAmount'], filterText: (r) => s(r['reimbursedAmount']) },
  { key: 'caseId', caption: 'Case Id', value: (r) => s(r['caseId']) },
  { key: 'caseStatus', caption: 'Case Status', value: (r) => s(r['caseStatus']) },
  { key: 'highlightColor', caption: 'Action', value: (r) => r['highlightColor'], filterText: (r) => s(r['highlightColor']) },
];
const inventory: Col[] = [
  text('fnSKU', 'Fn SKU'), text('asin', 'ASIN'), dateCol('dateAndTime', 'Date'), text('referenceId', 'Reference'), text('reason', 'Reason'), text('disposition', 'Disposition'),
  num('discrepancy', 'Discrepancy'), money('expectedAmount', 'Expected Amount'), num('currency', 'Currency'),
];
interface FileRef { fileName: string | null }
const files = (key: string, caption: string): Col => ({ key, caption, value: (r) => (r[key] as FileRef[]).map((f) => f.fileName ?? '').join(',') });

/** The reconciliation lists by route name (reconciliationController `type.path`, plus `shipment`). */
export const reconciliationSpecs: Record<string, GridSpec<Row>> = {
  lostinventory: { name: 'admin-lost', columns: [text('fnSKU', 'Fn SKU'), text('asin', 'ASIN'), num('lost', 'Lost'), num('found', 'Found'), num('reimbursed', 'Reimbursed Qty'), num('discrepancy', 'Discrepancy'), money('expectedAmount', 'Expected Amount'), num('currency', 'Currency'), ...tail] },
  disposedinventory: { name: 'admin-disposed', columns: [...inventory, ...tail] },
  missinginventory: { name: 'admin-missing', columns: [...inventory, ...tail] },
  damagedinventory: { name: 'admin-damaged', columns: [...inventory, ...tail] },
  underpaid: { name: 'admin-underpaid', columns: [text('fnSKU', 'Fn SKU'), dateCol('reimbursedDate', 'Date'), text('reimbursementId', 'Reimbursement Id'), text('reason', 'Reason'), num('amountPerUnit', 'Amount Per Unit'), num('amountActual', 'Actual'), num('reimbursedUnits', 'Units'), money('expectedAmount', 'Expected Amount'), num('currency', 'Currency'), ...tail] },
  otherclaims: { name: 'admin-other-claims', columns: [text('claimType', 'Type'), text('fnSKU', 'Fn SKU'), text('sku', 'SKU'), text('orderId', 'Order / Month'), dateCol('eventDate', 'Date'), num('units', 'Units'), num('unitValue', 'Per Unit'), text('details', 'Details'), money('expectedAmount', 'Expected Amount'), num('currency', 'Currency'), ...tail] },
  fees: { name: 'admin-fees', columns: [text('fnSKU', 'Fn SKU'), text('asin', 'ASIN'), num('quantity', 'Quantity'), num('chargedFee', 'Charged Fees'), num('actualFee', 'Fee Preview'), num('differenceInFees', 'Difference'), money('creditedAmount', 'Credited by Amazon'), money('expectedAmount', 'Expected Amount'), ...tail] },
  shipment: {
    name: 'admin-shipments',
    columns: [
      { key: 'shipmentId', caption: 'Shipment Id', value: (r) => str(r['shipmentId']) }, num('shippedQuantity', 'Shipped'), num('locatedQuantity', 'Located'), num('discrepancyQuantity', 'Discrepancy'), money('expectedAmount', 'Expected'), num('currency', 'Currency'),
      dateCol('eligibleCheckedOn', 'Eligible'), ...tail, files('invoiceFiles', 'Download Invoices'), files('bolFiles', 'Download BOL'),
    ],
  },
};

/** OnReadData of ReconciliationPage: client + merchant, else client, else everybody (a merchant alone is ignored). */
export function byClientMerchant(rows: Row[], q: GridQuery): Row[] {
  const personId = q.extra['personId'], tokenId = q.extra['personTokenId'];
  const c = personId !== undefined && !guidEq(personId, ZERO_GUID), m = tokenId !== undefined && !guidEq(tokenId, ZERO_GUID);
  if (c && m) return rows.filter((r) => guidEq(r['personId'], personId) && guidEq(r['personTokenId'], tokenId));
  if (c) return rows.filter((r) => guidEq(r['personId'], personId));
  return rows;
}

/** byClientMerchant as SQL (the lists paged in SQL): client + merchant, else client, else everybody. A CHAR(36) compare ignores case, like guidEq. */
export function byClientMerchantSql(q: GridQuery, personCol: AnyMySqlColumn, tokenCol: AnyMySqlColumn): SQL | undefined {
  const personId = q.extra['personId'], tokenId = q.extra['personTokenId'];
  const c = personId !== undefined && !guidEq(personId, ZERO_GUID), m = tokenId !== undefined && !guidEq(tokenId, ZERO_GUID);
  if (c && m) return and(eq(personCol, personId.toLowerCase()), eq(tokenCol, tokenId.toLowerCase()));
  if (c) return eq(personCol, personId.toLowerCase());
  return undefined;
}

const STATUS_TEXT: Record<number, string> = { 1: 'Active', 2: 'Partially Inactive', 3: 'Inactive' };
export const personsSpec: GridSpec<Row> = {
  name: 'admin-persons',
  columns: [
    { key: 'name', caption: 'Name', value: (r) => str(r['name']) },
    { key: 'last4Digits', caption: 'Last4Digits', value: (r) => str(r['last4Digits']) },
    { key: 'email', caption: 'Email', value: (r) => str(r['email']) },
    { key: 'status', caption: 'Status', value: (r) => r['isClient'], filterText: (r) => STATUS_TEXT[r['isClient']] ?? str(r['isClient']) },
    { key: 'isClient', caption: 'Action', value: (r) => r['isClient'], filterText: (r) => str(r['isClient']), searchable: false },
  ],
};
export const paymentsSpec: GridSpec<Row> = {
  name: 'admin-payments',
  columns: [
    { key: 'clientName', caption: 'Client', value: (r) => str(r['clientName']) },
    { key: 'last4Digits', caption: 'Last 4 Digits', value: (r) => str(r['last4Digits']) },
    { key: 'expiryDate', caption: 'Expiry Date', value: (r) => str(r['expiryDate']) },
    { key: 'cardBrand', caption: 'Brand', value: (r) => str(r['cardBrand']) },
    { key: 'cardCountry', caption: 'Country', value: (r) => str(r['cardCountry']) },
  ],
};
export const adminNotificationsSpec: GridSpec<Row> = {
  name: 'admin-notifications',
  columns: [
    { key: 'region', caption: 'Region', value: (r) => str(r['region']) },
    { key: 'clientName', caption: 'Client', value: (r) => str(r['clientName']) },
    { key: 'merchantName', caption: 'Merchant', value: (r) => str(r['merchantName']) },
    { key: 'notificationId', caption: 'Concerned Id', value: (r) => str(r['notificationId']) },
    { key: 'notificattionMessage', caption: 'Message', value: (r) => str(r['notificattionMessage']) },
    { key: 'notificationDate', caption: 'UTC Time', value: (r) => r['notificationDate'], filterText: (r) => formatDate(r['notificationDate'], 'dd-MMM-yyyy hh:mm tt') },
    { key: 'highlightColor', caption: 'Action', value: (r) => r['highlightColor'], filterText: (r) => str(r['highlightColor']) },
  ],
};
export const adminTicketsActiveSpec: GridSpec<Row> = {
  name: 'admin-tickets-active',
  columns: [
    { key: 'readableTicketId', caption: 'Ticket Id', value: (r) => r['readableTicketId'] },
    { key: 'personName', caption: 'Client Name', value: (r) => str(r['personName']) },
    { key: 'creationDate', caption: 'Created Date', value: (r) => r['creationDate'], filterText: (r) => formatDate(r['creationDate'], 'dd-MMM-yyyy') },
    { key: 'ticketSubject', caption: 'Subject', value: (r) => str(r['ticketSubject']) },
    { key: 'status', caption: 'Status', value: (r) => str(r['status']) },
    { key: 'highlightColor', caption: 'Action', value: (r) => r['highlightColor'], filterText: (r) => str(r['highlightColor']) },
  ],
};
export const adminTicketsArchivedSpec: GridSpec<Row> = {
  name: 'admin-tickets-archived',
  columns: [
    { key: 'readableTicketId', caption: 'Ticket Id', value: (r) => r['readableTicketId'] },
    { key: 'ticketSubject', caption: 'Subject', value: (r) => str(r['ticketSubject']) },
    { key: 'status', caption: 'Status', value: (r) => str(r['status']) },
    { key: 'highlightColor', caption: 'Action', value: (r) => r['highlightColor'], filterText: (r) => str(r['highlightColor']) },
  ],
};
