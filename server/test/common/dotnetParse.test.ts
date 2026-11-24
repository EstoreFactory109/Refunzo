import { describe, expect, it } from 'vitest';
import { convertToDouble, dateTimeOffsetParseKeepWallClock, FormatError, tryParseDouble, tryParseInt } from '../../src/common/dotnetParse.js';

describe('tryParseDouble == double.TryParse (failure -> 0)', () => {
  // '1,' -> 1: .NET's number parser skips a group separator that follows integer digits even with no digit after it
  // (TODO(verify) with a real .NET run); a leading ',' is rejected.
  it.each([['1,234.50', 1234.5], [' 12 ', 12], ['1e3', 1000], ['.5', 0.5], ['5.', 5], ['-3.25', -3.25], ['+7', 7], ['0', 0], ['1,', 1]])(
    '%j -> %s', (s, want) => expect(tryParseDouble(s)).toBe(want));
  it.each(['', '   ', 'abc', '-', '.', '1.2.3', '12abc', ',1', '€5', null, undefined])('%j -> 0', (s) => expect(tryParseDouble(s as never)).toBe(0));
  it('NaN / Infinity symbols parse', () => {
    expect(tryParseDouble('NaN')).toBeNaN();
    expect(tryParseDouble('Infinity')).toBe(Infinity);
  });
});

describe('tryParseInt == int.TryParse', () => {
  it.each([['42', 42], [' -7 ', -7], ['+5', 5], ['2147483647', 2147483647], ['-2147483648', -2147483648]])('%j -> %s', (s, want) =>
    expect(tryParseInt(s)).toBe(want));
  it.each(['1,000', '2147483648', '1.5', 'x', '', null])('%j -> 0', (s) => expect(tryParseInt(s as never)).toBe(0));
});

describe('convertToDouble == Convert.ToDouble(string)', () => {
  it('null -> 0', () => expect(convertToDouble(null)).toBe(0));
  it('parses', () => expect(convertToDouble('3.5')).toBe(3.5));
  it('throws FormatError on garbage and on ""', () => {
    expect(() => convertToDouble('x')).toThrow(FormatError);
    expect(() => convertToDouble('')).toThrow(FormatError);
  });
});

describe('dateTimeOffsetParseKeepWallClock == DateTimeOffset.Parse(s).DateTime', () => {
  it('keeps wall-clock digits and ignores the offset', () => {
    const d = dateTimeOffsetParseKeepWallClock('2024-03-14T09:25:02+05:30');
    expect(d.toISOString()).toBe('2024-03-14T09:25:02.000Z');
    expect(dateTimeOffsetParseKeepWallClock('2024-03-14T09:25:02Z').toISOString()).toBe('2024-03-14T09:25:02.000Z');
    expect(dateTimeOffsetParseKeepWallClock('2024-03-14 09:25:02').toISOString()).toBe('2024-03-14T09:25:02.000Z');
  });
  it('rejects impossible dates and unknown formats', () => {
    expect(() => dateTimeOffsetParseKeepWallClock('2024-02-31T00:00:00Z')).toThrow(FormatError);
    expect(() => dateTimeOffsetParseKeepWallClock('not a date')).toThrow(FormatError);
  });
});
