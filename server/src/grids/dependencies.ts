/** The tables each cached list is built from (see the SQL / lookups of the repository method behind it). A write to any of them invalidates that list's cache. */
import type { Dependency } from '../cache/gridCache.js';

const person = (table: string): Dependency => ({ table, per: 'person' });
const global = (table: string): Dependency => ({ table, per: 'global' });

export const SHIPMENTS_DEPS: Dependency[] = [person('AllShipments'), person('ShipmentItems'), person('ShipmentAdjustments'), person('BackendShipments'), global('AmazonRegions')];
export const FEES_DEPS: Dependency[] = [person('FeeProtector'), person('ListingItems')];
export const CASES_DEPS: Dependency[] = [
  person('BackendShipments'), person('BackendLostInventory'), person('BackendDamagedInventory'), person('BackendDisposedInventory'), person('BackendMissingInventory'),
  person('BackendUnderpaid'), person('BackendFees'), person('BackendOtherClaims'), global('AmazonRegions'),
];
export const REPORTS_DEPS: Dependency[] = [person('Reports'), person('PersonTokens')];

/** Back office: the reconciliation lists are paged by SQL (grids/sqlPaged.ts) and not cached: a page costs three small queries. */
