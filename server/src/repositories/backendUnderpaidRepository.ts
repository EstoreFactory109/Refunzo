import { and, eq, inArray } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { listAt, splitString } from '../common/dotnetString.js';
import { dateTimeOffsetParseKeepWallClock, tryParseDouble } from '../common/dotnetParse.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendUnderpaid } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendUnderpaid, type BackendUnderpaid, type PersonTokens } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import { firstBy, inBatches, keyOf, splitLines, tokenCurrency } from './importSupport.js';
import type { Repositories } from './index.js';

/** BackendUnderpaidDatabase */
export class BackendUnderpaidRepository extends CommonRepository<BackendUnderpaid> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendUnderpaid, tableMeta.backendUnderpaid, { now: deps.now });
  }

  /**
   * FBA reimbursements report. A row counts as underpaid when the reimbursed amount per unit is at most 40% of (SalesPrice - EstimatedFeesTotal) of the
   * first matching BackendShipmentItems row (ASIN + FnSKU + currency). The existing row (FnSKU + ASIN) is looked up among ACTIVE rows only (fix #5;
   * the original had no IsActive filter and resurrected soft-deleted rows, PARITY-QUIRK 4).
   * The existing rows are loaded per batch of ASINs (one query each), not once per line: each line used to read every row of the person (about 13k
   * rows of 25 columns per line, the import's whole network load). Same rows written: see importSupport.ts.
   */
  async storeTabularData(tabularData: string, token: PersonTokens): Promise<void> {
    const tabLines = splitLines(tabularData);
    const headers = splitString(listAt(tabLines, 0), '\t', true);
    const tokCurrency = tokenCurrency(token.region);
    const dateIndex = headers.indexOf('approval-date');
    const idIndex = headers.indexOf('reimbursement-id');
    const reasonIndex = headers.indexOf('reason');
    const skuIndex = headers.indexOf('sku');
    const fnskuIndex = headers.indexOf('fnsku');
    const asinIndex = headers.indexOf('asin');
    const amountIndex = headers.indexOf('amount-per-unit');
    const quantityIndex = headers.indexOf('quantity-reimbursed-total');
    const currencyIndex = headers.indexOf('currency-unit');

    const updateEntities: BackendUnderpaid[] = [];
    const insertEntities: BackendUnderpaid[] = [];
    // the first active shipment item per ASIN + FnSKU + currency (was a scan of all of them per line: `shipItems.find(...)`)
    const shipByKey = firstBy(await this.repos.backendShipmentItems.getActiveForPerson(token.personId), (a) => keyOf(a.asin, a.fnSKU, a.currency));

    // Pass 1: parse every line (same cells, same order, so a bad line throws exactly as before, still before any write) and keep the underpaid ones
    const hits: {
      approvalDate: ReturnType<typeof dateTimeOffsetParseKeepWallClock>; reimburseId: string; reason: string; sku: string; fnsku: string; asin: string;
      currency: string; amount: number; quantity: number; actualCost: number;
    }[] = [];
    for (let count = 1; count < tabLines.length; count++) {
      const tabData = splitString(tabLines[count]!, '\t');
      const approvalDate = dateTimeOffsetParseKeepWallClock(listAt(tabData, dateIndex));
      const reimburseId = listAt(tabData, idIndex);
      const reason = listAt(tabData, reasonIndex);
      const sku = listAt(tabData, skuIndex);
      const fnsku = listAt(tabData, fnskuIndex);
      const asin = listAt(tabData, asinIndex);
      const currency = listAt(tabData, currencyIndex);
      const amount = tryParseDouble(listAt(tabData, amountIndex));
      const quantity = tryParseDouble(listAt(tabData, quantityIndex));

      if (reason.toLowerCase() !== 'reimbursement_reversal' && currency === tokCurrency) {
        const ship = shipByKey.get(keyOf(asin, fnsku, currency)!);
        if (ship) {
          const actualCost = ship.salesPrice - ship.estimatedFeesTotal;
          if (amount <= actualCost * 0.4) hits.push({ approvalDate, reimburseId, reason, sku, fnsku, asin, currency, amount, quantity, actualCost });
        }
      }
    }

    // Pass 2: the person's active rows for those ASINs, per batch, first row per FnSKU + ASIN
    const personId = token.personId.toLowerCase();
    const existingByKey = new Map<string, BackendUnderpaid>();
    for (const batch of inBatches([...new Set(hits.map((h) => h.asin))])) {
      firstBy(await this.get((b) => b.isActive === true && guidEq(b.personId, token.personId), // fix #5: active rows only
        and(eq(backendUnderpaid.personId, personId), eq(backendUnderpaid.isActive, true), inArray(backendUnderpaid.asin, batch))), (b) => keyOf(b.fnSKU, b.asin), existingByKey);
    }

    // Pass 3: update or insert, line by line as before
    for (const { approvalDate, reimburseId, reason, sku, fnsku, asin, currency, amount, quantity, actualCost } of hits) {
      const exist = existingByKey.get(keyOf(fnsku, asin)!);
      if (exist) {
        if (!updateEntities.some((u) => guidEq(u.id, exist.id))) {
          exist.reasonCode = reason;
          exist.reimbursedDate = approvalDate;
          exist.reimbursementId = reimburseId;
          exist.amountPerUnitReimbursed = amount;
          exist.amountPerUnitActual = actualCost;
          exist.reimbursedUnits = quantity;
          exist.currency = currency;
          exist.expectedAmount = (actualCost - amount) * quantity;
          updateEntities.push(exist);
        }
      } else {
        insertEntities.push(newBackendUnderpaid({
          id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku, fnSKU: fnsku, asin, highlightColor: 0,
          reasonCode: reason, reimbursedDate: approvalDate, reimbursementId: reimburseId, amountPerUnitReimbursed: amount,
          amountPerUnitActual: actualCost, reimbursedUnits: quantity, expectedAmount: (actualCost - amount) * quantity, currency,
          reimbursedAmount: 0, caseId: '', caseStatus: '',
        }));
      }
    }
    if (insertEntities.length > 0) await this.insertRange(insertEntities, token.personId);
    if (updateEntities.length > 0) await this.updateRange(updateEntities, token.personId);
  }
}
