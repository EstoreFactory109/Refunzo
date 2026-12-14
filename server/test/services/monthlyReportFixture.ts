import { monthPeriod } from '../../src/services/monthlyReport/money.js';
import { CLAIM_TYPES, type MonthlyReportData } from '../../src/services/monthlyReport/types.js';

/** A client with two marketplaces (one broken, one report pending), a month of work and 52 cases (40 shown). */
export function fixture(over: Partial<MonthlyReportData> = {}): MonthlyReportData {
  const zeroWork = CLAIM_TYPES.map((c) => ({ key: c.key, label: c.label, opened: 0, resolved: 0, worked: 0, recovered: [] }));
  const zeroPipe = CLAIM_TYPES.map((c) => ({ key: c.key, label: c.label, openCount: 0, openExpected: [], unfiledCount: 0, unfiledExpected: [], newCount: 0, newExpected: [] }));
  return {
    person: { id: 'p1', name: 'Asha <b>Rao</b>', email: 'asha@example.com' },
    period: monthPeriod('2026-11'),
    generatedOn: new Date(Date.UTC(2026, 11, 6, 8)),
    mainCurrency: 'USD',
    marketplaces: [
      { personTokenId: 't1', sellerName: 'Asha Goods', sellerPartnerId: 'A1', region: 'USA', marketplace: 'Amazon.com', currency: 'USD', connectedOn: new Date(Date.UTC(2025, 0, 3)), health: 'ok', lastRefresh: new Date(Date.UTC(2026, 11, 5, 2)), listings: 120, shipments: 14 },
      { personTokenId: 't2', sellerName: 'Asha Goods EU', sellerPartnerId: 'A2', region: 'DEU', marketplace: 'Amazon.de', currency: 'EUR', connectedOn: null, health: 'reconnect', lastRefresh: null, listings: 0, shipments: 0 },
    ],
    amazon: {
      rows: [
        { personTokenId: 't1', sellerName: 'Asha Goods', marketplace: 'Amazon.com', currency: 'USD', amount: 1234.5, units: 31 },
        { personTokenId: 't2', sellerName: 'Asha Goods EU', marketplace: 'Amazon.de', currency: 'EUR', amount: null, units: null },
      ],
      totals: [{ currency: 'USD', amount: 1234.5 }],
      units: 31,
      pending: 1,
    },
    work: {
      byType: zeroWork.map((w) => (w.key === 'lost' ? { ...w, opened: 3, resolved: 2, worked: 5, recovered: [{ currency: 'USD', amount: 420 }] } : w)),
      opened: 3, resolved: 2, worked: 5, recovered: [{ currency: 'USD', amount: 420 }],
      tickets: { opened: 1, closed: 1 },
    },
    pipeline: {
      byType: zeroPipe.map((p) => (p.key === 'shipments' ? { ...p, openCount: 4, openExpected: [{ currency: 'USD', amount: 900 }], unfiledCount: 7, unfiledExpected: [{ currency: 'USD', amount: 1500 }, { currency: 'EUR', amount: 80 }], newCount: 2, newExpected: [{ currency: 'USD', amount: 300 }] } : p)),
      openCount: 4, openExpected: [{ currency: 'USD', amount: 900 }],
      unfiledCount: 7, unfiledExpected: [{ currency: 'USD', amount: 1500 }, { currency: 'EUR', amount: 80 }],
      newCount: 2, newExpected: [{ currency: 'USD', amount: 300 }],
    },
    lifetime: { recovered: [{ currency: 'USD', amount: 15000 }, { currency: 'EUR', amount: 210 }], casesFiled: 88, casesResolved: 60, recoveryRate: 72 },
    trend: { currency: 'USD', months: ['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'].map((label, i) => ({ label, value: i === 0 ? null : 500 + i * 150 })) },
    cases: {
      rows: Array.from({ length: 40 }, (_, i) => ({ caseId: `1234567${i}`, type: 'Lost inventory', marketplace: 'Amazon.com', status: i % 2 ? 'Resolved' : 'Open', currency: 'USD', expected: 50 + i, reimbursed: i % 2 ? 45 : 0, lastUpdated: new Date(Date.UTC(2026, 10, 1 + (i % 28))) })),
      total: 52,
    },
    ...over,
  };
}
