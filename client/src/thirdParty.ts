/**
 * The two third-party scripts of the original customer host page: Stripe.js (card form on Settings) and the Google tag (gtag.js).
 * They used to sit in index.html and so also loaded on the back-office pages; now main.tsx schedules them for customer pages only (client ADMIN_QUIRKS).
 * Both load when the browser is idle after the first paint, so they never compete with the page's own code and data; Stripe.js still loads on every customer page
 * (Stripe asks for that for its fraud signals), and the Settings page waits for the same load through `ensureStripe()` when it needs it earlier.
 */
export const GA_ID = 'G-W7GLVCG9FR';
const STRIPE_SRC = 'https://js.stripe.com/v3/';

function addScript(src: string): HTMLScriptElement {
  const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
  if (existing) return existing;
  const s = document.createElement('script');
  s.src = src;
  s.async = true;
  document.head.appendChild(s);
  return s;
}

let stripeLoad: Promise<void> | null = null;
/** Resolves once `window.Stripe` exists: now, or when the script (added here when it is not there yet) has loaded. Rejects when the script fails to load. */
export function ensureStripe(): Promise<void> {
  if (typeof window.Stripe === 'function') return Promise.resolve();
  stripeLoad ??= new Promise<void>((resolve, reject) => {
    const s = addScript(STRIPE_SRC);
    s.addEventListener('load', () => resolve());
    s.addEventListener('error', () => { stripeLoad = null; s.remove(); reject(new Error('Stripe.js could not be loaded')); });
  });
  return stripeLoad;
}

/** Runs `fn` when the browser is idle (soon after the first paint); a timer stands in where `requestIdleCallback` does not exist. */
export function whenIdle(fn: () => void, timeout = 3000): void {
  const w = window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
  if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(fn, { timeout });
  else window.setTimeout(fn, 200);
}

function loadGoogleTag(): void {
  addScript(`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`);
  const w = window as unknown as { dataLayer: unknown[]; gtag?: (...args: unknown[]) => void };
  w.dataLayer = w.dataLayer || [];
  // eslint-disable-next-line prefer-rest-params
  w.gtag = w.gtag ?? function gtag() { w.dataLayer.push(arguments); };
  w.gtag('js', new Date());
  w.gtag('config', GA_ID);
}

export function loadCustomerThirdParty(): void {
  whenIdle(() => {
    void ensureStripe().catch(() => undefined); // a failure is reported where the card form needs it
    loadGoogleTag();
  });
}
