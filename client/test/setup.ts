import '@testing-library/jest-dom/vitest';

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
