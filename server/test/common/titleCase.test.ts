import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toLowerNet, toTitleCase } from '../../src/common/titleCase.js';

const golden = JSON.parse(readFileSync('test/fixtures/titleCaseGolden.json', 'utf8')) as { rows: { input: string; lowered: string; titled: string }[] };

describe('toTitleCase == TextInfo("en-US").ToTitleCase(name.ToLower()) on real .NET output', () => {
  it.each(golden.rows.map((r) => [r.lowered, r.titled] as const))('%j -> %j', (lowered, titled) => {
    expect(toTitleCase(lowered)).toBe(titled);
  });
  it('the harness covered the interesting cases', () => {
    expect(golden.rows.length).toBeGreaterThan(60);
    const titled = golden.rows.map((r) => r.titled);
    expect(titled).toContain("O'neil");
    expect(titled).toContain('Jean-Luc Picard');
    expect(titled).toContain('O’Neil');
  });
});

describe('toLowerNet', () => {
  it('lower-cases like the .NET invariant mapping used for names and e-mail addresses', () => {
    expect(toLowerNet('JOHN.Smith@Example.COM')).toBe('john.smith@example.com');
    expect(toLowerNet('ÉLODIE')).toBe('élodie');
  });
});
