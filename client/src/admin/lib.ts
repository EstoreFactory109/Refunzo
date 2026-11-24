import { formatN0 } from '../lib/format';

/** Math.Round(x) (banker's rounding, like .NET's default MidpointRounding.ToEven). */
export function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
/** `Math.Round(v ?? 0.0).ToString("N0")` as the grids display money. */
export const money0 = (v: number | null | undefined): string => formatN0(roundHalfEven(v ?? 0));

/** Row colours of the grids (HighlightColor 0..3): the exact inline style the Blazor row styling set (with !important priority). */
export const ROW_COLORS: Record<number, Record<string, string>> = {
  0: { 'background-color': 'black', color: 'white' },
  1: { 'background-color': 'red', color: 'white' },
  2: { 'background-color': 'yellow', color: 'black' },
  3: { 'background-color': 'green', color: 'white' },
};
