/** default(Guid) */
export const ZERO_GUID = '00000000-0000-0000-0000-000000000000';

/** default(DateTime) == DateTime.MinValue (0001-01-01 00:00:00). Stored as a naive Date (UTC fields hold the wall clock). */
export function minDateTime(): Date {
  const d = new Date(0);
  d.setUTCFullYear(1, 0, 1);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** True for default(Guid) or an unset id: EF Core generates a key only in that case. */
export function isEmptyGuid(id: string | null | undefined): boolean {
  return id === undefined || id === null || id === '' || id === ZERO_GUID;
}
