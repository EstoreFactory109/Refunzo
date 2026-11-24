import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { calculateFees } from '../../src/common/calculateFees.js';

type Row = [string, number, number, number, number, string | null, number];
const rows = JSON.parse(readFileSync(new URL('../fixtures/calculateFees.golden.json', import.meta.url), 'utf8')) as Row[];

describe('calculateFees == FeeProtectorDatabase.CalculateFees (golden vectors generated from the real C# method)', () => {
  it('has a meaningful golden set', () => {
    expect(rows.length).toBeGreaterThan(50_000);
    expect(new Set(rows.map((r) => r[6])).size).toBeGreaterThan(300);
  });

  it('returns bit-identical doubles for every golden row', () => {
    const mismatches: string[] = [];
    for (const [region, l, m, s, w, cat, want] of rows) {
      const got = calculateFees(region, l, m, s, w, cat);
      if (!Object.is(got, want)) mismatches.push(`${region} l=${l} m=${m} s=${s} w=${w} cat=${cat}: got ${got}, want ${want}`);
    }
    expect(mismatches.slice(0, 10)).toEqual([]);
    expect(mismatches.length).toBe(0);
  });

  it('unknown / wrongly-cased region returns 0 (only "AUS" and "USA" match, case-sensitive)', () => {
    for (const region of ['XXX', '', 'aus', 'usa', 'GBR']) expect(calculateFees(region, 10, 10, 10, 10, 'Other')).toBe(0);
  });
});
