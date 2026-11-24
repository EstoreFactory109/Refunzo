import { dotnetTrim } from './dotnetString.js';
import { randomBytes } from 'node:crypto';

let lastMs = 0;
let seq = 0;

/**
 * Guid.NewGuid() replacement. Time-ordered (UUIDv7 layout: 48-bit ms timestamp, monotonic counter, random tail), lower-case.
 * PARITY-QUIRK(36): production tables are heaps (no primary key), so an unordered SELECT / FirstOrDefault() returns rows in insertion order and
 * ORDER BY ties (smalldatetime stamps collide within a minute) keep that order. MySQL returns rows in primary-key order, so ids that sort in
 * creation order reproduce the .NET behaviour; random v4 ids would not.
 */
export function newGuid(): string {
  let ms = Date.now();
  if (ms <= lastMs) { ms = lastMs; seq++; } else { lastMs = ms; seq = 0; }
  if (seq > 0xfff) { lastMs = ms + 1; ms = lastMs; seq = 0; } // >4096 ids in one ms: borrow the next ms
  const rnd = randomBytes(8);
  const hex = ms.toString(16).padStart(12, '0');
  const variant = ((rnd[0]! & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${seq.toString(16).padStart(3, '0')}-${variant}${rnd.subarray(1, 2).toString('hex')}-${rnd.subarray(2, 8).toString('hex')}`;
}

/** Guid equality as .NET sees it (case-insensitive hex). */
export function guidEq(a: string | null | undefined, b: string | null | undefined): boolean {
  return a != null && b != null && a.toLowerCase() === b.toLowerCase();
}

const GUID_D = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const GUID_N = /^[0-9a-fA-F]{32}$/;

/** Guid.TryParse for the formats a model binder accepts: D, N, and D wrapped in {} or (). */
export function tryParseGuid(raw: string): string | null {
  let s = dotnetTrim(raw);
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('(') && s.endsWith(')'))) s = s.slice(1, -1);
  if (GUID_D.test(s)) return s.toLowerCase();
  if (GUID_N.test(s)) return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`.toLowerCase();
  return null;
}

