import { AdminShipmentsRepository } from '../../src/admin/repositories/adminShipmentsRepository.js';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claimStatusLabel, daysLeft, ruleFor, ruleOfRow, stampClaim, statusAt, windowFor } from '../../src/claims/claimRules.js';
import { MAX_UNIT_VALUE, capUnitValue, groupBasis, maxUnitValue, postOrderValue, preOrderValue } from '../../src/claims/valuation.js';
import {
  newBackendDamagedInventory, newBackendFees, newBackendLostInventory, newBackendShipments,
} from '../../src/db/schema/entities.js';
import { caseWindows, createdWindow, tableFigures } from '../../src/repositories/dashboardFigures.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, uid, type Kit } from '../repositories/kit.js';

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

describe('claim windows (pure)', () => {
  it('counts each window from the claim day: inbound 14 days on, last day 270 (nine months, confirmed by Amazon: no "check" marker)', () => {
    const w = windowFor('shipments', 'USA', day('2026-10-01'))!;
    expect([ymd(w.claimableFrom), ymd(w.claimVerifyAfter), ymd(w.claimableUntil)]).toEqual(['2026-10-15', null, '2027-06-28']);
    expect(statusAt({ caseId: null, ...w }, day('2026-11-01'))).toBe('open');
  });
  it('Amazon\'s confirmed windows: returns days 60-120 after the refund, removals 15-75 days from the order', () => {
    const r = windowFor('returns', 'USA', day('2026-10-01'))!;
    expect([ymd(r.claimableFrom), ymd(r.claimVerifyAfter), ymd(r.claimableUntil)]).toEqual(['2026-11-30', null, '2027-01-29']);
    const m = windowFor('removals', 'USA', day('2026-10-01'))!;
    expect([ymd(m.claimableFrom), ymd(m.claimVerifyAfter), ymd(m.claimableUntil)]).toEqual(['2026-10-16', null, '2026-12-15']);
    for (const k of ['shipments', 'lost', 'damaged', 'missing', 'returns', 'removals', 'fee'] as const) expect(ruleFor(k, 'USA').verified).toBe(true);
    expect(ruleFor('storage', 'USA').status).toBe('open'); // the 90-day fee policy does not cover storage fees
    expect(ruleFor('underpaid', 'USA').status).toBe('secondary'); // Amazon states 60 days for customer-return payments, applied to all
    expect(ruleFor('disposed', 'USA')).toMatchObject({ status: 'secondary', confidence: expect.stringContaining('Likely denied') });
  });
  it('warehouse losses: 60 days, lost waits 7 days for the automatic payment; fee errors 90 days', () => {
    expect(ymd(windowFor('damaged', 'USA', day('2026-11-01'))!.claimableUntil)).toBe('2026-12-31');
    expect(ymd(windowFor('lost', 'USA', day('2026-11-01'))!.claimableFrom)).toBe('2026-11-08');
    expect(ymd(windowFor('fee', 'USA', day('2026-11-01'))!.claimableUntil)).toBe('2027-01-30');
  });
  it('a claim without a day has no window', () => {
    expect(windowFor('lost', 'USA', null)).toBeNull();
  });
  it('Australia has its own rules (spec section 4), never the US ones', () => {
    const w = (k: Parameters<typeof windowFor>[0]) => { const x = windowFor(k, 'AUS', day('2026-10-01'))!; return [ymd(x.claimableFrom), ymd(x.claimableUntil)]; };
    expect(w('returns')).toEqual(['2026-11-15', '2027-01-14']); // 45-105 days
    expect(w('removals')).toEqual(['2026-10-16', '2027-02-13']); // 15-135 days
    expect(w('underpaid')).toEqual(['2026-10-01', '2026-12-30']); // 90 days
    expect(w('shipments')).toEqual(['2026-10-15', '2027-03-30']); // 6 months (180 days)
    expect(w('damaged')).toEqual(['2026-10-01', '2026-11-30']); // 60 days
    expect(ruleFor('fee', 'AUS')).toMatchObject({ status: 'confirmed', verified: true, untilDays: 90 }); // AU Seller Central GGL7U4JFSDXUTQAJ
    expect(ruleFor('storage', 'AUS')).toMatchObject({ status: 'open', verified: false }); // no Australian source for storage fees
    expect(ruleFor('returns', ' aus ').untilDays).toBe(105);
  });
  it('other marketplaces get the US numbers, marked unconfirmed', () => {
    expect(ruleFor('returns', 'GBR')).toMatchObject({ fromDays: 60, untilDays: 120, status: 'open', verified: false });
    expect(ruleFor('returns', 'GBR').source).toContain('not confirmed for GBR');
    expect(ruleFor('damaged', 'IND').untilDays).toBe(60);
    expect(ruleFor('damaged', null)).toMatchObject({ status: 'confirmed' }); // no region: US
  });
  it('status on a day: not yet / open / verify / expired, and a case id wins', () => {
    const w = { caseId: null, claimableFrom: day('2026-10-15'), claimVerifyAfter: day('2026-10-31'), claimableUntil: day('2027-06-28') }; // a disputed window
    expect(statusAt(w, day('2026-10-10'))).toBe('not_yet');
    expect(statusAt(w, day('2026-10-15'))).toBe('open');
    expect(statusAt(w, day('2026-10-31'))).toBe('open'); // last day of the short reading still open
    expect(statusAt(w, day('2026-11-01'))).toBe('verify');
    expect(statusAt(w, day('2027-06-29'))).toBe('expired');
    expect(statusAt({ ...w, caseId: '  ' }, day('2027-06-29'))).toBe('expired');
    expect(statusAt({ ...w, caseId: '1234' }, day('2027-06-29'))).toBe('case');
    expect(statusAt({ caseId: null, claimableFrom: null, claimVerifyAfter: null, claimableUntil: null }, day('2030-01-01'))).toBe('open');
  });
  it('stampClaim writes the window and the status on a row', () => {
    const row = stampClaim(newBackendDamagedInventory({ region: 'USA' }), 'damaged', day('2026-09-01'), day('2026-12-21'));
    expect([ymd(row.claimableUntil), row.claimStatus]).toEqual(['2026-10-31', 'expired']);
  });
  it('labels', () => {
    expect([claimStatusLabel(null), claimStatusLabel('verify'), claimStatusLabel('expired'), claimStatusLabel('case')]).toEqual(['Open', 'Check window', 'Expired', 'Case filed']);
  });
});

describe('the $5,000 cap per unit (policy G200213130)', () => {
  it('no unit is valued above $5,000, whatever the cost or price; below it nothing changes', () => {
    expect(MAX_UNIT_VALUE).toBe(5000);
    expect(preOrderValue(7200)).toEqual({ unitValue: 5000, basis: 'cost' });
    expect(preOrderValue(12000, 0.5)).toEqual({ unitValue: 5000, basis: 'reduced_cost' });
    expect(preOrderValue(15.31)).toEqual({ unitValue: 15.31, basis: 'cost' });
    expect(postOrderValue({ salesPrice: 9000, estimatedFeesTotal: 1000 })).toEqual({ unitValue: 5000, basis: 'sale_price' });
    expect([capUnitValue(null), capUnitValue(27.86)]).toEqual([null, 27.86]);
  });
  it('Australia: AUD 6,500 per unit (AU policy G200213130); other marketplaces the US number', () => {
    expect([maxUnitValue('AUS'), maxUnitValue('USA'), maxUnitValue('GBR'), maxUnitValue(null)]).toEqual([6500, 5000, 5000, 5000]);
    expect(preOrderValue(7200, 1, { region: 'AUS' })).toEqual({ unitValue: 6500, basis: 'cost' });
    expect(preOrderValue(7200, 1, { kind: 'proceeds', region: 'AUS' })).toEqual({ unitValue: 6500, basis: 'proceeds' });
    expect(postOrderValue({ salesPrice: 9000, estimatedFeesTotal: 1000 }, 'AUS').unitValue).toBe(6500);
    expect([groupBasis(2, 0), groupBasis(2, 1), groupBasis(0, 3), groupBasis(2, 0, 'proceeds'), groupBasis(1, 1, 'proceeds')])
      .toEqual(['cost', 'partial_cost', 'amazon_estimate', 'proceeds', 'partial_proceeds']);
  });
});

describe.skipIf(!TEST_MYSQL_URL)('claim sweep and totals (real MySQL)', () => {
  let k: Kit;
  const P = U(1), TOK = U(10), OTHER = U(11);
  const today = day('2026-12-21');
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());
  const raw = async (q: string) => ((await k.t.pool.query(q)) as any)[0] as any[];
  const damaged = (over = {}) => newBackendDamagedInventory({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, asin: 'A', fnSKU: 'F', isActive: true, expectedAmount: 10, ...over });

  it('stamps every claim table of one connection, leaves other connections alone', async () => {
    await k.repos.backendDamagedInventory.insert(damaged({ referenceId: 'old', dateAndTime: day('2026-09-01') }), P); // 60 days ended 31 Oct
    await k.repos.backendDamagedInventory.insert(damaged({ referenceId: 'new', dateAndTime: day('2026-12-01') }), P);
    await k.repos.backendDamagedInventory.insert(damaged({ referenceId: 'case', dateAndTime: day('2026-09-01'), caseId: 'C-1' }), P);
    await k.repos.backendDamagedInventory.insert(damaged({ referenceId: 'other', dateAndTime: day('2026-09-01'), personTokenId: OTHER }), P);
    await k.repos.backendLostInventory.insert(newBackendLostInventory({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, sku: 's', fnSKU: 'F', asin: 'A', isActive: true }), P);
    await k.repos.backendShipments.insert(newBackendShipments({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, isActive: true, shipmentId: 'FBA1', shipmentName: 'FBA STA (12/10/2026 10:00)-X' }), P);
    await k.repos.backendFees.insert(newBackendFees({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, sku: 's', fnSKU: 'F', asin: 'A', isActive: true, eventDate: day('2026-12-01') }), P);

    const n = await k.repos.claims.sweep(TOK, today);
    expect(n).toMatchObject({ damaged: 3, lost: 1, shipments: 1, fee: 1 });

    const d = await raw('SELECT ReferenceId r, ClaimStatus s, DATE_FORMAT(ClaimableUntil, "%Y-%m-%d") u FROM BackendDamagedInventory ORDER BY ReferenceId');
    expect(d).toEqual([
      { r: 'case', s: 'case', u: '2026-10-31' },
      { r: 'new', s: 'open', u: '2027-01-30' },
      { r: 'old', s: 'expired', u: '2026-10-31' },
      { r: 'other', s: null, u: null },
    ]);
    expect((await raw('SELECT ClaimStatus s, ClaimableUntil u FROM BackendLostInventory'))[0]).toEqual({ s: 'open', u: null }); // no day yet: open balance
    // received 10 Dec: claimable from 24 Dec
    expect((await raw('SELECT ClaimStatus s, DATE_FORMAT(ClaimableFrom, "%Y-%m-%d") f FROM BackendShipments'))[0]).toEqual({ s: 'not_yet', f: '2026-12-24' });
    expect((await raw('SELECT ClaimStatus s FROM BackendFees'))[0]).toEqual({ s: 'open' });
  });

  it('each row takes its own marketplace\'s window: AUS 45-105 / 135 days, US and others 60-120 / 75', async () => {
    const other = (region: string, claimType: string, key: string) => raw(`INSERT INTO BackendOtherClaims (Id, PersonId, Region, PersonTokenId, ClaimType, ClaimKey, IsActive, EventDate)
      VALUES ('${uid()}', '${P}', '${region}', '${TOK.toLowerCase()}', '${claimType}', '${key}', 1, '2026-10-01')`);
    await other('USA', 'returns', 'us-r'); await other('AUS', 'returns', 'au-r'); await other('GBR', 'returns', 'gb-r');
    await other('USA', 'removals', 'us-m'); await other('AUS', 'removals', 'au-m');
    await k.repos.backendDamagedInventory.insert(damaged({ referenceId: 'au', region: 'AUS', dateAndTime: day('2026-10-01') }), P);
    await k.repos.claims.sweep(TOK, today);
    expect(await raw('SELECT ClaimKey k, DATE_FORMAT(ClaimableFrom, "%Y-%m-%d") f, DATE_FORMAT(ClaimableUntil, "%Y-%m-%d") u FROM BackendOtherClaims ORDER BY ClaimKey')).toEqual([
      { k: 'au-m', f: '2026-10-16', u: '2027-02-13' }, { k: 'au-r', f: '2026-11-15', u: '2027-01-14' },
      { k: 'gb-r', f: '2026-11-30', u: '2027-01-29' }, { k: 'us-m', f: '2026-10-16', u: '2026-12-15' }, { k: 'us-r', f: '2026-11-30', u: '2027-01-29' }]);
    expect((await raw('SELECT DATE_FORMAT(ClaimableUntil, "%Y-%m-%d") u FROM BackendDamagedInventory'))[0].u).toBe('2026-11-30');
  });

  it('a shipment the team ticked "Eligible for investigation" opens on the tick day, before the 14-day fallback; untick brings the fallback back', async () => {
    const ship = (id: string, over = {}) => newBackendShipments({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, isActive: true, shipmentId: id, shipmentName: 'FBA STA (12/10/2026 10:00)-X', ...over });
    await k.repos.backendShipments.insertRange([ship('FBA-T', { eligibleCheckedOn: day('2026-12-15') }), ship('FBA-U'), ship('FBA-LATE', { eligibleCheckedOn: day('2026-12-30') })], P);
    await k.repos.claims.sweep(TOK, today);
    expect(await raw('SELECT ShipmentId i, ClaimStatus s, DATE_FORMAT(ClaimableFrom, "%Y-%m-%d") f FROM BackendShipments ORDER BY ShipmentId')).toEqual([
      { i: 'FBA-LATE', s: 'not_yet', f: '2026-12-24' }, // a tick later than the fallback changes nothing
      { i: 'FBA-T', s: 'open', f: '2026-12-15' },
      { i: 'FBA-U', s: 'not_yet', f: '2026-12-24' },
    ]);
    // the back office: tick, then untick (scope: the connection must match)
    const admin = new AdminShipmentsRepository({ db: k.t.db, now: () => today }, k.repos, {} as never);
    expect(await admin.saveEligible('FBA-U', true, OTHER, U(99))).toBe(false);
    expect(await admin.saveEligible('FBA-U', true, TOK, U(99))).toBe(true);
    expect((await raw("SELECT ClaimStatus s, DATE_FORMAT(EligibleCheckedOn, '%Y-%m-%d') e, EligibleCheckedBy b FROM BackendShipments WHERE ShipmentId = 'FBA-U'"))[0])
      .toEqual({ s: 'open', e: '2026-12-21', b: U(99).toLowerCase() });
    await admin.saveEligible('FBA-T', false, TOK, U(99));
    // untick: back to the 14-day start at once (the date in the name, 10 Dec + 14), not only after the next sweep
    expect((await raw("SELECT ClaimStatus s, DATE_FORMAT(ClaimableFrom, '%Y-%m-%d') f FROM BackendShipments WHERE ShipmentId = 'FBA-T'"))[0]).toEqual({ s: 'not_yet', f: '2026-12-24' });
    await k.repos.claims.sweep(TOK, today);
    expect((await raw("SELECT ClaimStatus s, EligibleCheckedOn e FROM BackendShipments WHERE ShipmentId = 'FBA-T'"))[0]).toEqual({ s: 'not_yet', e: null });
  });

  it('a product with two remeasure cases in 60 days waits until the older one is 60 days old; one case does not hold (spec F-1)', async () => {
    const fee = (sku: string, over = {}) => newBackendFees({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, sku, fnSKU: `F-${sku}`, asin: `A-${sku}`, isActive: true, eventDate: day('2026-12-15'), ...over });
    await k.repos.backendFees.insertRange([
      fee('h', { caseId: 'C-1', caseLastSavedOn: day('2026-11-01') }),
      fee('h'), // the new claim
      fee('one', { caseId: 'C-3', caseLastSavedOn: day('2026-12-01') }),
      fee('one'),
      fee('old', { caseId: 'C-4', caseLastSavedOn: day('2026-09-01') }), fee('old', { caseId: 'C-5', caseLastSavedOn: day('2026-12-01') }),
      fee('old'), // the September case is outside 60 days
    ], P);
    await raw(`INSERT INTO BackendOtherClaims (Id, PersonId, Region, PersonTokenId, ClaimType, ClaimKey, SKU, IsActive, EventDate, CaseId, CaseLastSavedOn)
      VALUES ('${uid()}', '${P}', 'USA', '${TOK.toLowerCase()}', 'storage', 'st-h', 'h', 1, '2026-11-20', 'C-2', '2026-12-10')`);
    const n = await k.repos.claims.sweep(TOK, today);
    expect(n.remeasureHeld).toBe(1);
    expect(await raw("SELECT SKU k, ClaimStatus s, DATE_FORMAT(ClaimableFrom, '%Y-%m-%d') f FROM BackendFees WHERE COALESCE(CaseId, '') = '' ORDER BY SKU")).toEqual([
      { k: 'h', s: 'not_yet', f: '2026-12-31' }, // cases on 1 Nov and 10 Dec: 1 Nov + 60 days
      { k: 'old', s: 'open', f: '2026-12-15' },
      { k: 'one', s: 'open', f: '2026-12-15' },
    ]);
    await k.repos.claims.sweep(TOK, day('2026-12-31'));
    expect((await raw("SELECT ClaimStatus s FROM BackendFees WHERE SKU = 'h' AND COALESCE(CaseId, '') = ''"))[0]).toEqual({ s: 'open' });
  });

  it('expired claims leave Expected Refund; claims not stamped yet still count', async () => {
    await k.repos.backendDamagedInventory.insert(damaged({ referenceId: 'old', dateAndTime: day('2026-09-01'), expectedAmount: 100 }), P);
    await k.repos.backendDamagedInventory.insert(damaged({ referenceId: 'new', dateAndTime: day('2026-12-01'), expectedAmount: 7 }), P);
    const figures = () => tableFigures(k.t.db, 'BackendDamagedInventory', sql`PersonId = ${P} AND IsActive = 1`, createdWindow('damaged', null), caseWindows(null));
    expect((await figures()).expected).toBe(107);
    await k.repos.claims.sweep(TOK, today);
    expect((await figures()).expected).toBe(7);
  });
});

describe('what the lists show: rule status and days left', () => {
  it('rule status per marketplace and claim type; disposals carry the likely-denied warning; other marketplaces are Unconfirmed', () => {
    expect(ruleOfRow('damaged', 'USA')).toEqual({ rule: 'Confirmed', ruleNote: '' });
    expect(ruleOfRow('disposed', 'USA')).toEqual({ rule: 'Secondary', ruleNote: "Likely denied: confirm it was Amazon's error" });
    expect(ruleOfRow('other', 'USA', 'returns').rule).toBe('Confirmed');
    expect(ruleOfRow('other', 'AUS', 'storage').rule).toBe('Unconfirmed'); // the AU storage fee window is open
    expect(ruleOfRow('underpaid', 'AUS').rule).toBe('Confirmed');
    expect(ruleOfRow('damaged', 'GBR').rule).toBe('Unconfirmed');
  });
  it('days left: whole days to the last day to file, negative once passed, null without a deadline', () => {
    const today = new Date('2026-03-04T15:00:00Z');
    expect(daysLeft(new Date('2026-03-11T00:00:00Z'), today)).toBe(7);
    expect(daysLeft(new Date('2026-03-04T00:00:00Z'), today)).toBe(0);
    expect(daysLeft(new Date('2026-03-01T00:00:00Z'), today)).toBe(-3);
    expect(daysLeft(null, today)).toBeNull();
  });
});
