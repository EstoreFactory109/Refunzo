/**
 * Central fetch, step 3 (direct read): eStore Factory (SellerQI) reads the raw ledger summary, ledger detail and reimbursement lines
 * Refunzo kept (EsfReportSets / EsfReportRows, ESF_KEEP_REPORT_ROWS) instead of asking Amazon. POST /internal/v1/data/report-rows,
 * scope data:read. Read only.
 *
 * The lines are exactly the report's lines (line ends removed), the header once, so SellerQI parses them with its own parser and gets
 * the same rows it gets from Amazon today. Paged in file order: the first call names the connection and the report type and gets the
 * current set; later calls pass `setId` and `after`. A set replaced while being read answers 409, so the reader starts again and never
 * mixes two reports.
 */
import { z } from 'zod';
import { HttpError } from '../http/httpError.js';
import type { Repositories } from '../repositories/index.js';

export const REPORT_ROW_TYPES = { ledger_summary: 'LEDGER_SUMMARY', ledger_detail: 'LEDGER_DETAIL', reimbursements: 'FBA_REIMB' } as const;
export const DEFAULT_LINES = 5_000;
export const MAX_LINES = 20_000;

const bodySchema = z.object({
  sfUserId: z.string().trim().min(1).max(64),
  type: z.enum(['ledger_summary', 'ledger_detail', 'reimbursements']),
  sellerPartnerId: z.string().trim().min(1).max(64).optional(),
  region: z.enum(['NA', 'EU', 'FE']).optional(),
  setId: z.string().trim().length(36).optional(),
  after: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(MAX_LINES).optional(),
});

export interface ReportRowsSet {
  id: string;
  header: string | null;
  rowCount: number;
  finishedAt: string | null;
  rangeFrom: string | null;
  rangeTo: string | null;
  amazonReportId: string | null;
  documentId: string | null;
}
export interface ReportRowsAnswer { set: ReportRowsSet | null; lines: string[]; next: number | null }

type Deps = Pick<Repositories, 'persons' | 'personTokens' | 'amazonRegions' | 'esfReportRows'>;

/** NA / EU / FE of a region row (RequestSignedBy, else the API address). */
const codeOf = (r: { requestSignedBy?: string | null; apiEndpoint?: string | null }): string | null => {
  const signed = (r.requestSignedBy ?? '').trim().toUpperCase();
  if (signed === 'NA' || signed === 'EU' || signed === 'FE') return signed;
  const m = /-(na|eu|fe)\./i.exec(r.apiEndpoint ?? '');
  return m?.[1] ? m[1].toUpperCase() : null;
};

export async function reportRowsFor(repos: Deps, body: unknown): Promise<ReportRowsAnswer> {
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, 'Invalid request: sfUserId, type and sellerPartnerId or region are required.');
  const b = parsed.data;
  if (!b.sellerPartnerId && !b.region) throw new HttpError(400, 'Invalid request: sellerPartnerId or region is required.');
  const person = await repos.persons.getBySfUserId(b.sfUserId);
  if (!person) throw new HttpError(404, 'No account for this person.');

  const tokens = await repos.personTokens.getTokensForPerson(person.id); // active connections only
  let matched = tokens;
  if (b.sellerPartnerId) matched = matched.filter((t) => (t.sellerPartnerId ?? '').trim() === b.sellerPartnerId);
  if (b.region) {
    const out = [];
    for (const t of matched) {
      const region = await repos.amazonRegions.getByRegion(t.region).catch(() => null);
      if (region && codeOf(region) === b.region) out.push(t);
    }
    matched = out;
  }
  if (matched.length !== 1) return { set: null, lines: [], next: null }; // none, or not one connection: the reader fetches itself

  const type = REPORT_ROW_TYPES[b.type];
  const current = await repos.esfReportRows.currentSet(matched[0]!.id, type);
  if (!current) return { set: null, lines: [], next: null };
  if (b.setId && b.setId !== current.id) throw new HttpError(409, 'The report was replaced while being read: start again.');

  const limit = b.limit ?? DEFAULT_LINES;
  const rows = await repos.esfReportRows.readLines(current.id, b.after ?? 0, limit);
  const set: ReportRowsSet = {
    id: current.id, header: current.header, rowCount: current.rowCount, finishedAt: current.finishedAt?.toISOString() ?? null,
    rangeFrom: current.rangeFrom, rangeTo: current.rangeTo, amazonReportId: current.amazonReportId, documentId: current.documentId,
  };
  return { set, lines: rows.map((r) => r.line), next: rows.length === limit ? rows[rows.length - 1]!.id : null };
}
