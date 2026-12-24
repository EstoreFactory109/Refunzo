/**
 * Deterministic fixture rows + queries for the grid golden file. The rows are built to hurt: ties, nulls, case variants, accents, `%` `_` `\`, padded text, odd numbers
 * (0.1, 3019.5, 1e-7, 1e21, negatives), dates with and without seconds / fractions and missing dates. Same generator = same file.
 */
import type { EngineColumn } from '../../src/lib/gridEngine';

type Row = Record<string, unknown>;
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)]!;
const guid = (n: number) => `${(0xa0000000 + n).toString(16)}-0000-4000-8000-${String(n).padStart(12, '0')}`;

const WORDS = ['alpha', 'Alpha', 'ALPHA', 'beta', 'Gamma', 'delta', 'Éclair', 'eclair', 'zebra', 'Zulu', 'ångström', 'Open', 'Closed', 'N/A', '100% real', 'a_b', 'back\\slash', '  padded  ', 'x', '', 'Résumé', 'résumé', 'ß-case', 'ss-case', 'İstanbul', 'istanbul'];
const NUMS = [0, 1, 2, 5, 7, 10, 12, 0.1, 0.5, 3019.5, 237.42, -1, -0.5, 1e-7, 1e21, 22176, 8302, 650, 100, 6000, 1499];
const DATES = ['2026-03-04T14:05:00', '2026-03-04T02:05:09.5', '2026-03-04T00:00:00', '2025-12-31T23:59:00', '2026-01-01T12:00:00', '2024-02-29T08:30:00', '2026-11-19T16:45:30', null, '2026-03-04T14:05:00', '2023-07-15T09:00:00'];
const REGIONS = ['USA', 'GBR', 'DEU', 'CAN', 'AUS', null];
const TOKENS = [guid(901), guid(902), guid(903), guid(904).toUpperCase()];
const text = () => (rnd() < 0.08 ? null : pick(WORDS));
const num = () => pick(NUMS);
const col = () => Math.floor(rnd() * 5); // 0..4 (4 = beyond "green" names)

export function makeRows(grid: string, n = 64): Row[] {
  seed = 12345 + [...grid].reduce((a, c) => a + c.charCodeAt(0), 0);
  return Array.from({ length: n }, (_, i) => {
    switch (grid) {
      case 'shipments': return { allShipmentId: guid(i), region: pick(REGIONS) ?? 'USA', personTokenId: pick(TOKENS), shipmentUrlDomain: 'https://sc.example', shipmentName: text(), from: null, to: null, shipmentId: `FBA${pick(WORDS).slice(0, 3)}${i % 17}`, caseStatus: pick(['N/A', 'Open', 'open', 'Resolved', 'Pending', 'Closed']), shippedQuantity: Math.round(Math.abs(num())) % 5000, receivedQuantity: Math.round(Math.abs(num())) % 4000, discrepancyQuantity: pick([-1, 0, 3, 3, 12, 250]), highlightColor: col() };
      case 'fees': return { feeProtectorId: guid(i), region: pick(REGIONS), personTokenId: pick(TOKENS), base64ImageUrl: 'ImageUpload\\x.jpg', title: text() ?? '--Item name not found--', sku: `S${i}`, fnSKU: `X${i % 23}`, asin: `B${(i * 7) % 29}`, feeType: i % 9 === 0 ? 'Actual' : 'Amazon', category: pick(['Apparel', 'Other']), longest: pick([null, ...NUMS]), median: pick([null, 5, 6.42]), shortest: pick([null, 2, 4.76]), dimensionUnits: pick(['inches', 'cm', null]), weight: pick([null, 1.5, 0.43]), weightUnits: pick(['pounds', 'kg', null]), cost: pick([null, 3.456, 16.54, 1000, 0]), currency: pick(['USD', 'EUR', null]), unitsSold: Math.abs(Math.round(num())) % 300, moneyLost: pick([0, 1234.5, -0.4, 18.9, 1e-7]), highlightColor: col() };
      case 'cases': return { id: guid(i), region: pick(REGIONS), personTokenId: pick(TOKENS), caseUrlDomain: 'https://x', caseId: pick(['960179', '101', '118822', ' 77', '', null]) ?? '', caseType: 1 + (i % 7), caseSource: pick(['Inbound Missing', 'Lost Inventory', 'Fees', 'Underpaid Reimbursements']), discrepancy: num(), expected: num(), reimbursed: num(), caseStatus: pick(['Open', 'Resolved', 'Pending', ' Open ', null, '']) ?? '', lastUpdated: pick(DATES) };
      case 'reports': return { reportsId: guid(i), region: pick(REGIONS), reportName: 'r', department: `${pick(WORDS)} (SP${i % 5})`, startDate: pick(DATES), endDate: null, creationDate: pick(DATES), totalAmount: num(), totalItems: num(), reportLink: 'imageupload/x.csv' };
      case 'notifications': return { id: guid(i), personId: guid(1), personTokenId: pick(TOKENS), region: pick(REGIONS), backendPersonId: guid(5), backendPersonName: pick(['Test Staff', 'admin', 'Äpfel', null]), notificationId: pick(['FBA1', 'case 77', null, '']), notificattionMessage: `A case with this Id is ${pick(['opened', 'resolved', 'updated'])} for Shipment Id: ${pick(WORDS)}`, notificationDate: pick(DATES) ?? '2026-03-04T14:05:00', isDismissed: false, highlightColor: col() };
      case 'tickets': return { ticketId: guid(i), readableTicketId: 10000 + (i % 40), ticketSubject: text() ?? 'subject', status: pick(['NEW', 'OPEN', 'CLOSED', null]), isArchived: false, highlightColor: col(), creationDate: pick(DATES) ?? '2026-03-04T14:05:00' };
      default: return adminRow(grid, i);
    }
  });
}

export interface Q { page: number; pageSize: number; search: string; filters: Record<string, string>; sort: { key: string; dir: 'asc' | 'desc' } | null; locale?: string; extra: Record<string, string> }

/** A few hundred queries per grid, derived from the columns and from texts that really occur in the rows. */
export function makeQueries<T>(grid: string, rows: Row[], columns: EngineColumn<T>[], textOf: (c: EngineColumn<T>, r: T) => string, extras: Record<string, string>[] = []): Q[] {
  seed = 777 + [...grid].reduce((a, c) => a + c.charCodeAt(0), 0);
  const out: Q[] = [];
  const base = (over: Partial<Q> = {}): Q => ({ page: 1, pageSize: 10, search: '', filters: {}, sort: null, extra: {}, ...over });
  const add = (q: Q) => { out.push(q); };
  /** the pre-filter variants (seller / client / merchant) are asked for the plain, sorted and combined queries - enough to prove the pre-filter composes with everything */
  const addX = (q: Q) => { out.push(q); for (const e of extras) out.push({ ...q, extra: e }); };
  const typed = rows as unknown as T[];
  for (const pageSize of [5, 10, 25, 100, 500]) { addX(base({ pageSize })); add(base({ pageSize, page: 2 })); }
  addX(base({ page: 99 })); add(base({ page: 7, pageSize: 5 }));
  for (const c of columns) {
    if (c.sortable !== false) for (const dir of ['asc', 'desc'] as const) {
      addX(base({ sort: { key: c.key, dir } }));
      add(base({ sort: { key: c.key, dir }, page: 2, pageSize: 5 }));
      add(base({ sort: { key: c.key, dir }, locale: 'en-US' }));
      add(base({ sort: { key: c.key, dir }, locale: 'sv' }));
    }
  }
  const samples = new Set<string>(['%', '_', '\\', ' ', 'é', 'É', 'nomatchzzz', ' a', 'a ', '0', '1e', 'open', 'OPEN', 'ss', 'i']);
  for (const r of typed.slice(0, 24)) for (const c of columns) { const t = textOf(c, r); if (t) { samples.add(t.slice(0, 3)); samples.add(t.slice(1, 5).toUpperCase()); samples.add(t.split('\u0000')[0]!); } }
  const list = [...samples];
  for (const sm of list) add(base({ search: sm }));
  for (const c of columns) {
    if (c.filterable === false) continue;
    for (const sm of list.slice(0, 24)) add(base({ filters: { [c.key]: sm } }));
    add(base({ filters: { [c.key]: '   ' } }));
  }
  // combinations
  for (let i = 0; i < 40; i++) {
    const c = columns[i % columns.length]!, d = columns[(i * 3 + 1) % columns.length]!;
    const q = base({ search: list[i % list.length]!, pageSize: pick([5, 10, 25]), page: 1 + (i % 3) });
    if (c.filterable !== false) q.filters[c.key] = list[(i * 5) % list.length]!.slice(0, 2);
    if (d.sortable !== false) q.sort = { key: d.key, dir: i % 2 ? 'asc' : 'desc' };
    addX(q);
  }
  return out;
}

// ---------------------------------------------------------------- back office

const ADMIN_FIELDS: Record<string, Record<string, string>> = {
  // field -> kind (text | num | date | color | json)
  lost: { fnSKU: 'text', asin: 'text', sku: 'text', lost: 'num', found: 'num', reimbursed: 'num', discrepancy: 'num', expectedAmount: 'num', currency: 'cur', lostInventoryId: 'id' },
  disposed: { fnSKU: 'text', asin: 'text', dateAndTime: 'date', referenceId: 'text', reason: 'text', disposition: 'text', discrepancy: 'num', expectedAmount: 'num', currency: 'cur', disposedInventoryId: 'id' },
  missing: { fnSKU: 'text', asin: 'text', dateAndTime: 'date', referenceId: 'text', reason: 'text', disposition: 'text', discrepancy: 'num', expectedAmount: 'num', currency: 'cur', missingInventoryId: 'id' },
  damaged: { fnSKU: 'text', asin: 'text', dateAndTime: 'date', referenceId: 'text', reason: 'text', disposition: 'text', discrepancy: 'num', expectedAmount: 'num', currency: 'cur', damagedInventoryId: 'id' },
  underpaid: { fnSKU: 'text', reimbursedDate: 'date', reimbursementId: 'text', reason: 'text', amountPerUnit: 'num', amountActual: 'num', reimbursedUnits: 'num', expectedAmount: 'num', currency: 'cur', underpaidId: 'id' },
  reconFees: { fnSKU: 'text', asin: 'text', quantity: 'num', chargedFee: 'num', actualFee: 'num', differenceInFees: 'num', creditedAmount: 'num', expectedAmount: 'num', feesId: 'id' },
  otherclaims: { claimType: 'text', fnSKU: 'text', sku: 'text', orderId: 'text', eventDate: 'date', units: 'num', unitValue: 'num', details: 'text', expectedAmount: 'num', currency: 'cur', otherClaimId: 'id' },
  reconShipments: { shipmentId: 'text', shippedQuantity: 'num', locatedQuantity: 'num', discrepancyQuantity: 'num', expectedAmount: 'num', currency: 'cur', sellerCentralUrl: 'text' },
};
export const PEOPLE = [guid(801), guid(802), guid(803)];
export const TOKEN_LIST = TOKENS;
const cur = () => pick(['USD', 'GBP', null, '', 'eur']);

function adminRow(grid: string, i: number): Row {
  if (grid in ADMIN_FIELDS) {
    const r: Row = { personId: pick(PEOPLE), personTokenId: pick([...TOKENS, guid(0)]), reimbursedAmount: pick([null, ...NUMS]), caseId: pick(['960179', '101', ' 77', '', null]), caseStatus: pick(['Open', 'Resolved', 'Pending', null, '']), highlightColor: col() };
    for (const [f, kind] of Object.entries(ADMIN_FIELDS[grid]!)) {
      r[f] = kind === 'text' ? (rnd() < 0.1 ? '' : pick(WORDS)) : kind === 'num' ? pick([null, ...NUMS]) : kind === 'date' ? pick(DATES) : kind === 'cur' ? cur() : guid(i + 1000);
    }
    if (grid === 'reconShipments') {
      r['shipmentId'] = `FBA${pick(WORDS).slice(0, 3)}${i % 17}`;
      r['invoiceFiles'] = rnd() < 0.5 ? [] : [{ fileName: pick(['inv.pdf', 'Inv 2.PNG', null]), fileGuid: guid(i + 2000) }, { fileName: 'b.pdf', fileGuid: guid(i + 3000) }];
      r['bolFiles'] = rnd() < 0.5 ? [] : [{ fileName: pick(['bol.pdf', 'ÄBOL.jpg']), fileGuid: guid(i + 4000) }];
    }
    return r;
  }
  switch (grid) {
    case 'persons': return { id: guid(i), name: text(), email: pick(['a@x.com', 'B@X.com', null, '']), isClient: pick([1, 1, 2, 3]), modifiedBy: guid(1), modifiedOn: pick(DATES), last4Digits: pick(['', '4242', '4242, 1111', '1111']) };
    case 'payments': return { id: guid(i), personId: guid(i % 7), clientName: text(), last4Digits: pick(['4242', '1111', '0000']), expiryDate: pick(['12/2030', '9/2029', null]), cardBrand: pick(['visa', 'Mastercard', null, '']), cardCountry: pick(['US', 'GB', null, '']) };
    case 'adminNotifications': return { id: guid(i), personId: pick(PEOPLE), personTokenId: pick([...TOKENS, guid(0)]), region: pick(REGIONS), clientName: text(), merchantName: pick(['', 'Shop (SP1)', 'Äpfel (SP2)', 'SP3']), notificationId: pick(['FBA1', 'case 77', null, '']), notificattionMessage: `A case is ${pick(['opened', 'resolved'])} ${pick(WORDS)}`, notificationDate: pick(DATES) ?? '2026-03-04T14:05:00', isDismissed: false, highlightColor: col() };
    case 'adminTicketsActive': case 'adminTicketsArchived': return { ticketId: guid(i), personId: pick(PEOPLE), personName: pick([null, ...WORDS]), readableTicketId: 10000 + (i % 40), ticketSubject: text() ?? 'subject', status: pick(['NEW', 'OPEN', 'CLOSED', null]), isArchived: grid === 'adminTicketsArchived', highlightColor: col(), creationDate: pick(DATES) };
    default: throw new Error(`no fixtures for ${grid}`);
  }
}
