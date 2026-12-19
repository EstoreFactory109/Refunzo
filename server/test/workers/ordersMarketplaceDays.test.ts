import { afterEach, describe, expect, it } from 'vitest';
import { dayIn, dayStartIn, fullDaysIn, orderDayZone, parseOrders } from '../../src/workers/ordersReport.js';

const saved = process.env.ESF_MARKETPLACE_DAYS;
afterEach(() => { if (saved === undefined) delete process.env.ESF_MARKETPLACE_DAYS; else process.env.ESF_MARKETPLACE_DAYS = saved; });

describe('orders counted by the marketplace day (ESF_MARKETPLACE_DAYS)', () => {
  it('stays on UTC until switched on, then uses the marketplace zone', () => {
    delete process.env.ESF_MARKETPLACE_DAYS;
    expect(orderDayZone('USA')).toBe('UTC');
    process.env.ESF_MARKETPLACE_DAYS = 'true';
    expect(orderDayZone('USA')).toBe('America/Los_Angeles');
    expect(orderDayZone('GBR')).toBe('Europe/London');
    expect(orderDayZone('JPN')).toBe('Asia/Tokyo');
  });

  it('finds the start of a local day in winter and summer', () => {
    expect(new Date(dayStartIn('2026-12-01', 'America/Los_Angeles')).toISOString()).toBe('2026-12-01T08:00:00.000Z');
    expect(new Date(dayStartIn('2026-07-01', 'America/Los_Angeles')).toISOString()).toBe('2026-07-01T07:00:00.000Z');
    expect(new Date(dayStartIn('2026-03-08', 'America/Los_Angeles')).toISOString()).toBe('2026-03-08T08:00:00.000Z');
    expect(new Date(dayStartIn('2026-12-01', 'UTC')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('lists only the whole local days of a window', () => {
    const z = 'America/Los_Angeles';
    expect(fullDaysIn('2026-12-01T08:00:00.000Z', '2026-12-03T07:59:59.999Z', z)).toEqual(['2026-12-01', '2026-12-02']);
    expect(fullDaysIn('2026-12-01T09:00:00.000Z', '2026-12-03T07:59:59.999Z', z)).toEqual(['2026-12-02']);
    expect(fullDaysIn('2026-02-28T08:00:00.000Z', '2026-03-02T07:59:59.999Z', 'UTC')).toEqual(['2026-03-01']);
  });

  it('puts a late-evening Pacific order on its own local day', () => {
    const text = 'purchase-date\torder-status\tsales-channel\tasin\tquantity\n2026-12-02T05:30:00+00:00\tShipped\tAmazon.com\tB0X\t2\n';
    expect([...parseOrders(text, ['amazon.com']).days.keys()]).toEqual(['2026-12-02']);
    expect([...parseOrders(text, ['amazon.com'], 'America/Los_Angeles').days.keys()]).toEqual(['2026-12-01']);
    expect(dayIn(Date.parse('2026-12-02T05:30:00Z'), 'America/Los_Angeles')).toBe('2026-12-01');
  });
});
