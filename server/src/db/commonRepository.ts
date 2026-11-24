/**
 * Port of eStore.Refunds.Database/Context/CommonDatabase<T>. Every behaviour below is copied from that class, quirks included:
 *
 *  - Insert/InsertRange stamp CreatedBy/CreatedOn/ModifiedBy/ModifiedOn (DateTime.Now) and IsActive = true; the *WoActive variants do not
 *    touch IsActive. The Id is only generated when it is empty (EF Core generates a Guid key only for default(Guid)).
 *  - Update/UpdateRange stamp ModifiedBy/ModifiedOn and write only what changed (fixes #4 / #47: the original forced IsActive = true, which
 *    resurrected soft-deleted rows, and rewrote every column incl. CreatedBy/CreatedOn, so a stale copy undid other writes). An entity read through
 *    this repository is compared with how it was read; an entity built elsewhere writes every column except CreatedBy/CreatedOn.
 *  - A batch holding two different copies of one row keeps the last copy (fix #46: EF threw InvalidOperationException).
 *  - Delete is a soft delete: Update with IsActive = false.
 *  - HardDeleteRange really deletes.
 *  - GetById filters IsActive; Get(predicate) does NOT: it loads the whole table and filters in memory (PARITY-QUIRK(6)), so comparisons
 *    inside the predicate are ordinal / case-sensitive exactly like the C# lambda.
 *  - Range operations run in ONE transaction (SaveChanges); an UPDATE/DELETE matching no row throws ConcurrencyError.
 *  - Entities are mutated in place (stamps, generated Id, generated ReadableTicketId) because callers read them afterwards.
 *  - [DatabaseGenerated(Computed)] columns are never written and are re-read after INSERT (EF does the same).
 */
import { and, eq, getTableColumns, inArray, type SQL } from 'drizzle-orm';
import type { AnyMySqlColumn, AnyMySqlTable } from 'drizzle-orm/mysql-core';
import { nowNaive } from '../common/dates.js';
import { newGuid } from '../common/guid.js';
import { isEmptyGuid } from './csharpDefaults.js';
import type { Db } from './connection.js';
import { ConcurrencyError, DataTruncationError, DbUpdateError, InvalidOperationError } from './errors.js';
import type { TableMeta } from './schema/meta.js';
import { toSmallDateTime } from './sqlServerTypes.js';
import { observeWrite } from '../cache/writeObserver.js';

/** IBaseModel. */
export interface BaseEntity {
  id: string;
  isActive: boolean;
  createdBy: string;
  createdOn: Date;
  modifiedBy: string;
  modifiedOn: Date;
}

export interface RepositoryOptions {
  /** The Refunds variant of UpdateRange re-throws DB errors with the inner message; the Backend variant does not. Default true. */
  rewrapUpdateRangeErrors?: boolean;
  /** Clock override for tests. Defaults to dates.nowNaive() (DateTime.Now in APP_TZ). */
  now?: () => Date;
}

const INSERT_CHUNK = 500;

type Row = Record<string, unknown>;

export class CommonRepository<T extends BaseEntity> {
  private readonly columns: Record<string, AnyMySqlColumn>;
  private readonly writeKeys: string[];
  private readonly guid: ReadonlySet<string>;
  private readonly small: ReadonlySet<string>;
  /** DateTime.Now for subclasses (same clock the stamps use). */
  protected readonly nowFn: () => Date;
  private readonly rewrap: boolean;

  constructor(
    protected readonly db: Db,
    protected readonly table: AnyMySqlTable,
    protected readonly meta: TableMeta,
    opts: RepositoryOptions = {},
  ) {
    this.columns = getTableColumns(table) as Record<string, AnyMySqlColumn>;
    this.writeKeys = Object.keys(this.columns).filter((k) => !meta.computed.includes(k));
    this.guid = new Set(meta.guid);
    this.small = new Set(meta.smallDateTime);
    this.nowFn = opts.now ?? nowNaive;
    this.rewrap = opts.rewrapUpdateRangeErrors ?? true;
  }

  private col(key: string): AnyMySqlColumn {
    const c = this.columns[key];
    if (!c) throw new Error(`${this.meta.table} has no column property "${key}"`);
    return c;
  }

  // ---------------------------------------------------------------- reads

  /** FirstOrDefault(a => a.Id.Equals(id) && a.IsActive == true) */
  async getById(id: string): Promise<T | null> {
    const rows = await this.db
      .select()
      .from(this.table)
      .where(and(eq(this.col('id'), id.toLowerCase()), eq(this.col('isActive'), true)))
      .limit(1);
    const e = (rows[0] as T | undefined) ?? null;
    if (e) this.remember(e);
    return e;
  }

  /**
   * Set<T>().Where(Func<T,bool>).ToList(): the predicate runs in memory (ordinal string compares, no IsActive filter, rows in table order).
   * `prefilter` is a performance-only SQL narrowing. It MUST be implied by the predicate: Guid / bool / int equality, or string equality
   * (a case-insensitive SQL equality is a superset of the ordinal one), so the result is identical to loading the whole table.
   */
  async get(where: (entity: T) => boolean, prefilter?: SQL): Promise<T[]> {
    const q = this.db.select().from(this.table);
    const rows = (await (prefilter ? q.where(prefilter) : q)) as unknown as T[];
    const hits = rows.filter(where);
    for (const e of hits) this.remember(e);
    return hits;
  }

  // ---------------------------------------------------------------- writes

  async insert(entity: T, userId: string): Promise<string> {
    this.stampInsert(entity, userId, true);
    await this.insertRows([entity]);
    return entity.id;
  }

  async insertWoActive(entity: T, userId: string): Promise<string> {
    this.stampInsert(entity, userId, false);
    await this.insertRows([entity]);
    return entity.id;
  }

  async insertRange(entities: T[], userId: string): Promise<string[]> {
    for (const e of entities) this.stampInsert(e, userId, true);
    await this.insertRows(entities);
    return entities.map((e) => e.id);
  }

  async update(entity: T, userId: string): Promise<string> {
    this.stampUpdate(entity, userId, undefined); // IsActive is left as it is (fix #4)
    await this.saveUpdates([entity]);
    return entity.id;
  }

  async updateWoActive(entity: T, userId: string): Promise<string> {
    this.stampUpdate(entity, userId, undefined);
    await this.saveUpdates([entity]);
    return entity.id;
  }

  async updateRange(entities: T[], userId: string): Promise<string[]> {
    for (const e of entities) this.stampUpdate(e, userId, undefined); // fix #4
    try {
      await this.saveUpdates(entities);
    } catch (err) {
      // catch (DbUpdateException ex): only failures that came back from the database are re-thrown with the inner message.
      // EF's own errors (identity-map InvalidOperationException, concurrency) pass through untouched.
      const inner = err as { sqlMessage?: string };
      if (this.rewrap && typeof inner.sqlMessage === 'string') {
        throw new DbUpdateError(inner.sqlMessage, { cause: err });
      }
      throw err;
    }
    return entities.map((e) => e.id);
  }

  /** Soft delete. */
  async delete(entity: T, userId: string): Promise<string> {
    this.stampUpdate(entity, userId, false);
    await this.saveUpdates([entity]);
    return entity.id;
  }

  async hardDeleteRange(entities: T[]): Promise<void> {
    if (entities.length === 0) return;
    await observeWrite(this.meta.table, entities, () => this.db.transaction(async (tx) => {
      for (const e of entities) {
        const res = await tx.delete(this.table).where(eq(this.col('id'), e.id.toLowerCase()));
        if (affectedRows(res) !== 1) throw new ConcurrencyError();
      }
    }));
  }

  // ---------------------------------------------------------------- internals

  private stampInsert(e: T, userId: string, setActive: boolean): void {
    e.createdBy = userId;
    e.createdOn = this.nowFn();
    e.modifiedBy = userId;
    e.modifiedOn = this.nowFn();
    if (setActive) e.isActive = true;
    if (isEmptyGuid(e.id)) e.id = newGuid();
  }

  /** active: true = force IsActive true (Update), false = soft delete, undefined = leave it (UpdateWoActive). */
  private stampUpdate(e: T, userId: string, active: boolean | undefined): void {
    e.modifiedBy = userId;
    e.modifiedOn = this.nowFn();
    if (active !== undefined) e.isActive = active;
  }

  /** Entity -> column values for INSERT/UPDATE (computed columns excluded, smalldatetime rounded, Guids lower-cased, limits enforced). */
  private toRow(entity: T): Row {
    const src = entity as unknown as Row;
    const row: Row = {};
    for (const key of this.writeKeys) {
      if (!(key in src)) continue; // a DB column the C# model does not declare is never written (e.g. BackendPersons.IsAdmin)
      let v = src[key];
      if (v === undefined) v = null;
      if (v !== null) {
        if (this.guid.has(key) && typeof v === 'string') v = v.toLowerCase();
        if (this.small.has(key) && v instanceof Date) v = toSmallDateTime(v);
        const limit = this.meta.limits[key];
        if (limit !== undefined) {
          const len = typeof v === 'string' ? v.length : Buffer.isBuffer(v) ? v.length : 0; // UTF-16 code units, like nvarchar
          if (len > limit) throw new DataTruncationError(this.meta.table, this.columns[key]?.name ?? key, limit);
        }
      }
      row[key] = v;
    }
    return row;
  }

  /**
   * EF's identity map: two DIFFERENT instances with the same key in one SaveChanges throw InvalidOperationException before touching the DB
   * (the same instance twice is fine). PARITY-QUIRK(8): e.g. duplicate rows in one import file.
   */
  private assertNoTrackingConflicts(entities: T[]): void {
    const seen = new Map<string, T>();
    for (const e of entities) {
      const id = e.id.toLowerCase();
      const prior = seen.get(id);
      if (prior !== undefined && prior !== e) {
        throw new InvalidOperationError(
          `The instance of entity type '${this.meta.table}' cannot be tracked because another instance with the same key value for {'Id'} is already being tracked.`,
        );
      }
      seen.set(id, e);
    }
  }

  private async insertRows(entities: T[]): Promise<void> {
    if (entities.length === 0) return;
    this.assertNoTrackingConflicts(entities);
    const rows = entities.map((e) => this.toRow(e)); // validate everything before touching the DB
    await observeWrite(this.meta.table, entities, () => this.db.transaction(async (tx) => {
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        await tx.insert(this.table).values(rows.slice(i, i + INSERT_CHUNK) as never);
      }
    }));
    await this.reloadComputed(entities);
  }

  /** EF re-reads store-generated values (Tickets.ReadableTicketId) after INSERT and sets them on the entity. */
  private async reloadComputed(entities: T[]): Promise<void> {
    if (this.meta.computed.length === 0) return;
    const select: Record<string, AnyMySqlColumn> = { id: this.col('id') };
    for (const k of this.meta.computed) select[k] = this.col(k);
    const ids = entities.map((e) => e.id.toLowerCase());
    const found = (await this.db.select(select).from(this.table).where(inArray(this.col('id'), ids))) as Row[];
    const byId = new Map(found.map((r) => [String(r.id).toLowerCase(), r]));
    for (const e of entities) {
      const r = byId.get(e.id.toLowerCase());
      if (r) for (const k of this.meta.computed) (e as unknown as Row)[k] = r[k];
    }
  }

  private async saveUpdates(input: T[]): Promise<void> {
    if (input.length === 0) return;
    const entities = lastCopyPerId(input); // fix #46
    // PARITY-QUIRK(35): DbSet.Update() on an entity whose key is default(Guid) marks it Added, so the "update" becomes an INSERT.
    const toInsert = entities.filter((e) => isEmptyGuid(e.id));
    for (const e of toInsert) e.id = newGuid();
    const insertSet = new Set(toInsert);
    const updates = entities.filter((e) => !insertSet.has(e));

    const updateRows = updates.map((e) => ({ id: e.id.toLowerCase(), row: this.changedColumns(e) }));
    const insertRows = toInsert.map((e) => this.toRow(e));
    await observeWrite(this.meta.table, entities, () => this.db.transaction(async (tx) => {
      if (insertRows.length) await tx.insert(this.table).values(insertRows as never);
      for (const u of updateRows) {
        const res = await tx.update(this.table).set(u.row as never).where(eq(this.col('id'), u.id));
        if (affectedRows(res) !== 1) throw new ConcurrencyError();
      }
    }));
    if (toInsert.length) await this.reloadComputed(toInsert);
    for (const e of entities) this.remember(e);
  }

  /** How each entity looked when it was read / last written (fix #47). */
  private readonly snapshots = new WeakMap<object, Row>();
  private remember(e: T): void {
    const copy: Row = {};
    for (const [k, v] of Object.entries(e as unknown as Row)) copy[k] = comparable(v);
    this.snapshots.set(e as unknown as object, copy);
  }

  /** The UPDATE's SET list: never Id / CreatedBy / CreatedOn; for a remembered entity only the changed columns plus the Modified stamps. */
  private changedColumns(e: T): Row {
    const row = this.toRow(e);
    const { id: _id, createdBy: _cb, createdOn: _co, ...rest } = row;
    const snap = this.snapshots.get(e as unknown as object);
    if (!snap) return rest;
    const out: Row = {};
    const now = e as unknown as Row;
    for (const [k, v] of Object.entries(rest)) {
      if (k === 'modifiedBy' || k === 'modifiedOn' || comparable(now[k]) !== snap[k]) out[k] = v;
    }
    return out;
  }
}

/** mysql2 ResultSetHeader.affectedRows (matched rows, thanks to the FOUND_ROWS pool flag). */
function affectedRows(res: unknown): number {
  const header = Array.isArray(res) ? res[0] : res;
  const n = (header as { affectedRows?: number } | undefined)?.affectedRows;
  if (typeof n !== 'number') throw new Error('Unexpected driver result: no affectedRows');
  return n;
}

/** A value in a form that compares with === (Date and Buffer by content). */
function comparable(v: unknown): unknown {
  if (v instanceof Date) return `d:${v.getTime()}`;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return `b:${Buffer.from(v).toString('hex')}`;
  if (typeof v === 'string') return `s:${v}`;
  return v ?? null;
}

/** One entity per Id, the last one given wins (fix #46). */
function lastCopyPerId<T extends BaseEntity>(entities: T[]): T[] {
  const byId = new Map<string, T>();
  for (const e of entities) {
    const k = e.id.toLowerCase();
    if (!isEmptyGuid(e.id)) byId.delete(k);
    byId.set(isEmptyGuid(e.id) ? `new:${byId.size}:${Math.random()}` : k, e);
  }
  return [...byId.values()];
}
