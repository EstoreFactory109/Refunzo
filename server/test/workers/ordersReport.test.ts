import { describe, expect, it } from 'vitest';
import { daysBetween, daysPerReport, parseOrders, planRanges, salesChannelOf, salesChannelsOf, chunkRange, rangeChunk } from '../../src/workers/ordersReport.js';

const HEAD = ['amazon-order-id', 'merchant-order-id', 'purchase-date', 'last-updated-date', 'order-status', 'fulfillment-channel', 'sales-channel', 'order-channel', 'ship-service-level', 'product-name', 'sku', 'asin', 'item-status', 'quantity', 'currency', 'item-price'];
const row = (o: { date: string; status?: string; channel?: string; asin: string; qty: number; price?: string }) =>
  ['111-1', '', o.date, o.date, o.status ?? 'Shipped', 'Amazon', o.channel ?? 'Amazon.com', '', 'Standard', 'Thing', 'SKU', o.asin, 'Shipped', String(o.qty), 'USD', o.price ?? '10.00'].join('\t');
const tsv = (...rows: string[]) => [HEAD.join('\t'), ...rows].join('\r\n') + '\r\n';

describe('All Orders report parser', () => {
  it('counts the seller\'s own marketplace only, never cancelled orders, by UTC day (the real comparison: 346 lines -> 343 units)', () => {
    const text = tsv(
      row({ date: '2026-11-05T10:00:00+00:00', asin: 'B0HK2CLJPH', qty: 2 }),
      row({ date: '2026-11-05T23:30:00-08:00', asin: 'B0HK2CLJPH', qty: 1, status: 'Shipped - Delivered to Buyer' }), // 07:30 UTC on the 6th
      row({ date: '2026-11-06T01:00:00+00:00', asin: 'B07KMBR71T', qty: 3, status: 'Pending' }), // pending counts, as orderMetrics does
      row({ date: '2026-11-06T02:00:00+00:00', asin: 'B07KMBR71T', qty: 2, channel: 'Amazon.com.mx' }), // another marketplace of the region
      row({ date: '2026-11-06T03:00:00+00:00', asin: 'B07KMBR71T', qty: 1, channel: 'Non-Amazon', price: '' }), // sold elsewhere, shipped by Amazon
      row({ date: '2026-11-06T04:00:00+00:00', asin: 'B08QBMPNXX', qty: 4, status: 'Cancelled' }),
    );
    const p = parseOrders(text, 'amazon.com');
    expect(p.lines).toBe(6);
    expect(p.units).toBe(6);
    expect([...p.days.entries()].map(([d, m]) => [d, Object.fromEntries(m)])).toEqual([
      ['2026-11-05', { B0HK2CLJPH: 2 }],
      ['2026-11-06', { B0HK2CLJPH: 1, B07KMBR71T: 3 }],
    ]);
  });

  it('an empty report has no lines (also a completely empty document); a report without the expected columns is an error', () => {
    expect(parseOrders(tsv(), 'amazon.com')).toMatchObject({ lines: 0, units: 0 });
    for (const blank of ['', '   ', '\r\n\r\n']) expect(parseOrders(blank, 'amazon.com')).toMatchObject({ lines: 0, units: 0 });
    expect(() => parseOrders('a\tb\r\n1\t2', 'amazon.com')).toThrow(/expected columns/);
  });

  it('Belgium labels its orders "Amazon.com.be", not "Amazon.be" (found against live data: 380 units by Amazon, 0 before this)', () => {
    expect(salesChannelsOf('BEL')).toEqual(['amazon.be', 'amazon.com.be']);
    expect(salesChannelsOf('USA')).toEqual(['amazon.com']);
    expect(salesChannelsOf('')).toEqual([]);
    const text = tsv(
      row({ date: '2026-11-05T10:00:00+00:00', asin: 'B1', qty: 3, channel: 'Amazon.com.be' }),
      row({ date: '2026-11-05T11:00:00+00:00', asin: 'B1', qty: 9, channel: 'Amazon.de' }), // another marketplace of the region
      row({ date: '2026-11-05T12:00:00+00:00', asin: 'B1', qty: 2, channel: 'Amazon.be' }),
    );
    expect(parseOrders(text, salesChannelsOf('BEL')).units).toBe(5);
    expect(parseOrders(text, 'amazon.be').units).toBe(2); // a single name still works
  });

  it('the sales channel of a region comes from the marketplace domain', () => {
    expect(salesChannelOf('USA')).toBe('amazon.com');
    expect(salesChannelOf('gbr')).toBe('amazon.co.uk');
    expect(salesChannelOf('MEX')).toBe('amazon.com.mx');
    expect(salesChannelOf('')).toBeNull();
  });
});

describe('orders report planner', () => {
  const window = { windowFrom: '2025-03-04', yesterday: '2026-03-03', resyncDays: 7, cap: 60 };

  it('first run: the whole year, newest first, in reports of the seller\'s size', () => {
    const r = planRanges({ ...window, fetched: new Set(), perReport: 30 });
    expect(r[0]).toEqual({ from: '2026-02-02', to: '2026-03-03' });
    expect(r).toHaveLength(13); // 365 days in 30-day reports
    expect(r.at(-1)!.from).toBe('2025-03-04');
    expect(r.flatMap((x) => daysBetween(x.from, x.to))).toHaveLength(365);
  });

  it('a very busy seller gets 3-day reports, at most 60 a run (the rest follows next run)', () => {
    expect(daysPerReport(23_000)).toBe(3);
    expect(daysPerReport(500)).toBe(7);
    expect(daysPerReport(10)).toBe(30);
    const r = planRanges({ ...window, fetched: new Set(), perReport: 3 });
    expect(r).toHaveLength(60);
    expect(r[0]).toEqual({ from: '2026-03-01', to: '2026-03-03' });
  });

  it('once the year is fetched only the last 7 days come again, plus any gap', () => {
    const all = new Set(daysBetween('2025-03-04', '2026-03-03'));
    expect(planRanges({ ...window, fetched: all, perReport: 30 })).toEqual([{ from: '2026-02-25', to: '2026-03-03' }]);
    all.delete('2025-06-10');
    expect(planRanges({ ...window, fetched: all, perReport: 30 })).toEqual([{ from: '2026-02-25', to: '2026-03-03' }, { from: '2025-06-10', to: '2025-06-10' }]);
  });

  it('chunk names carry the range', () => {
    expect(chunkRange(rangeChunk({ from: '2026-02-25', to: '2026-03-03' }))).toEqual({ from: '2026-02-25', to: '2026-03-03' });
  });
});
