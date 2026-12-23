import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { claimInWindow, SHIPMENT_DAY_SQL, shipmentDay } from '../../src/repositories/claimDates.js';
import { rawRows } from '../../src/repositories/support.js';
import { createTestDb, TEST_MYSQL_URL, type TestDb } from '../db/testDb.js';

/** `shipmentDay` (lists filtered in memory) must give the same day as `SHIPMENT_DAY_SQL` (dashboards, SQL-paged lists) for every name. */
const NAMES: [string | null, string | null][] = [
  ['FBA STA (03/10/2026 12:00)-TCY1', 'USA'], ['FBA STA (03/10/2026 12:00)-TCY1', 'GBR'], ['FBA STA (03/10/2026 12:00)-TCY1', ' USA '],
  ['FBA ASDN (10/19/2026 19:34)-TCY1', 'GBR'], ['FBA ASDN (19/10/2026 19:34)-TCY1', 'USA'], ['(13/13/2026)', 'USA'], ['(0/5/2026)', 'USA'],
  ['(5/0/2026)', 'DEU'], ['(4/31/2026)', 'USA'], ['(31/4/2026)', 'DEU'], ['(2/29/2024)', 'USA'], ['(2/29/2025)', 'USA'], ['(1/2/26)', 'CAN'],
  ['(1/2/26)', 'IND'], ['(1/2/1989)', 'USA'], ['(1/2/1990)', 'USA'], ['(1/2/20261)', 'USA'], ['(1/2/2026x)', 'USA'], ['(1/2/2026', 'BRA'],
  ['No date here', 'USA'], ['', 'USA'], [null, 'USA'], ['FBA (12/01/2025) then (01/02/2026)', 'MEX'], ['FBA (7/4/2026 1:00) ', null],
  ['FBA(9/9/99)', 'JPN'], ['x (12/12/2012) y', 'AUS'], ['(1/2/026)', 'USA'], ['(001/2/2026)', 'USA'],
];

describe.skipIf(!TEST_MYSQL_URL)('shipmentDay = SHIPMENT_DAY_SQL (real MySQL)', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t?.drop(); });

  it('gives the same day for every name and region', async () => {
    for (const [name, region] of NAMES) {
      const [r] = await rawRows<{ d: unknown }>(t.db, sql`SELECT DATE_FORMAT(${sql.raw(SHIPMENT_DAY_SQL)}, '%Y-%m-%d') AS d FROM (SELECT CAST(${name} AS CHAR(200)) AS ShipmentName, CAST(${region} AS CHAR(20)) AS Region) x`);
      expect({ name, region, day: shipmentDay(name, region) }).toEqual({ name, region, day: (r!.d as string | null) ?? null });
    }
  });

  it('a window keeps the same shipments as the long form "no day, or day inside" (start after end included)', async () => {
    const e = sql.raw(SHIPMENT_DAY_SQL);
    const windows: [string, string][] = [['2026-03-10 00:00:00', '2026-03-10 00:00:00'], ['2025-01-01 00:00:00', '2026-12-31 00:00:00'], ['2026-04-01 00:00:00', '2026-03-01 00:00:00']];
    for (const [name, region] of NAMES) {
      for (const [start, end] of windows) {
        const [r] = await rawRows<{ now: unknown; old: unknown }>(t.db, sql`SELECT (${claimInWindow('shipments', start, end)}) + 0 AS now,
          ((${e}) IS NULL OR ((${e}) >= DATE(${start}) AND (${e}) <= DATE(${end}))) + 0 AS old
          FROM (SELECT CAST(${name} AS CHAR(200)) AS ShipmentName, CAST(${region} AS CHAR(20)) AS Region) x`);
        expect({ name, region, start, end, counts: Number(r!.now) }).toEqual({ name, region, start, end, counts: Number(r!.old) });
      }
    }
  });
});
