/** The tables each cached list is built from (see the SQL / lookups of the repository method behind it). A write to any of them invalidates that list's cache. */
import type { Dependency } from '../cache/gridCache.js';

const person = (table: string): Dependency => ({ table, per: 'person' });
const global = (table: string): Dependency => ({ table, per: 'global' });

export const SHIPMENTS_DEPS: Dependency[] = [person('AllShipments'), person('ShipmentItems'), person('ShipmentAdjustments'), person('BackendShipments'), global('AmazonRegions')];
export const FEES_DEPS: Dependency[] = [person('FeeProtector'), person('ListingItems')];
export const CASES_DEPS: Dependency[] = [
  person('BackendShipments'), person('BackendLostInventory'), person('BackendDamagedInventory'), person('BackendDisposedInventory'), person('BackendMissingInventory'),
  person('BackendUnderpaid'), person('BackendFees'), global('AmazonRegions'),
];
export const REPORTS_DEPS: Dependency[] = [person('Reports'), person('PersonTokens')];

/** Back office: the lists span clients, so they depend on the WHOLE table (any client's write moves the counter). */
const adminGlobal = (...tables: string[]): Dependency[] => tables.map((table) => global(table));
export const ADMIN_RECONCILIATION_DEPS: Record<string, Dependency[]> = {
  lostinventory: adminGlobal('BackendLostInventory'),
  damagedinventory: adminGlobal('BackendDamagedInventory'),
  disposedinventory: adminGlobal('BackendDisposedInventory'),
  missinginventory: adminGlobal('BackendMissingInventory'),
  underpaid: adminGlobal('BackendUnderpaid'),
  fees: adminGlobal('BackendFees'),
  shipment: adminGlobal('BackendShipments', 'ShipmentUploads', 'AmazonRegions'),
};
