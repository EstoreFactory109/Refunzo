import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// findBy*/waitFor wait up to 5 s (Testing Library's default is 1 s). Pages are lazy-loaded chunks: on a cold run, as on CI, the first
// one can take longer than 1 s to load, and a test then fails although nothing is wrong (src/lib/esfLogin.test.tsx did, which skipped the deploy).
configure({ asyncUtilTimeout: 5000 });

// jsdom has no matchMedia or ResizeObserver; antd (and the desktop-only MobileGate) need both.
// matchMedia answers "no match", so the app behaves as on a wide desktop screen.
if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}
if (typeof window !== 'undefined' && !('ResizeObserver' in window)) {
  class ResizeObserverStub { observe() { /* no layout in jsdom */ } unobserve() { /* */ } disconnect() { /* */ } }
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

// AppShell scrolls to the top on every page change; jsdom does not implement scrolling
window.scrollTo = (() => {}) as typeof window.scrollTo;

// antd measures the scrollbar with getComputedStyle(el, '::-webkit-scrollbar'); jsdom does not implement the pseudo-element argument
const realGetComputedStyle = window.getComputedStyle.bind(window);
window.getComputedStyle = ((el: Element) => realGetComputedStyle(el)) as typeof window.getComputedStyle;
