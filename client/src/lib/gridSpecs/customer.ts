/**
 * The engine side of the customer grids' columns (key, caption, what can be sorted / filtered / searched, the SORT value and the FILTER text), exactly as the pages
 * define them. They are the oracle the server's paged lists are held to (`test/golden/grids.json`, replayed by the server tests) and, once a page is served by the
 * server, the only place where its column behaviour is written down on this side.
 */
import { formatDate, str } from '../format';
import type { EngineColumn } from '../gridEngine';
import type {
  AllShipmentGridViewModel, CasesGridViewModel, FeeProtectorViewModel, NotificationGridViewModel, ReportsGridViewModel, TicketGridViewModel,
} from '../../types/wire';

const s = (v: string | null | undefined) => v ?? '';
/** `HighlightColor == 0 ? "black" : ... : "green"` - the text the Action column filter matches. */
export const highlightName = (color: number): string => (color === 0 ? 'black' : color === 1 ? 'red' : color === 2 ? 'yellow' : 'green');
const SEP = '\u0000';

export const shipmentsColumns: EngineColumn<AllShipmentGridViewModel>[] = [
  { key: 'Region', caption: 'Region', value: (r) => r.region },
  { key: 'ShipmentName', caption: 'Name', value: (r) => r.shipmentName },
  { key: 'ShipmentId', caption: 'Shipment Id', value: (r) => r.shipmentId },
  { key: 'CaseStatus', caption: 'Case Status', value: (r) => r.caseStatus },
  { key: 'ShippedQuantity', caption: 'Shipped Qty', value: (r) => r.shippedQuantity },
  { key: 'ReceivedQuantity', caption: 'Received Qty', value: (r) => r.receivedQuantity },
  { key: 'DiscrepancyQuantity', caption: 'Discrepancy Qty', value: (r) => r.discrepancyQuantity },
  { key: 'HighlightColor', caption: 'Action', searchable: false, value: (r) => r.highlightColor, filterText: (r) => highlightName(r.highlightColor) },
];

export const feeProtectorColumns: EngineColumn<FeeProtectorViewModel>[] = [
  { key: 'Region', caption: 'Region', value: (r) => r.region ?? '' },
  { key: 'Asin', caption: 'ASIN', value: (r) => r.asin ?? '' },
  { key: 'FnSku', caption: 'FnSKU', value: (r) => r.fnSKU ?? '' },
  { key: 'Category', caption: 'Category', value: (r) => r.category ?? '' },
  { key: 'Title', caption: 'Item', value: (r) => r.title ?? '', filterText: (r) => [r.title, r.asin, r.fnSKU, r.category].map(str).join(SEP) },
  {
    key: 'Cost', caption: 'Dimensions', value: (r) => r.cost ?? 0.0,
    filterText: (r) => [r.longest, r.median, r.shortest, r.weight, r.cost].map((v) => (v === null ? '' : String(v))).concat([r.dimensionUnits, r.weightUnits, r.currency].map(str)).join(SEP),
  },
  { key: 'UnitsSold', caption: 'Sold Units', value: (r) => r.unitsSold },
  { key: 'MoneyLost', caption: 'Money Lost', value: (r) => r.moneyLost },
  { key: 'HighlightColor', caption: 'Action', searchable: false, value: (r) => r.highlightColor, filterText: (r) => highlightName(r.highlightColor) },
];

export const casesColumns: EngineColumn<CasesGridViewModel>[] = [
  { key: 'Region', caption: 'Region', value: (r) => s(r.region) },
  { key: 'LastUpdated', caption: 'Last Updated', value: (r) => r.lastUpdated, filterText: (r) => (r.lastUpdated ? formatDate(r.lastUpdated, 'dd-MMM-yyyy') : '') },
  { key: 'CaseId', caption: 'Case Id', value: (r) => s(r.caseId) },
  { key: 'CaseSource', caption: 'Type', value: (r) => s(r.caseSource) },
  { key: 'Discrepancy', caption: 'Discrepancy', value: (r) => r.discrepancy, filterText: (r) => str(r.discrepancy) },
  { key: 'Expected', caption: 'Expected', value: (r) => r.expected, filterText: (r) => str(r.expected) },
  { key: 'Reimbursed', caption: 'Reimbursed', value: (r) => r.reimbursed, filterText: (r) => str(r.reimbursed) },
  { key: 'CaseStatus', caption: 'Status', value: (r) => s(r.caseStatus) },
  { key: 'Id', caption: 'Action', filterable: false, sortable: false, searchable: false },
];

export const reportsColumns: EngineColumn<ReportsGridViewModel>[] = [
  { key: 'Region', caption: 'Region', value: (r) => s(r.region) },
  { key: 'Department', caption: 'Department', value: (r) => s(r.department) },
  { key: 'StartDate', caption: 'Report Month', value: (r) => r.startDate, filterText: (r) => formatDate(r.startDate, 'MMM, yyyy') },
  { key: 'CreationDate', caption: 'Created Date', value: (r) => r.creationDate, filterText: (r) => formatDate(r.creationDate, 'dd-MMM-yyyy') },
  { key: 'TotalAmount', caption: 'Amount Reimbursed', value: (r) => r.totalAmount, filterText: (r) => str(r.totalAmount) },
  { key: 'TotalItems', caption: 'Items Reimbursed', value: (r) => r.totalItems, filterText: (r) => str(r.totalItems) },
  { key: 'ReportsId', caption: 'Action', filterable: false, sortable: false, searchable: false },
];

export const notificationsColumns: EngineColumn<NotificationGridViewModel>[] = [
  { key: 'Region', caption: 'Region', value: (r) => s(r.region) },
  { key: 'BackendPersonName', caption: 'Created By', value: (r) => s(r.backendPersonName) },
  { key: 'NotificationId', caption: 'Concerned Id', value: (r) => s(r.notificationId) },
  { key: 'NotificattionMessage', caption: 'Message', value: (r) => s(r.notificattionMessage) },
  { key: 'NotificationDate', caption: 'UTC Time', value: (r) => r.notificationDate, filterText: (r) => formatDate(r.notificationDate, 'dd-MMM-yyyy hh:mm tt') },
  { key: 'HighlightColor', caption: 'Action', searchable: false, value: (r) => r.highlightColor, filterText: (r) => highlightName(r.highlightColor) },
];

export const ticketsColumns: EngineColumn<TicketGridViewModel>[] = [
  { key: 'readableTicketId', caption: 'Ticket Id', value: (r) => r.readableTicketId },
  { key: 'creationDate', caption: 'Created Date', value: (r) => r.creationDate, filterText: (r) => formatDate(r.creationDate, 'dd-MMM-yyyy') },
  { key: 'ticketSubject', caption: 'Subject', value: (r) => r.ticketSubject },
  { key: 'status', caption: 'Status', value: (r) => r.status },
  { key: 'highlightColor', caption: 'Action', searchable: false, value: (r) => r.highlightColor, filterText: (r) => highlightName(r.highlightColor) },
];
