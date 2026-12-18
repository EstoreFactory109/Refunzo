import { describe, expect, it } from 'vitest';
import { compareDays, fullUtcDays, receiveSharedDocument, type SharedOrdersMode } from '../../src/esf/sharedDocuments.js';
import { MemorySharedDocumentStore } from '../../src/esf/store.js';
import type { Repositories } from '../../src/repositories/index.js';

const SF = '0f3c2b9e-1a2b-4c3d-8e9f-0123456789ab';
const DOC = 'b'.repeat(24);
const body = (over: Record<string, unknown> = {}) => ({
  sfUserId: SF, type: 'orders', marketplaceId: 'ATVPDKIKX0DER', from: '2026-02-28T08:00:00.000Z', to: '2026-03-02T07:59:59.999Z', rows: 4,
  documentId: DOC, path: `/internal/v1/data/documents/${DOC}`, token: 'x'.repeat(40), expiresAt: '2999-01-01T00:00:00.000Z', gzip: true, ...over,
});

function deps(mode: SharedOrdersMode, tokens: { id: string; region: string; sellerPartnerId: string }[] = [{ id: 'T1', region: 'USA', sellerPartnerId: 'SP1' }], person: object | null = { id: 'P1' }) {
  const repos = {
    persons: { getBySfUserId: async () => person },
    amazonRegions: { getAllRegions: async () => [{ region: 'USA', marketPlaceId: 'ATVPDKIKX0DER' }, { region: 'UK', marketPlaceId: 'A1F83G8C2ARO7P' }] },
    personTokens: { getTokensForPerson: async () => tokens },
  } as unknown as Repositories;
  const shared = new MemorySharedDocumentStore();
  return { d: { repos, shared, mode, log: () => undefined }, shared };
}

describe('shared report files from eStore Factory', () => {
  it('stores an orders file for the connection of its marketplace', async () => {
    const { d, shared } = deps('compare');
    expect(await receiveSharedDocument(d, body())).toEqual({ stored: true, connections: 1 });
    expect((await shared.sharedFor('T1')).map((x) => x.documentId)).toEqual([DOC]);
  });

  it('answers, without storing, what Refunzo does not use', async () => {
    expect(await receiveSharedDocument(deps('own').d, body())).toEqual({ stored: false, reason: 'ESF_SHARED_ORDERS is own' });
    expect((await receiveSharedDocument(deps('shared').d, body({ type: 'inventory' }))).stored).toBe(false);
    expect((await receiveSharedDocument(deps('shared').d, body({ expiresAt: '2020-01-01T00:00:00.000Z' }))).reason).toBe('expired');
    expect((await receiveSharedDocument(deps('shared', [], null).d, body())).reason).toContain('no person');
    expect((await receiveSharedDocument(deps('shared').d, body({ marketplaceId: 'XXXX' }))).reason).toContain('no Refunzo region');
    expect((await receiveSharedDocument(deps('shared', [{ id: 'T2', region: 'UK', sellerPartnerId: 'SP1' }]).d, body())).reason).toBe('no connection for USA');
    const two = deps('shared', [{ id: 'T1', region: 'USA', sellerPartnerId: 'SP1' }, { id: 'T2', region: 'USA', sellerPartnerId: 'SP2' }]);
    expect((await receiveSharedDocument(two.d, body())).reason).toBe('2 sellers connected for USA');
  });

  it('refuses a malformed message', async () => {
    await expect(receiveSharedDocument(deps('shared').d, body({ path: '/elsewhere' }))).rejects.toThrow(/path/);
    await expect(receiveSharedDocument(deps('shared').d, body({ sfUserId: 'nope' }))).rejects.toThrow(/sfUserId/);
  });

  it('takes only the UTC days wholly inside the window', () => {
    expect(fullUtcDays('2026-02-28T08:00:00.000Z', '2026-03-02T07:59:59.999Z')).toEqual(['2026-03-01']);
    expect(fullUtcDays('2026-03-01T00:00:00.000Z', '2026-03-03T23:59:59.999Z')).toEqual(['2026-03-01', '2026-03-02', '2026-03-03']);
    expect(fullUtcDays('2026-03-01T05:00:00.000Z', '2026-03-01T23:00:00.000Z')).toEqual([]);
  });

  it('compares units per day and ASIN, both ways', () => {
    const m = (o: Record<string, Record<string, number>>) => new Map(Object.entries(o).map(([d, a]) => [d, new Map(Object.entries(a))]));
    const r = compareDays(m({ '2026-03-01': { A1: 5, A2: 1 }, '2026-03-02': { A1: 2 } }), m({ '2026-03-01': { A1: 5, A2: 1 }, '2026-03-02': { A1: 2, A3: 4 } }), ['2026-03-01', '2026-03-02', '2026-03-03']);
    expect(r).toEqual({ same: 2, differ: [{ day: '2026-03-02', asin: 'A3', shared: 0, own: 4 }] });
  });
});
