import { eq } from 'drizzle-orm';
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

    const updateEntities: BackendDamagedInventory[] = [];
    const insertEntities: BackendDamagedInventory[] = [];
    const updateDisposed: BackendDisposedInventory[] = [];
    const insertDisposed: BackendDisposedInventory[] = [];
    const updateMissing: BackendMissingInventory[] = [];
    const insertMissing: BackendMissingInventory[] = [];
    const shipItems = await this.repos.backendShipmentItems.getActiveForPerson(token.personId);
    // Lookups in memory, loaded once per call (a big seller's ledger has hundreds of thousands of lines: one query and one scan of every
    // shipment item per line took hours). Same answers as the per-line lookups: the FIRST match, and the DB state at the start of the call.
    // a row with an empty (null) key field never matched a report line (null !== string), so it is left out of the map
    const firstBy = <T>(rows: T[], key: (r: T) => string | null) => { const m = new Map<string, T>(); for (const r of rows) { const k = key(r); if (k !== null && !m.has(k)) m.set(k, r); } return m; };
    const key3 = (x: string | null | undefined, y: string | null | undefined, z: string | null | undefined) =>
      (typeof x === 'string' && typeof y === 'string' && typeof z === 'string' ? `${x}\u0000${y}\u0000${z}` : null);
    const shipByKey = firstBy(shipItems, (a) => key3(a.asin, a.fnSKU, a.currency));
    const rowKey = key3;
    const disposedByKey = firstBy(await this.repos.backendDisposedInventory.activeByPerson(token.personId), (a) => rowKey(a.fnSKU, a.asin, a.referenceId));
    const missingByKey = firstBy(await this.repos.backendMissingInventory.activeByPerson(token.personId), (a) => rowKey(a.fnSKU, a.asin, a.referenceId));
    const damagedByKey = firstBy(await this.get((a) => a.isActive === true && guidEq(a.personId, token.personId), eq(backendDamagedInventory.personId, token.personId.toLowerCase())),
      (a) => rowKey(a.fnSKU, a.asin, a.referenceId)); // fix #5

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
      if (reason === 'D' && (dispUp === 'SELLABLE' || dispUp === 'WAREHOUSE_DAMAGED' || dispUp === 'EXPIRED')) {
        if (quantity < 0) quantity = quantity * -1;
        const finalQuantity = quantity;
        const currency = reportCountryToCurrency(country);
        if (currency === tokCurrency) {
          const existing = disposedByKey.get(rowKey(fnSku, asin, reference)!);
          const ship = shipByKey.get(key3(asin, fnSku, currency)!); // fix #9: FnSKU too
          if (existing) {
            if (!updateDisposed.some((e) => guidEq(e.id, existing.id))) { // fix #8: the disposed list (was the damaged one)
              existing.dateAndTime = date;
              existing.discrepancyUnits = finalQuantity;
              existing.reasonCode = reason;
              existing.referenceId = reference;
              existing.disposition = disposition;
              if (ship) existing.expectedAmount = nMul(existing.discrepancyUnits, ship.salesPrice - ship.estimatedFeesTotal);
              existing.currency = currency;
              updateDisposed.push(existing);
            }
          } else {
            const model = newBackendDisposedInventory({
              id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, highlightColor: 0, asin, fnSKU: fnSku,
              dateAndTime: date, referenceId: reference, reasonCode: reason, disposition, discrepancyUnits: finalQuantity, currency,
            });
            if (ship) model.expectedAmount = nMul(model.discrepancyUnits, ship.salesPrice - ship.estimatedFeesTotal);
            insertDisposed.push(model);
          }
        }
      } else if (reason === 'M' && unrecQuant > 0) {
        const finalQuantity = unrecQuant;
        const currency = reportCountryToCurrency(country);
        if (currency === tokCurrency) {
          const existing = missingByKey.get(rowKey(fnSku, asin, reference)!);
          const ship = shipByKey.get(key3(asin, fnSku, currency)!); // fix #9: FnSKU too
          if (existing) {
            if (!updateMissing.some((e) => guidEq(e.id, existing.id))) { // fix #8: the missing list (was the damaged one)
              existing.dateAndTime = date;
              existing.discrepancyUnits = finalQuantity;
              existing.reasonCode = reason;
              existing.referenceId = reference;
              existing.disposition = disposition;
              if (ship) existing.expectedAmount = nMul(existing.discrepancyUnits, ship.salesPrice - ship.estimatedFeesTotal);
              existing.currency = currency;
              updateMissing.push(existing);
            }
          } else {
            const model = newBackendMissingInventory({
              id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, highlightColor: 0, asin, fnSKU: fnSku,
              dateAndTime: date, referenceId: reference, reasonCode: reason, disposition, discrepancyUnits: finalQuantity, currency,
            });
            if (ship) model.expectedAmount = nMul(model.discrepancyUnits, ship.salesPrice - ship.estimatedFeesTotal);
            insertMissing.push(model);
          }
        }
      } else if (['6', '7', 'E', 'H', 'K', 'U'].includes(reason) && unrecQuant > 0) {
        const finalQuantity = unrecQuant;
        const currency = reportCountryToCurrency(country);
        if (currency === tokCurrency) {
          const existing = damagedByKey.get(rowKey(fnSku, asin, reference)!);
          const ship = shipByKey.get(key3(asin, fnSku, currency)!); // fix #9: FnSKU too
          if (existing) {
            if (!updateEntities.some((e) => guidEq(e.id, existing.id))) {
              existing.dateAndTime = date;
              existing.discrepancyUnits = finalQuantity;
              existing.reasonCode = reason;
              existing.referenceId = reference;
              existing.disposition = disposition;
              if (ship) existing.expectedAmount = nMul(existing.discrepancyUnits, ship.salesPrice - ship.estimatedFeesTotal);
              existing.currency = currency;
              updateEntities.push(existing);
            }
          } else {
            const model = newBackendDamagedInventory({
              id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, highlightColor: 0, asin, fnSKU: fnSku,
              dateAndTime: date, referenceId: reference, reasonCode: reason, disposition, discrepancyUnits: finalQuantity, currency,
            });
            if (ship) model.expectedAmount = nMul(model.discrepancyUnits, ship.salesPrice - ship.estimatedFeesTotal);
            insertEntities.push(model);
          }
        }
      }
    }

    await this.insertRange(insertEntities, token.personId);
    await this.updateRange(updateEntities, token.personId);
    await this.repos.backendDisposedInventory.insertEntities(insertDisposed, token.personId);
    await this.repos.backendDisposedInventory.updateEntities(updateDisposed, token.personId);
    await this.repos.backendMissingInventory.insertEntities(insertMissing, token.personId);
    await this.repos.backendMissingInventory.updateEntities(updateMissing, token.personId);
  }
}
