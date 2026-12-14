import { useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { DesktopOutlined } from '@ant-design/icons';
import { brand, tokens } from '../../app/theme/tokens';

/** Bid-Bison's MobileGate (modules/layout/mobile-gate): below laptop width the app is replaced by a "switch to a desktop" notice. Width, not user agent. */
const DESKTOP_MIN_WIDTH = 1024;
const NARROW_QUERY = `(max-width: ${DESKTOP_MIN_WIDTH - 1}px)`;

/**
 * Pages that must work on a phone: Amazon and Stripe send the browser back to these with a one-time code or payment result, which the page reads when it opens.
 * Paths are relative to the app's base (/app).
 */
const RETURN_PATHS = ['/redirect', '/results', '/paymentconfirm', '/confirmation'];

function readIsNarrow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(NARROW_QUERY).matches;
}

export function MobileGate({ children, exempt = RETURN_PATHS }: { children: ReactNode; exempt?: string[] }) {
  const [isNarrow, setIsNarrow] = useState(readIsNarrow);
  const { pathname } = useLocation();

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia(NARROW_QUERY);
    const onChange = (e: MediaQueryListEvent) => setIsNarrow(e.matches);
    setIsNarrow(mql.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);

  const p = pathname.toLowerCase();
  const isExempt = exempt.some((e) => p === e || p.startsWith(`${e}/`));
  if (!isNarrow || isExempt) return <>{children}</>;

  return (
    <div style={{ minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 24px', background: tokens.appBg, textAlign: 'center' }}>
      <div style={{ maxWidth: 560, width: '100%' }}>
        <div style={{ width: 96, height: 96, margin: '0 auto 28px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: tokens.primarySoft, border: `1px solid ${tokens.border}` }}>
          <DesktopOutlined style={{ fontSize: 44, color: brand.primary }} />
        </div>
        <h1 style={{ margin: '0 0 16px', fontSize: 32, lineHeight: 1.25, fontWeight: 600, color: tokens.textPrimary }}>Please switch to a desktop or laptop</h1>
        <p style={{ margin: 0, fontSize: 18, lineHeight: 1.65, color: tokens.textSecondary }}>
          Refunzo is built for a larger screen, the shipment tables, reconciliation pages and reports need the room. Open it on a desktop or laptop to continue.
        </p>
      </div>
    </div>
  );
}
