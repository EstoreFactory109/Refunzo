import { describe, expect, it } from 'vitest';
import { kindTotals, reimbursementsFor, resolveWindow, toSellerQiItem } from '../../src/esf/reimbursements.js';
import type { KindRead, PriceInfo, ReimbursementKind } from '../../src/repositories/esfReimbursementsRepository.js';
import type { Repositories } from '../../src/repositories/index.js';

const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const US = 'ATVPDKIKX0DER';
const UK = 'A1F83G8C2ARO7P';
const NOW = new Date(Date.UTC(2026, 11, 21, 10, 0, 0));

type Token = { id: string; region: string; isActive: boolean; isInError: boolean; createdOn: Date | null };

function repos(opts: {
  person?: { id: string; createdOn: Date | null } | null;
  tokens?: Token[];
  runs?: Record<string, { total: number; open: number; done: number } | null>;
  noAccess?: string[];
  reads?: Partial<Record<ReimbursementKind, KindRead>>;
  prices?: Map<string, PriceInfo>;
} = {}) {
  const asked: { kind: string; personId: string; region: string; from: string; to: string; itemsFrom: string; maxItems: number }[] = [];
  const priceAsks: string[][] = [];
  const empty: KindRead = { days: {}, open: [0, 0, 0], items: [], truncated: false };
  const r = {
    amazonRegions: { getAllRegions: async () => [{ region: 'USA', marketPlaceId: US }, { region: 'GBR', marketPlaceId: UK }] },
    persons: { getBySfUserId: async () => (opts.person === undefined ? { id: 'p1', createdOn: null } : opts.person) },
    personTokens: { getTokensForPerson: async () => opts.tokens ?? [{ id: 't-us', region: 'USA', isActive: true, isInError: false, createdOn: null }] },
    fetch: {
      firstRunOfToken: async (id: string) => (opts.runs && id in opts.runs ? opts.runs[id] : { total: 4, open: 0, done: 4 }),
      noAccessSellers: async () => (opts.noAccess ?? []).map((personTokenId) => ({ personTokenId })),
    },
    esfReimbursements: {
      readKind: async (kind: ReimbursementKind, personId: string, region: string, from: string, to: string, itemsFrom: string, maxItems: number) => {
        asked.push({ kind, personId, region, from, to, itemsFrom, maxItems });
        return opts.reads?.[kind] ?? empty;
      },
      pricesByFnSku: async (_p: string, _r: string, fn: string[]) => { priceAsks.push(fn); return opts.prices ?? new Map(); },
    },
  } as unknown as Pick<Repositories, 'persons' | 'personTokens' | 'fetch' | 'amazonRegions' | 'esfReimbursements'>;
  return { r, asked, priceAsks };
}

describe('resolveWindow', () => {
  it('defaults to the 365 days up to today', () => {
    expect(resolveWindow({}, '2026-12-21')).toEqual({ from: '2025-12-21', to: '2026-12-21', itemsFrom: '2025-12-21' });
  });
  it('refuses a reversed, too long or misplaced window', () => {
    expect(() => resolveWindow({ from: '2026-12-22', to: '2026-12-21' }, '2026-12-21')).toThrow(/after/);
    expect(() => resolveWindow({ from: '2025-01-01', to: '2026-12-21' }, '2026-12-21')).toThrow(/400 days/);
    expect(() => resolveWindow({ from: '2026-12-01', to: '2026-12-21', itemsFrom: '2026-11-30' }, '2026-12-21')).toThrow(/itemsFrom/);
  });
});

describe('kindTotals', () => {
  it('adds the days up: money of every row, count of claims', () => {
    expect(kindTotals({ '2026-12-02': [10.5, 2, 10.5], '2026-12-01': [-1, 0, 0], '2026-12-03': [0.25, 1, 0.25] })).toEqual({ total: 9.75, count: 3, claimTotal: 10.75 });
    expect(kindTotals({})).toEqual({ total: 0, count: 0, claimTotal: 0 });
  });
  it('adds the open balances (claims with no day) too', () => {
    expect(kindTotals({ '2026-12-02': [10, 1, 10] }, [5, 2, 6])).toEqual({ total: 15, count: 3, claimTotal: 16 });
  });
});

describe('toSellerQiItem', () => {
  const base = { Id: 'r1', EventDay: '2026-12-01', ExpectedAmount: '12.5', ReimbursedAmount: null, CaseId: ' 123 ', CaseStatus: 'Open', Currency: 'USD' };
  it('an open balance (no day) has no date', () => {
    expect(toSellerQiItem('lost', { ...base, EventDay: null, ASIN: 'B01', FnSKU: 'X1' })).toMatchObject({ id: 'r1', date: null });
  });
  it('maps a shipment shortage', () => {
    expect(toSellerQiItem('shipments', { ...base, ShipmentId: 'FBA1', ShipmentName: 'Dec', ShippedQuantity: 10, LocatedQuantity: 8, DiscrepancyQuantity: 2 })).toEqual({
      id: 'r1', date: '2026-12-01', expectedAmount: 12.5, reimbursedAmount: 0, caseId: '123', caseStatus: 'Open', currency: 'USD',
      shipmentId: 'FBA1', shipmentName: 'Dec', asin: '', sku: '', quantityShipped: 10, quantityReceived: 8, discrepancyUnits: 2, unitsReimbursed: 0, unitsOnOtherSku: 0,
    });
  });
  it('fills an inventory claim from Refunzo prices by FnSKU', () => {
    const prices = new Map<string, PriceInfo>([['X1', { sku: 'SKU-1', salesPrice: 20, fees: 5, reimbursementPerUnit: 15 }]]);
    const row = { ...base, ASIN: 'B01', FnSKU: 'X1', DateAndTime: new Date(Date.UTC(2026, 10, 30, 23)), ReferenceId: 'R9', ReasonCode: 'E', Disposition: 'SELLABLE', DiscrepancyUnits: 3 };
    expect(toSellerQiItem('damaged', row, prices)).toMatchObject({ eventDate: '2026-11-30', asin: 'B01', sku: 'SKU-1', fnsku: 'X1', damagedUnits: 3, units: 3, salesPrice: 20, fees: 5, reimbursementPerUnit: 15 });
    expect(toSellerQiItem('disposed', row)).toMatchObject({ disposedUnits: 3, sku: '', salesPrice: 0 });
    expect(toSellerQiItem('missing', row)).toMatchObject({ missingUnits: 3 });
  });
  it('maps underpaid and fee claims', () => {
    expect(toSellerQiItem('underpaid', { ...base, ASIN: 'B01', SKU: 'S', FnSKU: 'X1', ReimbursementId: '77', ReimbursedDate: '2026-11-02 00:00:00', ReasonCode: 'M', ReimbursedUnits: 2, AmountPerUnitReimbursed: 4, AmountPerUnitActual: 9 }))
      .toMatchObject({ reimbursementId: '77', reimbursedDate: '2026-11-02', reimbursedUnits: 2, amountPerUnitReimbursed: 4, amountPerUnitActual: 9 });
    expect(toSellerQiItem('fee', { ...base, Currency: undefined, ASIN: 'B01', SKU: 'S', FnSKU: 'X1', Quantity: 5, ChargedFee: 4, ActualFee: 3, DifferenceInFees: 1 }))
      .toMatchObject({ currency: '', quantity: 5, chargedFee: 4, actualFee: 3, differenceInFees: 1 });
  });
});

describe('reimbursementsFor', () => {
  it('reads every kind for the marketplace, with totals, items and prices for inventory claims', async () => {
    const { r, asked, priceAsks } = repos({
      reads: {
        lost: { days: {}, open: [6, 1, 10], items: [{ Id: 'a', EventDay: null, ExpectedAmount: 10, ASIN: 'B1', FnSKU: 'F1' }], truncated: false },
        damaged: { days: { '2026-12-02': [5, 1, 5], '2026-12-03': [2.5, 1, 2.5] }, open: [0, 0, 0], items: [{ Id: 'b', EventDay: '2026-12-03', ExpectedAmount: 2.5, FnSKU: 'F2' }, { Id: 'c', EventDay: '2026-12-02', ExpectedAmount: 5, FnSKU: 'F3' }], truncated: true },
      },
    });
    const out = await reimbursementsFor(r, { sfUserId: SF, marketplaceId: US, from: '2026-11-21', to: '2026-12-21' }, () => NOW);
    expect(out).toMatchObject({ region: 'USA', from: '2026-11-21', to: '2026-12-21', itemsFrom: '2026-11-21', state: 'ready', amazon: 'ok' });
    expect(asked.map((a) => a.kind)).toEqual(['shipments', 'lost', 'damaged', 'disposed', 'missing', 'underpaid', 'fee']);
    expect(asked[0]).toMatchObject({ personId: 'p1', region: 'USA', maxItems: 5000 });
    expect(out.kinds.lost).toMatchObject({ total: 6, count: 1, claimTotal: 10, open: [6, 1, 10], truncated: false });
    expect(out.kinds.lost!.items[0]).toMatchObject({ id: 'a', date: null });
    expect(out.kinds.damaged).toMatchObject({ total: 7.5, count: 2, claimTotal: 7.5, truncated: true });
    expect(out.kinds.damaged!.items.map((i) => i.id)).toEqual(['b', 'c']);
    expect(priceAsks).toEqual([['F2', 'F3']]); // only damaged / disposed / missing claims need prices
  });

  it('only the kinds asked, money only when maxItems is 0', async () => {
    const { r, asked, priceAsks } = repos();
    await reimbursementsFor(r, { sfUserId: SF, marketplaceId: US, kinds: ['lost', 'underpaid'], maxItems: 0 }, () => NOW);
    expect(asked.map((a) => [a.kind, a.maxItems, a.from, a.to])).toEqual([['lost', 0, '2025-12-21', '2026-12-21'], ['underpaid', 0, '2025-12-21', '2026-12-21']]);
    expect(priceAsks).toEqual([]);
  });

  it('says the state of this marketplace\'s connection only', async () => {
    const tokens: Token[] = [
      { id: 't-us', region: 'USA', isActive: true, isInError: true, createdOn: null },
      { id: 't-uk', region: 'GBR', isActive: true, isInError: false, createdOn: null },
    ];
    expect(await reimbursementsFor(repos({ tokens }).r, { sfUserId: SF, marketplaceId: US }, () => NOW)).toMatchObject({ amazon: 'reconnect' });
    expect(await reimbursementsFor(repos({ tokens }).r, { sfUserId: SF, marketplaceId: UK }, () => NOW)).toMatchObject({ amazon: 'ok', state: 'ready' });
    expect(await reimbursementsFor(repos({ tokens: [tokens[1]!] }).r, { sfUserId: SF, marketplaceId: US }, () => NOW)).toMatchObject({ amazon: 'none' });
    expect(await reimbursementsFor(repos({ noAccess: ['T-UK'], tokens }).r, { sfUserId: SF, marketplaceId: UK }, () => NOW)).toMatchObject({ amazon: 'reconnect' });
    expect(await reimbursementsFor(repos({ runs: { 't-us': { total: 4, open: 1, done: 3 } } }).r, { sfUserId: SF, marketplaceId: US }, () => NOW)).toMatchObject({ state: 'loading' });
  });

  it('refuses a bad request, an unknown marketplace and an unknown person', async () => {
    await expect(reimbursementsFor(repos().r, { sfUserId: SF }, () => NOW)).rejects.toMatchObject({ status: 400 });
    await expect(reimbursementsFor(repos().r, { sfUserId: SF, marketplaceId: US, from: '12/01/2026' }, () => NOW)).rejects.toMatchObject({ status: 400 });
    await expect(reimbursementsFor(repos().r, { sfUserId: SF, marketplaceId: 'NOPE' }, () => NOW)).rejects.toMatchObject({ status: 400 });
    await expect(reimbursementsFor(repos({ person: null }).r, { sfUserId: SF, marketplaceId: US }, () => NOW)).rejects.toMatchObject({ status: 404 });
  });
});
