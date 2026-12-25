/**
 * The engine side of the back-office grids' columns, exactly as the admin pages define them (admin/pages/{Persons,Payments,Notifications,Tickets,ReconciliationPage,reconciliation}.tsx):
 * key, caption, what can be sorted / filtered / searched, the SORT value and the FILTER text. The oracle the server's paged lists are held to (test/golden/grids.json).
 */
import { formatDate, str } from '../format';
import type { EngineColumn } from '../gridEngine';

export type AdminRow = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Col = EngineColumn<AdminRow>;

const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const date = (iso: string | null | undefined) => (iso ? formatDate(iso, 'dd-MMM-yyyy') : '');

// ---- the column helpers of ReconciliationPage (col.text / col.num / col.money / col.date)
const text = (key: string, caption: string): Col => ({ key, caption, value: (r) => s(r[key]) });
const num = (key: string, caption: string): Col => ({ key, caption, value: (r) => r[key] as number | null, filterText: (r) => s(r[key]) });
const money = num;
const dateCol = (key: string, caption: string): Col => ({ key, caption, value: (r) => s(r[key]), filterText: (r) => date(r[key] as string | null) });

/** the columns every reconciliation page ends with (ReconciliationPage.tsx) */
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

export const reconciliationColumns: Record<string, Col[]> = {
  lost: [...[text('fnSKU', 'Fn SKU'), text('asin', 'ASIN'), num('lost', 'Lost'), num('found', 'Found'), num('reimbursed', 'Reimbursed Qty'), num('discrepancy', 'Discrepancy'), money('expectedAmount', 'Expected Amount'), num('currency', 'Currency')], ...tail],
  disposed: [...inventory, ...tail],
  missing: [...inventory, ...tail],
  damaged: [...inventory, ...tail],
  underpaid: [...[text('fnSKU', 'Fn SKU'), dateCol('reimbursedDate', 'Date'), text('reimbursementId', 'Reimbursement Id'), text('reason', 'Reason'), num('amountPerUnit', 'Amount Per Unit'), num('amountActual', 'Actual'), num('reimbursedUnits', 'Units'), money('expectedAmount', 'Expected Amount'), num('currency', 'Currency')], ...tail],
  otherclaims: [...[text('claimType', 'Type'), text('fnSKU', 'Fn SKU'), text('sku', 'SKU'), text('orderId', 'Order / Month'), dateCol('eventDate', 'Date'), num('units', 'Units'), num('unitValue', 'Per Unit'), text('details', 'Details'), money('expectedAmount', 'Expected Amount'), num('currency', 'Currency')], ...tail],
  fees: [...[text('fnSKU', 'Fn SKU'), text('asin', 'ASIN'), num('quantity', 'Quantity'), num('chargedFee', 'Charged Fees'), num('actualFee', 'Fee Preview'), num('differenceInFees', 'Difference'), money('creditedAmount', 'Credited by Amazon'), money('expectedAmount', 'Expected Amount')], ...tail],
  shipments: [
    ...[{ key: 'shipmentId', caption: 'Shipment Id', value: (r: AdminRow) => str(r['shipmentId']) } as Col, num('shippedQuantity', 'Shipped'), num('locatedQuantity', 'Located'), num('discrepancyQuantity', 'Discrepancy'), money('expectedAmount', 'Expected'), num('currency', 'Currency'), dateCol('eligibleCheckedOn', 'Eligible')],
    ...tail, files('invoiceFiles', 'Download Invoices'), files('bolFiles', 'Download BOL'),
  ],
};

const STATUS_TEXT: Record<number, string> = { 1: 'Active', 2: 'Partially Inactive', 3: 'Inactive' };
export const personsColumns: Col[] = [
  { key: 'name', caption: 'Name', value: (r) => str(r['name']) },
  { key: 'last4Digits', caption: 'Last4Digits', value: (r) => str(r['last4Digits']) },
  { key: 'email', caption: 'Email', value: (r) => str(r['email']) },
  { key: 'status', caption: 'Status', value: (r) => r['isClient'], filterText: (r) => STATUS_TEXT[r['isClient']] ?? str(r['isClient']) },
  { key: 'isClient', caption: 'Action', value: (r) => r['isClient'], filterText: (r) => str(r['isClient']), searchable: false },
];

export const paymentsColumns: Col[] = [
  { key: 'clientName', caption: 'Client', value: (r) => str(r['clientName']) },
  { key: 'last4Digits', caption: 'Last 4 Digits', value: (r) => str(r['last4Digits']) },
  { key: 'expiryDate', caption: 'Expiry Date', value: (r) => str(r['expiryDate']) },
  { key: 'cardBrand', caption: 'Brand', value: (r) => str(r['cardBrand']) },
  { key: 'cardCountry', caption: 'Country', value: (r) => str(r['cardCountry']) },
];

export const adminNotificationsColumns: Col[] = [
  { key: 'region', caption: 'Region', value: (r) => str(r['region']) },
  { key: 'clientName', caption: 'Client', value: (r) => str(r['clientName']) },
  { key: 'merchantName', caption: 'Merchant', value: (r) => str(r['merchantName']) },
  { key: 'notificationId', caption: 'Concerned Id', value: (r) => str(r['notificationId']) },
  { key: 'notificattionMessage', caption: 'Message', value: (r) => str(r['notificattionMessage']) },
  { key: 'notificationDate', caption: 'UTC Time', value: (r) => r['notificationDate'], filterText: (r) => formatDate(r['notificationDate'], 'dd-MMM-yyyy hh:mm tt') },
  { key: 'highlightColor', caption: 'Action', value: (r) => r['highlightColor'], filterText: (r) => str(r['highlightColor']) },
];

export const adminTicketsActiveColumns: Col[] = [
  { key: 'readableTicketId', caption: 'Ticket Id', value: (r) => r['readableTicketId'] },
  { key: 'personName', caption: 'Client Name', value: (r) => str(r['personName']) },
  { key: 'creationDate', caption: 'Created Date', value: (r) => r['creationDate'], filterText: (r) => formatDate(r['creationDate'], 'dd-MMM-yyyy') },
  { key: 'ticketSubject', caption: 'Subject', value: (r) => str(r['ticketSubject']) },
  { key: 'status', caption: 'Status', value: (r) => str(r['status']) },
  { key: 'highlightColor', caption: 'Action', value: (r) => r['highlightColor'], filterText: (r) => str(r['highlightColor']) },
];
export const adminTicketsArchivedColumns: Col[] = [
  { key: 'readableTicketId', caption: 'Ticket Id', value: (r) => r['readableTicketId'] },
  { key: 'ticketSubject', caption: 'Subject', value: (r) => str(r['ticketSubject']) },
  { key: 'status', caption: 'Status', value: (r) => str(r['status']) },
  { key: 'highlightColor', caption: 'Action', value: (r) => r['highlightColor'], filterText: (r) => str(r['highlightColor']) },
];
