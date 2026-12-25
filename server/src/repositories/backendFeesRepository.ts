import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendFees } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendFees, type BackendFees, type PersonTokens } from '../db/schema/entities.js';
import { feeUnitsDays } from '../claims/claimRules.js';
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
   * What Amazon already refunded itself after re-measuring the product (fee_credit events on the window's orders, QUIRKS #60) is kept in
   * CreditedAmount and taken off the claim. The charged fee is today's, so after a re-measurement the difference is already smaller and
   * taking the credits off as well can only under-claim, never over-claim.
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

    // credits per (token, SKU) over the fee claim window, read once per token
    const since = new Date(this.nowFn().getTime() - feeUnitsDays(token.region) * 86_400_000);
    const credits = new Map<string, number>();
    for (const tok of new Set(finalAmazon.map((a) => a.personTokenId.toLowerCase()))) {
      for (const [sku, amount] of await this.repos.returnEvents.feeCreditsBySku(tok, since)) credits.set(`${tok}|${sku}`, amount);
    }

    for (const fee of finalAmazon) {
      const feeAct = finalAll.find((a) => a.asin === fee.asin && a.fnSKU === fee.fnSKU && a.feeProtectorType === 'Actual')
        ?? finalAll.find((a) => a.asin === fee.asin && a.feeProtectorType === 'Actual');
      if (!feeAct) continue;
      const charged = fee.fulfillmentFee;
      const diff = charged === null || feeAct.fees === null ? null : round2(charged - feeAct.fees);
      const credited = Math.max(0, credits.get(`${fee.personTokenId.toLowerCase()}|${fee.sku}`) ?? 0);
      const expected = diff === null ? null : round2(Math.max(0, Math.max(0, diff) * (fee.unitsSold ?? 0) - credited));
      const existing = existingAll.find((a) => a.asin === fee.asin && a.fnSKU === fee.fnSKU);
      if (existing) {
        if (!updateEntities.some((e) => guidEq(e.id, existing.id))) {
          existing.quantity = fee.unitsSold ?? 0.0;
          existing.chargedFee = charged;
          existing.actualFee = feeAct.fees;
          existing.differenceInFees = diff;
          existing.creditedAmount = round2(credited);
          existing.expectedAmount = expected;
          updateEntities.push(existing);
        }
      } else if (diff !== null && diff > 0) {
        insertEntities.push(newBackendFees({
          id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku: fee.sku, fnSKU: fee.fnSKU, asin: fee.asin,
          quantity: fee.unitsSold ?? 0.0, chargedFee: charged, actualFee: feeAct.fees, differenceInFees: diff, creditedAmount: round2(credited),
          expectedAmount: expected, reimbursedAmount: 0, caseId: '', caseStatus: '',
        }));
      }
    }
    if (insertEntities.length > 0) await this.insertRange(insertEntities, token.personId);
    if (updateEntities.length > 0) await this.updateRange(updateEntities, token.personId);
  }
}
