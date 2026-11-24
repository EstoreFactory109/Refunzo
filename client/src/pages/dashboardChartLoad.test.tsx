/** Chart.js is fetched on demand: the cards and toolbar paint (and fill) before the chart code arrives, and a placeholder covers the empty chart meanwhile. */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../state/session';
import { UiVariantContext } from '../ui/variant';

const h = vi.hoisted(() => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const made: { labels: unknown }[] = [];
  return { gate, release: () => release(), made };
});
vi.mock('chart.js', async () => {
  await h.gate; // the module "downloads" until the test lets it through
  class Chart {
    static register = vi.fn();
    data: { labels?: unknown; datasets?: unknown };
    update = vi.fn();
    destroy = vi.fn();
    constructor(_canvas: unknown, config: { data: { labels: unknown } }) { this.data = config.data; h.made.push({ labels: config.data.labels }); }
  }
  return { Chart, registerables: [] };
});
import Dashboard from './Dashboard';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Dashboard chart loading', () => {
  it('fills the figures first; the chart appears (with the data already in it) when its code has arrived', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      if (u.endsWith('person/tokens')) return new Response('[]');
      if (u.endsWith('person/cards')) return new Response(JSON.stringify([{ id: 'c' }]));
      return new Response(JSON.stringify({ expectedRefund: { shipments: 0, lost: 0, damaged: 0, disposed: 0, missing: 0, underpaid: 0, fee: 0, total: 5 }, openCases: 1, averageSuccessRatio: 0, totalReimbursements: 2, totalCases: 9, chartDataPoints: [1, 2], chartLables: ['Jan', 'Feb'] }));
    }));
    const { container } = render(
      <MemoryRouter><SessionProvider initial={{ isUserLoggedIn: true, isUserAmazonConnected: true }}><UiVariantContext.Provider value="modern"><Dashboard /></UiVariantContext.Provider></SessionProvider></MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Total Cases').closest('.ui-stat')).toHaveTextContent('9'));
    expect(container.querySelector('.ui-stat .ui-skel')).toBeNull();           // the figures are in
    expect(container.querySelector('.ui-chart-over')).not.toBeNull();            // the chart code is not: placeholder over the canvas
    expect(h.made).toHaveLength(0);
    h.release();
    await waitFor(() => expect(container.querySelector('.ui-chart-over')).toBeNull());
    expect(h.made).toEqual([{ labels: ['Jan', 'Feb'] }]);
  });
});
