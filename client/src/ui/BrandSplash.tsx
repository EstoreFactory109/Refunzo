
/**
 * Bid-Bison's BrandSplash (modules/pages/style.tsx): the product name drawn as an animated red outline that fills in, centred on the dark page.
 * Used while the app starts and for full-screen "please wait" states; `caption` adds a 14px muted line under it.
 */
export function BrandSplash({ caption, fullScreen = true }: { caption?: string; fullScreen?: boolean }) {
  return (
    <div className="rf-splash" style={{ minHeight: fullScreen ? '100vh' : 'calc(100vh - 200px)' }}>
      <svg viewBox="0 0 680 160" role="img" aria-label="Refunzo">
        <text x="50%" y="55%" textAnchor="middle" dominantBaseline="middle">Refunzo</text>
      </svg>
      {caption && <p className="rf-splash-caption" style={{ color: 'var(--color-text-muted)' }}>{caption}</p>}
    </div>
  );
}
