import type { ComponentType } from 'react';
import { whenIdle } from '../thirdParty';

/** Route name (the first path segment, lower case) -> the import that loads that page's code. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loaders = Record<string, () => Promise<{ default: ComponentType<any> }>>;

export const segmentOf = (pathname: string): string => (pathname.split(/[?#]/)[0] ?? '').split('/')[1]?.toLowerCase() ?? '';

/** Starts loading the code of the page at `pathname` (a no-op for an unknown path, and the browser keeps a module once it has it). A failure is ignored: the real navigation retries. */
export function prefetchOne(loaders: Loaders, pathname: string): void {
  const load = loaders[segmentOf(pathname)];
  if (load) void load().catch(() => undefined);
}

/** Loads every page's code, one idle slot after the other, so the first click anywhere finds its code already there. */
export function prefetchAll(loaders: Loaders): void {
  const queue = Object.values(loaders);
  const next = () => {
    const load = queue.shift();
    if (!load) return;
    void load().catch(() => undefined).finally(() => whenIdle(next, 5000));
  };
  whenIdle(next, 5000);
}
