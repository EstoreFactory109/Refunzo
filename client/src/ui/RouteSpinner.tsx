/** Bid-Bison's lazy-page fallback (router/index.tsx): a primary spinner centred in 60vh, inside the already visible frame. */
export function RouteSpinner() {
  return (
    <div className="d-flex justify-content-center align-items-center" style={{ height: '60vh' }}>
      <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading…</span></div>
    </div>
  );
}
