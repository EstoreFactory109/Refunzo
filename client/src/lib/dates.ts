const p2 = (n: number) => String(n).padStart(2, '0');

/** A local day written YYYY-MM-DD. */
export const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

/** DateTime.Today.AddDays(1) */
export const tomorrow = (): Date => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1); };

/** DateTime.AddMonths(n): the day is clamped to the length of the target month */
export const addMonths = (d: Date, n: number): Date => {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last));
};
