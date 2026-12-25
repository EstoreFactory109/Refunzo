import { sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { dbDate, dbNum, rawRows, type RepoDeps } from './support.js';
import { inScope, SCOPE_ALL, type AdminScope } from '../admin/scope.js';
import type { Repositories } from './index.js';

/** What went wrong with units of a removal order that reached the seller. */
export type RemovalProblemType = 'damaged' | 'grading';
export const REMOVAL_PROBLEM_TYPES: RemovalProblemType[] = ['damaged', 'grading'];

/** Removal orders older than this (request date) are not listed for reporting: every window has closed by then. */
export const REMOVAL_PROBLEM_LOOKBACK_DAYS = 240;

/** Photos Amazon asks for on a damaged / wrongly graded removal case: at most this many bytes each, this many per order line. */
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_MAX_PER_LINE = 10;

/** A stored photo, without its bytes. */
export interface RemovalProblemPhoto { id: string; fileName: string; contentType: string; uploadedOn: Date | null }
/** A photo with its bytes, for a download. */
export interface PhotoFile { fileName: string; contentType: string; data: Buffer }

/** What a file is, by its first bytes (never by its name): JPEG, PNG or PDF, else null. */
export function photoType(data: Buffer): string | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length >= 5 && data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

/** What the page sends for one photo: the file as base64 (readAsBase64). */
export interface RemovalPhotoUpload { personTokenId: string; orderId: string; fnSku: string; fileName: string; data: string }

/** One reported problem. Days are 'YYYY-MM-DD'. */
export interface RemovalProblem {
  problemType: RemovalProblemType;
  units: number;
  receivedDate: string | null;
  note: string;
}

/** A removal order line sent back to the seller (one order and FNSKU, every disposition together), with what the seller reported on it. */
export interface RemovalOrderRow {
  personTokenId: string;
  region: string;
  sellerName: string;
  orderId: string;
  orderStatus: string;
  requestDate: string | null;
  lastUpdatedDate: string | null;
  sku: string;
  fnSku: string;
  shipped: number;
  currency: string;
  problems: RemovalProblem[];
  photos: RemovalProblemPhoto[];
}

/** What the page sends. Units 0 removes the report. */
export interface RemovalProblemEdit {
  personTokenId: string;
  orderId: string;
  fnSku: string;
  problemType: string;
  units: number | string | null;
  receivedDate?: string | null;
  note?: string | null;
}

/** A reported problem as the claim detector reads it (BackendOtherClaimsRepository.detectRemovalProblems). */
export interface RemovalProblemLine extends RemovalProblem {
  orderId: string;
  fnSku: string;
  sku: string;
  requestDate: string | null;
  shipped: number;
  currency: string;
  photos: number;
}

const DAY_MS = 86_400_000;
const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const text = (v: unknown): string | null => (v === null || v === undefined || String(v) === '' ? null : String(v));

/**
 * Units of a removal order that came back damaged or wrongly graded (table RemovalProblems, migration 022). Amazon's removal report only says
 * how many units shipped, not the state they arrived in, so the seller reports it on the Shipments page; each report becomes a
 * removal_damaged / removal_grading claim (BackendOtherClaims).
 */
export class RemovalProblemsRepository {
  private readonly now: () => Date;
  constructor(private readonly deps: RepoDeps, private readonly repos: Repositories) { this.now = deps.now ?? (() => new Date()); }

  /** The removal orders shipped back to the seller in the last REMOVAL_PROBLEM_LOOKBACK_DAYS, of every connection of the person (or one). */
  async list(personId: string, personTokenId?: string): Promise<RemovalOrderRow[]> {
    const tokens = (await this.repos.personTokens.getTokensForPerson(personId)).filter((t) => !personTokenId || guidEq(t.id, personTokenId));
    if (tokens.length === 0) return [];
    const ids = sql.join(tokens.map((t) => sql`${t.id.toLowerCase()}`), sql`, `);
    const since = ymd(new Date(this.now().getTime() - REMOVAL_PROBLEM_LOOKBACK_DAYS * DAY_MS));
    const orders = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT PersonTokenId, OrderId, FnSKU, MAX(SKU) AS SKU, MAX(OrderStatus) AS OrderStatus, MAX(Currency) AS Currency, SUM(ShippedQuantity) AS Shipped,
             DATE_FORMAT(MIN(RequestDate), '%Y-%m-%d') AS RequestDate, DATE_FORMAT(MAX(LastUpdatedDate), '%Y-%m-%d') AS LastUpdatedDate
      FROM RemovalOrders
      WHERE PersonTokenId IN (${ids}) AND LOWER(OrderType) = 'return' AND (RequestDate IS NULL OR RequestDate >= ${since})
      GROUP BY PersonTokenId, OrderId, FnSKU HAVING SUM(ShippedQuantity) > 0
      ORDER BY MIN(RequestDate) DESC, OrderId, FnSKU`);
    const problems = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT PersonTokenId, OrderId, FnSKU, ProblemType, Units, DATE_FORMAT(ReceivedDate, '%Y-%m-%d') AS ReceivedDate, Note
      FROM RemovalProblems WHERE PersonTokenId IN (${ids}) ORDER BY ProblemType`);
    const photos = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT Id, PersonTokenId, OrderId, FnSKU, OriginalFileName, ContentType, UploadedOn FROM RemovalProblemPhotos WHERE PersonTokenId IN (${ids}) ORDER BY UploadedOn, Id`);
    const key = (r: Record<string, unknown>) => `${String(r.PersonTokenId).toLowerCase()}|${String(r.OrderId)}|${String(r.FnSKU)}`;
    const byLine = new Map<string, RemovalProblem[]>();
    for (const p of problems) {
      const list = byLine.get(key(p)) ?? byLine.set(key(p), []).get(key(p))!;
      list.push({ problemType: String(p.ProblemType) as RemovalProblemType, units: dbNum(p.Units), receivedDate: text(p.ReceivedDate), note: String(p.Note ?? '') });
    }
    const photosByLine = new Map<string, RemovalProblemPhoto[]>();
    for (const p of photos) {
      const list = photosByLine.get(key(p)) ?? photosByLine.set(key(p), []).get(key(p))!;
      list.push(toPhoto(p));
    }
    const byId = new Map(tokens.map((t) => [t.id.toLowerCase(), t]));
    return orders.map((o) => {
      const t = byId.get(String(o.PersonTokenId).toLowerCase())!;
      return {
        personTokenId: t.id, region: t.region, sellerName: t.sellerName ?? '', orderId: String(o.OrderId), orderStatus: String(o.OrderStatus ?? ''),
        requestDate: text(o.RequestDate), lastUpdatedDate: text(o.LastUpdatedDate), sku: String(o.SKU ?? ''), fnSku: String(o.FnSKU), shipped: dbNum(o.Shipped),
        currency: String(o.Currency ?? ''), problems: byLine.get(key(o)) ?? [],
        photos: photosByLine.get(key(o)) ?? [],
      };
    });
  }

  /**
   * Stores one report (insert or update per order, FNSKU and problem; units 0 removes it) and refreshes the connection's removal problem claims.
   * Refused with a RangeError: a connection that is not the person's, an order line it does not have, a type other than damaged / grading,
   * units that are not a whole number from 0 to the units shipped, a bad date. The day received defaults to the order's last update.
   */
  async save(personId: string, e: RemovalProblemEdit): Promise<boolean> {
    const token = await this.ownToken(personId, e.personTokenId);
    const type = String(e.problemType ?? '').trim().toLowerCase() as RemovalProblemType;
    if (!REMOVAL_PROBLEM_TYPES.includes(type)) throw new RangeError('The problem must be "damaged" or "grading".');
    const tok = token.id.toLowerCase(), orderId = String(e.orderId ?? '').trim(), fnSku = String(e.fnSku ?? '').trim();
    const line = await this.orderLine(tok, orderId, fnSku);
    const shipped = dbNum(line.Shipped);
    const units = Number(typeof e.units === 'string' ? e.units.trim() : e.units);
    if (!Number.isInteger(units) || units < 0 || units > shipped) throw new RangeError(`Units must be a whole number from 0 to ${shipped} (the units shipped).`);
    if (units === 0) {
      await this.deps.db.execute(sql`DELETE FROM RemovalProblems WHERE PersonTokenId = ${tok} AND OrderId = ${orderId} AND FnSKU = ${fnSku} AND ProblemType = ${type}`);
    } else {
      const given = String(e.receivedDate ?? '').trim();
      if (given !== '' && (!/^\d{4}-\d{2}-\d{2}$/.test(given) || Number.isNaN(Date.parse(`${given}T00:00:00Z`)))) throw new RangeError('The date received must be a date (YYYY-MM-DD).');
      const received = given !== '' ? given : text(line.LastUpdatedDate);
      if (received !== null && received > ymd(this.now())) throw new RangeError('The date received cannot be in the future.');
      const note = String(e.note ?? '').trim().slice(0, 1000);
      await this.deps.db.execute(sql`
        INSERT INTO RemovalProblems (Id, PersonId, PersonTokenId, Region, OrderId, FnSKU, SKU, ProblemType, Units, ReceivedDate, Note, ReportedBy, ReportedOn)
        VALUES (${newGuid()}, ${token.personId.toLowerCase()}, ${tok}, ${token.region}, ${orderId}, ${fnSku}, ${text(line.SKU)}, ${type}, ${units},
                ${received}, ${note === '' ? null : note}, ${personId.toLowerCase()}, ${this.now()})
        ON DUPLICATE KEY UPDATE Units = VALUES(Units), ReceivedDate = VALUES(ReceivedDate), Note = VALUES(Note), ReportedBy = VALUES(ReportedBy),
                                ReportedOn = VALUES(ReportedOn)`);
    }
    await this.repos.backendOtherClaims.detectRemovalProblems(token);
    return true;
  }

  /** Every report of one connection, with its order's request date and units shipped. */
  async forToken(personTokenId: string): Promise<RemovalProblemLine[]> {
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT p.OrderId, p.FnSKU, p.SKU, p.ProblemType, p.Units, DATE_FORMAT(p.ReceivedDate, '%Y-%m-%d') AS ReceivedDate, p.Note,
             DATE_FORMAT(MIN(o.RequestDate), '%Y-%m-%d') AS RequestDate, SUM(o.ShippedQuantity) AS Shipped, MAX(o.SKU) AS OrderSku, MAX(o.Currency) AS Currency,
             (SELECT COUNT(*) FROM RemovalProblemPhotos f WHERE f.PersonTokenId = p.PersonTokenId AND f.OrderId = p.OrderId AND f.FnSKU = p.FnSKU) AS Photos
      FROM RemovalProblems p
      LEFT JOIN RemovalOrders o ON o.PersonTokenId = p.PersonTokenId AND o.OrderId = p.OrderId AND o.FnSKU = p.FnSKU
      WHERE p.PersonTokenId = ${personTokenId.toLowerCase()}
      GROUP BY p.Id, p.OrderId, p.FnSKU, p.SKU, p.ProblemType, p.Units, p.ReceivedDate, p.Note
      ORDER BY p.OrderId, p.FnSKU, p.ProblemType`);
    return rows.map((r) => ({
      orderId: String(r.OrderId), fnSku: String(r.FnSKU), sku: String(r.SKU ?? r.OrderSku ?? ''), problemType: String(r.ProblemType) as RemovalProblemType,
      units: dbNum(r.Units), receivedDate: text(r.ReceivedDate), note: String(r.Note ?? ''), requestDate: text(r.RequestDate),
      shipped: r.Shipped === null || r.Shipped === undefined ? 0 : dbNum(r.Shipped), currency: String(r.Currency ?? ''), photos: dbNum(r.Photos),
    }));
  }

  /**
   * Stores one photo of an order line the seller reports on, then refreshes the claims (their Details count the photos). Refused with a
   * RangeError: a connection that is not the person's, an order line it does not have, an empty file, one over PHOTO_MAX_BYTES, one that is not
   * a JPEG, PNG or PDF (read from its bytes), more than PHOTO_MAX_PER_LINE photos on the line.
   */
  async addPhoto(personId: string, u: RemovalPhotoUpload): Promise<RemovalProblemPhoto> {
    const token = await this.ownToken(personId, u.personTokenId);
    const tok = token.id.toLowerCase(), orderId = String(u.orderId ?? '').trim(), fnSku = String(u.fnSku ?? '').trim();
    await this.orderLine(tok, orderId, fnSku);
    const data = Buffer.from(String(u.data ?? ''), 'base64');
    if (data.length === 0) throw new RangeError('The file is empty.');
    if (data.length > PHOTO_MAX_BYTES) throw new RangeError(`The file is larger than ${PHOTO_MAX_BYTES / 1024 / 1024} MB.`);
    const type = photoType(data);
    if (type === null) throw new RangeError('Only JPEG, PNG or PDF files can be uploaded.');
    const n = dbNum((await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT COUNT(*) AS N FROM RemovalProblemPhotos WHERE PersonTokenId = ${tok} AND OrderId = ${orderId} AND FnSKU = ${fnSku}`))[0]?.N);
    if (n >= PHOTO_MAX_PER_LINE) throw new RangeError(`At most ${PHOTO_MAX_PER_LINE} photos per order line.`);
    const name = (String(u.fileName ?? '').split(/[\\/]/).pop() ?? '').trim().slice(0, 255) || 'photo';
    const id = newGuid(), now = this.now();
    await this.deps.db.execute(sql`
      INSERT INTO RemovalProblemPhotos (Id, PersonId, PersonTokenId, OrderId, FnSKU, OriginalFileName, ContentType, DocumentData, UploadedBy, UploadedOn)
      VALUES (${id}, ${token.personId.toLowerCase()}, ${tok}, ${orderId}, ${fnSku}, ${name}, ${type}, ${data}, ${personId.toLowerCase()}, ${now})`);
    await this.repos.backendOtherClaims.detectRemovalProblems(token);
    return { id, fileName: name, contentType: type, uploadedOn: now };
  }

  /** Removes one of the person's photos (false when it is not theirs or does not exist), then refreshes the claims. */
  async deletePhoto(personId: string, photoId: string): Promise<boolean> {
    const p = await this.photoRow(photoId);
    const tokens = await this.repos.personTokens.getTokensForPerson(personId);
    const token = p ? tokens.find((t) => guidEq(t.id, String(p.PersonTokenId))) : undefined;
    if (!p || !token) return false;
    await this.deps.db.execute(sql`DELETE FROM RemovalProblemPhotos WHERE Id = ${String(p.Id)}`);
    await this.repos.backendOtherClaims.detectRemovalProblems(token);
    return true;
  }

  /** One of the person's photos with its bytes; null when it is not theirs or does not exist. */
  async photo(personId: string, photoId: string): Promise<PhotoFile | null> {
    const p = await this.photoRow(photoId, true);
    if (!p) return null;
    const tokens = await this.repos.personTokens.getTokensForPerson(personId);
    return tokens.some((t) => guidEq(t.id, String(p.PersonTokenId))) ? toFile(p) : null;
  }

  /** The back office: the photos of a removal problem claim (BackendOtherClaims id), when the claim is in the user's scope; [] otherwise. */
  async photosOfClaim(otherClaimId: string, scope: AdminScope = SCOPE_ALL): Promise<RemovalProblemPhoto[]> {
    const c = (await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT PersonId, PersonTokenId, OrderId, FnSKU FROM BackendOtherClaims
      WHERE Id = ${otherClaimId.toLowerCase()} AND IsActive = 1 AND ClaimType IN ('removal_damaged', 'removal_grading')`))[0];
    if (!c || !inScope(scope, String(c.PersonId), String(c.PersonTokenId))) return [];
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT Id, OriginalFileName, ContentType, UploadedOn FROM RemovalProblemPhotos
      WHERE PersonTokenId = ${String(c.PersonTokenId).toLowerCase()} AND OrderId = ${String(c.OrderId ?? '')} AND FnSKU = ${String(c.FnSKU ?? '')} ORDER BY UploadedOn, Id`);
    return rows.map(toPhoto);
  }

  /** The back office: one photo with its bytes, when its seller is in the user's scope; null otherwise. */
  async photoForAdmin(photoId: string, scope: AdminScope = SCOPE_ALL): Promise<PhotoFile | null> {
    const p = await this.photoRow(photoId, true);
    return p && inScope(scope, String(p.PersonId), String(p.PersonTokenId)) ? toFile(p) : null;
  }

  private async ownToken(personId: string, personTokenId: unknown) {
    const token = (await this.repos.personTokens.getTokensForPerson(personId)).find((t) => guidEq(t.id, String(personTokenId ?? '')));
    if (!token) throw new RangeError('That seller account is not yours.');
    return token;
  }

  /** The seller's Return order line (every disposition together); RangeError when the connection has none. */
  private async orderLine(tok: string, orderId: string, fnSku: string): Promise<Record<string, unknown>> {
    const line = (await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT MAX(SKU) AS SKU, SUM(ShippedQuantity) AS Shipped, DATE_FORMAT(MAX(LastUpdatedDate), '%Y-%m-%d') AS LastUpdatedDate, COUNT(*) AS N
      FROM RemovalOrders WHERE PersonTokenId = ${tok} AND OrderId = ${orderId} AND FnSKU = ${fnSku} AND LOWER(OrderType) = 'return'`))[0];
    if (!line || dbNum(line.N) === 0) throw new RangeError('That removal order is not on your account.');
    return line;
  }

  private async photoRow(photoId: string, withData = false): Promise<Record<string, unknown> | undefined> {
    return (await rawRows<Record<string, unknown>>(this.deps.db, withData
      ? sql`SELECT * FROM RemovalProblemPhotos WHERE Id = ${String(photoId ?? '').toLowerCase()}`
      : sql`SELECT Id, PersonId, PersonTokenId FROM RemovalProblemPhotos WHERE Id = ${String(photoId ?? '').toLowerCase()}`))[0];
  }
}

const toPhoto = (p: Record<string, unknown>): RemovalProblemPhoto => ({
  id: String(p.Id), fileName: String(p.OriginalFileName), contentType: String(p.ContentType),
  uploadedOn: p.UploadedOn === null || p.UploadedOn === undefined ? null : dbDate(p.UploadedOn),
});
const toFile = (p: Record<string, unknown>): PhotoFile => ({
  fileName: String(p.OriginalFileName), contentType: String(p.ContentType), data: Buffer.isBuffer(p.DocumentData) ? p.DocumentData : Buffer.from(p.DocumentData as Uint8Array),
});
