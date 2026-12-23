import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendFees } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendFees, type BackendFees, type PersonTokens } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import type { Repositories } from './index.js';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** BackendFeesDatabase */
export class BackendFeesRepository extends CommonRepository<BackendFees> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendFees, tableMeta.backendFees, { now: deps.now });
  }

  /**
   * Compares the fulfillment fee Amazon charges with the one the seller's measurements should cost, for every ASIN this person has an Actual
   * row for (QUIRKS #58): the Actual rows are first priced again on today's rate card, the charged fee is the fees report's fulfillment-only
   * fee (no referral fee), and the claim is the difference times the units sold in the claim window (90 days; never below 0).
   * Without Amazon's fulfillment fee (not in the file yet) an existing claim gets no amount and no new claim is made.
   * Only this person's rows are compared (fix #3). When two Amazon rows share a (ASIN, FnSKU), the second one is skipped for updates but still processed for inserts.
   */
  async fetchAndStoreData(token: PersonTokens): Promise<void> {
    const insertEntities: BackendFees[] = [];
    const updateEntities: BackendFees[] = [];
    const finalAll = (await this.repos.feeProtector.refreshActualFees(token.personId));
    const finalAmazon = finalAll.filter((a) => a.feeProtectorType === 'Amazon');
    const existingAll = await this.get(
      (a) => a.isActive === true && guidEq(a.personId, token.personId),
      and(eq(backendFees.personId, token.personId.toLowerCase()), eq(backendFees.isActive, true)),
    );

    for (const fee of finalAmazon) {
      const feeAct = finalAll.find((a) => a.asin === fee.asin && a.fnSKU === fee.fnSKU && a.feeProtectorType === 'Actual')
        ?? finalAll.find((a) => a.asin === fee.asin && a.feeProtectorType === 'Actual');
      if (!feeAct) continue;
      const charged = fee.fulfillmentFee;
      const diff = charged === null || feeAct.fees === null ? null : round2(charged - feeAct.fees);
      const expected = diff === null ? null : round2(Math.max(0, diff) * (fee.unitsSold ?? 0));
      const existing = existingAll.find((a) => a.asin === fee.asin && a.fnSKU === fee.fnSKU);
      if (existing) {
        if (!updateEntities.some((e) => guidEq(e.id, existing.id))) {
          existing.quantity = fee.unitsSold ?? 0.0;
          existing.chargedFee = charged;
          existing.actualFee = feeAct.fees;
          existing.differenceInFees = diff;
          existing.expectedAmount = expected;
          updateEntities.push(existing);
        }
      } else if (diff !== null && diff > 0) {
        insertEntities.push(newBackendFees({
          id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku: fee.sku, fnSKU: fee.fnSKU, asin: fee.asin,
          quantity: fee.unitsSold ?? 0.0, chargedFee: charged, actualFee: feeAct.fees, differenceInFees: diff,
          expectedAmount: expected, reimbursedAmount: 0, caseId: '', caseStatus: '',
        }));
      }
    }
    if (insertEntities.length > 0) await this.insertRange(insertEntities, token.personId);
    if (updateEntities.length > 0) await this.updateRange(updateEntities, token.personId);
  }
}
