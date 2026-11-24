export const ZERO_GUID = '00000000-0000-0000-0000-000000000000';

const HEX = '[0-9a-fA-F]';
const D = new RegExp(`^${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12}$`);
const N = new RegExp(`^${HEX}{32}$`);

/**
 * Guid.Parse / Guid.TryParse for the formats N, D, B ({...}) and P ((...)); surrounding whitespace is trimmed like .NET does.
 * Returns the canonical lower-case D form, or null for "Unrecognized Guid format." (the hexadecimal X format is not supported).
 */
export function tryParseGuid(input: string): string | null {
  let s = input.trim();
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('(') && s.endsWith(')'))) s = s.slice(1, -1);
  if (D.test(s)) return s.toLowerCase();
  if (N.test(s)) {
    const l = s.toLowerCase();
    return `${l.slice(0, 8)}-${l.slice(8, 12)}-${l.slice(12, 16)}-${l.slice(16, 20)}-${l.slice(20)}`;
  }
  return null;
}
