import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { compareSqlServerGuid } from '../../src/db/sqlServerTypes.js';

describe('SQL Server uniqueidentifier ordering (PARITY-QUIRK 43)', () => {
  it('sorts like System.Data.SqlTypes.SqlGuid for every golden GUID', () => {
    const g = JSON.parse(readFileSync('test/fixtures/guidOrderGolden.json', 'utf8')) as { shuffled: string[]; sortedAscending: string[] };
    expect([...g.shuffled].sort(compareSqlServerGuid)).toEqual(g.sortedAscending);
  });
  it('production sample: last group ffff... wins over a text-larger guid', () => {
    const live = '1999f604-928c-472c-99bb-ffff6a3a4ad8';
    expect(compareSqlServerGuid(live, 'f0000000-0000-0000-0000-000000000001')).toBe(1);
  });
});
