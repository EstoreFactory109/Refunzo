/**
 * The per-seller pipeline (formerly tokenPipeline.ts, steps 1-11) cut into independent stages. Each stage is one FetchTasks row; any free worker
 * runs the next ready one. Reports are requested early and collected later instead of a worker waiting for Amazon to build them.
 *
 *   sellerName         step 1 (seller page scrape)
 *   shipments          step 2 -> one `shipmentItems` task per new shipment
 *   shipmentItems      step 3 for ONE shipment (items + listings)
 *   requestReport:T    create the report -> a `collectReport:T` task due later
 *   collectReport:T    report status; DONE -> download + store (steps 5, 7, 9, 11); FEES also -> `unitsSold` chunks
 *   unitsSold          step 6 for one group of ASINs
 *   lostCleanup        step 8          backendFees   step 10
 *   claimStatus        last: stamps every claim's window and status (src/claims/claimRules.ts)
 */
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { createGunzip, gunzipSync } from 'node:zlib';
import type { Redis } from 'ioredis';
import { addMonths, formatSpApiDate } from '../common/dates.js';
import { feeUnitsDays } from '../claims/claimRules.js';
import { dotnetTrim, isNullOrWhiteSpace } from '../common/dotnetString.js';
import { guidEq } from '../common/guid.js';
import type { PersonTokens } from '../db/schema/entities.js';
import type { RawHttp } from '../integrations/rawHttp.js';
import type { SpApiRequest } from '../integrations/spapi.js';
import {
  newCreateReportViewModel, newShipmentResponseViewModel,
  type AmazonRegionViewModel, type CreateReportResponseViewModel, type GetReportResponseViewModel, type ListingItemResponseViewModel,
  type ReportDocumentResponseViewModel, type ShipmentItemsResponseViewModel, type ShipmentResponseViewModel, type UnitsSoldResponseViewModel, type FinancialEventsResponseViewModel,
} from '../models/viewModels.js';
import type { FetchTask, NewTask, TaskStatus } from '../repositories/fetchRepository.js';
import type { Repositories } from '../repositories/index.js';
import { parseCustomerReturns, parseFeeEvents, parseOrderReimbursements, parseRefundEvents, parseSaleLines, type ReturnEvent } from '../repositories/returnEventsRepository.js';
import { getSellerUrl, tryDecompressGzip } from './amazonMarketplace.js';
import { addDaysText, chunkRange, dayStartIn, daysBetween, daysPerReport, fullDaysIn, orderDayZone, parseOrders, planRanges, rangeChunk, salesChannelOf, salesChannelsOf } from './ordersReport.js';
import type { Pacer } from './pacer.js';
import type { TokenCache } from './tokenCache.js';
import { compareDays, type SharedOrdersMode } from '../esf/sharedDocuments.js';
import type { SharedDocumentStore } from '../esf/store.js';

// REMOVAL_ORDERS comes before LEDGER_DETAIL: the ledger import skips disposals the seller ordered (requests run one after the other in this order)
// CUSTOMER_RETURNS and STORAGE_FEES feed the new claim types (BackendOtherClaims, QUIRKS #59)
export const REPORT_TYPES = ['FEES', 'LEDGER_SUMMARY', 'FBA_REIMB', 'REMOVAL_ORDERS', 'LEDGER_DETAIL', 'CUSTOMER_RETURNS', 'STORAGE_FEES', 'MONTHLY_REIMB'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
const AMAZON_REPORT: Record<ReportType, string> = {
  FEES: 'GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA',
  LEDGER_SUMMARY: 'GET_LEDGER_SUMMARY_VIEW_DATA',
  FBA_REIMB: 'GET_FBA_REIMBURSEMENTS_DATA',
  REMOVAL_ORDERS: 'GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA',
  LEDGER_DETAIL: 'GET_LEDGER_DETAIL_VIEW_DATA',
  CUSTOMER_RETURNS: 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA',
  STORAGE_FEES: 'GET_FBA_STORAGE_FEE_CHARGES_DATA',
  MONTHLY_REIMB: 'GET_FBA_REIMBURSEMENTS_DATA',
};
/** the monthly storage fee report is asked for from this day of the month (Amazon charges storage between the 7th and the 15th) */
export const STORAGE_FEES_FROM_DAY = 8;
const storageFeesKey = (tokenId: string, month: string) => `refunds:storageFees:${tokenId.toLowerCase()}:${month}`;
const REPORTS = '/reports/2021-06-30/reports';
const DOCUMENTS = '/reports/2021-06-30/documents';
export const MAX_ATTEMPTS = 3;

/** Which stage group (and so which queue and concurrency) a stage belongs to. */
export type StageGroup = 'api' | 'reportRequest' | 'reportCollect';
export const groupOf = (stage: string): StageGroup =>
  stage.startsWith('requestReport:') ? 'reportRequest' : stage.startsWith('collectReport:') ? 'reportCollect' : 'api';

export interface StageDeps {
  repos: Repositories;
  spapi: { callWithStatus<T>(r: SpApiRequest): Promise<{ status: number; data: T }> };
  tokens: TokenCache;
  pacer: Pacer;
  redis: Redis;
  http: RawHttp;
  newSellerNameMethod: boolean;
  /** DateTime.Now / DateTime.Today (naive, APP_TZ) */
  now: () => Date;
  today: () => Date;
  sleep: (ms: number) => Promise<void>;
  log: (message: string) => void;
  /** first look at a requested report (Amazon usually needs minutes to hours) */
  firstCollectDelayMs: number;
  /** next look at a report that is still being built */
  collectRetryMs: number;
  /** a report not built after this long is given up */
  reportGiveUpMs: number;
  unitsSoldChunk: number;
  /** sales numbers from the All Orders report (absent = the per-product orderMetrics step only) */
  sales?: SalesConfig;
  /** a downloaded report larger than this is stored in pieces of about this size (Node cannot hold more than ~512 MB of text in one string) */
  reportPieceBytes?: number;
  /** orders reports eStore Factory already fetched and shares (ESF_SHARED_ORDERS; absent or own = not used) */
  /** files eStore Factory shares: mode = orders (ESF_SHARED_ORDERS), fees = ESF_SHARED_FEES (unset = own) */
  shared?: { mode: SharedOrdersMode; fees?: SharedOrdersMode; store: SharedDocumentStore; baseUrl: string };
  /** Central fetch (ESF_SHARE_REFUNDS): tells eStore Factory about a ledger / reimbursement report just collected; never fails the stage. */
  announce?: (report: AnnouncedReport) => Promise<void>;
  /** Central fetch step 2 (ESF_KEEP_REPORT_ROWS): keep the raw ledger / reimbursement lines of eStore Factory-linked people for SellerQI to read. */
  keepReportRows?: boolean;
}

export type SalesSource = 'perAsin' | 'shadow' | 'orders';
export interface SalesConfig {
  /** perAsin: one orderMetrics call per product (the old way); shadow: the orders report runs and is compared, the old way still writes; orders: the orders report writes */
  source: SalesSource;
  /** PersonTokenIds (lower case) the orders report is used for; empty = every seller */
  pilot: Set<string>;
  /** first look at an orders report (Amazon builds most in a minute) and the next looks */
  firstCollectMs: number;
  retryMs: number;
  /** at most this many orders reports per seller per run (the 12-month catch-up spreads over runs) */
  maxReports: number;
  /** the last days fetched again every run: orders change status after they are placed */
  resyncDays: number;
}
const ORDERS_REPORT = 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL';
/** createReport allows a burst of about 15, then about 1 a minute (shared with the other report types) */
const ORDERS_BURST = 10;
const ORDERS_SPACING_MS = 65_000;

/** Amazon's 429 on creating a report: the seller's report allowance is used up (the old .NET app shares it); try again later, a few times. */
export const REPORT_QUOTA_RETRY_MS = 45 * 60_000;
export const REPORT_QUOTA_MAX_TRIES = 6;
const PIECE_BYTES = 64 * 1024 * 1024;

/**
 * The report unpacked as a stream and cut at line ends into pieces of about `max` characters, each starting with the header line.
 * Only the compressed download and one piece are in memory (unpacking a big seller's whole ledger needed 600 MB+).
 * Lines are joined with "\n" (a "\r\n" end loses its "\r"; the importers read both). An empty report gives one empty piece.
 */
export async function* streamReportPieces(bytes: Buffer, gzip: boolean, max: number): AsyncGenerator<string> {
  const source = Readable.from([bytes]);
  const input = gzip ? source.pipe(createGunzip()) : source;
  const decoder = new StringDecoder('utf8');
  let header: string | null = null;
  let lines: string[] = [];
  let size = 0;
  let pieces = 0;
  let rest = '';
  const take = (raw: string) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (header === null) { header = line; return false; }
    lines.push(line);
    size += line.length + 1;
    return size >= max;
  };
  for await (const chunk of input as AsyncIterable<Buffer>) { // a broken gzip rejects here
    const parts = (rest + decoder.write(chunk)).split('\n');
    rest = parts.pop()!;
    for (const part of parts) {
      if (take(part)) { yield `${header}\n${lines.join('\n')}`; pieces++; lines = []; size = 0; }
    }
  }
  rest += decoder.end();
  if (rest !== '') take(rest);
  if (header === null) { yield ''; return; }
  if (lines.length || pieces === 0) yield lines.length ? `${header}\n${lines.join('\n')}` : header;
}

export interface StageContext { task: FetchTask; token: PersonTokens; region: AmazonRegionViewModel }

/** What eStore Factory is told about a report Refunzo collected: SellerQI downloads the same Amazon document with its own token. */
export interface AnnouncedReport {
  sfUserId: string;
  type: 'ledger_summary' | 'ledger_detail' | 'reimbursements';
  region: 'NA' | 'EU' | 'FE';
  marketplaceId: string;
  reportId: string;
  reportDocumentId: string;
  from: string;
  to: string;
}
const ANNOUNCED: Partial<Record<ReportType, AnnouncedReport['type']>> = { LEDGER_SUMMARY: 'ledger_summary', LEDGER_DETAIL: 'ledger_detail', FBA_REIMB: 'reimbursements' };
/** NA / EU / FE: the region row's RequestSignedBy, else read from its API address. */
const regionCodeOf = (r: AmazonRegionViewModel): AnnouncedReport['region'] | null => {
  const signed = (r.requestSignedBy ?? '').trim().toUpperCase();
  if (signed === 'NA' || signed === 'EU' || signed === 'FE') return signed;
  const m = /-(na|eu|fe)\./i.exec(r.apiEndpoint ?? '');
  return m?.[1] ? (m[1].toUpperCase() as AnnouncedReport['region']) : null;
};

/** Tells eStore Factory about this report when the person is an eStore Factory customer; a failure is only noted. */
async function announceReport(ctx: StageContext, d: StageDeps, type: ReportType, reportId: string, reportDocumentId: string): Promise<string> {
  const kind = ANNOUNCED[type];
  if (!d.announce || !kind) return '';
  try {
    const person = await d.repos.persons.getPersonById(ctx.token.personId);
    if (!person?.sfUserId) return '';
    const region = regionCodeOf(ctx.region);
    if (!region) return `not shared with eStore Factory: unknown region ${ctx.region.region}`;
    const range = reportRange(d, type);
    await d.announce({ sfUserId: person.sfUserId, type: kind, region, marketplaceId: ctx.region.marketPlaceId, reportId, reportDocumentId, from: range.startText, to: range.endText });
    return 'shared with eStore Factory';
  } catch (e) {
    d.log(`${ctx.token.id} ${type}: eStore Factory not told (${errText(e)})`);
    return `not shared with eStore Factory (${errText(e)})`;
  }
}

/** Raw lines of one report text: [header, lines] (line ends removed, empty lines left out). */
export function splitReportText(text: string): { header: string | null; lines: string[] } {
  const all = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  const header = all.length && all[0]!.trim() !== '' ? all[0]! : null;
  return { header, lines: header === null ? [] : all.slice(1).filter((l) => l.trim() !== '') };
}

/**
 * Keeps a downloaded ledger / reimbursement report's raw lines for eStore Factory (central fetch step 2), after the claim writers ran.
 * Only with ESF_KEEP_REPORT_ROWS and for people linked to eStore Factory. Never fails the stage: a broken write drops the new set and
 * the previous complete one stays readable.
 */
class ReportRowsWriter {
  private setId: string | null = null;
  private broken = false;
  constructor(private readonly ctx: StageContext, private readonly d: StageDeps, private readonly type: ReportType, private readonly reportId: string, private readonly documentId: string) {}

  static async open(ctx: StageContext, d: StageDeps, type: ReportType, reportId: string, documentId: string): Promise<ReportRowsWriter | null> {
    if (!d.keepReportRows || !ANNOUNCED[type]) return null;
    try {
      const person = await d.repos.persons.getPersonById(ctx.token.personId);
      if (!person?.sfUserId) return null;
    } catch (e) {
      d.log(`${ctx.token.id} ${type}: raw lines not kept (${errText(e)})`);
      return null;
    }
    return new ReportRowsWriter(ctx, d, type, reportId, documentId);
  }

  async add(text: string): Promise<void> {
    if (this.broken) return;
    try {
      const { header, lines } = splitReportText(text);
      if (header === null) return;
      if (!this.setId) {
        const range = reportRange(this.d, this.type);
        this.setId = await this.d.repos.esfReportRows.startSet({ personTokenId: this.ctx.token.id, personId: this.ctx.token.personId, reportType: this.type,
          amazonReportId: this.reportId, documentId: this.documentId, rangeFrom: range.startText, rangeTo: range.endText });
        await this.d.repos.esfReportRows.setHeader(this.setId, header);
      }
      await this.d.repos.esfReportRows.appendLines(this.setId, lines);
    } catch (e) {
      this.broken = true;
      this.d.log(`${this.ctx.token.id} ${this.type}: raw lines not kept (${errText(e)})`);
    }
  }

  /** '' when nothing was kept, else a note for the task. */
  async finish(): Promise<string> {
    if (!this.setId) return '';
    try {
      if (this.broken) { await this.d.repos.esfReportRows.abandonSet(this.setId); return 'raw lines not kept (write failed)'; }
      await this.d.repos.esfReportRows.finishSet(this.setId);
      return 'raw lines kept for eStore Factory';
    } catch (e) {
      this.d.log(`${this.ctx.token.id} ${this.type}: raw lines not kept (${errText(e)})`);
      return 'raw lines not kept (write failed)';
    }
  }
}

export type StageOutcome =
  | { kind: 'done'; note?: string; spawn?: NewTask[] }
  /** run again later; countAttempt=false when we only wait for Amazon */
  | { kind: 'later'; at: Date; countAttempt: boolean; note?: string; spawn?: NewTask[] }
  | { kind: 'failed'; error: string }
  /** stop this seller: every open task of it is skipped */
  | { kind: 'stopSeller'; reason: string };

const blank = (s: string | null | undefined) => isNullOrWhiteSpace(s);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** The stages every eligible seller gets at the start of a daily run (the dynamic ones are created by the stages that discover them). */
export function initialTasks(token: PersonTokens, runDate: string): NewTask[] {
  const base = { runDate, personTokenId: token.id, personId: token.personId };
  return [
    ...(blank(token.sellerName) ? [{ ...base, stage: 'sellerName' }] : []),
    { ...base, stage: 'shipments' },
    ...REPORT_TYPES.map((t) => ({ ...base, stage: `requestReport:${t}` })),
    { ...base, stage: 'salesSync' },
    { ...base, stage: 'salesTotals' },
    { ...base, stage: 'lostCleanup' },
    { ...base, stage: 'backendFees' },
    { ...base, stage: 'refunds' },
    { ...base, stage: 'otherClaims' },
    { ...base, stage: 'claimStatus' },
  ];
}

/** A seller Amazon refused on everything: one shipments call a week tells whether access is back. */
export function probeTask(token: PersonTokens, runDate: string): NewTask {
  return { runDate, personTokenId: token.id, personId: token.personId, stage: 'shipments', chunk: 'probe' };
}

const TERMINAL: TaskStatus[] = ['done', 'failed', 'skipped'];
/** Every task of these stages (exact name, or a `prefix*`) is finished. Finished includes failed: as in the old pipeline, one broken step never blocks the others. */
const allFinished = (tasks: FetchTask[], stages: string[]) =>
  tasks.filter((t) => stages.some((s) => (s.endsWith('*') ? t.stage.startsWith(s.slice(0, -1)) : t.stage === s))).every((t) => TERMINAL.includes(t.status));

/** What a stage must wait for, within its seller's run. */
export function dependenciesMet(task: FetchTask, sellerTasks: FetchTask[]): boolean {
  const s = task.stage;
  if (s === 'shipmentItems') return allFinished(sellerTasks, ['shipments']);
  if (s.startsWith('requestReport:') && s !== 'requestReport:ORDERS') {
    // one report of a seller in flight at a time: each type waits for the previous type's request
    // and the first one waits for shipments (seconds), so the "403 on shipments AND reports" no-access check always sees both answers
    const i = REPORT_TYPES.indexOf(s.slice('requestReport:'.length) as ReportType);
    return i <= 0 ? allFinished(sellerTasks, ['shipments']) : allFinished(sellerTasks, [`requestReport:${REPORT_TYPES[i - 1]}`]);
  }
  // the fee import also values the shipments (processBackendShipmentsOnImport reads AllShipments + ShipmentItems)
  // ...and whether the per-product sales step is needed (the orders report refused?) is known once the orders requests answered
  if (s === 'collectReport:FEES') return allFinished(sellerTasks, ['shipments', 'shipmentItems', 'salesSync', 'requestReport:ORDERS']);
  if (s === 'salesSync') return allFinished(sellerTasks, ['shipments']);
  if (s === 'requestReport:ORDERS' || s === 'collectReport:ORDERS') return true;
  // compare: after Refunzo's own orders reports are stored (shared mode spawns none, so this is at once)
  if (s === 'sharedOrders') return allFinished(sellerTasks, ['salesSync', 'requestReport:ORDERS', 'collectReport:ORDERS']);
  // the totals go into FeeProtector rows, which the FEES import creates; shadow compares with what the per-product step stored, so after it
  if (s === 'salesTotals') return allFinished(sellerTasks, ['salesSync', 'requestReport:ORDERS', 'collectReport:ORDERS', 'sharedOrders', 'requestReport:FEES', 'collectReport:FEES', 'unitsSold']);
  // lost / underpaid / damaged imports value units with BackendShipmentItems.ReimbursementPerUnit, which the FEES import writes (the old pipeline ran fees first)
  if (s === 'collectReport:LEDGER_SUMMARY') return allFinished(sellerTasks, ['requestReport:FEES', 'collectReport:FEES']);
  // ...and inbound payments are matched to shipments by date, which the ledger detail's first receipts give (QUIRKS #62)
  if (s === 'collectReport:FBA_REIMB') return allFinished(sellerTasks, ['requestReport:FEES', 'collectReport:FEES', 'requestReport:LEDGER_DETAIL', 'collectReport:LEDGER_DETAIL']);
  // ...and the ledger detail also needs the seller's removal orders (its own disposals are not claimed); REMOVAL_ORDERS was requested first
  if (s === 'collectReport:LEDGER_DETAIL') return allFinished(sellerTasks, ['requestReport:FEES', 'collectReport:FEES', 'requestReport:REMOVAL_ORDERS', 'collectReport:REMOVAL_ORDERS']);
  if (s === 'lostCleanup') return allFinished(sellerTasks, ['requestReport:LEDGER_SUMMARY', 'collectReport:LEDGER_SUMMARY', 'requestReport:FBA_REIMB', 'collectReport:FBA_REIMB']);
  if (s === 'backendFees') return allFinished(sellerTasks, ['requestReport:FEES', 'collectReport:FEES', 'unitsSold', 'salesTotals']);
  // returns need the refunds, the returns received and the order reimbursements; removals the removal orders (and the costs, from the seller)
  if (s === 'otherClaims') return allFinished(sellerTasks, ['refunds', 'requestReport:FBA_REIMB', 'collectReport:FBA_REIMB', 'requestReport:REMOVAL_ORDERS', 'collectReport:REMOVAL_ORDERS', 'requestReport:CUSTOMER_RETURNS', 'collectReport:CUSTOMER_RETURNS']);
  // every claim table is written by then: shipments (FEES import), lost, underpaid, damaged / disposed / missing, fees, other claims
  if (s === 'claimStatus') return allFinished(sellerTasks, ['shipments', 'shipmentItems', 'requestReport:*', 'collectReport:*', 'unitsSold', 'salesTotals', 'lostCleanup', 'backendFees', 'refunds', 'otherClaims']);
  return true;
}

export async function runStage(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const s = ctx.task.stage;
  if (s === 'sellerName') return sellerName(ctx, d);
  if (s === 'shipments') return shipments(ctx, d);
  if (s === 'shipmentItems') return shipmentItems(ctx, d);
  if (s === 'salesSync') return salesSync(ctx, d);
  if (s === 'requestReport:ORDERS') return requestOrders(ctx, d);
  if (s === 'collectReport:ORDERS') return collectOrders(ctx, d);
  if (s === 'salesTotals') return salesTotals(ctx, d);
  if (s === 'sharedOrders') return sharedOrders(ctx, d);
  if (s.startsWith('requestReport:')) return requestReport(ctx, d, s.slice('requestReport:'.length) as ReportType);
  if (s.startsWith('collectReport:')) return collectReport(ctx, d, s.slice('collectReport:'.length) as ReportType);
  if (s === 'unitsSold') return unitsSold(ctx, d);
  if (s === 'lostCleanup') { await d.repos.backendLostInventory.deleteUnusedBackendLostInventoryData(ctx.token); return { kind: 'done' }; }
  if (s === 'backendFees') { await d.repos.backendFees.fetchAndStoreData(ctx.token); return { kind: 'done' }; }
  if (s === 'refunds') return refunds(ctx, d);
  if (s === 'otherClaims') {
    const r = await d.repos.backendOtherClaims.detectReturns(ctx.token);
    const m = await d.repos.backendOtherClaims.detectRemovals(ctx.token);
    const p = await d.repos.backendOtherClaims.detectRemovalProblems(ctx.token);
    return { kind: 'done', note: `returns +${r.inserted} ~${r.updated} -${r.removed}; removals +${m.inserted} ~${m.updated} -${m.removed}; removal problems +${p.inserted} ~${p.updated} -${p.removed}` };
  }
  if (s === 'claimStatus') {
    const n = await d.repos.claims.sweep(ctx.token.id, d.today(), ctx.token.personId);
    return { kind: 'done', note: Object.entries(n).map(([k, v]) => `${k} ${v}`).join(', ') };
  }
  return { kind: 'failed', error: `Unknown stage ${s}` };
}

// ------------------------------------------------------------------ helpers
async function api<T>(ctx: StageContext, d: StageDeps, method: 'GET' | 'POST', resource: string, query: [string, string][], model: string, body?: object) {
  const accessToken = await d.tokens.accessToken(ctx.token);
  return d.spapi.callWithStatus<T>({ region: ctx.region, accessToken, method, resource, query, model, context: ctx.token.sellerPartnerId, ...(body ? { body } : {}) });
}
const twelveMonthsAgo = (d: StageDeps) => formatSpApiDate(addMonths(d.today(), -12));
const todayText = (d: StageDeps) => formatSpApiDate(d.today());
/** units sold count over the fee claim window (90 days), not 12 months: older charges can no longer be claimed (QUIRKS #58) */
const feeUnitsFrom = (d: StageDeps, region: string) => formatSpApiDate(new Date(d.today().getTime() - feeUnitsDays(region) * 86_400_000));
const spawnFor = (ctx: StageContext, stage: string, extra: Partial<NewTask> = {}): NewTask =>
  ({ runDate: ctx.task.runDate, personTokenId: ctx.token.id, personId: ctx.token.personId, stage, ...extra });
const later = (d: StageDeps, ms: number) => new Date(d.now().getTime() + ms);

/**
 * Amazon refused this seller here (403). When it also refused the other "access" call of the run (shipments <-> first report), the seller has
 * not granted access at all: it is marked `no_access` and the rest of its run is skipped.
 */
async function refused(ctx: StageContext, d: StageDeps, other: string): Promise<StageOutcome | null> {
  const tasks = await d.repos.fetch.tasksOfSeller(ctx.task.runDate, ctx.token.id);
  const peer = tasks.find((t) => t.stage === other && t.chunk === '');
  if (peer && peer.error?.startsWith('403')) {
    await d.repos.fetch.markNoAccess(ctx.token.id, `${ctx.token.sellerPartnerId}: 403 on shipments and reports (${ctx.task.runDate})`);
    return { kind: 'stopSeller', reason: 'no access: Amazon answers 403 to shipments and reports' };
  }
  return null;
}

// ------------------------------------------------------------------ step 1
async function sellerName(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const t = ctx.token;
  if (!blank(t.sellerName)) return { kind: 'done', note: 'already named' };
  if (d.newSellerNameMethod) {
    const url = getSellerUrl(ctx.region.region, t.sellerPartnerId);
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    };
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const page = tryDecompressGzip(await d.http.getBytes(url, headers));
        if (page.includes('"isEmpty":true') || page.includes('"products":[]')) { await d.sleep(1000 * attempt); continue; }
        const match = /<h1[^>]*id\s*=\s*["']seller-name["'][^>]*>([\s\S]*?)<\/h1>/i.exec(page);
        if (match) { await d.repos.personTokens.saveSellerName(t.id, dotnetTrim(match[1]!)); return { kind: 'done' }; }
      } catch (e) {
        if (attempt === 3) return { kind: 'done', note: `seller page not readable: ${errText(e)}` }; // cosmetic: never worth a retry
      }
    }
    return { kind: 'done', note: 'seller name not found' };
  }
  const zip = await d.http.getBytes(`https://www.amazon.com/s?me=${t.sellerPartnerId}`, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36' });
  const page = gunzipSync(zip).toString('utf8');
  const ind = page.indexOf(`me=${t.sellerPartnerId}`);
  const gt = page.indexOf('>', ind);
  await d.repos.personTokens.saveSellerName(t.id, page.substring(gt + 1, page.indexOf('<', gt)));
  return { kind: 'done' };
}

// ------------------------------------------------------------------ step 2
async function shipments(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const probe = ctx.task.chunk === 'probe';
  const q = (extra: [string, string][]): [string, string][] => [['ShipmentStatusList', 'CLOSED'], ['LastUpdatedBefore', todayText(d)], ['LastUpdatedAfter', twelveMonthsAgo(d)], ...extra, ['MarketplaceId', ctx.region.marketPlaceId]];
  const first = await api<ShipmentResponseViewModel>(ctx, d, 'GET', '/fba/inbound/v0/shipments', q([['QueryType', 'DATE_RANGE']]), 'ShipmentResponseViewModel');
  if (probe) {
    if (first.status >= 200 && first.status <= 299) await d.repos.fetch.markAccessOk(ctx.token.id);
    else await d.repos.fetch.touchAccessCheck(ctx.token.id);
    return { kind: 'done', note: `probe answered ${first.status}` };
  }
  if (first.status === 403) return (await refused(ctx, d, 'requestReport:FEES')) ?? { kind: 'done', note: '403 shipments refused' };

  let vm: ShipmentResponseViewModel | null = first.data;
  const fresh: string[] = [...(await d.repos.allShipments.upsertShipments(vm ?? newShipmentResponseViewModel(), ctx.token))];
  let failures = 0;
  while (vm?.payload?.shipmentData && vm.payload.shipmentData.length > 0 && !blank(vm.payload.nextToken)) {
    try {
      vm = (await api<ShipmentResponseViewModel>(ctx, d, 'GET', '/fba/inbound/v0/shipments', q([['QueryType', 'NEXT_TOKEN'], ['NextToken', vm.payload.nextToken as string]]), 'ShipmentResponseViewModel')).data;
    } catch (e) {
      if (++failures >= 3) break; // fix #53: never retry the same NextToken forever
      await d.sleep(1000 * failures);
      continue;
    }
    failures = 0;
    fresh.push(...(await d.repos.allShipments.upsertShipments(vm ?? newShipmentResponseViewModel(), ctx.token)));
  }
  const ids = [...new Set(fresh.filter((x) => x !== ''))];
  return { kind: 'done', note: `${ids.length} new shipments`, spawn: ids.map((id) => spawnFor(ctx, 'shipmentItems', { chunk: id.slice(0, 64) })) };
}

// ------------------------------------------------------------------ step 3 (one shipment)
async function shipmentItems(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const ship = ctx.task.chunk;
  const items = (await api<ShipmentItemsResponseViewModel>(ctx, d, 'GET', `/fba/inbound/v0/shipments/${ship}/items`, [['MarketplaceId', ctx.region.marketPlaceId]], 'ShipmentItemsResponseViewModel')).data;
  await d.repos.shipmentItems.upsertShipmentItems(items, ctx.token);
  if (items.payload === null) return { kind: 'done', note: 'no items' };
  let refusals = 0;
  for (const sku of items.payload?.itemData?.map((i) => i.sellerSKU ?? '') ?? []) {
    if (refusals >= 3) return { kind: 'done', note: '403 listings refused three times in a row: the rest skipped' };
    await d.pacer.wait(ctx.token.sellerPartnerId, 'listings');
    // the SKU is one path segment: a "/" inside it must be encoded or Amazon reads a different path and answers 403
    const r = await api<ListingItemResponseViewModel>(ctx, d, 'GET', `/listings/2021-08-01/items/${ctx.token.sellerPartnerId}/${encodeURIComponent(sku)}`, [['marketplaceIds', ctx.region.marketPlaceId]], 'ListingItemResponseViewModel');
    refusals = r.status === 403 ? refusals + 1 : 0;
    await d.repos.listingItems.upsertListingItems(r.data, ctx.token, ship);
  }
  return { kind: 'done' };
}

// ------------------------------------------------------------------ reports
function reportRange(d: StageDeps, type: ReportType): { start: Date | null; end: Date | null; startText: string; endText: string } {
  if (type !== 'MONTHLY_REIMB' && type !== 'STORAGE_FEES') return { start: null, end: null, startText: twelveMonthsAgo(d), endText: todayText(d) };
  const prev = addMonths(d.today(), -1);
  const start = new Date(Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth(), 1));
  const end = new Date(Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth() + 1, 0));
  return { start, end, startText: formatSpApiDate(start), endText: formatSpApiDate(end) };
}

async function createReport(ctx: StageContext, d: StageDeps, type: ReportType) {
  const range = reportRange(d, type);
  const body = newCreateReportViewModel({ reportOptions: null, reportType: AMAZON_REPORT[type], dataStartTime: range.startText, dataEndTime: range.endText, marketplaceIds: [ctx.region.marketPlaceId] });
  return api<CreateReportResponseViewModel>(ctx, d, 'POST', REPORTS, [], 'CreateReportResponseViewModel', body);
}

async function requestReport(ctx: StageContext, d: StageDeps, type: ReportType): Promise<StageOutcome> {
  if (type === 'MONTHLY_REIMB') { // last month's reimbursements, once, from the 4th of the month (step 11)
    if (d.today().getUTCDate() < 4) return { kind: 'done', note: 'not due before the 4th' };
    const r = reportRange(d, type);
    if (await d.repos.reports.checkIfReportExists('FBA Reimbursements', r.start!, r.end!, ctx.token)) return { kind: 'done', note: 'already stored this month' };
  }
  if (type === 'STORAGE_FEES') { // last month's storage fees, once, from the 8th
    if (d.today().getUTCDate() < STORAGE_FEES_FROM_DAY) return { kind: 'done', note: `not due before the ${STORAGE_FEES_FROM_DAY}th` };
    if (await d.redis.get(storageFeesKey(ctx.token.id, ymd(reportRange(d, type).start!).slice(0, 7)))) return { kind: 'done', note: 'already stored this month' };
  }
  if (type === 'FEES' && d.shared?.fees === 'shared') { // eStore Factory already asked Amazon for this seller's fee estimates
    // Amazon refused this seller's shipments in this run: ask Amazon for the report too, so a seller with no access is found
    // ("403 on shipments AND reports") instead of being hidden behind eStore Factory's file
    const shipmentsRefused = (await d.repos.fetch.tasksOfSeller(ctx.task.runDate, ctx.token.id))
      .some((t) => t.stage === 'shipments' && t.chunk === '' && t.error?.startsWith('403'));
    const waiting = (await sharedOfType(d, ctx.token.id, 'fees')).filter((x) => Date.parse(x.expiresAt) > Date.now());
    if (!shipmentsRefused && waiting.length) {
      // stored by the collect task, which waits for the shipments and their items like Amazon's own fees report (the import values them)
      return { kind: 'done', note: 'fees file shared by eStore Factory: Amazon not asked', spawn: [spawnFor(ctx, 'collectReport:FEES', { payload: { shared: true } })] };
    }
  }
  const req = await d.repos.fetch.ensureReport(ctx.task.runDate, ctx.token.id, type);
  const created = await createReport(ctx, d, type);
  if (created.status === 403 && type === 'FEES') return (await refused(ctx, d, 'shipments')) ?? { kind: 'done', note: '403 report refused' };
  if (created.status === 403) return { kind: 'done', note: '403 report refused' };
  if (created.status === 429) { // the seller's report allowance is used up: not a broken request, so wait longer and do not burn the normal tries
    if (ctx.task.attempts < REPORT_QUOTA_MAX_TRIES) return { kind: 'later', at: later(d, REPORT_QUOTA_RETRY_MS), countAttempt: true, note: `create ${AMAZON_REPORT[type]} answered 429: trying again later` };
    await d.repos.fetch.reportRequested(req.id, null, `create answered 429 ${ctx.task.attempts} times`);
    return { kind: 'failed', error: `create ${AMAZON_REPORT[type]} answered 429 ${ctx.task.attempts} times` };
  }
  if (created.status === 400) { // Amazon will not build this report for this seller (e.g. not offered in its marketplace): asking again changes nothing
    return { kind: 'done', note: `Amazon answered 400: ${AMAZON_REPORT[type]} not available for this seller` };
  }
  if (blank(created.data.reportId)) {
    await d.repos.fetch.reportRequested(req.id, null, `create answered ${created.status}`);
    return { kind: 'failed', error: `create ${AMAZON_REPORT[type]} answered ${created.status}` }; // the executor retries a failure up to MAX_ATTEMPTS
  }
  await d.repos.fetch.reportRequested(req.id, created.data.reportId, null);
  return { kind: 'done', spawn: [spawnFor(ctx, `collectReport:${type}`, { notBefore: later(d, d.firstCollectDelayMs) })] };
}

async function store(ctx: StageContext, d: StageDeps, type: ReportType, text: string): Promise<string[]> {
  const problems: string[] = [];
  const attempt = async (label: string, f: () => Promise<void>) => { try { await f(); } catch (e) { problems.push(`${label}: ${errText(e)}`); } };
  const t = ctx.token;
  if (type === 'FEES') await attempt('fee protector', () => d.repos.feeProtector.storeAmazonTabbedData(text, t));
  if (type === 'LEDGER_SUMMARY') await attempt('ledger summary', () => d.repos.backendLostInventory.storeLedgerTabbedData(text, t));
  if (type === 'FBA_REIMB') {
    await attempt('lost inventory', () => d.repos.backendLostInventory.storeFBATabbedData(text, t));
    await attempt('underpaid', () => d.repos.backendUnderpaid.storeTabularData(text, t));
    await attempt('inbound paid', () => d.repos.backendShipments.storeInboundReimbursements(text, t).then(() => undefined));
    await attempt('order reimbursements', () => d.repos.returnEvents.store(parseOrderReimbursements(text), t).then(() => undefined));
  }
  if (type === 'CUSTOMER_RETURNS') await attempt('customer returns', () => d.repos.returnEvents.store(parseCustomerReturns(text), t).then(() => undefined));
  if (type === 'STORAGE_FEES') {
    await attempt('storage fees', async () => {
      await d.repos.backendOtherClaims.storeStorageFees(text, t);
      await d.redis.set(storageFeesKey(t.id, ymd(reportRange(d, type).start!).slice(0, 7)), '1', 'EX', 40 * 86_400);
    });
  }
  if (type === 'REMOVAL_ORDERS') await attempt('removal orders', () => d.repos.removalOrders.storeTabbedData(text, t).then(() => undefined));
  if (type === 'LEDGER_DETAIL') await attempt('damaged inventory', () => d.repos.backendDamagedInventory.storeTabularData(text, t));
  if (type === 'MONTHLY_REIMB') {
    const r = reportRange(d, type);
    await attempt('monthly reimbursements', () => d.repos.reports.storeFBAReimbursementsReportData(text, r.start!, r.end!, t));
  }
  return problems;
}

async function collectReport(ctx: StageContext, d: StageDeps, type: ReportType): Promise<StageOutcome> {
  if (type === 'FEES' && (ctx.task.payload as { shared?: boolean } | null)?.shared) {
    const file = await sharedFeesText(ctx, d);
    if (file) {
      const problems = file.text.trim() === '' ? [] : await store(ctx, d, 'FEES', file.text);
      const spawn = await unitsSoldSpawn(ctx, d);
      const note = `fees file ${file.documentId} shared by eStore Factory: Amazon not asked`;
      return { kind: 'done', note: problems.length ? `${note}; stored with problems: ${problems.join('; ')}` : note, spawn };
    }
    // the file is gone (expired, refused, download failed): Amazon is asked, and this task collects that report
    const req = await d.repos.fetch.ensureReport(ctx.task.runDate, ctx.token.id, type);
    const created = await createReport(ctx, d, type);
    if (blank(created.data.reportId)) return { kind: 'failed', error: `shared fees file unusable; create ${AMAZON_REPORT[type]} answered ${created.status}` };
    await d.repos.fetch.reportRequested(req.id, created.data.reportId, null);
    await d.repos.fetch.updatePayload(ctx.task.id, null);
    return { kind: 'later', at: later(d, d.firstCollectDelayMs), countAttempt: false, note: 'shared fees file unusable: Amazon asked' };
  }
  const req = await d.repos.fetch.getReport(ctx.task.runDate, ctx.token.id, type);
  if (!req?.reportId) return { kind: 'failed', error: 'no requested report to collect' };
  const got = (await api<GetReportResponseViewModel>(ctx, d, 'GET', `${REPORTS}/${req.reportId}`, [], 'GetReportResponseViewModel')).data;
  await d.repos.fetch.reportChecked(req.id, got.processingStatus, got.reportDocumentId);

  // CANCELLED without a cancel request is Amazon's "no data for this period" (e.g. no reimbursements last month): an empty answer, not an error
  if (got.processingStatus === 'CANCELLED') {
    await d.repos.fetch.reportStored(req.id, null);
    return { kind: 'done', note: 'Amazon has no data for this period (CANCELLED)' };
  }
  if (got.processingStatus === 'FATAL') {
    if (req.attempts >= MAX_ATTEMPTS) {
      await d.repos.fetch.reportStored(req.id, `Amazon answered ${got.processingStatus} ${req.attempts} times: needs a look`);
      return { kind: 'failed', error: `${AMAZON_REPORT[type]} ${got.processingStatus} after ${req.attempts} requests` };
    }
    const again = await createReport(ctx, d, type); // Amazon does not recover a FATAL report: ask for a new one
    await d.repos.fetch.reportRequested(req.id, again.data.reportId ?? null, again.data.reportId ? `previous one ${got.processingStatus}` : `re-request answered ${again.status}`);
    return { kind: 'later', at: later(d, d.firstCollectDelayMs), countAttempt: false, note: `${got.processingStatus}: requested again` };
  }
  if (got.processingStatus !== 'DONE' || blank(got.reportDocumentId)) {
    if (req.requestedAt && d.now().getTime() - req.requestedAt.getTime() > d.reportGiveUpMs) {
      await d.repos.fetch.reportStored(req.id, `not built after ${Math.round(d.reportGiveUpMs / 3_600_000)} h (${got.processingStatus})`);
      return { kind: 'failed', error: `${AMAZON_REPORT[type]} still ${got.processingStatus}` };
    }
    return { kind: 'later', at: later(d, d.collectRetryMs), countAttempt: false, note: got.processingStatus ?? 'not ready' };
  }

  const doc = (await api<ReportDocumentResponseViewModel>(ctx, d, 'GET', `${DOCUMENTS}/${got.reportDocumentId}`, [], 'ReportDocumentResponseViewModel')).data;
  if (blank(doc.url)) return { kind: 'failed', error: 'report document has no download address' };
  const bytes = await d.http.getBytes(doc.url as string);
  const gzip = !blank(doc.compressionAlgorithm) && doc.compressionAlgorithm === 'GZIP';
  const problems: string[] = [];
  let empty = true; // Amazon answers "no data for this seller" with an EMPTY document: nothing to store, and not an error
  const keep = await ReportRowsWriter.open(ctx, d, type, req.reportId, got.reportDocumentId as string);
  if (type === 'LEDGER_DETAIL') {
    // the damaged-inventory store finds and updates existing rows, so a ledger can be stored piece by piece; a few big sellers' ledgers are
    // over 512 MB of text (more than one string can hold), so they are unpacked as a stream and only one piece is in memory at a time
    const started = Date.now();
    let pieces = 0, chars = 0;
    for await (const piece of streamReportPieces(bytes, gzip, d.reportPieceBytes ?? PIECE_BYTES)) {
      if (piece.trim() === '') continue;
      empty = false;
      pieces++;
      chars += piece.length;
      problems.push(...(await store(ctx, d, type, piece)));
      await keep?.add(piece); // after the claim writers, piece by piece
    }
    if (pieces > 1) d.log(`LEDGER_DETAIL ${ctx.token.sellerPartnerId}: ${pieces} pieces, ${Math.round(chars / 1_048_576)} MB, ${Math.round((Date.now() - started) / 1000)} s`);
  } else {
    const text = (gzip ? gunzipSync(bytes) : bytes).toString('utf8');
    if (text.trim() !== '') { empty = false; problems.push(...(await store(ctx, d, type, text))); await keep?.add(text); }
  }
  const kept = keep ? await keep.finish() : '';
  await d.repos.fetch.reportStored(req.id, problems.length ? problems.join('; ').slice(0, 2000) : null);

  const spawn: NewTask[] = type === 'FEES' ? await unitsSoldSpawn(ctx, d) : [];
  let compared = '';
  if (type === 'FEES' && d.shared?.fees === 'compare') { // checked against the file eStore Factory shared; nothing written
    const file = await sharedFeesText(ctx, d);
    if (file) {
      const own = gzip ? gunzipSync(bytes).toString('utf8') : bytes.toString('utf8');
      const r = compareFees(file.text, own);
      const line = `fees compare ${file.documentId}: ${r.both} SKUs in both, ${r.onlyShared} only in shared, ${r.onlyOwn} only in Refunzo, ${r.feeDiffer} fees differ${r.sample.length ? ` (${r.sample.join('; ')})` : ''}`;
      d.log(`${ctx.token.id} ${line}`);
      compared = line;
    }
  }
  const told = empty ? '' : await announceReport(ctx, d, type, req.reportId, got.reportDocumentId as string);
  const withCompare = (note?: string) => [note, compared, told, kept].filter(Boolean).join(' | ') || undefined;
  if (problems.length) return { kind: 'done', note: withCompare(`stored with problems: ${problems.join('; ')}`), spawn };
  return empty ? { kind: 'done', note: withCompare('empty report: Amazon has no data for this period'), spawn } : { kind: 'done', note: withCompare(), spawn };
}

// ------------------------------------------------------------------ step 6 (one group of ASINs)
// ------------------------------------------------------------------ sales numbers from the All Orders report
/** How this seller's sales numbers are fetched in this run. */
export function salesMode(d: StageDeps, token: PersonTokens): SalesSource {
  if (!d.sales || d.sales.source === 'perAsin') return 'perAsin';
  if (d.sales.pilot.size && !d.sales.pilot.has(token.id.toLowerCase())) return 'perAsin';
  return d.sales.source;
}

/** The old one-call-per-product step runs: not using orders, shadow (it still writes), or the orders report was refused / not possible. */
async function perProductSales(ctx: StageContext, d: StageDeps): Promise<boolean> {
  const mode = salesMode(d, ctx.token);
  if (mode !== 'orders') return true;
  const tasks = await d.repos.fetch.tasksOfSeller(ctx.task.runDate, ctx.token.id);
  return tasks.some((t) => (t.stage === 'requestReport:ORDERS' && t.error?.startsWith('403')) || (t.stage === 'salesSync' && t.error?.startsWith('per-product')));
}

/**
 * The 12-month window (twelveMonthsAgo -- today) of the run's own day: [from, today) as days; `last` = yesterday.
 * Based on the RUN date, not the clock: a run still working after midnight must not shift its window by a day (that left a day "not fetched yet").
 */
function salesWindow(runDate: string) {
  return { from: ymd(addMonths(new Date(`${runDate}T00:00:00Z`), -12)), today: runDate, last: addDaysText(runDate, -1) };
}

async function salesSync(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  if (salesMode(d, ctx.token) === 'perAsin') return { kind: 'done', note: 'per-product sales numbers' };
  if (!salesChannelOf(ctx.token.region)) return { kind: 'done', note: `per-product sales numbers: no sales channel known for region "${ctx.token.region}"` };
  const cfg = d.sales!;
  const w = salesWindow(ctx.task.runDate);
  const sharedMode = d.shared?.mode ?? 'own';
  // shared: the files eStore Factory already fetched are saved first; Amazon is then asked only for the days still missing
  // (the 12-month history, days no file covered). A file whose download failed is tried again later by its own task.
  let fromFiles: SharedFilesResult | null = null;
  if (sharedMode === 'shared') fromFiles = await useSharedOrderFiles(ctx, d);
  const fetched = await d.repos.fetch.salesFetchedDays(ctx.token.id, w.from, w.last);
  // how busy the seller is decides the days per report: the last 30 fetched days, else the per-product numbers already stored
  const recent = await d.repos.fetch.salesUnits(ctx.token.id, addDaysText(w.last, -29), w.last);
  const fetchedRecent = daysBetween(addDaysText(w.last, -29), w.last).filter((x) => fetched.has(x)).length;
  let perDay = fetchedRecent >= 7 ? recent / fetchedRecent : 0;
  if (fetchedRecent < 7) {
    const seen = new Map<string, number>();
    for (const r of await d.repos.feeProtector.getAllByPersonId(ctx.token.personId)) seen.set(r.asin, r.unitsSold ?? 0);
    perDay = [...seen.values()].reduce((s, v) => s + v, 0) / feeUnitsDays(ctx.token.region);
  }
  // a file saved this run already brought the recent days up to date: no re-fetch of them from Amazon
  const resyncDays = fromFiles && fromFiles.savedDays > 0 ? 0 : cfg.resyncDays;
  const ranges = planRanges({ windowFrom: w.from, yesterday: w.last, fetched, resyncDays, perReport: daysPerReport(perDay), cap: cfg.maxReports });
  const spawn = ranges.map((r, i) => spawnFor(ctx, 'requestReport:ORDERS', { chunk: rangeChunk(r), ...(i >= ORDERS_BURST ? { notBefore: later(d, (i - ORDERS_BURST + 1) * ORDERS_SPACING_MS) } : {}) }));
  const total = daysBetween(w.from, w.last).length;
  if (sharedMode === 'compare') spawn.push(spawnFor(ctx, 'sharedOrders'));
  if (fromFiles?.retry) spawn.push(spawnFor(ctx, 'sharedOrders', { notBefore: later(d, SHARED_RETRY_MS) }));
  const shared = fromFiles ? `; shared files: ${fromFiles.notes.join(' | ') || 'none waiting, Amazon asked'}` : '';
  return { kind: 'done', note: `${ranges.length} orders reports of up to ${daysPerReport(perDay)} days (${fetched.size} of ${total} days fetched before)${shared}`, spawn };
}

/** The waiting files of one type for a connection (a file stored before types existed is an orders file). */
async function sharedOfType(d: StageDeps, tokenId: string, type: 'orders' | 'fees') {
  if (!d.shared) return [];
  return (await d.shared.store.sharedFor(tokenId)).filter((x) => (x.type ?? 'orders') === type);
}

/**
 * The newest waiting fees file's text, or null (none, expired, or the download failed: the caller then asks Amazon as before).
 * Every fees file of the connection is dropped once one was read or found gone, so an older file is never used later.
 */
async function sharedFeesText(ctx: StageContext, d: StageDeps): Promise<{ text: string; documentId: string } | null> {
  const sh = d.shared;
  if (!sh) return null;
  const docs = await sharedOfType(d, ctx.token.id, 'fees');
  const live = docs.filter((x) => Date.parse(x.expiresAt) > Date.now());
  for (const x of docs) if (!live.includes(x)) await sh.store.dropShared(ctx.token.id, x.documentId);
  const doc = live[live.length - 1];
  if (!doc) return null;
  try {
    const bytes = await d.http.getBytes(`${sh.baseUrl}${doc.path}`, { Authorization: `Bearer ${doc.token}` });
    for (const x of live) await sh.store.dropShared(ctx.token.id, x.documentId);
    return { text: (doc.gzip ? gunzipSync(bytes) : bytes).toString('utf8'), documentId: doc.documentId };
  } catch (e) {
    if (goneStatus(e)) await sh.store.dropShared(ctx.token.id, doc.documentId);
    d.log(`shared fees ${ctx.token.id} ${doc.documentId}: download failed (${errText(e)})`);
    return null;
  }
}

/** SKUs and fee totals (estimated-fee-total) of two fee estimate files. */
export function compareFees(shared: string, own: string): { both: number; onlyShared: number; onlyOwn: number; feeDiffer: number; sample: string[] } {
  const read = (text: string) => {
    const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
    const head = (lines[0] ?? '').split('\t').map((h) => h.trim().toLowerCase());
    const sku = head.indexOf('sku'), fee = head.indexOf('estimated-fee-total');
    const out = new Map<string, string>();
    if (sku < 0) return out;
    for (const l of lines.slice(1)) { const c = l.split('\t'); if (c[sku]) out.set(c[sku]!.trim(), fee >= 0 ? (c[fee] ?? '').trim() : ''); }
    return out;
  };
  const a = read(shared), b = read(own);
  const r = { both: 0, onlyShared: 0, onlyOwn: 0, feeDiffer: 0, sample: [] as string[] };
  for (const [k, v] of a) {
    if (!b.has(k)) { r.onlyShared++; if (r.sample.length < 5) r.sample.push(`${k} only in shared`); continue; }
    r.both++;
    const x = Number(v), y = Number(b.get(k));
    if (v !== b.get(k) && !(Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 0.005)) { r.feeDiffer++; if (r.sample.length < 5) r.sample.push(`${k} fee shared ${v || '-'} own ${b.get(k) || '-'}`); }
  }
  for (const k of b.keys()) if (!a.has(k)) { r.onlyOwn++; if (r.sample.length < 5) r.sample.push(`${k} only in Refunzo`); }
  return r;
}

/** The unitsSold chunks a stored FEES report starts (per-product sales). */
async function unitsSoldSpawn(ctx: StageContext, d: StageDeps): Promise<NewTask[]> {
  const spawn: NewTask[] = [];
  if (!(await perProductSales(ctx, d))) return spawn;
  const asins = await d.repos.feeProtector.getAllASINs(ctx.token.personId);
  for (let i = 0; i * d.unitsSoldChunk < asins.length; i++) spawn.push(spawnFor(ctx, 'unitsSold', { chunk: String(i), payload: asins.slice(i * d.unitsSoldChunk, (i + 1) * d.unitsSoldChunk) }));
  return spawn;
}

/** Retry a shared file whose download failed for a reason that may pass (not 401 / 404 / 410). */
const SHARED_RETRY_MS = 30 * 60_000;
const goneStatus = (e: unknown) => /status code does not indicate success: (401|403|404|410)\b/.test(errText(e));

/** When eStore Factory stored the file: the first 4 bytes of its id (a MongoDB ObjectId) are the second it was made. */
export function sharedFileMadeAt(documentId: string): Date | null {
  const secs = Number.parseInt(documentId.slice(0, 8), 16);
  return Number.isFinite(secs) && secs > 0 ? new Date(secs * 1000) : null;
}

/** Days a shared file may write: not fetched yet, or fetched before the file was made (an older file never overwrites newer numbers). */
export function daysOlderThan(days: string[], fetchedAt: Map<string, Date | null>, madeAt: Date | null): string[] {
  if (!madeAt) return days.filter((x) => !fetchedAt.has(x));
  return days.filter((x) => {
    if (!fetchedAt.has(x)) return true;
    const at = fetchedAt.get(x);
    return !at || at.getTime() < madeAt.getTime();
  });
}

interface SharedFilesResult { notes: string[]; retry: number; savedDays: number }

/**
 * The orders files eStore Factory shared with this connection (esf/sharedDocuments.ts), oldest first. compare: each file's whole days
 * already stored by Refunzo's own fetch are compared ASIN by ASIN (written nowhere, the result is the note); shared: its whole days in
 * the window are saved as the orders report would have saved them, except days Refunzo fetched itself after the file was made.
 * A used, expired or refused file is forgotten; a download that may pass is counted in `retry` and the file kept.
 */
async function useSharedOrderFiles(ctx: StageContext, d: StageDeps): Promise<SharedFilesResult> {
  const sh = d.shared!;
  const w = salesWindow(ctx.task.runDate);
  const out: SharedFilesResult = { notes: [], retry: 0, savedDays: 0 };
  for (const doc of await sharedOfType(d, ctx.token.id, 'orders')) {
    if (Date.parse(doc.expiresAt) <= Date.now()) { await sh.store.dropShared(ctx.token.id, doc.documentId); out.notes.push(`${doc.documentId}: expired`); continue; }
    let bytes: Buffer;
    try {
      bytes = await d.http.getBytes(`${sh.baseUrl}${doc.path}`, { Authorization: `Bearer ${doc.token}` });
    } catch (e) {
      if (goneStatus(e)) { await sh.store.dropShared(ctx.token.id, doc.documentId); out.notes.push(`${doc.documentId}: ${errText(e)}`); } else { out.retry++; out.notes.push(`${doc.documentId}: download failed (${errText(e)})`); }
      continue;
    }
    const zone = orderDayZone(ctx.token.region);
    const parsed = parseOrders((doc.gzip ? gunzipSync(bytes) : bytes).toString('utf8'), salesChannelsOf(ctx.token.region), zone);
    const days = fullDaysIn(doc.from, doc.to, zone).filter((x) => x >= w.from && x <= w.last);
    if (days.length === 0) out.notes.push(`${doc.documentId}: no whole day in the window`);
    else if (parsed.lines === 0) out.notes.push(`${doc.documentId}: empty file, nothing ${sh.mode === 'compare' ? 'compared' : 'saved'}`);
    else if (sh.mode === 'compare') {
      const [first, last] = [days[0]!, days[days.length - 1]!];
      const fetched = await d.repos.fetch.salesFetchedDays(ctx.token.id, first, last);
      const checked = days.filter((x) => fetched.has(x));
      const r = compareDays(parsed.days, await d.repos.fetch.salesByDay(ctx.token.id, first, last), checked);
      const sample = r.differ.slice(0, 5).map((x) => `${x.day} ${x.asin} shared ${x.shared} own ${x.own}`).join('; ');
      out.notes.push(`${doc.documentId}: ${checked.length} days compared, ${r.same} same, ${checked.length - r.same} differ${sample ? ` (${sample})` : ''}`);
      if (r.differ.length) d.log(`shared orders compare ${ctx.token.id} ${doc.documentId}: ${r.differ.length} differences, e.g. ${sample}`);
    } else {
      const [first, last] = [days[0]!, days[days.length - 1]!];
      const madeAt = sharedFileMadeAt(doc.documentId);
      const write = daysOlderThan(days, await d.repos.fetch.salesFetchedAt(ctx.token.id, first, last), madeAt);
      if (write.length) await d.repos.fetch.salesReplaceDays(ctx.token.id, first, last, parsed.days, write, madeAt ?? undefined);
      out.savedDays += write.length;
      const kept = days.length - write.length;
      out.notes.push(`${doc.documentId}: ${write.length} days saved (${parsed.units} units in the file)${kept ? `, ${kept} fetched by Refunzo after the file was made kept` : ''}`);
    }
    await sh.store.dropShared(ctx.token.id, doc.documentId);
  }
  return out;
}

/** The shared orders files on their own: compare mode after Refunzo's own reports, or a shared file whose download failed, again. */
async function sharedOrders(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const sh = d.shared;
  if (!sh || sh.mode === 'own') return { kind: 'done', note: 'shared orders files not used' };
  const r = await useSharedOrderFiles(ctx, d);
  const note = r.notes.join(' | ') || 'no shared orders file';
  if (r.retry && ctx.task.attempts < MAX_ATTEMPTS) return { kind: 'later', at: later(d, SHARED_RETRY_MS), countAttempt: true, note };
  return { kind: 'done', note };
}

async function createOrdersReport(ctx: StageContext, d: StageDeps, r: { from: string; to: string }) {
  const zone = orderDayZone(ctx.token.region);
  const start = new Date(dayStartIn(r.from, zone)).toISOString();
  const end = new Date(dayStartIn(addDaysText(r.to, 1), zone) - 1000).toISOString();
  const body = newCreateReportViewModel({ reportOptions: null, reportType: ORDERS_REPORT, dataStartTime: start, dataEndTime: end, marketplaceIds: [ctx.region.marketPlaceId] });
  return api<CreateReportResponseViewModel>(ctx, d, 'POST', REPORTS, [], 'CreateReportResponseViewModel', body);
}

async function requestOrders(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const created = await createOrdersReport(ctx, d, chunkRange(ctx.task.chunk));
  if (created.status === 403) return { kind: 'done', note: '403 orders report refused: per-product sales numbers this run' };
  if (created.status === 429) {
    if (ctx.task.attempts < REPORT_QUOTA_MAX_TRIES) return { kind: 'later', at: later(d, REPORT_QUOTA_RETRY_MS), countAttempt: true, note: 'create orders report answered 429: trying again later' };
    return { kind: 'failed', error: `create orders report answered 429 ${ctx.task.attempts} times` };
  }
  if (created.status === 400) return { kind: 'done', note: 'Amazon answered 400: orders report not available for this seller' };
  if (blank(created.data.reportId)) return { kind: 'failed', error: `create orders report answered ${created.status}` };
  const payload = { reportId: created.data.reportId, requests: 1, requestedAt: d.now().toISOString() };
  return { kind: 'done', spawn: [spawnFor(ctx, 'collectReport:ORDERS', { chunk: ctx.task.chunk, payload, notBefore: later(d, d.sales?.firstCollectMs ?? d.firstCollectDelayMs) })] };
}

interface OrdersPayload { reportId: string; requests: number; requestedAt: string }

/** Ask for the same range again (Amazon could not build it, or returned a suspicious empty one); the collect task keeps the new id. */
async function reRequestOrders(ctx: StageContext, d: StageDeps, p: OrdersPayload, why: string): Promise<StageOutcome> {
  if (p.requests >= MAX_ATTEMPTS) return { kind: 'failed', error: `orders report ${why} after ${p.requests} requests` };
  const again = await createOrdersReport(ctx, d, chunkRange(ctx.task.chunk));
  if (blank(again.data.reportId)) return { kind: 'later', at: later(d, REPORT_QUOTA_RETRY_MS), countAttempt: true, note: `${why}: re-request answered ${again.status}` };
  await d.repos.fetch.updatePayload(ctx.task.id, { reportId: again.data.reportId, requests: p.requests + 1, requestedAt: d.now().toISOString() });
  return { kind: 'later', at: later(d, d.sales?.firstCollectMs ?? d.firstCollectDelayMs), countAttempt: false, note: `${why}: requested again` };
}

async function collectOrders(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const p = ctx.task.payload as OrdersPayload | null;
  if (!p?.reportId) return { kind: 'failed', error: 'no requested orders report to collect' };
  const range = chunkRange(ctx.task.chunk);
  const everyDay = daysBetween(range.from, range.to);
  const got = (await api<GetReportResponseViewModel>(ctx, d, 'GET', `${REPORTS}/${p.reportId}`, [], 'GetReportResponseViewModel')).data;
  if (got.processingStatus === 'CANCELLED') { // no orders in the range
    await d.repos.fetch.salesReplaceDays(ctx.token.id, range.from, range.to, new Map(), everyDay);
    return { kind: 'done', note: 'no orders in this range (CANCELLED)' };
  }
  if (got.processingStatus === 'FATAL') return reRequestOrders(ctx, d, p, 'FATAL');
  if (got.processingStatus !== 'DONE' || blank(got.reportDocumentId)) {
    if (d.now().getTime() - Date.parse(p.requestedAt) > d.reportGiveUpMs) return { kind: 'failed', error: `orders report still ${got.processingStatus}` };
    return { kind: 'later', at: later(d, d.sales?.retryMs ?? d.collectRetryMs), countAttempt: false, note: got.processingStatus ?? 'not ready' };
  }
  const doc = (await api<ReportDocumentResponseViewModel>(ctx, d, 'GET', `${DOCUMENTS}/${got.reportDocumentId}`, [], 'ReportDocumentResponseViewModel')).data;
  if (blank(doc.url)) return { kind: 'failed', error: 'orders report document has no download address' };
  const bytes = await d.http.getBytes(doc.url as string);
  const text = (!blank(doc.compressionAlgorithm) && doc.compressionAlgorithm === 'GZIP' ? gunzipSync(bytes) : bytes).toString('utf8');
  const parsed = parseOrders(text, salesChannelsOf(ctx.token.region), orderDayZone(ctx.token.region));
  // Amazon sometimes builds this report empty (no document, or only a header) for days that do have orders (SellerQI saw it): a seller that sold in the
  // week before OR after the range gets another try. The catch-up runs newest first, so the days after are the ones already fetched.
  if (parsed.lines === 0 && p.requests < MAX_ATTEMPTS) {
    const near = (await d.repos.fetch.salesUnits(ctx.token.id, addDaysText(range.from, -7), addDaysText(range.from, -1)))
      + (await d.repos.fetch.salesUnits(ctx.token.id, addDaysText(range.to, 1), addDaysText(range.to, 7)));
    if (near > 0) return reRequestOrders(ctx, d, p, 'empty report');
  }
  await d.repos.fetch.salesReplaceDays(ctx.token.id, range.from, range.to, parsed.days, everyDay);
  return { kind: 'done', note: `${parsed.units} units, ${parsed.lines} order lines` };
}

async function salesTotals(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const mode = salesMode(d, ctx.token);
  if (mode === 'perAsin') return { kind: 'done', note: 'per-product sales numbers' };
  const w = salesWindow(ctx.task.runDate);
  const total = daysBetween(w.from, w.last).length;
  const fetched = (await d.repos.fetch.salesFetchedDays(ctx.token.id, w.from, w.last)).size;
  await d.repos.fetch.salesDeleteBefore(ctx.token.id, ymd(addMonths(new Date(`${w.today}T00:00:00Z`), -13)));
  if (fetched < total) return { kind: 'done', note: `catch-up: ${fetched} of ${total} days fetched; sales numbers left as they are` };
  const totals = await d.repos.fetch.salesTotals(ctx.token.id, addDaysText(w.today, -feeUnitsDays(ctx.token.region)), w.today);
  if (mode === 'shadow') { // compare with what the per-product step stored, write nothing
    const stored = new Map<string, number>();
    for (const r of await d.repos.feeProtector.getAllByPersonId(ctx.token.personId)) stored.set(r.asin, r.unitsSold ?? 0);
    let same = 0, differ = 0, worst = { asin: '', stored: 0, orders: 0 };
    for (const [asin, s] of stored) {
      const o = totals.get(asin) ?? 0;
      if (o === s) { same++; continue; }
      differ++;
      if (Math.abs(o - s) > Math.abs(worst.orders - worst.stored)) worst = { asin, stored: s, orders: o };
    }
    const note = `shadow: ${same} ASINs equal, ${differ} differ${differ ? ` (largest ${worst.asin}: stored ${worst.stored}, orders ${worst.orders})` : ''}`;
    d.log(`Sales ${ctx.token.sellerPartnerId}: ${note}`);
    return { kind: 'done', note };
  }
  // A year with no sales in the seller's own marketplace, while the numbers stored so far say it sold: more likely a sales-channel name that does not
  // match this region (or a broken filter) than a real zero. Writing it would zero every product, so flag it instead (the daily email lists failed tasks).
  if (totals.size === 0) {
    const storedUnits = (await d.repos.feeProtector.getAllByPersonId(ctx.token.personId)).reduce((s, r) => s + (r.unitsSold ?? 0), 0);
    if (storedUnits > 0) {
      return { kind: 'failed', error: `orders reports show no sales in ${salesChannelsOf(ctx.token.region).join(' / ')} but the stored numbers say ${storedUnits} units sold: check the sales channel name for region ${ctx.token.region}; nothing was written` };
    }
  }
  const r = await d.repos.feeProtector.setUnitsSold(ctx.token.personId, totals);
  return { kind: 'done', note: `sales numbers from orders: ${r.changed} of ${r.rows} rows changed` };
}

/** One chunk per seller at a time (the dispatcher already keeps it so; this also covers chunks queued earlier and a second worker). */
async function unitsSold(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const lock = `refunds:lock:unitsSold:${ctx.token.id.toLowerCase()}`;
  if ((await d.redis.set(lock, ctx.task.id, 'PX', 30 * 60_000, 'NX')) !== 'OK' && (await d.redis.get(lock)) !== ctx.task.id) {
    return { kind: 'later', at: later(d, 60_000), countAttempt: false, note: 'another sales-number chunk of this seller is running' };
  }
  try {
    return await unitsSoldChunk(ctx, d);
  } finally {
    await d.redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0", 1, lock, ctx.task.id);
  }
}

async function unitsSoldChunk(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const forbiddenKey = `refunds:forbidden:orderMetrics:${ctx.task.runDate}:${ctx.token.id.toLowerCase()}`;
  if (await d.redis.get(forbiddenKey)) return { kind: 'done', note: '403 sales numbers refused earlier in this run' };
  const asins = (ctx.task.payload as string[] | null) ?? [];
  for (const asin of asins) {
    await d.pacer.wait(ctx.token.sellerPartnerId, 'orderMetrics');
    const { status, data } = await api<UnitsSoldResponseViewModel>(ctx, d, 'GET', '/sales/v1/orderMetrics', [
      ['marketplaceIds', ctx.region.marketPlaceId], ['interval', feeUnitsFrom(d, ctx.token.region) + '--' + todayText(d)], ['granularity', 'Total'], ['asin', asin],
    ], 'UnitsSoldResponseViewModel');
    if (status === 403) { // the seller has not granted the Sales API: every other ASIN (in every chunk) would be refused too
      await d.redis.set(forbiddenKey, '1', 'EX', 2 * 86_400);
      return { kind: 'done', note: '403 sales numbers refused' };
    }
    // a refusal is not "0 sold": only a real answer is stored
    if (status >= 200 && status <= 299) await d.repos.feeProtector.storeUnitsSold(data, asin, ctx.token.personId);
  }
  return { kind: 'done' };
}

// ------------------------------------------------------------------ refunds (Finances API)
/** days of refunds read on a seller's first run; later runs carry on from where the last one stopped */
export const REFUNDS_FIRST_DAYS = 120;
/** days per Finances API window (each window is read to its end before the next starts) */
export const REFUNDS_WINDOW_DAYS = 7;
/** pages read per run at most; the rest waits for the next run (listFinancialEvents allows one call every 2 s) */
export const REFUNDS_MAX_PAGES = 300;
/** at most this many refunded orders read by order a run (getFinancialEventsForOrder), the rest next run */
export const REFUNDS_MAX_ORDERS = 100;
const refundsKey = (tokenId: string) => `refunds:financesFrom:${tokenId.toLowerCase()}`;

/**
 * The customer refunds of the days not read yet (listFinancialEvents, RefundEventList), stored as return events, and from the same pages the
 * fulfillment fee credits Amazon gave after re-measuring a product, with the FBA order lines that tie them to a product with the seller's
 * measurements (parseFeeEvents; the fee overcharge claim subtracts them, QUIRKS #60). A window is read to its last page before the next
 * starts, and only a finished window moves the mark, so a run that stops halfway reads that window again next time (the events are
 * upserted). A 403 (the seller did not grant the Finance and Accounting role) is not an error: no returns claims and no credits then.
 */
async function refunds(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const DAY = 86_400_000;
  const end = new Date(d.now().getTime() - 5 * 60_000); // PostedBefore must be at least 2 minutes in the past
  const mark = await d.redis.get(refundsKey(ctx.token.id));
  let from = mark ? new Date(mark) : new Date(end.getTime() - REFUNDS_FIRST_DAYS * DAY);
  if (Number.isNaN(from.getTime()) || from.getTime() < end.getTime() - REFUNDS_FIRST_DAYS * DAY) from = new Date(end.getTime() - REFUNDS_FIRST_DAYS * DAY);
  let pages = 0, stored = 0, windows = 0, credits = 0;
  // the products the seller gave measurements for: only their orders can carry a fee overcharge claim
  const tracked = new Set((await d.repos.feeProtector.getAllByPersonId(ctx.token.personId))
    .filter((f) => f.feeProtectorType === 'Actual' && guidEq(f.personTokenId, ctx.token.id) && f.sku).map((f) => f.sku));
  while (from < end) {
    const to = new Date(Math.min(from.getTime() + REFUNDS_WINDOW_DAYS * DAY, end.getTime()));
    const seen = new Map<string, number>();
    let next: string | null = null;
    do {
      if (pages >= REFUNDS_MAX_PAGES) return { kind: 'done', note: `${stored} refunds, ${credits} fee credits from ${windows} windows; page limit reached, the rest next run` };
      await d.pacer.wait(ctx.token.sellerPartnerId, 'financialEvents');
      const query: [string, string][] = next
        ? [['NextToken', next]]
        : [['PostedAfter', from.toISOString()], ['PostedBefore', to.toISOString()], ['MaxResultsPerPage', '100']];
      const { status, data } = await api<FinancialEventsResponseViewModel>(ctx, d, 'GET', '/finances/v0/financialEvents', query, 'FinancialEventsResponseViewModel');
      pages++;
      if (status === 403) return { kind: 'done', note: '403 finances refused (no Finance and Accounting role): no returns claims' };
      if (status < 200 || status > 299) return { kind: 'failed', error: `listFinancialEvents answered ${status}` };
      const page = parseRefundEvents(data.payload);
      if (page.events.length) stored += await d.repos.returnEvents.store(page.events, ctx.token);
      const fees = parseFeeEvents(data.payload, tracked, from, seen);
      if (fees.sales.length) await d.repos.returnEvents.store(fees.sales, ctx.token);
      if (fees.credits.length) credits += await d.repos.returnEvents.store(fees.credits, ctx.token);
      next = page.nextToken;
    } while (next);
    windows++;
    from = to;
    await d.redis.set(refundsKey(ctx.token.id), from.toISOString());
  }
  const read = await refundedOrderSales(ctx, d, new Date(end.getTime() - REFUNDS_FIRST_DAYS * DAY));
  return { kind: 'done', note: `${stored} refunds, ${credits} fee credits from ${windows} windows; ${read}` };
}

/**
 * Reads the refunded orders not yet read by order (getFinancialEventsForOrder), at most REFUNDS_MAX_ORDERS a run, newest first, the rest next
 * run: the fulfillment fee Amazon charged on each is what it takes off when it pays for a unit never returned (spec US-3, QUIRKS #63). An
 * order with no FBA line is marked 'not FBA' (shipped by the seller: no returns claim), one Amazon gives no sale for 'no sale found'.
 */
async function refundedOrderSales(ctx: StageContext, d: StageDeps, since: Date): Promise<string> {
  const orders = await d.repos.returnEvents.refundedOrdersToRead(ctx.token.id, since, REFUNDS_MAX_ORDERS);
  let read = 0;
  for (const orderId of orders) {
    const sales: ReturnEvent[] = [], seen = new Set<string>();
    let next: string | null = null, pages = 0;
    do {
      await d.pacer.wait(ctx.token.sellerPartnerId, 'financialEvents');
      const query: [string, string][] = next ? [['NextToken', next]] : [['MaxResultsPerPage', '100']];
      const { status, data } = await api<FinancialEventsResponseViewModel>(ctx, d, 'GET', `/finances/v0/orders/${encodeURIComponent(orderId)}/financialEvents`, query, 'FinancialEventsResponseViewModel');
      if (status === 403) return `${read} of ${orders.length} refunded orders read (403 on the order read)`;
      if (status < 200 || status > 299) return `${read} of ${orders.length} refunded orders read (order read answered ${status}, the rest next run)`;
      const page = parseSaleLines(data.payload);
      sales.push(...page.sales.filter((l) => l.orderId === orderId));
      if (page.orders.has(orderId)) seen.add(orderId);
      const n = (data.payload as { NextToken?: unknown } | undefined)?.NextToken;
      next = typeof n === 'string' && n.trim() !== '' ? n : null;
    } while (next && ++pages < 5);
    const events: ReturnEvent[] = sales.length ? sales : [{
      eventType: 'order_checked', orderId, sku: '', eventKey: 'order', fnSku: null, asin: null, eventDate: d.now(), quantity: 0, amount: null, currency: null,
      detail: seen.has(orderId) ? 'not FBA' : 'no sale found',
    }];
    await d.repos.returnEvents.store(events, ctx.token);
    read++;
  }
  return `${read} refunded orders read`;
}

export { ymd as runDateOf };
