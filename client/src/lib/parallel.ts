/** The first failure (in the order the calls were started) of a `Promise.allSettled`, as `{ reason }`, or null when every call worked. */
export function firstFailure(results: PromiseSettledResult<unknown>[]): { reason: unknown } | null {
  for (const r of results) if (r.status === 'rejected') return { reason: r.reason };
  return null;
}
