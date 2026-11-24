import { eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { listAt, splitString } from '../common/dotnetString.js';
import { dateTimeOffsetParseKeepWallClock, tryParseDouble } from '../common/dotnetParse.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendUnderpaid } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendUnderpaid, type BackendUnderpaid, type PersonTokens } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import { splitLines, tokenCurrency } from './importSupport.js';
import type { Repositories } from './index.js';

/** BackendUnderpaidDatabase */
export class BackendUnderpaidRepository extends CommonRepository<BackendUnderpaid> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendUnderpaid, tableMeta.backendUnderpaid, { now: deps.now });
  }

  /**
   * FBA reimbursements report. A row counts as underpaid when the reimbursed amount per unit is at most 40% of (SalesPrice - EstimatedFeesTotal) of the
   * first matching BackendShipmentItems row (ASIN + FnSKU + currency). The existing-row lookup has no IsActive filter, so Update() resurrects
   * soft-deleted rows (PARITY-QUIRK 4).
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
    const shipItems = await this.repos.backendShipmentItems.getActiveForPerson(token.personId);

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
        const ship = shipItems.find((a) => a.asin === asin && a.fnSKU === fnsku && a.currency === currency);
        if (ship) {
          const actualCost = ship.salesPrice - ship.estimatedFeesTotal;
          if (amount <= actualCost * 0.4) {
            const exist = (await this.get((b) => b.isActive === true && b.fnSKU === fnsku && b.asin === asin && guidEq(b.personId, token.personId), eq(backendUnderpaid.personId, token.personId.toLowerCase())))[0]; // fix #5: active rows only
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
        }
      }
    }
    if (insertEntities.length > 0) await this.insertRange(insertEntities, token.personId);
    if (updateEntities.length > 0) await this.updateRange(updateEntities, token.personId);
  }
}
