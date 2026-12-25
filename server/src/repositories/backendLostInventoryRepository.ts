import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { isNullOrWhiteSpace, listAt, splitString } from '../common/dotnetString.js';
import { tryParseInt } from '../common/dotnetParse.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendLostInventory } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendLostInventory, type BackendLostInventory, type PersonTokens } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import { i32, nSub, splitLines, tokenCurrency } from './importSupport.js';
import { applyValuation, preOrderValue } from '../claims/valuation.js';
import type { Repositories } from './index.js';

/** BackendLostInventoryDatabase */
export class BackendLostInventoryRepository extends CommonRepository<BackendLostInventory> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendLostInventory, tableMeta.backendLostInventory, { now: deps.now });
  }

  private activeForPerson(personId: string): Promise<BackendLostInventory[]> {
    return this.get((a) => a.isActive === true && guidEq(a.personId, personId), and(eq(backendLostInventory.personId, personId.toLowerCase()), eq(backendLostInventory.isActive, true)));
  }

  /** Ledger summary report (every double quote is stripped first). Rows are summed per ASIN; the first FNSKU / MSKU seen for an ASIN wins. */
  async storeLedgerTabbedData(tabDataIn: string, token: PersonTokens): Promise<void> {
    const tabData = tabDataIn.replaceAll('"', '');
    const tabLines = splitLines(tabData);
    const headers = splitString(listAt(tabLines, 0), '\t', true);
    const mSkuIndex = headers.indexOf('MSKU');
    const fnSkuIndex = headers.indexOf('FNSKU');
    const asinIndex = headers.indexOf('ASIN');
    const foundIndex = headers.indexOf('Found');
    const lostIndex = headers.indexOf('Lost');

    const asinFnSKU = new Map<string, string>();
    const asinSKU = new Map<string, string>();
    const asinFound = new Map<string, number>();
    const asinLost = new Map<string, number>();

    for (let count = 1; count < tabLines.length; count++) {
      const tabularData = splitString(tabLines[count]!, '\t');
      const asin = listAt(tabularData, asinIndex);
      const fnSku = listAt(tabularData, fnSkuIndex);
      const mSku = listAt(tabularData, mSkuIndex);
      const found = tryParseInt(listAt(tabularData, foundIndex));
      let lost = tryParseInt(listAt(tabularData, lostIndex));
      if (lost < 0) lost = i32(lost * -1);
      if (!asinFnSKU.has(asin)) asinFnSKU.set(asin, fnSku);
      if (!asinSKU.has(asin)) asinSKU.set(asin, mSku);
      asinFound.set(asin, asinFound.has(asin) ? i32(asinFound.get(asin)! + found) : found);
      asinLost.set(asin, asinLost.has(asin) ? i32(asinLost.get(asin)! + lost) : lost);
    }

    const updateEntities: BackendLostInventory[] = [];
    const insertEntities: BackendLostInventory[] = [];
    const existing = await this.activeForPerson(token.personId);
    // fix #7: every ledger row gets its discrepancy and value here (before, only rows that also appeared in the reimbursements report did,
    // and the rest were then hard-deleted with ExpectedAmount 0)
    // QUIRKS #57: valued at the seller's cost (was sale price - fees); no cost: no amount ("Amazon's estimate")
    const tokCurrency = tokenCurrency(token.region);
    const costs = await this.repos.productCosts.costIndex(token.id, token.region);
    const value = (asin: string, fnSku: string, sku: string) => preOrderValue(costs.find(asin, fnSku, sku), 1, costs);

    for (const [asin, fnSku] of asinFnSKU) {
      const exist = existing.find((a) => a.asin === asin && a.fnSKU === fnSku);
      const found = asinFound.get(asin)!, lost = asinLost.get(asin)!;
      if (!exist) {
        const discrepancy = lost - found;
        insertEntities.push(applyValuation(newBackendLostInventory({
          id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku: asinSKU.get(asin)!, asin, fnSKU: fnSku, highlightColor: 0,
          foundUnits: found, lostUnits: lost, reimbursedUnits: 0, discrepancyUnits: discrepancy,
          currency: tokCurrency, reimbursedAmount: 0, caseId: '', caseStatus: '',
        }), discrepancy, value(asin, fnSku, asinSKU.get(asin)!)));
      } else if (!updateEntities.some((e) => guidEq(e.id, exist.id))) {
        exist.foundUnits = found;
        exist.lostUnits = lost;
        exist.discrepancyUnits = lost - found - (exist.reimbursedUnits ?? 0);
        applyValuation(exist, exist.discrepancyUnits, value(asin, fnSku, exist.sku));
        updateEntities.push(exist);
      }
    }
    await this.insertRange(insertEntities, token.personId);
    await this.updateRange(updateEntities, token.personId);
  }

  /**
   * FBA reimbursements report: reason `lost_warehouse` counts toward ReimbursedUnits (cash and replacement units: quantity-reimbursed-total),
   * and a `reimbursement_reversal` of a lost_warehouse payment takes its units back (QUIRKS #57; the .NET code ignored reversals, so units
   * Amazon clawed back stayed "reimbursed"). Rows in another currency than the token's soft-delete the
   * matching existing row immediately (it stays deleted since fix #4).
   */
  async storeFBATabbedData(tabData: string, token: PersonTokens): Promise<void> {
    const tabLines = splitLines(tabData);
    const headers = splitString(listAt(tabLines, 0), '\t', true);
    const reasonIndex = headers.indexOf('reason');
    const skuIndex = headers.indexOf('sku');
    const fnskuIndex = headers.indexOf('fnsku');
    const asinIndex = headers.indexOf('asin');
    const quantityIndex = headers.indexOf('quantity-reimbursed-total');
    const currencyIndex = headers.indexOf('currency-unit');
    const originalTypeIndex = headers.indexOf('original-reimbursement-type');

    const asinFnSKU = new Map<string, string>();
    const asinSKU = new Map<string, string>();
    const asinReimb = new Map<string, number>();
    const asinCurr = new Map<string, string>();

    for (let count = 1; count < tabLines.length; count++) {
      const tabularData = splitString(tabLines[count]!, '\t');
      const reason = listAt(tabularData, reasonIndex);
      const asin = listAt(tabularData, asinIndex);
      const fnSku = listAt(tabularData, fnskuIndex);
      const sku = listAt(tabularData, skuIndex);
      const currency = listAt(tabularData, currencyIndex);
      let quant = tryParseInt(listAt(tabularData, quantityIndex));
      if (!asinFnSKU.has(asin)) asinFnSKU.set(asin, fnSku);
      if (!asinSKU.has(asin)) asinSKU.set(asin, sku);
      const originalType = originalTypeIndex >= 0 ? listAt(tabularData, originalTypeIndex).toLowerCase() : '';
      if (reason.toLowerCase() === 'reimbursement_reversal' && (originalTypeIndex < 0 || originalType === 'lost_warehouse')) quant = -Math.abs(quant);
      else if (reason.toLowerCase() !== 'lost_warehouse') quant = 0;
      asinReimb.set(asin, asinReimb.has(asin) ? i32(asinReimb.get(asin)! + quant) : quant);
      asinCurr.set(asin, currency); // last row of an ASIN wins
    }

    const updateEntities: BackendLostInventory[] = [];
    const insertEntities: BackendLostInventory[] = [];
    const tokCurrency = tokenCurrency(token.region);
    const costs = await this.repos.productCosts.costIndex(token.id, token.region);
    const existing = await this.activeForPerson(token.personId);

    for (const [asin, fnSku] of asinFnSKU) {
      const exist = existing.find((a) => a.asin === asin && a.fnSKU === fnSku);
      if (asinCurr.get(asin) === tokCurrency) {
        if (!exist) {
          insertEntities.push(newBackendLostInventory({
            id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku: asinSKU.get(asin)!, asin, fnSKU: fnSku,
            foundUnits: 0, lostUnits: 0, reimbursedUnits: asinReimb.get(asin)!, discrepancyUnits: 0, expectedAmount: 0, currency: asinCurr.get(asin)!,
            reimbursedAmount: 0, caseId: '', caseStatus: '',
          }));
        } else if (!updateEntities.some((e) => guidEq(e.id, exist.id))) {
          exist.sku = asinSKU.get(asin)!;
          exist.reimbursedUnits = asinReimb.get(asin)!;
          exist.discrepancyUnits = nSub(nSub(exist.lostUnits, exist.foundUnits), exist.reimbursedUnits);
          applyValuation(exist, exist.discrepancyUnits, preOrderValue(costs.find(asin, fnSku, exist.sku), 1, costs));
          exist.currency = asinCurr.get(asin)!;
          updateEntities.push(exist);
        }
      } else if (exist) {
        await this.delete(exist, token.personId);
      }
    }
    await this.insertRange(insertEntities, token.personId);
    await this.updateRange(updateEntities, token.personId);
  }

  /**
   * Soft-deletes this token's active rows with nothing to claim (ExpectedAmount <= 0) and NO case (fix #7: the original hard-deleted them, open
   * cases included). NULL ExpectedAmount is left alone as before.
   */
  async deleteUnusedBackendLostInventoryData(token: PersonTokens): Promise<void> {
    const toBeDeleted = await this.get(
      (t) => t.isActive === true && t.expectedAmount !== null && t.expectedAmount <= 0.0 && isNullOrWhiteSpace(t.caseId) && guidEq(t.personTokenId, token.id),
      eq(backendLostInventory.personTokenId, token.id.toLowerCase()),
    );
    for (const row of toBeDeleted) await this.delete(row, token.personId);
  }
}
