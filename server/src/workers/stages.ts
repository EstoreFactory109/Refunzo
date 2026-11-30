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
 */
import { gunzipSync } from 'node:zlib';
import type { Redis } from 'ioredis';
import { addMonths, formatSpApiDate } from '../common/dates.js';
import { dotnetTrim, isNullOrWhiteSpace } from '../common/dotnetString.js';
import type { PersonTokens } from '../db/schema/entities.js';
import type { RawHttp } from '../integrations/rawHttp.js';
import type { SpApiRequest } from '../integrations/spapi.js';
import {
  newCreateReportViewModel, newShipmentResponseViewModel,
  type AmazonRegionViewModel, type CreateReportResponseViewModel, type GetReportResponseViewModel, type ListingItemResponseViewModel,
  type ReportDocumentResponseViewModel, type ShipmentItemsResponseViewModel, type ShipmentResponseViewModel, type UnitsSoldResponseViewModel,
} from '../models/viewModels.js';
import type { FetchTask, NewTask, TaskStatus } from '../repositories/fetchRepository.js';
import type { Repositories } from '../repositories/index.js';
import { getSellerUrl, tryDecompressGzip } from './amazonMarketplace.js';
import type { Pacer } from './pacer.js';
import type { TokenCache } from './tokenCache.js';

export const REPORT_TYPES = ['FEES', 'LEDGER_SUMMARY', 'FBA_REIMB', 'LEDGER_DETAIL', 'MONTHLY_REIMB'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
const AMAZON_REPORT: Record<ReportType, string> = {
  FEES: 'GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA',
  LEDGER_SUMMARY: 'GET_LEDGER_SUMMARY_VIEW_DATA',
  FBA_REIMB: 'GET_FBA_REIMBURSEMENTS_DATA',
  LEDGER_DETAIL: 'GET_LEDGER_DETAIL_VIEW_DATA',
  MONTHLY_REIMB: 'GET_FBA_REIMBURSEMENTS_DATA',
};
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
  /** a downloaded report larger than this is stored in pieces of about this size (Node cannot hold more than ~512 MB of text in one string) */
  reportPieceBytes?: number;
}

/** Amazon's 429 on creating a report: the seller's report allowance is used up (the old .NET app shares it); try again later, a few times. */
export const REPORT_QUOTA_RETRY_MS = 45 * 60_000;
export const REPORT_QUOTA_MAX_TRIES = 6;
const PIECE_BYTES = 64 * 1024 * 1024;

/** The report split at line ends into pieces of about `max` bytes, each starting with the header line. */
export function* reportPieces(buf: Buffer, max: number): Generator<string> {
  const headerEnd = buf.indexOf(0x0a);
  if (headerEnd < 0) { yield buf.toString('utf8'); return; }
  const header = buf.subarray(0, headerEnd + 1).toString('utf8');
  for (let pos = headerEnd + 1; pos < buf.length;) {
    let cut = Math.min(pos + max, buf.length);
    if (cut < buf.length) {
      const nl = buf.lastIndexOf(0x0a, cut - 1);
      if (nl >= pos) cut = nl + 1;
      else { const next = buf.indexOf(0x0a, cut); cut = next < 0 ? buf.length : next + 1; } // one line longer than a piece
    }
    yield header + buf.subarray(pos, cut).toString('utf8');
    pos = cut;
  }
}

export interface StageContext { task: FetchTask; token: PersonTokens; region: AmazonRegionViewModel }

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
    { ...base, stage: 'lostCleanup' },
    { ...base, stage: 'backendFees' },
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
  if (s.startsWith('requestReport:')) {
    // one report of a seller in flight at a time: each type waits for the previous type's request
    // and the first one waits for shipments (seconds), so the "403 on shipments AND reports" no-access check always sees both answers
    const i = REPORT_TYPES.indexOf(s.slice('requestReport:'.length) as ReportType);
    return i <= 0 ? allFinished(sellerTasks, ['shipments']) : allFinished(sellerTasks, [`requestReport:${REPORT_TYPES[i - 1]}`]);
  }
  // the fee import also values the shipments (processBackendShipmentsOnImport reads AllShipments + ShipmentItems)
  if (s === 'collectReport:FEES') return allFinished(sellerTasks, ['shipments', 'shipmentItems']);
  // lost / underpaid / damaged imports value units with BackendShipmentItems.ReimbursementPerUnit, which the FEES import writes (the old pipeline ran fees first)
  if (s === 'collectReport:LEDGER_SUMMARY' || s === 'collectReport:FBA_REIMB' || s === 'collectReport:LEDGER_DETAIL') return allFinished(sellerTasks, ['requestReport:FEES', 'collectReport:FEES']);
  if (s === 'lostCleanup') return allFinished(sellerTasks, ['requestReport:LEDGER_SUMMARY', 'collectReport:LEDGER_SUMMARY', 'requestReport:FBA_REIMB', 'collectReport:FBA_REIMB']);
  if (s === 'backendFees') return allFinished(sellerTasks, ['requestReport:FEES', 'collectReport:FEES', 'unitsSold']);
  return true;
}

export async function runStage(ctx: StageContext, d: StageDeps): Promise<StageOutcome> {
  const s = ctx.task.stage;
  if (s === 'sellerName') return sellerName(ctx, d);
  if (s === 'shipments') return shipments(ctx, d);
  if (s === 'shipmentItems') return shipmentItems(ctx, d);
  if (s.startsWith('requestReport:')) return requestReport(ctx, d, s.slice('requestReport:'.length) as ReportType);
  if (s.startsWith('collectReport:')) return collectReport(ctx, d, s.slice('collectReport:'.length) as ReportType);
  if (s === 'unitsSold') return unitsSold(ctx, d);
  if (s === 'lostCleanup') { await d.repos.backendLostInventory.deleteUnusedBackendLostInventoryData(ctx.token); return { kind: 'done' }; }
  if (s === 'backendFees') { await d.repos.backendFees.fetchAndStoreData(ctx.token); return { kind: 'done' }; }
  return { kind: 'failed', error: `Unknown stage ${s}` };
}

// ------------------------------------------------------------------ helpers
async function api<T>(ctx: StageContext, d: StageDeps, method: 'GET' | 'POST', resource: string, query: [string, string][], model: string, body?: object) {
  const accessToken = await d.tokens.accessToken(ctx.token);
  return d.spapi.callWithStatus<T>({ region: ctx.region, accessToken, method, resource, query, model, context: ctx.token.sellerPartnerId, ...(body ? { body } : {}) });
}
const twelveMonthsAgo = (d: StageDeps) => formatSpApiDate(addMonths(d.today(), -12));
const todayText = (d: StageDeps) => formatSpApiDate(d.today());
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
  if (type !== 'MONTHLY_REIMB') return { start: null, end: null, startText: twelveMonthsAgo(d), endText: todayText(d) };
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
  }
  if (type === 'LEDGER_DETAIL') await attempt('damaged inventory', () => d.repos.backendDamagedInventory.storeTabularData(text, t));
  if (type === 'MONTHLY_REIMB') {
    const r = reportRange(d, type);
    await attempt('monthly reimbursements', () => d.repos.reports.storeFBAReimbursementsReportData(text, r.start!, r.end!, t));
  }
  return problems;
}

async function collectReport(ctx: StageContext, d: StageDeps, type: ReportType): Promise<StageOutcome> {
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
  const raw = !blank(doc.compressionAlgorithm) && doc.compressionAlgorithm === 'GZIP' ? gunzipSync(bytes) : bytes;
  const pieceBytes = d.reportPieceBytes ?? PIECE_BYTES;
  const problems: string[] = [];
  // the damaged-inventory store updates row by row (an existing row is found and updated), so a huge ledger can be stored in pieces;
  // a few big sellers' ledgers are over 512 MB of text, more than Node can hold in one string
  if (type === 'LEDGER_DETAIL' && raw.length > pieceBytes) for (const piece of reportPieces(raw, pieceBytes)) problems.push(...(await store(ctx, d, type, piece)));
  else problems.push(...(await store(ctx, d, type, raw.toString('utf8'))));
  await d.repos.fetch.reportStored(req.id, problems.length ? problems.join('; ').slice(0, 2000) : null);

  const spawn: NewTask[] = [];
  if (type === 'FEES') {
    const asins = await d.repos.feeProtector.getAllASINs(ctx.token.personId);
    for (let i = 0; i * d.unitsSoldChunk < asins.length; i++) spawn.push(spawnFor(ctx, 'unitsSold', { chunk: String(i), payload: asins.slice(i * d.unitsSoldChunk, (i + 1) * d.unitsSoldChunk) }));
  }
  return problems.length ? { kind: 'done', note: `stored with problems: ${problems.join('; ')}`, spawn } : { kind: 'done', spawn };
}

// ------------------------------------------------------------------ step 6 (one group of ASINs)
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
      ['marketplaceIds', ctx.region.marketPlaceId], ['interval', twelveMonthsAgo(d) + '--' + todayText(d)], ['granularity', 'Total'], ['asin', asin],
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

export { ymd as runDateOf };
