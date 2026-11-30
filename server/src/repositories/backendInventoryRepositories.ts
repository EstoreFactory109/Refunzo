import { and, eq } from 'drizzle-orm';
import { guidEq } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendDisposedInventory, backendMissingInventory } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import type { BackendDisposedInventory, BackendMissingInventory } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';
import type { SQL } from 'drizzle-orm';

/** BackendDisposedInventoryDatabase: thin wrapper, all logic lives in BackendDamagedInventoryRepository. */
export class BackendDisposedInventoryRepository extends CommonRepository<BackendDisposedInventory> {
  constructor(deps: RepoDeps) { super(deps.db, backendDisposedInventory, tableMeta.backendDisposedInventory, { now: deps.now }); }
  getEntities(where: (e: BackendDisposedInventory) => boolean, prefilter?: SQL) { return this.get(where, prefilter); }
  updateEntities(entities: BackendDisposedInventory[], personId: string) { return this.updateRange(entities, personId); }
  insertEntities(entities: BackendDisposedInventory[], personId: string) { return this.insertRange(entities, personId); }
  /** `a.PersonId == personId && a.FnSKU == fnSku && a.ASIN == asin && a.ReferenceId == reference` (first match). */
  /** Every active row of the person (one query; the ledger import looks rows up in memory instead of one findByKey per line). */
  activeByPerson(personId: string): Promise<BackendDisposedInventory[]> {
    return this.get((a) => a.isActive === true && guidEq(a.personId, personId), eq(backendDisposedInventory.personId, personId.toLowerCase()));
  }
  findByKey(personId: string, fnSku: string, asin: string, reference: string): Promise<BackendDisposedInventory | undefined> {
    return this.get((a) => a.isActive === true && guidEq(a.personId, personId) && a.fnSKU === fnSku && a.asin === asin && a.referenceId === reference, // fix #5
      and(eq(backendDisposedInventory.personId, personId.toLowerCase()), eq(backendDisposedInventory.asin, asin))).then((r) => r[0]);
  }
}

/** BackendMissingInventoryDatabase */
export class BackendMissingInventoryRepository extends CommonRepository<BackendMissingInventory> {
  constructor(deps: RepoDeps) { super(deps.db, backendMissingInventory, tableMeta.backendMissingInventory, { now: deps.now }); }
  getEntities(where: (e: BackendMissingInventory) => boolean, prefilter?: SQL) { return this.get(where, prefilter); }
  updateEntities(entities: BackendMissingInventory[], personId: string) { return this.updateRange(entities, personId); }
  insertEntities(entities: BackendMissingInventory[], personId: string) { return this.insertRange(entities, personId); }
  activeByPerson(personId: string): Promise<BackendMissingInventory[]> {
    return this.get((a) => a.isActive === true && guidEq(a.personId, personId), eq(backendMissingInventory.personId, personId.toLowerCase()));
  }
  findByKey(personId: string, fnSku: string, asin: string, reference: string): Promise<BackendMissingInventory | undefined> {
    return this.get((a) => a.isActive === true && guidEq(a.personId, personId) && a.fnSKU === fnSku && a.asin === asin && a.referenceId === reference, // fix #5
      and(eq(backendMissingInventory.personId, personId.toLowerCase()), eq(backendMissingInventory.asin, asin))).then((r) => r[0]);
  }
}
