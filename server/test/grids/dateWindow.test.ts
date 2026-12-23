import { describe, expect, it } from 'vitest';
import { byDay, byMonth, chain, dayOf, dayWindow, inDayWindow, isDay } from '../../src/grids/dateWindow.js';
import { casesByDate, notificationsByDate, reportsByMonth, shipmentsByDate, ticketsByDate } from '../../src/grids/specs/customer.js';
import type { GridQuery } from '../../src/grids/query.js';
import { HttpError } from '../../src/http/httpError.js';

const q = (extra: Record<string, string> = {}): GridQuery => ({ page: 1, pageSize: 10, search: '', filters: {}, sort: null, locale: undefined, extra });
const MARCH = { from: '2026-03-01', to: '2026-03-31' };

describe('the shared date range of the lists', () => {
  it('no range is All time; half a range, a malformed day or an end before the start is a 400', () => {
    expect(dayWindow(q())).toBeNull();
    expect(dayWindow(q({ from: '', to: '' }))).toBeNull();
    expect(dayWindow(q(MARCH))).toEqual(MARCH);
    expect(dayWindow(q({ from: '2026-03-05', to: '2026-03-05' }))).toEqual({ from: '2026-03-05', to: '2026-03-05' });
    for (const extra of <Record<string, string>[]>[{ from: '2026-03-01' }, { to: '2026-03-01' }, { from: '2026-3-1', to: '2026-03-02' }, { from: '2026-02-30', to: '2026-03-02' },
      { from: '2026-03-01', to: 'tomorrow' }, { from: '2026-03-02', to: '2026-03-01' }]) {
      expect(() => dayWindow(q(extra))).toThrow(HttpError);
    }
  });

  it('days: API date-times and Dates give their UTC day; anything else has none', () => {
    expect(dayOf('2026-01-13T14:55:34.683')).toBe('2026-01-13');
    expect(dayOf(new Date('2026-01-13T23:59:59Z'))).toBe('2026-01-13');
    expect([dayOf(null), dayOf(''), dayOf('n/a'), dayOf(3), dayOf(new Date('x'))]).toEqual([null, null, null, null, null]);
    expect(isDay('2024-02-29')).toBe(true);
    expect(isDay('2025-02-29')).toBe(false);
    expect([inDayWindow('2026-03-01', MARCH), inDayWindow('2026-03-31', MARCH), inDayWindow('2026-04-01', MARCH), inDayWindow(null, MARCH), inDayWindow('2020-01-01', null)])
      .toEqual([true, true, false, true, true]);
  });

  it('a dated list keeps the rows inside the range and every row without a date', () => {
    const rows = [{ d: '2026-02-28T23:59:00' }, { d: '2026-03-01T00:00:00' }, { d: '2026-03-31T23:59:59.9' }, { d: '2026-04-01T00:00:00' }, { d: null }];
    const f = byDay<{ d: string | null }>((r) => dayOf(r.d));
    expect(f(rows, q())).toEqual(rows);
    expect(f(rows, q(MARCH))).toEqual([rows[1], rows[2], rows[4]]);
    expect(() => f(rows, q({ from: '2026-03-01' }))).toThrow(HttpError);
    expect(() => f([], q({ from: 'x', to: 'y' }))).toThrow(HttpError); // refused even when there is nothing to filter
  });

  it('a month list keeps the months that overlap the range', () => {
    const rows = [{ m: '2026-02-01T00:00:00' }, { m: '2026-03-01T00:00:00' }, { m: '2026-04-01T00:00:00' }, { m: '2026-05-01T00:00:00' }];
    const f = byMonth<{ m: string }>((r) => dayOf(r.m));
    expect(f(rows, q({ from: '2026-03-15', to: '2026-04-10' }))).toEqual([rows[1], rows[2]]);
    expect(f(rows, q())).toEqual(rows);
  });

  it('chain applies the filters in turn', () => {
    const rows = [1, 2, 3, 4, 5, 6];
    expect(chain<number>((r) => r.filter((x) => x > 2), undefined, (r) => r.filter((x) => x % 2 === 0))(rows, q())).toEqual([4, 6]);
  });

  it('each list filters on the date of its own table', () => {
    const w = q(MARCH);
    const cases = [{ lastUpdated: '2026-03-05T10:00:00' }, { lastUpdated: '2026-01-05T10:00:00' }, { lastUpdated: null }];
    expect(casesByDate(cases, w)).toEqual([cases[0], cases[2]]);
    const ships = [
      { shipmentName: 'FBA STA (03/10/2026 12:00)-TCY1', region: 'USA' }, // 10 March
      { shipmentName: 'FBA STA (03/10/2026 12:00)-TCY1', region: 'GBR' }, // 3 October
      { shipmentName: 'Ship without a date', region: 'USA' },
    ];
    expect(shipmentsByDate(ships, w)).toEqual([ships[0], ships[2]]);
    const reports = [{ startDate: '2026-03-01T00:00:00' }, { startDate: '2026-04-01T00:00:00' }];
    expect(reportsByMonth(reports, w)).toEqual([reports[0]]);
    const notes = [{ notificationDate: '2026-03-31T23:00:00' }, { notificationDate: '2026-04-01T01:00:00' }];
    expect(notificationsByDate(notes, w)).toEqual([notes[0]]);
    const tickets = [{ creationDate: '2026-02-01T00:00:00' }, { creationDate: '2026-03-02T00:00:00' }];
    expect(ticketsByDate(tickets, w)).toEqual([tickets[1]]);
  });
});
