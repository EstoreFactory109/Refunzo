import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendFees } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendFees, type BackendFees, type PersonTokens } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import { nMul, nSub } from './importSupport.js';
import type { Repositories } from './index.js';

/** BackendFeesDatabase */
export class BackendFeesRepository extends CommonRepository<BackendFees> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendFees, tableMeta.backendFees, { now: deps.now });
  }

  /**
   * Compares the Amazon fee row with the Actual one for every ASIN this person has an Actual row for.
   * Only this person's rows are compared (fix #3: the original also processed other tenants' Amazon rows for the same ASIN). When two Amazon rows share a (ASIN, FnSKU), the second one is skipped for updates but still processed for inserts.
   */
  async fetchAndStoreData(token: PersonTokens): Promise<void> {
    const insertEntities: BackendFees[] = [];
    const updateEntities: BackendFees[] = [];
    const allFees = await this.repos.feeProtector.getAllByPersonId(token.personId);
    const actuals = allFees.filter((a) => a.feeProtectorType === 'Actual');
    const asins = actuals.map((a) => a.asin);
    const finalAll = await this.repos.feeProtector.getAllByASINs(asins, token.personId);
    const finalAmazon = finalAll.filter((a) => a.feeProtectorType === 'Amazon');

    for (const fee of finalAmazon) {
      const feeAct = finalAll.find((a) => a.asin === fee.asin && a.feeProtectorType === 'Actual');
      if (feeAct) {
        const existing = (await this.get(
          (a) => a.isActive === true && a.asin === fee.asin && a.fnSKU === fee.fnSKU && guidEq(a.personId, token.personId),
          and(eq(backendFees.personId, token.personId.toLowerCase()), eq(backendFees.asin, fee.asin), eq(backendFees.isActive, true)),
        ))[0];
        if (existing) {
          if (!updateEntities.some((e) => guidEq(e.id, existing.id))) {
            existing.quantity = fee.unitsSold ?? 0.0;
            existing.chargedFee = fee.fees;
            existing.actualFee = feeAct.fees;
            existing.differenceInFees = nSub(fee.fees, feeAct.fees);
            existing.expectedAmount = nMul(nSub(fee.fees, feeAct.fees), fee.unitsSold);
            updateEntities.push(existing);
          }
        } else {
          insertEntities.push(newBackendFees({
            id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, sku: fee.sku, fnSKU: fee.fnSKU, asin: fee.asin,
            quantity: fee.unitsSold ?? 0.0, chargedFee: fee.fees, actualFee: feeAct.fees, differenceInFees: nSub(fee.fees, feeAct.fees),
            expectedAmount: nMul(nSub(fee.fees, feeAct.fees), fee.unitsSold), reimbursedAmount: 0, caseId: '', caseStatus: '',
          }));
        }
      }
    }
    if (insertEntities.length > 0) await this.insertRange(insertEntities, token.personId);
    if (updateEntities.length > 0) await this.updateRange(updateEntities, token.personId);
  }
}
