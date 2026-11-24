/** Emulation of the SQL Server column types the original schema used, applied on the write path. */
import { DbUpdateError } from './errors.js';

const MINUTE = 60_000;
const SMALLDATETIME_MIN = Date.UTC(1900, 0, 1);
/** 2079-06-06 23:59:29.998 is the last value that rounds into range. */
const SMALLDATETIME_MAX = Date.UTC(2079, 5, 6, 23, 59, 30);

/**
 * PARITY-QUIRK(34): every CreatedOn/ModifiedOn/... column is `smalldatetime` in production, so SQL Server rounds each stamp to the nearest
 * minute on write (30 s and above rounds up) and rejects values outside 1900-01-01..2079-06-06. The in-memory entity keeps the unrounded value,
 * exactly like the .NET entity does; only the stored value is rounded.
 * TODO(verify): the exact half-minute boundary for a datetime2 -> smalldatetime implicit conversion (SQL Server documents 29.998 s for
 * datetime -> smalldatetime). The two differ by at most a 2 ms window per minute.
 */
export function toSmallDateTime(d: Date): Date {
  const t = d.getTime();
  if (Number.isNaN(t)) throw new DbUpdateError('Invalid date value.');
  if (t < SMALLDATETIME_MIN || t >= SMALLDATETIME_MAX) {
    throw new DbUpdateError('The conversion of a datetime2 data type to a smalldatetime data type resulted in an out-of-range value.');
  }
  const floor = Math.floor(t / MINUTE) * MINUTE;
  return new Date(t - floor >= MINUTE / 2 ? floor + MINUTE : floor);
}

/**
 * PARITY-QUIRK(43): SQL Server orders uniqueidentifier by its trailing byte-groups first (bytes 10-15, 8-9, 6-7, 4-5, 0-3 of Guid.ToByteArray(),
 * i.e. the last group of the text form, then the 4th, then the byte-swapped 3rd, 2nd and 1st). `MAX(Id)` in the shipments grid (EF emits
 * MAX([a].[Id]); confirmed to run on the live DB) therefore returns the GUID with the largest *last* group, not the text-maximum. Locked against
 * System.Data.SqlTypes.SqlGuid.CompareTo by test/db/guidOrder.test.ts (scripts/golden/guidharness).
 */
export function sqlServerGuidSortKey(guid: string): string {
  const h = guid.toLowerCase().replace(/-/g, '');
  const swap = (s: string) => s.match(/../g)!.reverse().join('');
  return h.slice(20, 32) + h.slice(16, 20) + swap(h.slice(12, 16)) + swap(h.slice(8, 12)) + swap(h.slice(0, 8));
}

export function compareSqlServerGuid(a: string, b: string): number {
  const x = sqlServerGuidSortKey(a);
  const y = sqlServerGuidSortKey(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** MySQL expression equal to SQL Server's MAX(<col>) over a uniqueidentifier column stored as lower-case CHAR(36). `col` must be a trusted identifier. */
export function maxGuidSql(col: string): string {
  const s = (from: number, len: number) => `SUBSTRING(LOWER(${col}), ${from}, ${len})`;
  const key = [s(25, 12), s(20, 4), s(17, 2), s(15, 2), s(12, 2), s(10, 2), s(7, 2), s(5, 2), s(3, 2), s(1, 2)].join(', ');
  return `SUBSTRING(MAX(CONCAT(${key}, LOWER(${col})) COLLATE utf8mb4_bin), 33)`;
}
