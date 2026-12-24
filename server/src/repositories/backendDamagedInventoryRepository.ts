import { and, eq, inArray } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { dotnetTrim, isNullOrWhiteSpace, listAt, splitString } from '../common/dotnetString.js';
import { reportCountryToCurrency } from '../common/countryCurrency.js';
import { dateTimeOffsetParseKeepWallClock, tryParseInt } from '../common/dotnetParse.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendDamagedInventory, backendDisposedInventory, backendMissingInventory } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import {
  newBackendDamagedInventory, newBackendDisposedInventory, newBackendMissingInventory,
  type BackendDamagedInventory, type BackendDisposedInventory, type BackendMissingInventory, type PersonTokens,
} from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import { ASIN_BATCH, firstBy, keyOf, splitLines, stripQuoted, tokenCurrency } from './importSupport.js';
import { DAMAGE_CODE_FACTOR, applyValuation, isDamageCode, preOrderValue } from '../claims/valuation.js';
import type { Repositories } from './index.js';

/** ASINs per batch of the ledger import (shared with the other imports, see importSupport.ts). */
export { ASIN_BATCH };

/** BackendDamagedInventoryDatabase: the ledger-detail importer, which also feeds the Disposed and Missing tables. */
export class BackendDamagedInventoryRepository extends CommonRepository<BackendDamagedInventory> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendDamagedInventory, tableMeta.backendDamagedInventory, { now: deps.now });
  }

  /**
   * Ledger detail report; every cell is quoted and header names include the quotes. Routing by the Reason column (Amazon's 2025-2026 rules,
   * QUIRKS #57; the .NET code took every D, every M and 6/7/E/H/K/U):
   *   D with disposition SELLABLE -> Disposed, quantity = |Quantity|, unless the line belongs to one of the seller's own removal / disposal
   *     orders (RemovalOrdersRepository.sellerOrderMatcher). Expired and warehouse-damaged units Amazon may dispose of itself.
   *   M or 5 and unreconciled > 0 -> Missing, less the unreconciled found units (F, N) of the same FNSKU, oldest misplaced lines first.
   *   E, 6, 7, U and unreconciled > 0 -> Damaged (this table). H (customer-damaged) and K (defective) are not eligible.
   * Every claim is valued at the seller's cost (claims/valuation.ts); 6, 7 and U at a reduced share of it. EventDate is the line's date.
   * Receipts lines date the inbound shipments: a shipment's EventDate is its first receipt (the inbound claim window counts from it).
   * A line hitting a row already updated by an earlier line of the same file is skipped (first line wins) in all three tables (fix #8).
   * Misplaced / damaged rows an earlier import stored whose line Amazon has since reconciled (found or paid), or whose misplaced units found units
 * cancelled, are removed when they have no case (removeSettled).
 * Rows an earlier import stored that the rules above no longer claim (H / K, unsellable disposals, the seller's own disposals) are removed
   * when they have no case.
   * PARITY-QUIRK(48): see stripQuoted for the cell clean-up. An unknown Country throws and aborts the whole import (no partial writes).
   */
  async storeTabularData(tabularData: string, token: PersonTokens): Promise<void> {
    const tabLines = splitLines(tabularData);
    const headers = splitString(listAt(tabLines, 0), '\t', true);
    const dateIndex = headers.indexOf('"Date and Time"');
    const eventTypeIndex = headers.indexOf('"Event Type"');
    const referenceIndex = headers.indexOf('"Reference ID"');
    const fnSkuIndex = headers.indexOf('"FNSKU"');
    const asinIndex = headers.indexOf('"ASIN"');
    const quantityIndex = headers.indexOf('"Quantity"');
    const unrecQuantIndex = headers.indexOf('"Unreconciled Quantity"');
    const reasonIndex = headers.indexOf('"Reason"');
    const dispositionIndex = headers.indexOf('"Disposition"');
    const countryIndex = headers.indexOf('"Country"');
    const tokCurrency = tokenCurrency(token.region);
    const sellerOrder = await this.repos.removalOrders.sellerOrderMatcher(token.id);

    // Pass 1: read every line. Only the lines that will be stored are kept (small), and an unknown Country throws here, before any write.
    type Line = { kind: 'disposed' | 'missing' | 'damaged'; asin: string; fnSku: string; reference: string; date: Date; reason: string; disposition: string; qty: number; currency: string };
    const byAsin = new Map<string, Line[]>(); // in file order per ASIN; a row only ever matches lines of its own ASIN
    const foundByFnSku = new Map<string, number>(); // unreconciled found units (F, N) per FNSKU
    // misplaced / damaged lines Amazon has reconciled (found, or reimbursed): a row an earlier import stored for one of them is settled
    const settled = { missing: new Set<string>(), damaged: new Set<string>() };
    const firstReceipt = new Map<string, Date>(); // shipment id -> its first Receipts line
    for (let count = 1; count < tabLines.length; count++) {
      const tabData = splitString(tabLines[count]!, '\t');
      const rawDate = listAt(tabData, dateIndex);
      const date = dateTimeOffsetParseKeepWallClock(stripQuoted(rawDate));
      const referenceRaw = listAt(tabData, referenceIndex);
      const reference = !isNullOrWhiteSpace(referenceRaw) ? stripQuoted(referenceRaw) : '';
      const fnSku = stripQuoted(listAt(tabData, fnSkuIndex));
      const asin = stripQuoted(listAt(tabData, asinIndex));
      let quantity = tryParseInt(stripQuoted(listAt(tabData, quantityIndex)));
      const unrecQuant = tryParseInt(stripQuoted(listAt(tabData, unrecQuantIndex)));
      const reasonRaw = listAt(tabData, reasonIndex);
      const reason = !isNullOrWhiteSpace(reasonRaw) ? stripQuoted(reasonRaw) : '';
      const dispositionRaw = listAt(tabData, dispositionIndex);
      const disposition = !isNullOrWhiteSpace(dispositionRaw) ? stripQuoted(dispositionRaw) : '';
      const country = stripQuoted(listAt(tabData, countryIndex));
      const eventType = eventTypeIndex >= 0 ? stripQuoted(listAt(tabData, eventTypeIndex)) : '';

      if (eventType.toLowerCase() === 'receipts' && reference !== '') {
        const seen = firstReceipt.get(reference);
        if (!seen || date.getTime() < seen.getTime()) firstReceipt.set(reference, date);
        continue;
      }
      const dispUp = dotnetTrim(disposition.toUpperCase());
      let kind: Line['kind'] | null = null;
      if (reason === 'D' && dispUp === 'SELLABLE') {
        if (quantity < 0) quantity = quantity * -1;
        if (sellerOrder(fnSku, reference, date)) continue; // the seller's own disposal: not claimable
        kind = 'disposed';
      } else if ((reason === 'M' || reason === '5') && unrecQuant <= 0) {
        const key = keyOf(fnSku, asin, reference);
        if (key && reportCountryToCurrency(country) === tokCurrency) settled.missing.add(key);
        continue;
      } else if (isDamageCode(reason) && unrecQuant <= 0) {
        const key = keyOf(fnSku, asin, reference);
        if (key && reportCountryToCurrency(country) === tokCurrency) settled.damaged.add(key);
        continue;
      } else if ((reason === 'M' || reason === '5') && unrecQuant > 0) {
        kind = 'missing';
        quantity = unrecQuant;
      } else if ((reason === 'F' || reason === 'N') && unrecQuant > 0) {
        if (reportCountryToCurrency(country) === tokCurrency) foundByFnSku.set(fnSku, (foundByFnSku.get(fnSku) ?? 0) + unrecQuant);
        continue;
      } else if (isDamageCode(reason) && unrecQuant > 0) {
        kind = 'damaged';
        quantity = unrecQuant;
      }
      if (kind === null) continue;
      const currency = reportCountryToCurrency(country);
      if (currency !== tokCurrency) continue;
      const list = byAsin.get(asin) ?? byAsin.set(asin, []).get(asin)!;
      list.push({ kind, asin, fnSku, reference, date, reason, disposition, qty: quantity, currency });
    }

    // Found units cancel misplaced ones of the same FNSKU, oldest misplaced line first (a line brought to 0 is not claimed).
    if (foundByFnSku.size > 0) {
      const missing = [...byAsin.values()].flat().filter((l) => l.kind === 'missing').sort((a, b) => a.date.getTime() - b.date.getTime());
      for (const l of missing) {
        const left = foundByFnSku.get(l.fnSku) ?? 0;
        if (left <= 0) continue;
        const take = Math.min(left, l.qty);
        l.qty -= take;
        foundByFnSku.set(l.fnSku, left - take);
      }
    }

    const costs = await this.repos.productCosts.costIndex(token.id, token.region);
    const valueOf = (l: Line) => preOrderValue(costs.find(l.asin, l.fnSku), l.kind === 'damaged' ? DAMAGE_CODE_FACTOR[l.reason]! : 1, costs);

    // Pass 2: ASINs in batches. Each batch loads only its own existing rows (one query per table), stores, and lets them go,
    // so memory stays bounded however many rows a seller has (one query per line took hours).
    // Same answers as the per-line lookups: the FIRST match per key, from the DB state at the start of the call (rows written by this call
    // are not looked up again: a file with the same new key twice still inserts twice, as before).
    // (firstBy / keyOf: importSupport.ts; a row with an empty (null) key field never matched a report line, so it is left out of the map)
    const asins = [...byAsin.keys()];
    for (let b = 0; b < asins.length; b += ASIN_BATCH) {
      const batch = asins.slice(b, b + ASIN_BATCH);
      const existingBy = {
        disposed: firstBy(await this.repos.backendDisposedInventory.activeByPersonAsins(token.personId, batch), (a) => keyOf(a.fnSKU, a.asin, a.referenceId)),
        missing: firstBy(await this.repos.backendMissingInventory.activeByPersonAsins(token.personId, batch), (a) => keyOf(a.fnSKU, a.asin, a.referenceId)),
        damaged: firstBy(await this.get((a) => a.isActive === true && guidEq(a.personId, token.personId), // fix #5
          and(eq(backendDamagedInventory.personId, token.personId.toLowerCase()), inArray(backendDamagedInventory.asin, batch))), (a) => keyOf(a.fnSKU, a.asin, a.referenceId)),
      };
      const inserts = { disposed: [] as BackendDisposedInventory[], missing: [] as BackendMissingInventory[], damaged: [] as BackendDamagedInventory[] };
      const updates = { disposed: [] as BackendDisposedInventory[], missing: [] as BackendMissingInventory[], damaged: [] as BackendDamagedInventory[] };
      const updated = new Set<string>(); // fix #8: a line hitting a row an earlier line already updated is skipped (first line wins)
      const make = { disposed: newBackendDisposedInventory, missing: newBackendMissingInventory, damaged: newBackendDamagedInventory };

      for (const asin of batch) for (const l of byAsin.get(asin)!) {
        const existing = existingBy[l.kind].get(keyOf(l.fnSku, l.asin, l.reference)!);
        if (existing && l.kind === 'missing' && l.qty <= 0) { // found units cancelled it: settled like a reconciled line
          settled.missing.add(keyOf(l.fnSku, l.asin, l.reference)!);
          continue;
        }
        if (existing) {
          const id = `${l.kind}:${existing.id.toLowerCase()}`;
          if (updated.has(id)) continue;
          updated.add(id);
          existing.dateAndTime = l.date;
          existing.eventDate = l.date;
          existing.discrepancyUnits = l.qty;
          existing.reasonCode = l.reason;
          existing.referenceId = l.reference;
          existing.disposition = l.disposition;
          applyValuation(existing, existing.discrepancyUnits, valueOf(l));
          existing.currency = l.currency;
          (updates[l.kind] as typeof existing[]).push(existing);
        } else if (l.qty > 0) {
          const model = make[l.kind]({
            id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, highlightColor: 0, asin: l.asin, fnSKU: l.fnSku,
            dateAndTime: l.date, eventDate: l.date, referenceId: l.reference, reasonCode: l.reason, disposition: l.disposition, discrepancyUnits: l.qty, currency: l.currency,
          });
          applyValuation(model, model.discrepancyUnits, valueOf(l));
          (inserts[l.kind] as typeof model[]).push(model);
        }
      }

      await this.insertRange(inserts.damaged, token.personId);
      await this.updateRange(updates.damaged, token.personId);
      await this.repos.backendDisposedInventory.insertEntities(inserts.disposed, token.personId);
      await this.repos.backendDisposedInventory.updateEntities(updates.disposed, token.personId);
      await this.repos.backendMissingInventory.insertEntities(inserts.missing, token.personId);
      await this.repos.backendMissingInventory.updateEntities(updates.missing, token.personId);
    }

    await this.removeSettled(token, settled);
    await this.removeNoLongerClaimable(token, sellerOrder);
    await this.repos.backendShipments.setFirstReceipts(token, firstReceipt);
  }

  /**
   * Soft-deletes the token's misplaced / damaged rows without a case whose ledger line Amazon has since reconciled (found the units or paid for
   * them). The import only reads unreconciled lines, so before this such a row stayed an open claim with the value it was first given (BAR-U-EAT,
   * Dec 2026: 5 misplaced units Amazon had paid for on 11 and 13 December were still claimed). A row with a case stays: it is being worked on.
   */
  private async removeSettled(token: PersonTokens, settled: { missing: Set<string>; damaged: Set<string> }): Promise<void> {
    const tokenId = token.id.toLowerCase();
    const hit = (a: { fnSKU: string | null; asin: string | null; referenceId: string | null; caseId: string | null }, keys: Set<string>) =>
      isNullOrWhiteSpace(a.caseId) && keys.has(keyOf(a.fnSKU, a.asin, a.referenceId) ?? '');
    if (settled.damaged.size > 0) {
      for (const row of await this.get((a) => a.isActive === true && guidEq(a.personTokenId, token.id) && hit(a, settled.damaged),
        and(eq(backendDamagedInventory.personTokenId, tokenId), eq(backendDamagedInventory.isActive, true)))) await this.delete(row, token.personId);
    }
    if (settled.missing.size > 0) {
      for (const row of await this.repos.backendMissingInventory.getEntities((a) => a.isActive === true && guidEq(a.personTokenId, token.id) && hit(a, settled.missing),
        and(eq(backendMissingInventory.personTokenId, tokenId), eq(backendMissingInventory.isActive, true)))) await this.repos.backendMissingInventory.deleteEntity(row, token.personId);
    }
  }

  /** Soft-deletes the token's rows without a case that the current rules do not claim: damaged H / K, disposals that are not sellable or are the seller's own. */
  private async removeNoLongerClaimable(token: PersonTokens, sellerOrder: (fnSku: string, referenceId: string | null, day: Date | null) => boolean): Promise<void> {
    const tokenId = token.id.toLowerCase();
    const damaged = await this.get((a) => a.isActive === true && guidEq(a.personTokenId, token.id) && isNullOrWhiteSpace(a.caseId) && !isDamageCode(a.reasonCode ?? ''),
      and(eq(backendDamagedInventory.personTokenId, tokenId), eq(backendDamagedInventory.isActive, true)));
    for (const row of damaged) await this.delete(row, token.personId);
    const disposed = await this.repos.backendDisposedInventory.getEntities(
      (a) => a.isActive === true && guidEq(a.personTokenId, token.id) && isNullOrWhiteSpace(a.caseId)
        && (dotnetTrim((a.disposition ?? '').toUpperCase()) !== 'SELLABLE' || sellerOrder(a.fnSKU, a.referenceId, a.dateAndTime)),
      and(eq(backendDisposedInventory.personTokenId, tokenId), eq(backendDisposedInventory.isActive, true)));
    for (const row of disposed) await this.repos.backendDisposedInventory.deleteEntity(row, token.personId);
  }
}
