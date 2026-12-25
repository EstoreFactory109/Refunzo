import { and, asc, eq, inArray } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { listAt, splitString } from '../common/dotnetString.js';
import { convertToDouble, tryParseDouble } from '../common/dotnetParse.js';
import { fulfillmentFee } from '../common/feeRateCards/index.js';
import { doubleToString, roundAwayFromZero } from '../common/dotnetMath.js';
import { ArgumentOutOfRangeError, NullReferenceError } from '../common/dotnetErrors.js';
import { CommonRepository } from '../db/commonRepository.js';
import { feeProtector, listingItems } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendNotifications, newBackendShipmentItems, newFeeProtector, type BackendShipmentItems, type FeeProtector, type ListingItems, type PersonTokens } from '../db/schema/entities.js';
import { newFeeProtectorViewModel, type FeeProtectorViewModel, type UnitsSoldResponseViewModel } from '../models/viewModels.js';
import type { RepoDeps } from './support.js';
import { NEW_LINE, firstBy, inBatches, keyOf, splitLines, tokenCurrency } from './importSupport.js';
import type { Repositories } from './index.js';

const AMAZON = 'Amazon'; // FeeProtectorType.Amazon.ToString()
const ACTUAL = 'Actual';

type FeeJoinRow = { fees: FeeProtector; listing: ListingItems | null };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * The fulfillment fee the seller's own measurements should cost (the Actual row's Fees). Both the seller's and Amazon's measurements are priced
 * on the same rate card (feeRateCards), and Amazon's charged fulfillment fee is lowered by the difference: a rate rise, a peak period or a
 * surcharge the card does not know then cancels out, and only the measurement difference is claimed. Without Amazon's fulfillment fee (an
 * Amazon row imported before migration 019) the rate card price itself is used. null when the item cannot be priced.
 * Replaces the 2022 CalculateFees ladder (QUIRKS #58).
 */
export function correctFulfillmentFee(target: FeeProtector, amazon: FeeProtector | undefined, region: string | null, day: string, hazmat = false): number | null {
  const price = amazon?.salesPrice ?? null, productGroup = amazon?.productGroup ?? null;
  const apparel = target.category === 'Apparel';
  // the seller's numbers are in the Amazon row's units (the upload and edit forms show Amazon's units)
  const dimensionUnits = amazon?.dimensionUnits || target.dimensionUnits || null, weightUnits = amazon?.weightUnits || target.weightUnits || null;
  const priced = (r: FeeProtector) => fulfillmentFee({
    region: region ?? '', longest: r.longest, median: r.median, shortest: r.shortest, dimensionUnits, weight: r.weight, weightUnits, price, apparel, productGroup, day, hazmat,
  });
  const own = priced(target);
  if (!own) return null;
  const charged = amazon?.fulfillmentFee ?? null;
  const theirs = amazon ? priced(amazon) : null;
  if (charged === null || !theirs) return own.fee;
  return round2(charged - (theirs.fee - own.fee));
}

/** What the seller lost per the Fee Protector grid: the fulfillment fee charged above the correct one, times the units sold (never below 0). */
export function moneyLostOf(amazon: FeeProtector | undefined, correctFee: number | null): number {
  const charged = amazon?.fulfillmentFee ?? null;
  if (charged === null || correctFee === null) return 0;
  return round2(Math.max(0, charged - correctFee) * (amazon?.unitsSold ?? 0));
}

const NO_HAZMAT: ReadonlySet<string> = new Set();
/** A product's key in the hazmat set: connection + SKU. */
export const hazmatKey = (personTokenId: string, sku: string): string => `${personTokenId.toLowerCase()}\t${sku}`;
const isHazmat = (set: ReadonlySet<string>, personTokenId: string | null | undefined, sku: string | null | undefined): boolean =>
  !!personTokenId && !!sku && set.has(hazmatKey(personTokenId, sku));

const categoryOf = (c: string | null) => (c === 'Apparel' ? 'Apparel' : 'Other');

/** FeeProtectorDatabase */
export class FeeProtectorRepository extends CommonRepository<FeeProtector> {
  constructor(private readonly deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, feeProtector, tableMeta.feeProtector, { now: deps.now });
  }

  /**
   * Fees TSV (GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA). Fixed #3 (both lookups below are now limited to this person); was: the existing-row lookups (FeeProtector by SKU+FnSKU+ASIN+type Amazon, and
   * BackendShipmentItems by FnSKU+ASIN) have NO PersonId filter, so another client's row is updated and this person's row is not created.
   * Rows whose currency differs from the token currency are skipped (case-insensitive compare).
   * Both existing-row lookups are loaded per batch of ASINs before the loops, not once per line (see importSupport.ts: same rows, first match wins).
   */
  async storeAmazonTabbedData(tabularData: string, token: PersonTokens): Promise<void> {
    const lines = splitLines(tabularData);
    const headers = splitString(listAt(lines, 0), '\t', true);
    const skuIndex = headers.indexOf('sku');
    const fnSkuIndex = headers.indexOf('fnsku');
    const asinIndex = headers.indexOf('asin');
    const longest = headers.indexOf('longest-side');
    const median = headers.indexOf('median-side');
    const shortest = headers.indexOf('shortest-side');
    const dimunits = headers.indexOf('unit-of-dimension');
    const weight = headers.indexOf('item-package-weight');
    const weightunits = headers.indexOf('unit-of-weight');
    const fees = headers.indexOf('estimated-fee-total');
    const currency = headers.indexOf('currency');
    const salesPrice = headers.indexOf('sales-price');
    const yourPrice = headers.indexOf('your-price');
    const productGroup = headers.indexOf('product-group');
    const fulfillment = headers.indexOf('expected-fulfillment-fee-per-unit');
    const referral = headers.indexOf('estimated-referral-fee-per-unit');
    const optional = (tab: string[], i: number): number | null => {
      const t = i >= 0 ? listAt(tab, i).trim() : '';
      return t === '' ? null : tryParseDouble(t);
    };
    // the fulfillment-only fee: the US column, else the total less the referral fee (QUIRKS #58); null when neither is in the file
    const fulfillmentOf = (tab: string[]): number | null => {
      const own = optional(tab, fulfillment);
      if (own !== null) return own;
      const total = optional(tab, fees), ref = optional(tab, referral);
      return total !== null && ref !== null ? Math.round((total - ref) * 100) / 100 : null;
    };
    const priceOf = (tab: string[]): number | null => {
      const p = optional(tab, salesPrice);
      return p !== null && p > 0 ? p : optional(tab, yourPrice);
    };

    const updateEntities: FeeProtector[] = [];
    const insertEntities: FeeProtector[] = [];
    const tokCurrency = tokenCurrency(token.region);

    // The existing rows both loops look up, loaded per batch of the ASINs of the lines in the token's currency (one query per batch and table,
    // instead of one per line that read every row of the person): FeeProtector by SKU + FnSKU + ASIN (type Amazon; no IsActive filter, as before)
    // and BackendShipmentItems by FnSKU + ASIN (active rows).
    const personId = token.personId.toLowerCase();
    const usedAsins = new Set<string>();
    for (let count = 1; count < lines.length; count++) {
      const tabData = splitString(lines[count]!, '\t');
      if (tokCurrency.toLowerCase() === listAt(tabData, currency).toLowerCase()) usedAsins.add(listAt(tabData, asinIndex));
    }
    const feeByKey = new Map<string, FeeProtector>();
    const itemByKey = new Map<string, BackendShipmentItems>();
    for (const batch of inBatches([...usedAsins])) {
      firstBy(await this.get((s) => s.feeProtectorType === AMAZON && guidEq(s.personId, token.personId),
        and(eq(feeProtector.personId, personId), eq(feeProtector.feeProtectorType, AMAZON), inArray(feeProtector.asin, batch))), (s) => keyOf(s.sku, s.fnSKU, s.asin), feeByKey);
      firstBy(await this.repos.backendShipmentItems.getActiveForPersonAsins(token.personId, batch), (s) => keyOf(s.fnSKU, s.asin), itemByKey);
    }

    for (let count = 1; count < lines.length; count++) {
      const tabData = splitString(lines[count]!, '\t');
      if (tokCurrency.toLowerCase() === listAt(tabData, currency).toLowerCase()) {
        const sku = listAt(tabData, skuIndex), fnSku = listAt(tabData, fnSkuIndex), asin = listAt(tabData, asinIndex);
        const existing = feeByKey.get(keyOf(sku, fnSku, asin)!);
        const lon = tryParseDouble(listAt(tabData, longest));
        const med = tryParseDouble(listAt(tabData, median));
        const sho = tryParseDouble(listAt(tabData, shortest));
        const wei = tryParseDouble(listAt(tabData, weight));
        const fe = tryParseDouble(listAt(tabData, fees));
        if (existing) {
          if (!updateEntities.some((u) => guidEq(u.id, existing.id))) {
            existing.longest = lon; existing.median = med; existing.shortest = sho;
            existing.dimensionUnits = listAt(tabData, dimunits);
            existing.weight = wei;
            existing.weightUnits = listAt(tabData, weightunits);
            existing.fees = fe;
            existing.feesCurrency = listAt(tabData, currency);
            existing.fulfillmentFee = fulfillmentOf(tabData);
            existing.salesPrice = priceOf(tabData);
            existing.productGroup = productGroup >= 0 ? listAt(tabData, productGroup) : existing.productGroup;
            updateEntities.push(existing);
          }
        } else {
          insertEntities.push(newFeeProtector({
            id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku, fnSKU: fnSku, asin, highlightColor: 0,
            feeProtectorType: AMAZON, category: 'Other', longest: lon, median: med, shortest: sho, dimensionUnits: listAt(tabData, dimunits),
            weight: wei, weightUnits: listAt(tabData, weightunits), fees: fe, feesCurrency: listAt(tabData, currency), moneyLost: 0,
            fulfillmentFee: fulfillmentOf(tabData), salesPrice: priceOf(tabData), productGroup: productGroup >= 0 ? listAt(tabData, productGroup) : null,
          }));
        }
      }
    }
    await this.updateRange(updateEntities, token.personId);
    await this.insertRange(insertEntities, token.personId);

    const insertShipments: BackendShipmentItems[] = [];
    const updateShipments: BackendShipmentItems[] = [];
    for (let count = 1; count < lines.length; count++) {
      const tabData = splitString(lines[count]!, '\t');
      if (tokCurrency.toLowerCase() === listAt(tabData, currency).toLowerCase()) {
        const fnSku = listAt(tabData, fnSkuIndex), asin = listAt(tabData, asinIndex);
        const existing = itemByKey.get(keyOf(fnSku, asin)!);
        const sp = tryParseDouble(listAt(tabData, salesPrice));
        const fe = tryParseDouble(listAt(tabData, fees));
        if (existing) {
          if (!updateShipments.some((u) => guidEq(u.id, existing.id))) {
            existing.salesPrice = sp;
            existing.estimatedFeesTotal = fe;
            existing.reimbursementPerUnit = sp - fe;
            existing.currency = listAt(tabData, currency);
            updateShipments.push(existing);
          }
        } else {
          insertShipments.push(newBackendShipmentItems({
            id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku: listAt(tabData, skuIndex), fnSKU: fnSku, asin,
            salesPrice: sp, estimatedFeesTotal: fe, reimbursementPerUnit: sp - fe, currency: listAt(tabData, currency),
          }));
        }
      }
    }
    await this.repos.backendShipmentItems.insertEntities(insertShipments, token.personId);
    await this.repos.backendShipmentItems.updateEntities(updateShipments, token.personId);
    await this.repos.backendShipments.processBackendShipmentsOnImport(token);
  }

  /** Sets UnitsSold on every active row of the ASIN: the first payload row's count, or 0 when the payload is empty. */
  async storeUnitsSold(viewModel: UnitsSoldResponseViewModel, asin: string, personId: string): Promise<void> {
    const entities = await this.get((s) => s.isActive === true && s.asin === asin && guidEq(s.personId, personId),
      and(eq(feeProtector.personId, personId.toLowerCase()), eq(feeProtector.asin, asin)));
    if (viewModel === null || viewModel === undefined) throw new NullReferenceError();
    if (viewModel.payload != null && viewModel.payload.length > 0) {
      for (const e of entities) e.unitsSold = viewModel.payload[0]!.unitCount;
    } else {
      for (const e of entities) e.unitsSold = 0;
    }
    await this.updateRange(entities, personId);
  }

  /**
   * storeUnitsSold for every ASIN of the person at once: each active row gets its ASIN's count, 0 when the ASIN is not in `units`
   * (orderMetrics answered an empty payload for an ASIN that did not sell). Only changed rows are written.
   */
  async setUnitsSold(personId: string, units: Map<string, number>): Promise<{ rows: number; changed: number }> {
    const entities = (await this.getAllByPersonId(personId)).filter((e) => e.isActive === true);
    const changed = entities.filter((e) => e.unitsSold !== (units.get(e.asin) ?? 0));
    for (const e of changed) e.unitsSold = units.get(e.asin) ?? 0;
    if (changed.length) await this.updateRange(changed, personId);
    return { rows: entities.length, changed: changed.length };
  }

  async getAllASINs(personId: string): Promise<string[]> {
    return [...new Set((await this.getAllByPersonId(personId)).map((s) => s.asin))]; // fix #14: each ASIN once (was one per fee row)
  }

  getAllByPersonId(personId: string): Promise<FeeProtector[]> {
    return this.get((a) => a.isActive === true && guidEq(a.personId, personId), and(eq(feeProtector.personId, personId.toLowerCase()), eq(feeProtector.isActive, true)));
  }

  /** Active rows of these ASINs for one person (fix #3: the original returned every tenant's rows). */
  getAllByASINs(asins: string[], personId: string): Promise<FeeProtector[]> {
    return this.get((a) => a.isActive === true && asins.includes(a.asin) && guidEq(a.personId, personId),
      and(eq(feeProtector.isActive, true), eq(feeProtector.personId, personId.toLowerCase())));
  }

  /** The joined rows EF fetches for the grid / template. ORDER BY the row ids stands in for heap order (PARITY-QUIRK 36). */
  private async joinedRows(personId: string, mode: 'grid' | 'template'): Promise<FeeJoinRow[]> {
    const pid = personId.toLowerCase();
    if (mode === 'grid') {
      return (await this.deps.db.select({ fees: feeProtector, listing: listingItems }).from(feeProtector)
        .leftJoin(listingItems, and(eq(feeProtector.fnSKU, listingItems.fnSKU), eq(feeProtector.asin, listingItems.asin), eq(feeProtector.personId, listingItems.personId), eq(feeProtector.isActive, listingItems.isActive)))
        .where(and(eq(feeProtector.personId, pid), eq(feeProtector.isActive, true)))
        .orderBy(asc(feeProtector.id), asc(listingItems.id))) as unknown as FeeJoinRow[];
    }
    return (await this.deps.db.select({ fees: feeProtector, listing: listingItems }).from(feeProtector)
      .innerJoin(listingItems, and(eq(feeProtector.sku, listingItems.sku), eq(feeProtector.fnSKU, listingItems.fnSKU), eq(feeProtector.asin, listingItems.asin)))
      .where(and(eq(listingItems.personId, pid), eq(feeProtector.personId, pid), eq(listingItems.isActive, true), eq(feeProtector.isActive, true)))
      .orderBy(asc(feeProtector.id), asc(listingItems.id))) as unknown as FeeJoinRow[];
  }

  /**
   * LINQ GroupBy keeps the order in which keys first appear; every field is that of the group's FIRST row (PARITY-QUIRK 20: the LEFT JOIN to
   * ListingItems repeats a fee row once per listing, which only matters for which listing supplies the image / title).
   */
  async getFeeProtectorGridViewModel(personId: string): Promise<FeeProtectorViewModel[]> {
    const rows = await this.joinedRows(personId, 'grid');
    const groups = new Map<string, FeeJoinRow[]>();
    for (const r of rows) {
      const key = JSON.stringify([r.fees.asin, r.fees.feeProtectorType]);
      const g = groups.get(key);
      if (g) g.push(r); else groups.set(key, [r]);
    }
    return [...groups.values()].map((g) => {
      const f = g[0]!;
      return newFeeProtectorViewModel({
        feeProtectorId: f.fees.id, region: f.fees.region, personTokenId: f.fees.personTokenId,
        base64ImageUrl: f.listing?.base64ImageUrl ?? '', title: f.listing?.itemName ?? '--Item name not found--',
        sku: f.fees.sku, fnSKU: f.fees.fnSKU, asin: f.fees.asin, feeType: f.fees.feeProtectorType, category: f.fees.category,
        longest: f.fees.longest, median: f.fees.median, shortest: f.fees.shortest, dimensionUnits: f.fees.dimensionUnits, weight: f.fees.weight,
        // the Amazon row shows the fulfillment-only fee it is compared on (QUIRKS #58); the total with the referral fee before migration 019
        weightUnits: f.fees.weightUnits, cost: f.fees.feeProtectorType === AMAZON ? f.fees.fulfillmentFee ?? f.fees.fees : f.fees.fees, currency: f.fees.feesCurrency,
        unitsSold: f.fees.unitsSold ?? 0, moneyLost: f.fees.moneyLost ?? 0.0, highlightColor: f.fees.highlightColor,
      });
    });
  }

  /**
   * One line per item (fix #13). Numbers use Math.Round(x, 2, AwayFromZero) and .NET double formatting; lines join with CRLF.
   */
  async downloadFeeProtectorTemplate(personId: string): Promise<string> {
    let csvFile = '';
    const rows = await this.joinedRows(personId, 'template');
    const groups = new Map<string, FeeJoinRow[]>();
    for (const r of rows) {
      const key = JSON.stringify([r.fees.feeProtectorType, r.fees.asin]);
      const g = groups.get(key);
      if (g) g.push(r); else groups.set(key, [r]);
    }
    const results = [...groups.values()].map((g) => {
      const f = g[0]!;
      return newFeeProtectorViewModel({
        feeProtectorId: f.fees.id, region: f.fees.region, base64ImageUrl: f.listing!.base64ImageUrl, title: f.listing!.itemName, fnSKU: f.listing!.fnSKU,
        asin: f.listing!.asin, feeType: f.fees.feeProtectorType, category: f.fees.category, longest: f.fees.longest, median: f.fees.median,
        shortest: f.fees.shortest, dimensionUnits: f.fees.dimensionUnits, weight: f.fees.weight, weightUnits: f.fees.weightUnits, cost: f.fees.fees,
        currency: f.fees.feesCurrency, unitsSold: f.fees.unitsSold ?? 0, moneyLost: f.fees.moneyLost ?? 0.0,
      });
    });
    if (results.length > 0) {
      csvFile += 'Region,FnSKU,ASIN,Category(Apparel/Other),Longest,Median,Shortest,DimensionUnits,Weight,WeightUnits';
      const num = (v: number | null) => doubleToString(roundAwayFromZero(v ?? 0, 2));
      // fix #13: one line per (ASIN, FnSKU), Actual values when there are any, else Amazon; text fields are CSV-quoted when needed
      const seen = new Set<string>();
      for (const r of results) {
        const key = JSON.stringify([r.asin, r.fnSKU]);
        if (seen.has(key)) continue;
        seen.add(key);
        const res = results.find((s) => s.feeType === ACTUAL && s.asin === r.asin && s.fnSKU === r.fnSKU)
          ?? results.find((s) => s.feeType === AMAZON && s.asin === r.asin && s.fnSKU === r.fnSKU);
        if (res === undefined) continue;
        csvFile += NEW_LINE + [csvCell(res.region), csvCell(res.fnSKU), csvCell(res.asin), csvCell(res.category), num(res.longest), num(res.median),
          num(res.shortest), csvCell(res.dimensionUnits), num(res.weight), csvCell(res.weightUnits)].join(',');
      }
    }
    return csvFile;
  }

  /**
   * CSV upload. The row lookup is by FnSKU + ASIN of THIS person (fix #3: the original searched all tenants). New ACTUAL rows take the Amazon row's PersonTokenId (fix #12).
   * Cells are read lazily inside the lookup predicate exactly where the C# lambda reads them, so a missing column only throws once the table has
   * rows to test.
   */
  async uploadFeeProtectorTemplate(csvFile: string, personId: string): Promise<void> {
    const lines = splitLines(csvFile);
    const hz = await this.repos.productCosts.hazmatKeys(personId);
    const headers = parseCsvLine(listAt(lines, 0)).filter((h) => h !== '');
    const fnSkuIndex = headers.indexOf('FnSKU');
    const asinIndex = headers.indexOf('ASIN');
    const longest = headers.indexOf('Longest');
    const median = headers.indexOf('Median');
    const shortest = headers.indexOf('Shortest');
    const weight = headers.indexOf('Weight');
    const category = headers.indexOf('Category(Apparel/Other)');

    const updateEntities: FeeProtector[] = [];
    const insertEntities: FeeProtector[] = [];

    const newActual = (amazon: FeeProtector, tabData: string[]): FeeProtector => {
      const actual = newFeeProtector({
        id: newGuid(), personId, personTokenId: amazon.personTokenId, region: amazon.region, sku: amazon.sku, fnSKU: listAt(tabData, fnSkuIndex), asin: listAt(tabData, asinIndex), // fix #12: token id
        feeProtectorType: ACTUAL, category: category >= 0 ? categoryOf(listAt(tabData, category)) : 'Other',
        longest: convertToDouble(listAt(tabData, longest)), median: convertToDouble(listAt(tabData, median)), shortest: convertToDouble(listAt(tabData, shortest)),
        dimensionUnits: amazon.dimensionUnits, weight: convertToDouble(listAt(tabData, weight)), weightUnits: amazon.weightUnits,
      });
      this.price(actual, amazon, undefined, hz);
      actual.feesCurrency = amazon.feesCurrency;
      actual.unitsSold = amazon.unitsSold;
      return actual;
    };

    for (let count = 1; count < lines.length; count++) {
      const tabData = parseCsvLine(lines[count]!); // fix #13: quoted cells
      const at = (i: number): string | undefined => (i >= 0 && i < tabData.length ? tabData[i] : undefined);
      const fnSkuVal = at(fnSkuIndex);
      const existing = await this.get(
        (s) => s.isActive === true && guidEq(s.personId, personId) && s.fnSKU === listAt(tabData, fnSkuIndex) && s.asin === listAt(tabData, asinIndex),
        fnSkuVal === undefined ? and(eq(feeProtector.isActive, true), eq(feeProtector.personId, personId.toLowerCase()))
          : and(eq(feeProtector.isActive, true), eq(feeProtector.personId, personId.toLowerCase()), eq(feeProtector.fnSKU, fnSkuVal)),
      );
      const amazon = existing.find((e) => e.feeProtectorType === AMAZON);
      if (existing.length > 1) {
        let actual = existing.find((e) => e.feeProtectorType === ACTUAL);
        if (actual) {
          actual.longest = convertToDouble(listAt(tabData, longest));
          actual.median = convertToDouble(listAt(tabData, median));
          actual.shortest = convertToDouble(listAt(tabData, shortest));
          actual.weight = convertToDouble(listAt(tabData, weight));
          actual.category = category >= 0 ? categoryOf(listAt(tabData, category)) : 'Other';
          if (amazon) {
            this.price(actual, amazon, undefined, hz);
          } else {
            actual.fees = 0.0;
            actual.moneyLost = 0.0;
          }
          updateEntities.push(actual);
        } else if (amazon) {
          actual = newActual(amazon, tabData);
          insertEntities.push(actual);
        }
      } else if (amazon) {
        insertEntities.push(newActual(amazon, tabData));
      }
    }
    await this.updateRange(updateEntities, personId);
    await this.insertRange(insertEntities, personId);
  }

  /**
   * Edit dialog save. A new ACTUAL row copies the Amazon row's PersonTokenId and UnitsSold; the notification is written only when a value changed (fix #12).
   */
  async saveEditedRow(viewModels: FeeProtectorViewModel[], personId: string): Promise<void> {
    const amazon = viewModels.find((a) => a.feeType === AMAZON);
    const actual = viewModels.find((a) => a.feeType === ACTUAL);
    if (amazon && actual) {
      const hz = await this.repos.productCosts.hazmatKeys(personId);
      const match = (type: string) => this.get(
        (a) => a.isActive === true && a.feeProtectorType === type && guidEq(a.personId, personId) && a.fnSKU === actual.fnSKU && a.asin === actual.asin,
        and(eq(feeProtector.personId, personId.toLowerCase()), eq(feeProtector.feeProtectorType, type), eq(feeProtector.isActive, true)),
      ).then((r) => r[0]);
      const original = await match(AMAZON);
      let existing = await match(ACTUAL);

      if (original) {
        original.category = categoryOf(amazon.category);
        await this.update(original, personId);
      }
      let changed = original !== undefined && original.category !== categoryOf(amazon.category);
      if (existing) {
        changed ||= existing.longest !== actual.longest || existing.median !== actual.median || existing.shortest !== actual.shortest
          || existing.weight !== actual.weight || existing.category !== categoryOf(amazon.category);
        existing.longest = actual.longest;
        existing.median = actual.median;
        existing.shortest = actual.shortest;
        existing.weight = actual.weight;
        existing.category = categoryOf(amazon.category);
        if (!original) { existing.dimensionUnits = amazon.dimensionUnits ?? existing.dimensionUnits; existing.weightUnits = amazon.weightUnits ?? existing.weightUnits; }
        this.price(existing, original, amazon.region, hz);
        await this.update(existing, personId);
      } else {
        existing = newFeeProtector({
          id: newGuid(), personId, personTokenId: amazon.personTokenId, region: amazon.region ?? '', sku: amazon.sku ?? '', fnSKU: amazon.fnSKU ?? '',
          // fix #12: token id and units sold are copied from the Amazon row
          asin: amazon.asin ?? '', unitsSold: amazon.unitsSold, feeProtectorType: ACTUAL, category: categoryOf(amazon.category), longest: actual.longest, median: actual.median, shortest: actual.shortest,
          dimensionUnits: amazon.dimensionUnits ?? '', weight: actual.weight, weightUnits: amazon.weightUnits ?? '',
        });
        this.price(existing, original, amazon.region, hz);
        existing.feesCurrency = amazon.currency ?? '';
        await this.insert(existing, personId);
        changed = true;
      }

      if (changed) await this.repos.backendNotifications.insertNotification(newBackendNotifications({ // fix #12: only when something changed
        personId, region: amazon.region ?? '', personTokenId: amazon.personTokenId, notificationId: amazon.asin,
        notificationMessage: 'Dimensions / Weight updated in the Fee Protector for this ASIN.', notificationDate: this.nowFn(), isDismissed: false,
      }));
    }
  }

  /**
   * Sets the Actual row's correct fulfillment fee and money lost from its Amazon row (rate card of today). `hazmat` holds the products the
   * seller ticked as dangerous goods on Product costs (ProductCostsRepository.hazmatKeys): both sides are then priced at hazmat rates.
   */
  private price(actual: FeeProtector, amazon: FeeProtector | undefined, region: string | null = amazon?.region ?? actual.region, hazmat: ReadonlySet<string> = NO_HAZMAT): void {
    actual.fees = correctFulfillmentFee(actual, amazon, region, this.nowFn().toISOString().slice(0, 10), isHazmat(hazmat, actual.personTokenId, actual.sku));
    actual.moneyLost = moneyLostOf(amazon, actual.fees);
  }

  /**
   * Prices every Actual row of the person again from its Amazon row: the rate card in force changes with the date (US 2027 card from
   * 15 Jan 2027), and Amazon's fulfillment fee with each fees report. Only changed rows are written. Returns every active row.
   */
  async refreshActualFees(personId: string): Promise<FeeProtector[]> {
    const all = await this.getAllByPersonId(personId);
    const hz = await this.repos.productCosts.hazmatKeys(personId);
    const changed: FeeProtector[] = [];
    for (const actual of all.filter((a) => a.feeProtectorType === ACTUAL)) {
      const amazon = all.find((a) => a.feeProtectorType === AMAZON && a.asin === actual.asin && a.fnSKU === actual.fnSKU)
        ?? all.find((a) => a.feeProtectorType === AMAZON && a.asin === actual.asin);
      if (!amazon) continue;
      const before = [actual.fees, actual.moneyLost, actual.unitsSold];
      this.price(actual, amazon, undefined, hz);
      actual.unitsSold = amazon.unitsSold;
      if (before[0] !== actual.fees || before[1] !== actual.moneyLost || before[2] !== actual.unitsSold) changed.push(actual);
    }
    if (changed.length) await this.updateRange(changed, personId);
    return all;
  }

  async saveHighlightColor(feeProtectorId: string, color: number, personId: string): Promise<void> {
    const existing = (await this.get((s) => s.isActive === true && guidEq(s.id, feeProtectorId), eq(feeProtector.id, feeProtectorId.toLowerCase())))[0];
    if (existing) {
      existing.highlightColor = color;
      await this.update(existing, personId);
    }
  }
}

/** A CSV cell: quoted when it holds a comma, quote or line break (fix #13). */
function csvCell(v: string | null | undefined): string {
  const t = v ?? '';
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

/** One CSV line into cells, honouring "quoted, cells" and "" escapes. */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"' && cur === '') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
