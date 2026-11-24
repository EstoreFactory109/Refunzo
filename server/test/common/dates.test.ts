import { afterEach, describe, expect, it } from 'vitest';
import {
  addDays, addMonths, dateDiffDayBoundary, dayOfWeek, DayOfWeek, formatDdMMMyyyy, formatLogStamp, formatMMMCommaYyyy, formatSpApiDate,
  nowNaive, setClock, setTimeZone, timeSpanDays, todayNaive, toMySqlDateTime, toNaiveJson,
} from '../../src/common/dates.js';

const d = (s: string) => new Date(s + 'Z');
afterEach(() => { setClock(null); setTimeZone('UTC'); });

describe('the two different "age in days" rules', () => {
  it('DATEDIFF(day) counts midnights crossed; TimeSpan.Days counts whole 24h', () => {
    const a = d('2026-03-01T23:59:00'), b = d('2026-03-02T00:01:00');
    expect(dateDiffDayBoundary(a, b)).toBe(1);
    expect(timeSpanDays(b, a)).toBe(0);
    expect(dateDiffDayBoundary(d('2026-03-01T00:00:00'), d('2026-03-03T23:59:00'))).toBe(2);
    expect(timeSpanDays(d('2026-03-03T23:59:00'), d('2026-03-01T00:00:00'))).toBe(2);
  });
  it('TimeSpan.Days truncates toward zero for negatives', () => {
    expect(timeSpanDays(d('2026-03-01T00:00:00'), d('2026-03-02T12:00:00'))).toBe(-1);
  });
  it('DATEDIFF is negative when end precedes start', () => {
    expect(dateDiffDayBoundary(d('2026-03-05T10:00:00'), d('2026-03-03T10:00:00'))).toBe(-2);
  });
});

describe('clock / timezone', () => {
  it('nowNaive and todayNaive follow APP_TZ and the injected clock', () => {
    setClock(() => Date.parse('2026-11-17T20:30:15.250Z'));
    expect(nowNaive().toISOString()).toBe('2026-11-17T20:30:15.250Z');
    setTimeZone('Asia/Kolkata');
    expect(nowNaive().toISOString()).toBe('2026-11-18T02:00:15.250Z'); // +05:30
    expect(todayNaive().toISOString()).toBe('2026-11-18T00:00:00.000Z');
  });
  it('rejects an invalid timezone', () => expect(() => setTimeZone('Nope/Zone')).toThrow());
});

describe('arithmetic', () => {
  it('AddMonths clamps to month end', () => {
    expect(addMonths(d('2026-03-31T00:00:00'), -1).toISOString()).toBe('2026-02-28T00:00:00.000Z');
    expect(addMonths(d('2024-03-31T00:00:00'), -1).toISOString()).toBe('2024-02-29T00:00:00.000Z');
    expect(addMonths(d('2026-01-15T00:00:00'), -12).toISOString()).toBe('2025-01-15T00:00:00.000Z');
    expect(addMonths(d('2026-01-31T00:00:00'), -2).toISOString()).toBe('2025-11-30T00:00:00.000Z');
  });
  it('AddDays and DayOfWeek', () => {
    expect(addDays(d('2026-03-01T00:00:00'), -7).toISOString()).toBe('2026-02-22T00:00:00.000Z');
    expect(dayOfWeek(d('2026-11-16T00:00:00'))).toBe(DayOfWeek.Monday);
  });
});

describe('formats', () => {
  it('ddMMMyyyy / MMM, yyyy / log stamp', () => {
    expect(formatDdMMMyyyy(d('2026-11-07T00:00:00'))).toBe('07Nov2026');
    expect(formatMMMCommaYyyy(d('2024-01-01T00:00:00'))).toBe('Jan, 2024');
    expect(formatLogStamp(d('2026-03-04T09:05:00'))).toBe('04-Mar-26 09:05');
  });
  it('SP-API date uses the zone offset, not Z', () => {
    expect(formatSpApiDate(d('2026-03-04T00:00:00'))).toBe('2026-03-04T00:00:00+00:00');
    expect(formatSpApiDate(d('2026-03-04T00:00:00'), 'Asia/Kolkata')).toBe('2026-03-04T00:00:00+05:30');
    expect(formatSpApiDate(d('2026-01-04T00:00:00'), 'America/Los_Angeles')).toBe('2026-01-04T00:00:00-08:00');
  });
  it('System.Text.Json naive DateTime: no zone, trimmed fraction', () => {
    expect(toNaiveJson(d('2025-03-04T10:11:12'))).toBe('2025-03-04T10:11:12');
    expect(toNaiveJson(new Date('2025-03-04T10:11:12.120Z'))).toBe('2025-03-04T10:11:12.12');
    expect(toNaiveJson('2025-03-04 10:11:12.123456')).toBe('2025-03-04T10:11:12.123456');
    expect(toNaiveJson('2025-03-04 10:11:12.000000')).toBe('2025-03-04T10:11:12');
    expect(toNaiveJson('2025-03-04T10:11:12.500000')).toBe('2025-03-04T10:11:12.5');
  });
  it('MySQL literal', () => expect(toMySqlDateTime(new Date('2025-03-04T10:11:12.045Z'))).toBe('2025-03-04 10:11:12.045'));
});
