import { describe, expect, it } from 'vitest';
import { reportRowsFor } from '../../src/esf/reportRows.js';
import type { EsfReportSet } from '../../src/repositories/esfReportRowsRepository.js';
import { HttpError } from '../../src/http/httpError.js';

const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const SET = '0190aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee';
const setOf = (over: Partial<EsfReportSet> = {}): EsfReportSet => ({
  id: SET, personTokenId: 't-us', personId: 'p1', reportType: 'LEDGER_SUMMARY', amazonReportId: 'R1', documentId: 'D1', rangeFrom: '2025-12-01', rangeTo: '2026-12-17',
  header: 'MSKU\tFNSKU\tASIN', status: 'current', rowCount: 3, createdAt: new Date('2026-12-18T01:00:00Z'), finishedAt: new Date('2026-12-18T01:05:00Z'), ...over,
});

function repos(opts: { person?: { id: string } | null; set?: EsfReportSet | null; lines?: string[] } = {}) {
  const lines = (opts.lines ?? ['a\t1\tA', 'b\t2\tB', 'c\t3\tC']).map((line, i) => ({ id: i + 1, line }));
  const asked: { token: string; type: string }[] = [];
  const r = {
    persons: { getBySfUserId: async () => (opts.person === undefined ? { id: 'p1' } : opts.person) },
    personTokens: { getTokensForPerson: async () => [
      { id: 't-us', region: 'USA', sellerPartnerId: 'SP1' },
      { id: 't-uk', region: 'UK', sellerPartnerId: 'SP1' },
    ] },
    amazonRegions: { getByRegion: async (region: string) => ({ requestSignedBy: region === 'USA' ? 'NA' : 'EU', apiEndpoint: '' }) },
    esfReportRows: {
      currentSet: async (token: string, type: string) => { asked.push({ token, type }); return opts.set === undefined ? setOf({ personTokenId: token, reportType: type }) : opts.set; },
      readLines: async (_id: string, after: number, limit: number) => lines.filter((l) => l.id > after).slice(0, limit),
    },
  } as never;
  return { r, asked };
}

describe('reportRowsFor', () => {
  it('answers the current set of the connection in that region, header once, lines in file order, paged', async () => {
    const { r, asked } = repos();
    const first = await reportRowsFor(r, { sfUserId: SF, type: 'ledger_summary', region: 'NA', limit: 2 });
    expect(asked).toEqual([{ token: 't-us', type: 'LEDGER_SUMMARY' }]);
    expect(first.set).toMatchObject({ id: SET, header: 'MSKU\tFNSKU\tASIN', rowCount: 3, rangeFrom: '2025-12-01', amazonReportId: 'R1' });
    expect(first.lines).toEqual(['a\t1\tA', 'b\t2\tB']);
    expect(first.next).toBe(2);
    const second = await reportRowsFor(r, { sfUserId: SF, type: 'ledger_summary', region: 'NA', setId: SET, after: first.next, limit: 2 });
    expect(second.lines).toEqual(['c\t3\tC']);
    expect(second.next).toBeNull();
  });

  it('maps each type to its report and picks the EU connection for EU', async () => {
    const { r, asked } = repos();
    await reportRowsFor(r, { sfUserId: SF, type: 'reimbursements', region: 'EU' });
    await reportRowsFor(r, { sfUserId: SF, type: 'ledger_detail', region: 'EU' });
    expect(asked).toEqual([{ token: 't-uk', type: 'FBA_REIMB' }, { token: 't-uk', type: 'LEDGER_DETAIL' }]);
  });

  it('answers no set when the connection is not one (two match) or nothing is kept, so the reader fetches itself', async () => {
    expect((await reportRowsFor(repos().r, { sfUserId: SF, type: 'ledger_summary', sellerPartnerId: 'SP1' })).set).toBeNull(); // US and UK both SP1
    expect((await reportRowsFor(repos({ set: null }).r, { sfUserId: SF, type: 'ledger_summary', region: 'NA' })).set).toBeNull();
  });

  it('409 when the set was replaced while being read; 404 for an unknown person; 400 for a bad body', async () => {
    await expect(reportRowsFor(repos().r, { sfUserId: SF, type: 'ledger_summary', region: 'NA', setId: '0190aaaa-bbbb-7ccc-8ddd-ffffffffffff', after: 2 }))
      .rejects.toMatchObject({ status: 409 });
    await expect(reportRowsFor(repos({ person: null }).r, { sfUserId: SF, type: 'ledger_summary', region: 'NA' })).rejects.toBeInstanceOf(HttpError);
    await expect(reportRowsFor(repos().r, { sfUserId: SF, type: 'orders', region: 'NA' })).rejects.toMatchObject({ status: 400 });
    await expect(reportRowsFor(repos().r, { sfUserId: SF, type: 'ledger_summary' })).rejects.toMatchObject({ status: 400 });
  });
});
