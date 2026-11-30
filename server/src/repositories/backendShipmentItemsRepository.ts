import { and, eq, inArray } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { listAt, splitString } from '../common/dotnetString.js';
import { tryParseDouble } from '../common/dotnetParse.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendShipmentItems } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendShipmentItems, type BackendShipmentItems, type PersonTokens } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import { splitLines, tokenCurrency } from './importSupport.js';

/** BackendShipmentItemsDatabase */
export class BackendShipmentItemsRepository extends CommonRepository<BackendShipmentItems> {
  constructor(deps: RepoDeps) {
    super(deps.db, backendShipmentItems, tableMeta.backendShipmentItems, { now: deps.now });
  }

  get personIdColumn() { return backendShipmentItems.personId; }
  get isActiveColumn() { return backendShipmentItems.isActive; }
  get asinColumn() { return backendShipmentItems.asin; }

  /** GetEntities(Func): in-memory predicate; `prefilter` is a performance-only SQL narrowing implied by the predicate. */
  getEntities(where: (e: BackendShipmentItems) => boolean, prefilter?: import('drizzle-orm').SQL): Promise<BackendShipmentItems[]> {
    return this.get(where, prefilter);
  }

  /** All active items of a person (`a.PersonId == personId && a.IsActive == true`). */
  /** The person's active items for these ASINs (the ledger import loads them per batch of ASINs, never all at once). */
  getActiveForPersonAsins(personId: string, asins: string[]): Promise<BackendShipmentItems[]> {
    return this.get((a) => guidEq(a.personId, personId) && a.isActive === true,
      and(eq(backendShipmentItems.personId, personId.toLowerCase()), eq(backendShipmentItems.isActive, true), inArray(backendShipmentItems.asin, asins)));
  }

  getActiveForPerson(personId: string): Promise<BackendShipmentItems[]> {
    return this.get((a) => guidEq(a.personId, personId) && a.isActive === true, and(eq(backendShipmentItems.personId, personId.toLowerCase()), eq(backendShipmentItems.isActive, true)));
  }

  updateEntities(entities: BackendShipmentItems[], personId: string) { return this.updateRange(entities, personId); }
  insertEntities(entities: BackendShipmentItems[], personId: string) { return this.insertRange(entities, personId); }

  /**
   * Merchant inactive-listing report (tab separated, split on "\n" ONLY and headers with RemoveEmptyEntries, so a "\r" stays on the last column).
   * The existing-row lookup is by ASIN within this person's rows (fix #3: the original searched all tenants). Duplicate ASINs inside the file are skipped for the update list but still reported once in the result.
   */
  async storeMerchantInactiveListing(tabularData: string, token: PersonTokens): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    const lines = splitLines(tabularData).map((l) => l.replace(/\r$/, '')); // fix #49
    const headers = splitString(listAt(lines, 0), '\t', true);
    const skuIndex = headers.indexOf('seller-sku');
    const priceIndex = headers.indexOf('price');
    const asinIndex = headers.indexOf('asin1');
    const updateEntities: BackendShipmentItems[] = [];
    const insertEntities: BackendShipmentItems[] = [];
    const tokCurrency = tokenCurrency(token.region);

    for (let count = 1; count < lines.length; count++) {
      const tabData = splitString(lines[count]!, '\t');
      const asin = listAt(tabData, asinIndex);
      const existing = (await this.get((s) => s.asin === asin && guidEq(s.personId, token.personId),
        and(eq(backendShipmentItems.asin, asin), eq(backendShipmentItems.personId, token.personId.toLowerCase()))))[0]; // fix #3: own rows only
      const price = tryParseDouble(listAt(tabData, priceIndex));
      if (existing) {
        if (!updateEntities.some((u) => guidEq(u.id, existing.id))) {
          existing.salesPrice = price;
          existing.currency = tokCurrency;
          updateEntities.push(existing);
        }
      } else if (!insertEntities.some((e) => e.asin === asin)) { // fix #10: an ASIN repeated in the file is inserted once
        insertEntities.push(newBackendShipmentItems({
          id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku: listAt(tabData, skuIndex), fnSKU: 'N/A',
          asin, salesPrice: price, estimatedFeesTotal: 0, reimbursementPerUnit: price, currency: tokCurrency,
        }));
      }
      const key = asin.toUpperCase();
      if (!result.has(key)) result.set(key, price);
    }
    await this.insertRange(insertEntities, token.personId);
    await this.updateRange(updateEntities, token.personId);
    return result;
  }

  /** The person's own row for the ASIN (fix #3: the original matched any tenant's row). */
  async storeInactiveListingFees(asin: string, totalFees: number, token: PersonTokens): Promise<void> {
    const existing = (await this.get((s) => s.asin === asin && guidEq(s.personId, token.personId),
      and(eq(backendShipmentItems.asin, asin), eq(backendShipmentItems.personId, token.personId.toLowerCase()))))[0];
    if (existing) {
      existing.estimatedFeesTotal = totalFees;
      existing.reimbursementPerUnit = existing.salesPrice - existing.estimatedFeesTotal;
      await this.update(existing, token.personId);
    }
  }
}
