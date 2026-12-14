import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MobileGate } from './MobileGate';

const screenWidth = (narrow: boolean) => vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({
  matches: narrow, media: q, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
}) as MediaQueryList);
const at = (url: string) => render(<MemoryRouter initialEntries={[url]}><MobileGate><p>the app</p></MobileGate></MemoryRouter>);

afterEach(() => vi.restoreAllMocks());

describe('MobileGate (Bid-Bison: desktop only under 1024px)', () => {
  it('shows the app on a wide screen', () => {
    screenWidth(false);
    at('/dashboard');
    expect(screen.getByText('the app')).toBeInTheDocument();
  });
  it('blocks a narrow screen with the "switch to a desktop" message', () => {
    screenWidth(true);
    at('/dashboard');
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Please switch to a desktop or laptop' })).toBeInTheDocument();
  });
  it('lets the Amazon and payment return pages through on a narrow screen', () => {
    screenWidth(true);
    for (const url of ['/redirect', '/results', '/paymentconfirm', '/confirmation']) {
      const { unmount } = at(url);
      expect(screen.getByText('the app')).toBeInTheDocument();
      unmount();
    }
  });
});
