import { Skeleton, SkeletonText } from './Skeleton';

/** The chart card of the dashboards while the data (or the chart code) is on its way: faint bars at the chart's height. */
export function ChartSkeleton() {
  return (
    <div className="ui-chart ui-chart-skel" aria-hidden="true">
      {[55, 70, 40, 85, 60, 75, 50, 90, 65, 45, 80, 58].map((h, i) => <span key={i} className="ui-skel" style={{ height: `${h}%` }} />)}
    </div>
  );
}

/** Rows like the saved cards / linked accounts lists. */
export function CardListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="ui-cardlist" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="ui-skel-card">
          <Skeleton width="28px" height={28} />
          <div style={{ flex: 1, display: 'grid', gap: 8 }}><Skeleton width="45%" /><Skeleton width="25%" /></div>
          <Skeleton width="70px" />
        </div>
      ))}
    </div>
  );
}

/** A conversation: bubbles alternating left / right. */
export function ChatSkeleton() {
  return (
    <div className="ui-chat-skel" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className={`ui-skel-bubble${i % 2 ? ' is-mine' : ''}`}><SkeletonText lines={2} /></div>
      ))}
    </div>
  );
}

/** The frame of the signed-in app (sidebar, top bar, a title and a card) for the moments before the real shell can render. */
export function ShellSkeleton() {
  return (
    <div className="ux-skel-shell" aria-hidden="true">
      <aside className="ux-skel-side">
        <Skeleton width="120px" height={26} />
        <div style={{ display: 'grid', gap: 14, marginTop: 28 }}>
          {[80, 60, 90, 70, 65, 75].map((w, i) => <Skeleton key={i} width={`${w}%`} height={16} />)}
        </div>
      </aside>
      <div className="ux-skel-main">
        <div className="ux-skel-top"><Skeleton width="160px" /></div>
        <div className="ux-skel-body">
          <Skeleton width="220px" large />
          <div className="ui-card ui-card-pad" style={{ marginTop: 24 }}><SkeletonText lines={4} /></div>
        </div>
      </div>
    </div>
  );
}

/** The content area while a page's code loads: a title bar and a card, inside the already visible shell. */
export function PageSkeleton() {
  return (
    <div>
      <span className="ui-sr-only" role="status">Loading…</span>
      <div aria-hidden="true">
        <Skeleton width="220px" large />
        <div className="ui-card ui-card-pad" style={{ marginTop: 24 }}><SkeletonText lines={5} /></div>
      </div>
    </div>
  );
}
