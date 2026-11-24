/**
 * The golden file for the paged list endpoints. THIS test is where the answers come from: the client's own grid logic (src/lib/gridEngine.ts) and the client's
 * column definitions (src/lib/gridSpecs/*) compute, for hundreds of queries over nasty fixture rows, which rows a page shows and how many records there are.
 * The result is committed as test/golden/grids.json and copied to server/test/golden/grids.json, where the server's engine and specs must reproduce every answer.
 *   check:  npx vitest run test/golden            regenerate: UPDATE_GOLDEN=1 npx vitest run test/golden
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { filterTextOf, pageOf, processRows, type EngineColumn } from '../../src/lib/gridEngine';
import { casesColumns, feeProtectorColumns, notificationsColumns, reportsColumns, shipmentsColumns, ticketsColumns } from '../../src/lib/gridSpecs/customer';
import { adminNotificationsColumns, adminTicketsActiveColumns, adminTicketsArchivedColumns, paymentsColumns, personsColumns, reconciliationColumns } from '../../src/lib/gridSpecs/admin';
import { PEOPLE, TOKEN_LIST, makeQueries, makeRows, type Q } from './fixtures';

type Row = Record<string, unknown>;
const guidEq = (a: unknown, b: unknown) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const ZERO = '00000000-0000-0000-0000-000000000000';

interface GridDef { name: string; fixture?: string; columns: EngineColumn<Row>[]; extras: Record<string, string>[]; prefilter: (rows: Row[], q: Q) => Row[] }
const TOKEN_EXTRAS = [{ token: TOKEN_LIST[1]! }, { token: TOKEN_LIST[3]!.toLowerCase() }];
const byToken = (rows: Row[], q: Q) => (q.extra['token'] === undefined || q.extra['token'] === ZERO ? rows : rows.filter((r) => guidEq(r['personTokenId'], q.extra['token'])));
const RECON_EXTRAS: Record<string, string>[] = [{ personId: PEOPLE[0]! }, { personId: PEOPLE[1]!, personTokenId: TOKEN_LIST[0]! }, { personTokenId: TOKEN_LIST[1]! }, { personId: PEOPLE[2]!.toUpperCase() }];
/** OnReadData of ReconciliationPage: client + merchant, else client, else everybody (a merchant alone is ignored) */
const byClientMerchant = (rows: Row[], q: Q) => {
  const c = q.extra['personId'] !== undefined && q.extra['personId'] !== ZERO, m = q.extra['personTokenId'] !== undefined && q.extra['personTokenId'] !== ZERO;
  if (c && m) return rows.filter((r) => guidEq(r['personId'], q.extra['personId']) && guidEq(r['personTokenId'], q.extra['personTokenId']));
  if (c) return rows.filter((r) => guidEq(r['personId'], q.extra['personId']));
  return rows;
};
const GRIDS: GridDef[] = [
  { name: 'shipments', columns: shipmentsColumns as unknown as EngineColumn<Row>[], extras: TOKEN_EXTRAS, prefilter: byToken },
  { name: 'fees', columns: feeProtectorColumns as unknown as EngineColumn<Row>[], extras: TOKEN_EXTRAS, prefilter: (rows, q) => byToken(rows.filter((r) => r['feeType'] === 'Amazon'), q) },
  { name: 'cases', columns: casesColumns as unknown as EngineColumn<Row>[], extras: TOKEN_EXTRAS, prefilter: byToken },
  { name: 'reports', columns: reportsColumns as unknown as EngineColumn<Row>[], extras: [], prefilter: (rows) => rows },
  { name: 'notifications', columns: notificationsColumns as unknown as EngineColumn<Row>[], extras: [], prefilter: (rows) => rows },
  { name: 'tickets', columns: ticketsColumns as unknown as EngineColumn<Row>[], extras: [], prefilter: (rows) => rows },
  // ---- back office (client/src/admin/pages): reconciliation pages filter by client / merchant exactly as ReconciliationPage.tsx does
  ...Object.entries(reconciliationColumns).map(([k, columns]): GridDef => ({ name: `admin-${k}`, fixture: k === 'fees' || k === 'shipments' ? `recon${k[0]!.toUpperCase()}${k.slice(1)}` : k, columns: columns as unknown as EngineColumn<Row>[], extras: RECON_EXTRAS, prefilter: byClientMerchant })),
  { name: 'admin-persons', fixture: 'persons', columns: personsColumns as unknown as EngineColumn<Row>[], extras: [], prefilter: (rows) => rows },
  { name: 'admin-payments', fixture: 'payments', columns: paymentsColumns as unknown as EngineColumn<Row>[], extras: [], prefilter: (rows) => rows },
  { name: 'admin-notifications', fixture: 'adminNotifications', columns: adminNotificationsColumns as unknown as EngineColumn<Row>[], extras: [], prefilter: (rows) => rows },
  { name: 'admin-tickets-active', fixture: 'adminTicketsActive', columns: adminTicketsActiveColumns as unknown as EngineColumn<Row>[], extras: [], prefilter: (rows) => rows },
  { name: 'admin-tickets-archived', fixture: 'adminTicketsArchived', columns: adminTicketsArchivedColumns as unknown as EngineColumn<Row>[], extras: [], prefilter: (rows) => rows },
];

export function build(): Record<string, unknown> {
  const grids: Record<string, unknown> = {};
  for (const g of GRIDS) {
    const rows = makeRows(g.fixture ?? g.name);
    const index = new Map(rows.map((r, i) => [r, i]));
    const queries = makeQueries(g.fixture ?? g.name, rows, g.columns, (c, r) => filterTextOf(c, r), g.extras).map((q) => {
      const base = g.prefilter(rows, q);
      const processed = processRows(g.columns, base, { search: q.search, filters: q.filters, sort: q.sort }, q.locale);
      const { current } = pageOf(processed.length, q.page, q.pageSize);
      const shown = processed.slice((current - 1) * q.pageSize, current * q.pageSize);
      return { q, expect: { ids: shown.map((r) => index.get(r)!), total: processed.length, unfiltered: base.length, page: current } };
    });
    grids[g.name] = { rows, queries };
  }
  return { version: 1, grids };
}

const FILE = join(__dirname, 'grids.json');
describe('grid golden file', () => {
  it('is up to date with the client grid logic (UPDATE_GOLDEN=1 regenerates it)', () => {
    const fresh = JSON.stringify(build());
    if (process.env['UPDATE_GOLDEN'] === '1' || !existsSync(FILE)) { writeFileSync(FILE, fresh); return; }
    expect(fresh === readFileSync(FILE, 'utf8')).toBe(true);
  });

  it('really covers the awkward cases (the fixtures are not trivially easy)', () => {
    const g = build().grids as Record<string, { queries: { q: Q; expect: { ids: number[]; total: number } }[] }>;
    for (const name of Object.keys(g)) {
      const qs = g[name]!.queries;
      expect(qs.length, name).toBeGreaterThan(250);
      expect(qs.some((x) => x.expect.total === 0), `${name}: some query matches nothing`).toBe(true);
      expect(qs.some((x) => x.expect.total > 0 && x.expect.total < 64), `${name}: some query narrows the list`).toBe(true);
      expect(qs.some((x) => x.q.page > 1 && x.expect.ids.length === 0 ? false : x.q.page > 1), `${name}: later pages`).toBe(true);
    }
  });
});
