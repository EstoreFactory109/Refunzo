/**
 * Exact ports of the .NET rounding calls used by the original code.
 * Do NOT replace these with toFixed()/Math.round(): the results differ on midpoints.
 */

/** Math.Round(double) — banker's rounding (MidpointRounding.ToEven). Used as (int)Math.Round(x) in the dashboard. */
export function roundHalfEven(x: number): number {
  if (!Number.isFinite(x)) return x;
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** (int)double — truncates toward zero. */
export function truncToInt(x: number): number {
  return Math.trunc(x);
}

/**
 * Math.Round(double, 2, MidpointRounding.AwayFromZero) as implemented by .NET Core 3.0+:
 *   value *= 10^digits; fraction = ModF(value, &value); if (|fraction| >= 0.5) value += sign(fraction); value /= 10^digits
 * The scaling happens on the binary double, so 1.005 -> 100.49999999999999 -> 1 (not 1.01), while 2.675 -> 267.5 -> 2.68.
 * (Verified in Node: 2.675*100 === 267.5; an earlier note claiming 2.67 was wrong.)
 */
export function roundAwayFromZero(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return value;
  const power10 = 10 ** digits;
  let scaled = value * power10;
  const intPart = Math.trunc(scaled);
  const fraction = scaled - intPart;
  scaled = intPart;
  if (Math.abs(fraction) >= 0.5) scaled += Math.sign(fraction);
  return scaled / power10;
}

/** .NET double.ToString() for finite values: shortest round-trip, but "-0" prints as "-0" and exponents use E+XX. */
export function doubleToString(x: number): string {
  if (Number.isNaN(x)) return 'NaN';
  if (x === Infinity) return 'Infinity';
  if (x === -Infinity) return '-Infinity';
  if (Object.is(x, -0)) return '-0';
  const abs = Math.abs(x);
  // .NET switches to exponent form at >= 1E+15 and < 1E-05; JS at >= 1e21 and < 1e-6.
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-5)) {
    const [mant, exp] = x.toExponential().split('e') as [string, string];
    const sign = exp.startsWith('-') ? '-' : '+';
    const digits = exp.replace(/^[+-]/, '').padStart(2, '0');
    return `${mant}E${sign}${digits}`;
  }
  return String(x);
}
