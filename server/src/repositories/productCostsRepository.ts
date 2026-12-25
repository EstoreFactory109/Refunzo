import { sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { regionToCurrency } from '../common/countryCurrency.js';
import { doubleToString, roundAwayFromZero } from '../common/dotnetMath.js';
import { listAt } from '../common/dotnetString.js';
import { dbNum, rawRows, type RepoDeps } from './support.js';
import { NEW_LINE, splitLines } from './importSupport.js';
import { hazmatKey, parseCsvLine } from './feeProtectorRepository.js';
import type { Repositories } from './index.js';
import type { CostKind } from '../claims/valuation.js';

/** One product of a seller connection with the cost the seller entered (null: none yet). */
export interface ProductCostRow {
  personTokenId: string;
  region: string;
  sellerName: string;
  sku: string;
  fnSKU: string;
  asin: string;
  title: string;
  cost: number | null;
  currency: string;
  /** dangerous goods (hazmat): null = not set */
  isHazmat: boolean | null;
}

/**
 * A cost the page or the CSV sends: one product, identified by its connection and SKU. A null or blank cost removes the cost.
 * `isHazmat` left out keeps the product's hazmat flag; true / false / null sets it.
 */
export interface ProductCostEdit { personTokenId: string; sku: string; cost: number | null; isHazmat?: boolean | null }

/**
 * The value of a unit, found by the identifiers a claim row has: the seller's sourcing cost, or for Australia Amazon's estimated proceeds
 * (kind 'proceeds'). `region` is the connection's marketplace, for the per-unit cap. Pass the index itself as preOrderValue's context.
 */
export interface CostIndex { kind: CostKind; region: string | null; find(asin: string | null, fnSku: string | null, sku?: string | null): number | null }

export const EMPTY_COSTS: CostIndex = { kind: 'cost', region: null, find: () => null };

/** Marketplaces whose pre-order losses Amazon pays at estimated proceeds (sale price minus referral and fulfilment fees), not at cost. */
export const PROCEEDS_REGIONS: ReadonlySet<string> = new Set(['AUS']);

const HEADER = 'Region,SKU,FnSKU,ASIN,Title,Cost,Currency,Hazmat';

/** A typed cost: a finite number of at least 0, or null for blank. Anything else is refused with a message. */
export function parseCost(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) throw new RangeError('A cost must be a number of 0 or more.');
    return roundAwayFromZero(raw, 4);
  }
  const t = String(raw).trim().replace(/^[$€£]/, '').replace(/,/g, '');
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) throw new RangeError(`"${String(raw)}" is not a cost: use a number of 0 or more.`);
  return roundAwayFromZero(n, 4);
}

/** A typed hazmat cell: yes / no (also true / false, 1 / 0, y / n), blank = not set. Anything else is refused with a message. */
export function parseHazmat(raw: unknown): boolean | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') return raw;
  const t = String(raw).trim().toLowerCase();
  if (t === '') return null;
  if (['yes', 'y', 'true', '1'].includes(t)) return true;
  if (['no', 'n', 'false', '0'].includes(t)) return false;
  throw new RangeError(`"${String(raw)}" is not a hazmat answer: use yes, no or leave it blank.`);
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * The seller's cost per product (table ProductCosts, migration 017). Products come from the connection's active BackendShipmentItems (one per
 * SKU), so every product Refunzo can claim for is listed. Amazon pays pre-order losses at this cost since 31 March 2025.
 */
export class ProductCostsRepository {
  private readonly now: () => Date;
  constructor(private readonly deps: RepoDeps, private readonly repos: Repositories) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Every product of the person's active connections (or of one connection), with the cost entered so far. */
  async list(personId: string, personTokenId?: string): Promise<ProductCostRow[]> {
    const tokens = (await this.repos.personTokens.getTokensForPerson(personId)).filter((t) => !personTokenId || guidEq(t.id, personTokenId));
    if (tokens.length === 0) return [];
    const ids = sql.join(tokens.map((t) => sql`${t.id.toLowerCase()}`), sql`, `);
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT g.PersonTokenId, g.SKU, g.FnSKU, g.ASIN, c.Cost, c.IsHazmat,
             (SELECT MAX(l.ItemName) FROM ListingItems l WHERE l.PersonTokenId = g.PersonTokenId AND l.ASIN = g.ASIN AND l.IsActive = 1) AS Title
      FROM (SELECT PersonTokenId, SKU, MIN(FnSKU) AS FnSKU, MIN(ASIN) AS ASIN FROM BackendShipmentItems
            WHERE PersonTokenId IN (${ids}) AND IsActive = 1 AND SKU <> '' GROUP BY PersonTokenId, SKU) g
      LEFT JOIN ProductCosts c ON c.PersonTokenId = g.PersonTokenId AND c.SKU = g.SKU
      ORDER BY g.SKU, g.PersonTokenId`);
    const byId = new Map(tokens.map((t) => [t.id.toLowerCase(), t]));
    return rows.map((r) => {
      const t = byId.get(String(r.PersonTokenId).toLowerCase())!;
      let currency = '';
      try { currency = regionToCurrency(t.region); } catch { /* unknown region: no currency */ }
      return {
        personTokenId: t.id, region: t.region, sellerName: t.sellerName ?? '', sku: String(r.SKU), fnSKU: String(r.FnSKU ?? ''), asin: String(r.ASIN ?? ''),
        title: String(r.Title ?? ''), cost: r.Cost === null || r.Cost === undefined ? null : dbNum(r.Cost), currency,
        isHazmat: r.IsHazmat === null || r.IsHazmat === undefined ? null : Number(r.IsHazmat) === 1,
      };
    });
  }

  /** Stores the costs (insert or update per connection + SKU). Connections that are not the person's are refused. Returns how many were saved. */
  async save(personId: string, edits: ProductCostEdit[]): Promise<number> {
    if (edits.length === 0) return 0;
    const tokens = await this.repos.personTokens.getTokensForPerson(personId);
    const byId = new Map(tokens.map((t) => [t.id.toLowerCase(), t]));
    const now = this.now();
    let saved = 0;
    for (const e of edits) {
      const token = byId.get(String(e.personTokenId ?? '').toLowerCase());
      if (!token) throw new RangeError('That seller account is not yours.');
      const sku = String(e.sku ?? '').trim();
      if (sku === '') continue;
      const cost = parseCost(e.cost);
      const setHazmat = e.isHazmat !== undefined;
      const hazmat = setHazmat ? parseHazmat(e.isHazmat) : null;
      const item = (await rawRows<Record<string, unknown>>(this.deps.db, sql`
        SELECT MIN(FnSKU) AS FnSKU, MIN(ASIN) AS ASIN FROM BackendShipmentItems WHERE PersonTokenId = ${token.id.toLowerCase()} AND SKU = ${sku} AND IsActive = 1`))[0];
      let currency: string | null = null;
      try { currency = regionToCurrency(token.region); } catch { /* unknown region */ }
      await this.deps.db.execute(sql`
        INSERT INTO ProductCosts (Id, PersonId, PersonTokenId, Region, SKU, FnSKU, ASIN, Cost, Currency, IsHazmat, CreatedOn, ModifiedOn, ModifiedBy)
        VALUES (${newGuid()}, ${personId.toLowerCase()}, ${token.id.toLowerCase()}, ${token.region}, ${sku}, ${(item?.FnSKU as string | null) ?? null},
                ${(item?.ASIN as string | null) ?? null}, ${cost}, ${currency}, ${hazmat === null ? null : hazmat ? 1 : 0}, ${now}, ${now}, ${personId.toLowerCase()})
        ON DUPLICATE KEY UPDATE Cost = VALUES(Cost), FnSKU = COALESCE(VALUES(FnSKU), FnSKU), ASIN = COALESCE(VALUES(ASIN), ASIN),
                                IsHazmat = IF(${setHazmat ? 1 : 0} = 1, VALUES(IsHazmat), IsHazmat),
                                ModifiedOn = VALUES(ModifiedOn), ModifiedBy = VALUES(ModifiedBy)`);
      saved++;
    }
    return saved;
  }

  /** CSV of every product (Region, SKU, FnSKU, ASIN, Title, Cost, Currency, Hazmat); the seller fills in Cost (and Hazmat yes / no) and uploads it again. */
  async downloadTemplate(personId: string): Promise<string> {
    const rows = await this.list(personId);
    const lines = [HEADER];
    for (const r of rows) {
      lines.push([csvCell(r.region), csvCell(r.sku), csvCell(r.fnSKU), csvCell(r.asin), csvCell(r.title),
        r.cost === null ? '' : doubleToString(r.cost), csvCell(r.currency), r.isHazmat === null ? '' : r.isHazmat ? 'yes' : 'no'].join(','));
    }
    return lines.join(NEW_LINE);
  }

  /** Reads a filled-in template: Region + SKU find the product, Cost is the new cost (blank removes it). Returns how many rows were saved. */
  async uploadTemplate(csv: string, personId: string): Promise<number> {
    const lines = splitLines(csv.replace(/^\uFEFF/, ''));
    const headers = parseCsvLine(listAt(lines, 0)).map((h) => h.trim().toLowerCase());
    const regionIx = headers.indexOf('region'), skuIx = headers.indexOf('sku'), costIx = headers.indexOf('cost'), hazmatIx = headers.indexOf('hazmat');
    if (skuIx < 0 || costIx < 0) throw new RangeError('The file needs a SKU column and a Cost column (download the template to see the layout).');
    const tokens = await this.repos.personTokens.getTokensForPerson(personId);
    const edits: ProductCostEdit[] = [];
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]!.trim() === '') continue;
      const cells = parseCsvLine(lines[i]!);
      const region = regionIx >= 0 ? (cells[regionIx] ?? '').trim().toUpperCase() : '';
      const token = region === '' && tokens.length === 1 ? tokens[0] : tokens.find((t) => t.region.toUpperCase() === region);
      if (!token) throw new RangeError(`Line ${i + 1}: no connected seller account for region "${region}".`);
      let cost: number | null;
      let isHazmat: boolean | null | undefined;
      try {
        cost = parseCost(cells[costIx]);
        if (hazmatIx >= 0) isHazmat = parseHazmat(cells[hazmatIx]); // no Hazmat column (an older template): flags stay as they are
      } catch (e) { throw new RangeError(`Line ${i + 1}: ${(e as Error).message}`); }
      edits.push({ personTokenId: token.id, sku: (cells[skuIx] ?? '').trim(), cost, ...(isHazmat === undefined ? {} : { isHazmat }) });
    }
    return this.save(personId, edits);
  }

  /** The products of the person ticked as hazmat, as hazmatKey(connection, SKU) (FeeProtectorRepository prices them at hazmat rates). */
  async hazmatKeys(personId: string): Promise<Set<string>> {
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT PersonTokenId, SKU FROM ProductCosts WHERE PersonId = ${personId.toLowerCase()} AND IsHazmat = 1`);
    return new Set(rows.map((r) => hazmatKey(String(r.PersonTokenId), String(r.SKU))));
  }

  /** The costs of one connection, for valuing its claims: by FnSKU + ASIN first, then SKU, then ASIN alone (the identifiers a claim row has). */
  async costIndex(personTokenId: string, region: string | null = null): Promise<CostIndex> {
    const proceeds = region !== null && PROCEEDS_REGIONS.has(region);
    // Australia: Amazon's own fee report rows (FeeProtector, type Amazon), estimated sale price minus Amazon's estimated fees (referral + fulfilment).
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, proceeds
      ? sql`SELECT SKU, FnSKU, ASIN, SalesPrice - Fees AS Cost FROM FeeProtector
            WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND FeeProtectorType = 'Amazon' AND IsActive = 1 AND SalesPrice > 0 AND Fees IS NOT NULL
            ORDER BY SKU, ModifiedOn DESC`
      : sql`SELECT SKU, FnSKU, ASIN, Cost FROM ProductCosts WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND Cost IS NOT NULL ORDER BY SKU`);
    const byPair = new Map<string, number>(), bySku = new Map<string, number>(), byAsin = new Map<string, number>();
    for (const r of rows) {
      const cost = Math.max(0, dbNum(r.Cost));
      const sku = String(r.SKU), fn = String(r.FnSKU ?? ''), asin = String(r.ASIN ?? '');
      if (fn !== '' && asin !== '' && !byPair.has(`${fn}\t${asin}`)) byPair.set(`${fn}\t${asin}`, cost);
      if (!bySku.has(sku)) bySku.set(sku, cost);
      if (asin !== '' && !byAsin.has(asin)) byAsin.set(asin, cost);
    }
    return {
      kind: proceeds ? 'proceeds' : 'cost', region,
      find: (asin, fnSku, sku) =>
        (fnSku && asin ? byPair.get(`${fnSku}\t${asin}`) : undefined) ?? (sku ? bySku.get(sku) : undefined) ?? (asin ? byAsin.get(asin) : undefined) ?? null,
    };
  }
}
