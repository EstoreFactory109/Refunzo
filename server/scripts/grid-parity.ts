/**
 * Zero-difference check on REAL data: for every list the server pages, hundreds of queries are answered (a) by the paged endpoint and (b) by the CLIENT's own grid logic
 * (client/src/lib/gridEngine.ts + client/src/lib/gridSpecs) run over the legacy full list. Rows, order, record counts and the clamped page must be identical.
 *   npx tsx scripts/grid-parity.ts          (a running server on BASE, default http://localhost:5000; read-only)
 */
import { filterTextOf, pageOf, processRows, type EngineColumn } from '../../client/src/lib/gridEngine';
import { casesColumns, feeProtectorColumns, notificationsColumns, reportsColumns, shipmentsColumns, ticketsColumns } from '../../client/src/lib/gridSpecs/customer';
import { adminNotificationsColumns, adminTicketsActiveColumns, adminTicketsArchivedColumns, paymentsColumns, personsColumns, reconciliationColumns } from '../../client/src/lib/gridSpecs/admin';
import { makeQueries, type Q } from '../../client/test/golden/fixtures';

const BASE = process.env.BASE ?? 'http://localhost:5000';
type Row = Record<string, unknown>;
const ZERO = '00000000-0000-0000-0000-000000000000';
const guidEq = (a: unknown, b: unknown) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

async function login(path: string, body: unknown): Promise<string> {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`login -> ${r.status}`);
  return (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
}
const customer = await login('/app/api/Authentication/perform/login', { email: process.env.CUSTOMER_EMAIL ?? 'ankanmandal2001@gmail.com', password: process.env.CUSTOMER_PASSWORD ?? 'Ankan@12345' });
const get = async (cookie: string, url: string) => { const r = await fetch(url, { headers: { cookie } }); if (!r.ok) throw new Error(`${url} -> ${r.status}`); return r.json() as Promise<any>; };

interface Def { name: string; path: string; key: string; columns: EngineColumn<Row>[]; token: boolean; prefilter?: (rows: Row[], q: Q) => Row[]; shape?: (rows: Row[]) => Row[] }
const byToken = (rows: Row[], q: Q) => (q.extra['token'] === undefined || q.extra['token'] === ZERO ? rows : rows.filter((r) => guidEq(r['personTokenId'], q.extra['token'])));
/** client/src/pages/FeeProtector.tsx loadGridAgain: Money Lost of an Amazon row comes from the Actual row with the same asin + fnSKU */
const feeShape = (rows: Row[]) => rows.map((m) => (m['feeType'] === 'Amazon' ? { ...m, moneyLost: (rows.find((a) => a['feeType'] === 'Actual' && a['asin'] === m['asin'] && a['fnSKU'] === m['fnSKU']) as Row | undefined)?.['moneyLost'] ?? 0.0 } : m));
const DEFS: Def[] = [
  { name: 'shipments', path: 'Shipment/load/grid', key: 'allShipmentId', columns: shipmentsColumns as unknown as EngineColumn<Row>[], token: true, prefilter: byToken },
  { name: 'fees', path: 'Fee/fees/grid', key: 'feeProtectorId', columns: feeProtectorColumns as unknown as EngineColumn<Row>[], token: true, prefilter: (rows, q) => byToken(rows.filter((r) => r['feeType'] === 'Amazon'), q), shape: feeShape },
  { name: 'cases', path: 'Reports/grid/cases', key: 'id', columns: casesColumns as unknown as EngineColumn<Row>[], token: true, prefilter: byToken },
  { name: 'reports', path: 'Reports/grid', key: 'reportsId', columns: reportsColumns as unknown as EngineColumn<Row>[], token: false },
  { name: 'notifications', path: 'Notification/grid/data', key: 'id', columns: notificationsColumns as unknown as EngineColumn<Row>[], token: false },
  { name: 'tickets-active', path: 'Ticket/my/active', key: 'ticketId', columns: ticketsColumns as unknown as EngineColumn<Row>[], token: false },
  { name: 'tickets-archived', path: 'Ticket/my/archived', key: 'ticketId', columns: ticketsColumns as unknown as EngineColumn<Row>[], token: false },
];

function qs(q: Q, locale: string | undefined): string {
  const p = new URLSearchParams({ page: String(q.page), pageSize: String(q.pageSize) });
  if (q.search !== '') p.set('search', q.search);
  if (q.sort) { p.set('sort', q.sort.key); p.set('dir', q.sort.dir); }
  for (const [k, v] of Object.entries(q.filters)) if (v !== '') p.set(`f.${k}`, v);
  if (locale) p.set('locale', locale);
  for (const [k, v] of Object.entries(q.extra)) p.set(k, v);
  return p.toString();
}

const adminCookie = await login('/admin/api/Authentication/perform/login', { email: process.env.ADMIN_EMAIL ?? 'staff-a7d4470b@example.test', password: process.env.ADMIN_PASSWORD ?? 'Local#Test1' });
/** OnReadData of ReconciliationPage: client + merchant, else client, else everybody (a merchant alone is ignored) */
const byClientMerchant = (rows: Row[], q: Q) => {
  const c = q.extra['personId'] !== undefined && !guidEq(q.extra['personId'], ZERO), m = q.extra['personTokenId'] !== undefined && !guidEq(q.extra['personTokenId'], ZERO);
  if (c && m) return rows.filter((r) => guidEq(r['personId'], q.extra['personId']) && guidEq(r['personTokenId'], q.extra['personTokenId']));
  if (c) return rows.filter((r) => guidEq(r['personId'], q.extra['personId']));
  return rows;
};
const col = (k: string) => reconciliationColumns[k] as unknown as EngineColumn<Row>[];
const ADMIN: (Def & { recon?: boolean })[] = [
  { name: 'admin-lost', path: 'LostInventory/grid/view/model', key: 'lostInventoryId', columns: col('lost'), token: false, recon: true },
  { name: 'admin-disposed', path: 'DisposedInventory/grid/view/model', key: 'disposedInventoryId', columns: col('disposed'), token: false, recon: true },
  { name: 'admin-missing', path: 'MissingInventory/grid/view/model', key: 'missingInventoryId', columns: col('missing'), token: false, recon: true },
  { name: 'admin-damaged', path: 'DamagedInventory/grid/view/model', key: 'damagedInventoryId', columns: col('damaged'), token: false, recon: true },
  { name: 'admin-underpaid', path: 'Underpaid/grid/view/model', key: 'underpaidId', columns: col('underpaid'), token: false, recon: true },
  { name: 'admin-fees', path: 'Fees/grid/view/model', key: 'feesId', columns: col('fees'), token: false, recon: true },
  { name: 'admin-shipments', path: 'Shipment/grid/view/model', key: 'shipmentId', columns: col('shipments'), token: false, recon: true },
  { name: 'admin-persons', path: 'Person/persons', key: 'id', columns: personsColumns as unknown as EngineColumn<Row>[], token: false },
  { name: 'admin-payments', path: 'Person/credit/cards', key: 'id', columns: paymentsColumns as unknown as EngineColumn<Row>[], token: false },
  { name: 'admin-notifications', path: 'BackendNotification/grid/data', key: 'id', columns: adminNotificationsColumns as unknown as EngineColumn<Row>[], token: false },
  { name: 'admin-tickets-active', path: 'Ticket/my/active', key: 'ticketId', columns: adminTicketsActiveColumns as unknown as EngineColumn<Row>[], token: false },
  { name: 'admin-tickets-archived', path: 'Ticket/my/archived', key: 'ticketId', columns: adminTicketsArchivedColumns as unknown as EngineColumn<Row>[], token: false },
];

async function run(side: 'app' | 'admin', cookie: string, d: Def & { recon?: boolean }) {
  const legacy = (await get(cookie, `${BASE}/${side}/api/${d.path}`)) as Row[];
  const full = d.shape ? d.shape(legacy) : legacy;
  const tokens = [...new Set(legacy.map((r) => r['personTokenId'] as string))].filter(Boolean);
  const people = [...new Set(legacy.map((r) => r['personId'] as string))].filter(Boolean);
  const qsList = makeQueries(d.name, legacy, d.columns, (c, r) => filterTextOf(c, r), []);
  const queries: Q[] = [];
  for (const q of qsList) {
    queries.push(q);
    if (d.token) for (const t of tokens.slice(0, 4)) queries.push({ ...q, extra: { token: t } });
    if (d.recon) {
      for (const p of people.slice(0, 2)) queries.push({ ...q, extra: { personId: p } });
      if (people[0] && tokens[0]) queries.push({ ...q, extra: { personId: people[0], personTokenId: tokens[0] } }, { ...q, extra: { personTokenId: tokens[0] } });
    }
  }
  let bad = 0;
  for (const q of queries) {
    const base = d.recon ? byClientMerchant(full, q) : d.prefilter ? d.prefilter(full, q) : full;
    const processed = processRows(d.columns, base, { search: q.search, filters: q.filters, sort: q.sort }, q.locale);
    const { current } = pageOf(processed.length, q.page, q.pageSize);
    const want = processed.slice((current - 1) * q.pageSize, current * q.pageSize);
    const got = await get(cookie, `${BASE}/${side}/api/${d.path}?${qs(q, q.locale)}`);
    checked++;
    const same = got.total === processed.length && got.unfiltered === base.length && got.page === current && got.rows.length === want.length
      && got.rows.every((r: Row, i: number) => JSON.stringify(r) === JSON.stringify(want[i]));
    if (!same) {
      bad++;
      if (bad <= 3) console.log(`  DIFFERENT ${d.name}: ${JSON.stringify(q)}\n    want total=${processed.length} unf=${base.length} page=${current} ids=${want.map((r) => r[d.key]).slice(0, 5)}\n    got  total=${got.total} unf=${got.unfiltered} page=${got.page} ids=${got.rows.map((r: Row) => r[d.key]).slice(0, 5)}`);
    }
  }
  failures += bad;
  console.log(`${d.name.padEnd(24)} ${String(legacy.length).padStart(5)} rows  ${String(queries.length).padStart(5)} queries  ${bad === 0 ? 'identical' : bad + ' DIFFERENT'}`);
}

let failures = 0, checked = 0;
for (const d of DEFS) await run('app', customer, d);
for (const d of ADMIN) await run('admin', adminCookie, d);
console.log(failures === 0 ? `\nOK: ${checked} queries, zero differences.` : `\nFAILED: ${failures} of ${checked} queries differ.`);
process.exit(failures === 0 ? 0 : 1);
