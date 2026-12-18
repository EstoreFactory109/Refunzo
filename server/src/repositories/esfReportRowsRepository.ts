import { sql } from 'drizzle-orm';
import { nowNaive, toMySqlDateTime } from '../common/dates.js';
import { newGuid } from '../common/guid.js';
import { dbDate, dbNum, rawRows, type RepoDeps } from './support.js';

/**
 * Central fetch, step 2: the raw lines of the ledger / reimbursement reports Refunzo downloads, kept for eStore Factory (SellerQI)
 * to read instead of asking Amazon (sql/migrations/013_esf_report_rows.sql). One set = one downloaded report; lines are kept as Amazon
 * sent them (only the line end removed), the header once on the set.
 */
export type EsfReportSetStatus = 'writing' | 'current' | 'replaced';

export interface EsfReportSet {
  id: string;
  personTokenId: string;
  personId: string;
  reportType: string;
  amazonReportId: string | null;
  documentId: string | null;
  rangeFrom: string | null;
  rangeTo: string | null;
  header: string | null;
  status: EsfReportSetStatus;
  rowCount: number;
  createdAt: Date;
  finishedAt: Date | null;
}

export interface NewEsfReportSet {
  personTokenId: string;
  personId: string;
  reportType: string;
  amazonReportId: string | null;
  documentId: string | null;
  rangeFrom: string | null;
  rangeTo: string | null;
}

const BATCH = 500;
const DELETE_BATCH = 5000;

const toSet = (r: Record<string, unknown>): EsfReportSet => ({
  id: String(r.Id), personTokenId: String(r.PersonTokenId), personId: String(r.PersonId), reportType: String(r.ReportType),
  amazonReportId: (r.AmazonReportId as string | null) ?? null, documentId: (r.DocumentId as string | null) ?? null,
  rangeFrom: (r.RangeFrom as string | null) ?? null, rangeTo: (r.RangeTo as string | null) ?? null, header: (r.Header as string | null) ?? null,
  status: r.Status as EsfReportSetStatus, rowCount: dbNum(r.RowCount), createdAt: dbDate(r.CreatedAt),
  finishedAt: r.FinishedAt === null || r.FinishedAt === undefined ? null : dbDate(r.FinishedAt),
});

export class EsfReportRowsRepository {
  constructor(private readonly deps: RepoDeps) {}

  private now(): string { return toMySqlDateTime((this.deps.now ?? nowNaive)()); }
  private rows<T = Record<string, unknown>>(q: ReturnType<typeof sql>) { return rawRows<T>(this.deps.db, q); }

  /** A new set, status 'writing': never read until finishSet. */
  async startSet(s: NewEsfReportSet): Promise<string> {
    const id = newGuid();
    await this.deps.db.execute(sql`INSERT INTO EsfReportSets (Id, PersonTokenId, PersonId, ReportType, AmazonReportId, DocumentId, RangeFrom, RangeTo, Header, Status, \`RowCount\`, CreatedAt)
      VALUES (${id}, ${s.personTokenId.toLowerCase()}, ${s.personId.toLowerCase()}, ${s.reportType}, ${s.amazonReportId}, ${s.documentId}, ${s.rangeFrom}, ${s.rangeTo}, NULL, 'writing', 0, ${this.now()})`);
    return id;
  }

  /** Sets the header (first piece only: later pieces carry the same header). */
  async setHeader(setId: string, header: string): Promise<void> {
    await this.deps.db.execute(sql`UPDATE EsfReportSets SET Header = ${header} WHERE Id = ${setId} AND Header IS NULL`);
  }

  /** Appends lines in file order (Id keeps the order). */
  async appendLines(setId: string, lines: string[]): Promise<void> {
    for (let i = 0; i < lines.length; i += BATCH) {
      const part = lines.slice(i, i + BATCH);
      await this.deps.db.execute(sql`INSERT INTO EsfReportRows (SetId, Line) VALUES ${sql.join(part.map((l) => sql`(${setId}, ${l})`), sql`, `)}`);
      await this.deps.db.execute(sql`UPDATE EsfReportSets SET \`RowCount\` = \`RowCount\` + ${part.length} WHERE Id = ${setId}`);
    }
  }

  /**
   * The set becomes 'current'; the earlier current (and any unfinished) sets of the same connection and report type are 'replaced' and
   * their lines removed, so a re-run never leaves two copies.
   */
  async finishSet(setId: string): Promise<void> {
    const [set] = await this.rows(sql`SELECT PersonTokenId, ReportType FROM EsfReportSets WHERE Id = ${setId}`);
    if (!set) return;
    await this.deps.db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE EsfReportSets SET Status = 'replaced' WHERE PersonTokenId = ${set.PersonTokenId} AND ReportType = ${set.ReportType}
        AND Id <> ${setId} AND Status IN ('current', 'writing')`);
      await tx.execute(sql`UPDATE EsfReportSets SET Status = 'current', FinishedAt = ${this.now()} WHERE Id = ${setId}`);
    });
    await this.removeReplacedLines(String(set.PersonTokenId), String(set.ReportType));
  }

  /** A download that broke: the set is dropped with its lines (the current one stays). */
  async abandonSet(setId: string): Promise<void> {
    await this.deps.db.execute(sql`UPDATE EsfReportSets SET Status = 'replaced' WHERE Id = ${setId} AND Status = 'writing'`);
    await this.removeLines(setId);
  }

  /** The current set of a connection and report type, or null. */
  async currentSet(personTokenId: string, reportType: string): Promise<EsfReportSet | null> {
    const [r] = await this.rows(sql`SELECT * FROM EsfReportSets WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND ReportType = ${reportType}
      AND Status = 'current' ORDER BY FinishedAt DESC LIMIT 1`);
    return r ? toSet(r) : null;
  }

  /** Lines of a set after line id `afterId` (0 = from the start), in file order. */
  async readLines(setId: string, afterId: number, limit: number): Promise<{ id: number; line: string }[]> {
    const rows = await this.rows<{ Id: unknown; Line: string }>(sql`SELECT Id, Line FROM EsfReportRows WHERE SetId = ${setId} AND Id > ${afterId}
      ORDER BY Id LIMIT ${Math.max(1, Math.min(limit, 50_000))}`);
    return rows.map((r) => ({ id: dbNum(r.Id), line: String(r.Line) }));
  }

  private async removeReplacedLines(personTokenId: string, reportType: string): Promise<void> {
    const sets = await this.rows<{ Id: string }>(sql`SELECT Id FROM EsfReportSets WHERE PersonTokenId = ${personTokenId} AND ReportType = ${reportType} AND Status = 'replaced'`);
    for (const s of sets) await this.removeLines(String(s.Id));
  }

  /** Removed in small batches so a big ledger never holds a long lock. */
  private async removeLines(setId: string): Promise<void> {
    for (;;) {
      const res = (await this.deps.db.execute(sql`DELETE FROM EsfReportRows WHERE SetId = ${setId} LIMIT ${DELETE_BATCH}`)) as unknown;
      const head = (Array.isArray(res) ? res[0] : res) as { affectedRows?: number };
      if ((head.affectedRows ?? 0) < DELETE_BATCH) break;
    }
  }
}
