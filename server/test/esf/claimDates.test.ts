import { describe, expect, it } from 'vitest';
import { claimInWindow, eventDaySql, MONTH_FIRST_REGIONS, SHIPMENT_DAY_SQL } from '../../src/repositories/claimDates.js';
import { MySqlDialect } from 'drizzle-orm/mysql-core';

const render = (q: ReturnType<typeof claimInWindow>) => new MySqlDialect().sqlToQuery(q);

describe('claimDates', () => {
  it('each kind has its own day; lost and fees have none (open balances)', () => {
    expect(eventDaySql('lost')).toBeNull();
    expect(eventDaySql('fee')).toBeNull();
    expect(render(eventDaySql('damaged')!).sql).toBe('DATE(DateAndTime)');
    expect(render(eventDaySql('underpaid')!).sql).toBe('DATE(ReimbursedDate)');
    expect(render(eventDaySql('shipments')!).sql).toBe(SHIPMENT_DAY_SQL);
  });

  it('the shipment day reads the date in the name, month first only in the US, Canada, Mexico and Brazil', () => {
    expect(SHIPMENT_DAY_SQL).toContain("REGEXP_SUBSTR(ShipmentName, '\\\\(([0-9]{1,2})/([0-9]{1,2})/([0-9]{2,4})\\\\b')");
    expect([...MONTH_FIRST_REGIONS]).toEqual(['USA', 'CAN', 'MEX', 'BRA']);
    expect(SHIPMENT_DAY_SQL).toContain("TRIM(Region) IN ('USA', 'CAN', 'MEX', 'BRA')");
  });

  it('a claim counts when it happened inside the window, or has no day', () => {
    const q = render(claimInWindow('damaged', '2026-11-21 00:00:00', '2026-12-22 00:00:00'));
    expect(q.sql).toBe('((DATE(DateAndTime)) IS NULL OR ((DATE(DateAndTime)) >= DATE(?) AND (DATE(DateAndTime)) <= DATE(?)))');
    expect(q.params).toEqual(['2026-11-21 00:00:00', '2026-12-22 00:00:00']);
    expect(render(claimInWindow('lost', 'a', 'b')).sql).toBe('1 = 1');
  });
});
