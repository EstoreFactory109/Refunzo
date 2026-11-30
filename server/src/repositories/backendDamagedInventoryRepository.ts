import { and, eq, inArray } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { dotnetTrim, isNullOrWhiteSpace, listAt, splitString } from '../common/dotnetString.js';
import { reportCountryToCurrency } from '../common/countryCurrency.js';
import { dateTimeOffsetParseKeepWallClock, tryParseInt } from '../common/dotnetParse.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendDamagedInventory } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import {
  newBackendDamagedInventory, newBackendDisposedInventory, newBackendMissingInventory,
  type BackendDamagedInventory, type BackendDisposedInventory, type BackendMissingInventory, type PersonTokens,
} from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import { nMul, splitLines, stripQuoted, tokenCurrency } from './importSupport.js';
import type { Repositories } from './index.js';

/** ASINs per batch of the ledger import: bounds memory (only these ASINs' rows are loaded) and keeps queries few. */
export const ASIN_BATCH = 500;

/** BackendDamagedInventoryDatabase: the ledger-detail importer, which also feeds the Disposed and Missing tables. */
export class BackendDamagedInventoryRepository extends CommonRepository<BackendDamagedInventory> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendDamagedInventory, tableMeta.backendDamagedInventory, { now: deps.now });
  }

  /**
   * Ledger detail report; every cell is quoted and header names include the quotes. Routing by the Reason column:
   *   D (+ disposition SELLABLE/WAREHOUSE_DAMAGED/EXPIRED) -> Disposed, quantity = |Quantity|
   *   M and unreconciled > 0 -> Missing;  6/7/E/H/K/U and unreconciled > 0 -> Damaged (this table).
   * A line hitting a row already updated by an earlier line of the same file is skipped (first line wins) in all three tables (fix #8).
   * PARITY-QUIRK(48): see stripQuoted for the cell clean-up. An unknown Country throws and aborts the whole import (no partial writes).
   */
  async storeTabularData(tabularData: string, token: PersonTokens): Promise<void> {
    const tabLines = splitLines(tabularData);
    const headers = splitString(listAt(tabLines, 0), '\t', true);
    const dateIndex = headers.indexOf('"Date and Time"');
    const referenceIndex = headers.indexOf('"Reference ID"');
    const fnSkuIndex = headers.indexOf('"FNSKU"');
    const asinIndex = headers.indexOf('"ASIN"');
    const quantityIndex = headers.indexOf('"Quantity"');
    const unrecQuantIndex = headers.indexOf('"Unreconciled Quantity"');
    const reasonIndex = headers.indexOf('"Reason"');
    const dispositionIndex = headers.indexOf('"Disposition"');
    const countryIndex = headers.indexOf('"Country"');
    const tokCurrency = tokenCurrency(token.region);

    // Pass 1: read every line. Only the lines that will be stored are kept (small), and an unknown Country throws here, before any write.
    type Line = { kind: 'disposed' | 'missing' | 'damaged'; asin: string; fnSku: string; reference: string; date: Date; reason: string; disposition: string; qty: number; currency: string };
    const byAsin = new Map<string, Line[]>(); // in file order per ASIN; a row only ever matches lines of its own ASIN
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

      const dispUp = dotnetTrim(disposition.toUpperCase());
      let kind: Line['kind'] | null = null;
      if (reason === 'D' && (dispUp === 'SELLABLE' || dispUp === 'WAREHOUSE_DAMAGED' || dispUp === 'EXPIRED')) {
        if (quantity < 0) quantity = quantity * -1;
        kind = 'disposed';
      } else if (reason === 'M' && unrecQuant > 0) {
        kind = 'missing';
        quantity = unrecQuant;
      } else if (['6', '7', 'E', 'H', 'K', 'U'].includes(reason) && unrecQuant > 0) {
        kind = 'damaged';
        quantity = unrecQuant;
      }
      if (kind === null) continue;
      const currency = reportCountryToCurrency(country);
      if (currency !== tokCurrency) continue;
      const list = byAsin.get(asin) ?? byAsin.set(asin, []).get(asin)!;
      list.push({ kind, asin, fnSku, reference, date, reason, disposition, qty: quantity, currency });
    }

    // Pass 2: ASINs in batches. Each batch loads only its own existing rows and shipment items (one query per table), stores, and lets them go,
    // so memory stays bounded however many rows a seller has (one query per line, and a scan of every shipment item per line, took hours).
    // Same answers as the per-line lookups: the FIRST match per key, from the DB state at the start of the call (rows written by this call
    // are not looked up again: a file with the same new key twice still inserts twice, as before).
    const firstBy = <T>(rows: T[], key: (r: T) => string | null) => { const m = new Map<string, T>(); for (const r of rows) { const k = key(r); if (k !== null && !m.has(k)) m.set(k, r); } return m; };
    // a row with an empty (null) key field never matched a report line (null !== string), so it is left out of the map
    const key3 = (x: string | null | undefined, y: string | null | undefined, z: string | null | undefined) =>
      (typeof x === 'string' && typeof y === 'string' && typeof z === 'string' ? `${x}\u0000${y}\u0000${z}` : null);
    const asins = [...byAsin.keys()];
    for (let b = 0; b < asins.length; b += ASIN_BATCH) {
      const batch = asins.slice(b, b + ASIN_BATCH);
      const shipByKey = firstBy(await this.repos.backendShipmentItems.getActiveForPersonAsins(token.personId, batch), (a) => key3(a.asin, a.fnSKU, a.currency));
      const existingBy = {
        disposed: firstBy(await this.repos.backendDisposedInventory.activeByPersonAsins(token.personId, batch), (a) => key3(a.fnSKU, a.asin, a.referenceId)),
        missing: firstBy(await this.repos.backendMissingInventory.activeByPersonAsins(token.personId, batch), (a) => key3(a.fnSKU, a.asin, a.referenceId)),
        damaged: firstBy(await this.get((a) => a.isActive === true && guidEq(a.personId, token.personId), // fix #5
          and(eq(backendDamagedInventory.personId, token.personId.toLowerCase()), inArray(backendDamagedInventory.asin, batch))), (a) => key3(a.fnSKU, a.asin, a.referenceId)),
      };
      const inserts = { disposed: [] as BackendDisposedInventory[], missing: [] as BackendMissingInventory[], damaged: [] as BackendDamagedInventory[] };
      const updates = { disposed: [] as BackendDisposedInventory[], missing: [] as BackendMissingInventory[], damaged: [] as BackendDamagedInventory[] };
      const updated = new Set<string>(); // fix #8: a line hitting a row an earlier line already updated is skipped (first line wins)
      const make = { disposed: newBackendDisposedInventory, missing: newBackendMissingInventory, damaged: newBackendDamagedInventory };

      for (const asin of batch) for (const l of byAsin.get(asin)!) {
        const existing = existingBy[l.kind].get(key3(l.fnSku, l.asin, l.reference)!);
        const ship = shipByKey.get(key3(l.asin, l.fnSku, l.currency)!); // fix #9: FnSKU too
        if (existing) {
          const id = `${l.kind}:${existing.id.toLowerCase()}`;
          if (updated.has(id)) continue;
          updated.add(id);
          existing.dateAndTime = l.date;
          existing.discrepancyUnits = l.qty;
          existing.reasonCode = l.reason;
          existing.referenceId = l.reference;
          existing.disposition = l.disposition;
          if (ship) existing.expectedAmount = nMul(existing.discrepancyUnits, ship.salesPrice - ship.estimatedFeesTotal);
          existing.currency = l.currency;
          (updates[l.kind] as typeof existing[]).push(existing);
        } else {
          const model = make[l.kind]({
            id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, highlightColor: 0, asin: l.asin, fnSKU: l.fnSku,
            dateAndTime: l.date, referenceId: l.reference, reasonCode: l.reason, disposition: l.disposition, discrepancyUnits: l.qty, currency: l.currency,
          });
          if (ship) model.expectedAmount = nMul(model.discrepancyUnits, ship.salesPrice - ship.estimatedFeesTotal);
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
  }
}
