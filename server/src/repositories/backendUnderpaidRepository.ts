import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { isNullOrWhiteSpace, listAt, splitString } from '../common/dotnetString.js';
import { dateTimeOffsetParseKeepWallClock, tryParseDouble } from '../common/dotnetParse.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendUnderpaid } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendUnderpaid, type BackendUnderpaid, type PersonTokens } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import { firstBy, keyOf, splitLines, tokenCurrency } from './importSupport.js';
import { postOrderValue, preOrderValue, type UnitValuation } from '../claims/valuation.js';

/** Reimbursement reasons for units lost or damaged before a customer order: owed the seller's cost. */
export const PRE_ORDER_REASONS: ReadonlySet<string> = new Set(['lost_warehouse', 'damaged_warehouse', 'lost_inbound', 'damaged_inbound', 'removal_order_lost', 'removal_order_damaged']);
/** Customer-side reasons: owed the sale price minus fees. */
export const POST_ORDER_REASONS: ReadonlySet<string> = new Set(['customerreturn', 'customerserviceissue']);
/** a payment this much below what is owed still counts as paid (rounding, currency) */
export const UNDERPAID_TOLERANCE = 0.02;
/** and the shortfall over the whole payment ((owed - paid) x units) must be at least this, in the token's currency (spec US-12): smaller ones are not worth a case */
export const UNDERPAID_MIN_SHORTFALL = 1;
import type { Repositories } from './index.js';

/** BackendUnderpaidDatabase */
export class BackendUnderpaidRepository extends CommonRepository<BackendUnderpaid> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendUnderpaid, tableMeta.backendUnderpaid, { now: deps.now });
  }

  /**
   * FBA reimbursements report (QUIRKS #57; the .NET rule was "paid at most 40% of sale price - fees"). A payment is underpaid when the amount
   * per unit is below what Amazon owes, less a 2% tolerance (UNDERPAID_TOLERANCE), and short by at least 1 in all (UNDERPAID_MIN_SHORTFALL):
   *   units lost or damaged before an order (PRE_ORDER_REASONS): the seller's cost (Product costs); no cost entered: not judged
   *   customer-side reasons (POST_ORDER_REASONS): sale price - fees of the first matching BackendShipmentItems row (ASIN + FnSKU + currency)
   * A payment Amazon reversed (a Reimbursement_Reversal naming it in original-reimbursement-id) is not judged, nor a unit that was already
   * unsellable (condition) or any other reason. One row per reimbursement id (was one per FnSKU + ASIN, so later payments were never looked
   * at). A row a previous import flagged that is no longer underpaid is removed when it has no case. EventDate is the approval date
   * (the dispute window counts from the payment).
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
    const conditionIndex = headers.indexOf('condition');
    const amountIndex = headers.indexOf('amount-per-unit');
    const quantityIndex = headers.indexOf('quantity-reimbursed-total');
    const currencyIndex = headers.indexOf('currency-unit');
    const originalIdIndex = headers.indexOf('original-reimbursement-id');

    const shipByKey = firstBy(await this.repos.backendShipmentItems.getActiveForPerson(token.personId), (a) => keyOf(a.asin, a.fnSKU, a.currency));
    const costs = await this.repos.productCosts.costIndex(token.id, token.region);

    // Pass 1: parse every line (a bad line throws before any write); reversals first name the payments they cancel
    type Hit = { approvalDate: Date; reimburseId: string; reason: string; sku: string; fnsku: string; asin: string; currency: string; amount: number; quantity: number; owed: UnitValuation };
    const parsed: { approvalDate: Date; reimburseId: string; reason: string; sku: string; fnsku: string; asin: string; currency: string; amount: number; quantity: number; condition: string }[] = [];
    const reversed = new Set<string>();
    for (let count = 1; count < tabLines.length; count++) {
      const tabData = splitString(tabLines[count]!, '\t');
      const row = {
        approvalDate: dateTimeOffsetParseKeepWallClock(listAt(tabData, dateIndex)), reimburseId: listAt(tabData, idIndex), reason: listAt(tabData, reasonIndex),
        sku: listAt(tabData, skuIndex), fnsku: listAt(tabData, fnskuIndex), asin: listAt(tabData, asinIndex), currency: listAt(tabData, currencyIndex),
        amount: tryParseDouble(listAt(tabData, amountIndex)), quantity: tryParseDouble(listAt(tabData, quantityIndex)),
        condition: conditionIndex >= 0 ? listAt(tabData, conditionIndex) : '',
      };
      if (row.reason.toLowerCase() === 'reimbursement_reversal') {
        const orig = originalIdIndex >= 0 ? listAt(tabData, originalIdIndex).trim() : '';
        if (orig !== '') reversed.add(orig);
        continue;
      }
      parsed.push(row);
    }

    const judged = new Set<string>(); // the reimbursement ids looked at in this file
    const hits: Hit[] = [];
    for (const r of parsed) {
      if (r.currency !== tokCurrency || reversed.has(r.reimburseId) || /unsellable/i.test(r.condition)) continue;
      const reason = r.reason.toLowerCase();
      let owed: UnitValuation;
      if (PRE_ORDER_REASONS.has(reason)) owed = preOrderValue(costs.find(r.asin, r.fnsku, r.sku), 1, costs);
      else if (POST_ORDER_REASONS.has(reason)) owed = postOrderValue(shipByKey.get(keyOf(r.asin, r.fnsku, r.currency)!), token.region);
      else continue;
      if (owed.unitValue === null) continue; // nothing to compare with
      judged.add(r.reimburseId);
      const short = (owed.unitValue - r.amount) * (Number.isFinite(r.quantity) && r.quantity > 0 ? r.quantity : 1);
      if (r.amount < owed.unitValue * (1 - UNDERPAID_TOLERANCE) && short >= UNDERPAID_MIN_SHORTFALL - 1e-9) hits.push({ ...r, owed });
    }

    // Pass 2: the token's active rows, first row per reimbursement id
    const existingById = new Map<string, BackendUnderpaid>();
    const active = await this.get((b) => b.isActive === true && guidEq(b.personTokenId, token.id), // fix #5: active rows only
      and(eq(backendUnderpaid.personTokenId, token.id.toLowerCase()), eq(backendUnderpaid.isActive, true)));
    for (const b of active) if (b.reimbursementId && !existingById.has(b.reimbursementId)) existingById.set(b.reimbursementId, b);

    // Pass 3: update or insert
    const updateEntities: BackendUnderpaid[] = [];
    const insertEntities: BackendUnderpaid[] = [];
    const hitIds = new Set<string>();
    for (const h of hits) {
      if (hitIds.has(h.reimburseId)) continue; // one row per payment
      hitIds.add(h.reimburseId);
      const owedPerUnit = h.owed.unitValue!;
      const fill = (row: BackendUnderpaid) => {
        row.sku = h.sku; row.fnSKU = h.fnsku; row.asin = h.asin;
        row.reasonCode = h.reason;
        row.reimbursedDate = h.approvalDate;
        row.eventDate = h.approvalDate;
        row.reimbursementId = h.reimburseId;
        row.amountPerUnitReimbursed = h.amount;
        row.amountPerUnitActual = owedPerUnit;
        row.reimbursedUnits = h.quantity;
        row.currency = h.currency;
        row.unitValue = owedPerUnit;
        row.valuationBasis = h.owed.basis;
        row.expectedAmount = (owedPerUnit - h.amount) * h.quantity;
        return row;
      };
      const exist = existingById.get(h.reimburseId);
      if (exist) updateEntities.push(fill(exist));
      else insertEntities.push(fill(newBackendUnderpaid({
        id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, highlightColor: 0, reimbursedAmount: 0, caseId: '', caseStatus: '',
      })));
    }
    if (insertEntities.length > 0) await this.insertRange(insertEntities, token.personId);
    if (updateEntities.length > 0) await this.updateRange(updateEntities, token.personId);

    // a payment this file shows (judged, or reversed) that is not underpaid any more: its old row goes, unless a case was filed
    const inFile = new Set(parsed.map((p) => p.reimburseId));
    for (const b of active) {
      const id = b.reimbursementId ?? '';
      if (id === '' || hitIds.has(id) || !isNullOrWhiteSpace(b.caseId)) continue;
      if (judged.has(id) || reversed.has(id) || inFile.has(id)) await this.delete(b, token.personId);
    }
  }
}
