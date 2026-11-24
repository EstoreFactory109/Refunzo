/** Loading placeholders (an opacity pulse, no shimmer gradient). They are decoration (`aria-hidden`); the page announces loading through <TopProgress/>. */
export function Skeleton({ width = '100%', large = false, height }: { width?: string; large?: boolean; height?: number | string }) {
  return <span className={`ui-skel${large ? ' is-lg' : ''}`} style={{ width, ...(height !== undefined ? { height } : {}) }} aria-hidden="true" />;
}

/** `lines` lines of text, the last one shorter. */
export function SkeletonText({ lines = 3 }: { lines?: number }) {
  return (
    <div className="ui-skel-text" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => <Skeleton key={i} width={i === lines - 1 && lines > 1 ? '55%' : '100%'} />)}
    </div>
  );
}
