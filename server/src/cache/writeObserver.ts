/**
 * Every database write goes through CommonRepository (the only code that writes via drizzle). It tells this observer, around each write, which table and which
 * persons are touched, so the list cache (gridCache.ts) can invalidate. A module-level slot, set once by the container of each process (API and worker are separate
 * processes and each sets its own), keeps the 20+ repository constructors untouched; with nothing set, writes behave exactly as before.
 */
export interface WriteObserver {
  /** called BEFORE the transaction starts (people: lower-case person ids found on the entities; `unknown` is true when some entity carries none) */
  before(table: string, people: string[], unknown: boolean): Promise<void>;
  /** called AFTER the transaction ended (committed or not) */
  after(table: string, people: string[], unknown: boolean): Promise<void>;
}

let observer: WriteObserver | null = null;
export function setWriteObserver(o: WriteObserver | null): void { observer = o; }
export const getWriteObserver = (): WriteObserver | null => observer;

/** Runs `fn` between `before` and `after`. An observer that fails (Redis down) never fails or slows the write for long: errors are swallowed. */
export async function observeWrite<R>(table: string, entities: readonly unknown[], fn: () => Promise<R>): Promise<R> {
  const o = observer;
  if (!o) return fn();
  const people = new Set<string>();
  let unknown = false;
  for (const e of entities) {
    const pid = (e as { personId?: unknown }).personId;
    if (typeof pid === 'string' && pid !== '') people.add(pid.toLowerCase());
    else unknown = true;
  }
  const list = [...people];
  await o.before(table, list, unknown).catch(() => undefined);
  try {
    return await fn();
  } finally {
    await o.after(table, list, unknown).catch(() => undefined);
  }
}
