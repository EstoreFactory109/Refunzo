import { describe, expect, it } from 'vitest';
import { doubleToString, roundAwayFromZero, roundHalfEven, truncToInt } from '../../src/common/dotnetMath.js';

describe('roundHalfEven == Math.Round(double)', () => {
  it.each([[0.5, 0], [1.5, 2], [2.5, 2], [3.5, 4], [-0.5, 0], [-1.5, -2], [-2.5, -2], [2.4, 2], [2.6, 3], [1234.5, 1234], [1235.5, 1236]])(
    '%s -> %s', (x, want) => expect(roundHalfEven(x)).toBe(want));
  it('passes non-finite through', () => expect(roundHalfEven(Infinity)).toBe(Infinity));
});

describe('truncToInt == (int)double', () => {
  it.each([[2.9, 2], [-2.9, -2], [0.99, 0]])('%s -> %s', (x, want) => expect(truncToInt(x)).toBe(want));
});

describe('roundAwayFromZero == Math.Round(x, 2, AwayFromZero) on .NET Core 3.0+', () => {
  it('scales on the binary double: 1.005*100 = 100.49999999999999 -> 1 (not 1.01)', () => expect(roundAwayFromZero(1.005, 2)).toBe(1));
  it('2.675*100 is exactly 267.5 in IEEE doubles -> 2.68; 8.345*100 = 834.5000000000001 -> 8.35', () => {
    expect(roundAwayFromZero(2.675, 2)).toBe(2.68);
    expect(roundAwayFromZero(8.345, 2)).toBe(8.35);
  });
  it('exact midpoint rounds away from zero', () => {
    expect(roundAwayFromZero(0.125, 2)).toBe(0.13);
    expect(roundAwayFromZero(-0.125, 2)).toBe(-0.13);
    expect(roundAwayFromZero(2.5, 0)).toBe(3);
    expect(roundAwayFromZero(-2.5, 0)).toBe(-3);
  });
  it('normal values', () => {
    expect(roundAwayFromZero(12.344, 2)).toBe(12.34);
    expect(roundAwayFromZero(12.346, 2)).toBe(12.35);
    expect(roundAwayFromZero(0, 2)).toBe(0);
  });
});

describe('doubleToString == double.ToString()', () => {
  it.each([[12.5, '12.5'], [0, '0'], [100, '100'], [0.1, '0.1'], [1e15, '1E+15'], [1.5e-7, '1.5E-07'], [123456789012345, '123456789012345']])(
    '%s -> %s', (x, want) => expect(doubleToString(x)).toBe(want));
  it('-0 prints -0', () => expect(doubleToString(-0)).toBe('-0'));
});
