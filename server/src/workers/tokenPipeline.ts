/**
 * Port of ProcessThreadProc.ProcessToken (Worker.WindowsService): the per-seller data pipeline, steps 0-11, in the original order. Every step except
 * step 0 sits in its own try/catch that logs and carries on, so one broken report never stops the others.
 *
 *  0  refresh the LWA access token (a failure marks the token IsInError and ends the run)
 *  1  seller name scrape                      2  inbound shipments (CLOSED, last 12 months, NextToken paging)
 *  3  items per NEW shipment, then listings per SKU (100 ms apart)
 *  5  GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA -> fees import (+ backend shipments)
 *  6  units sold per ASIN (250 ms apart)      7  ledger summary + FBA reimbursements (lost inventory, underpaid)
 *  8  delete unused lost-inventory rows       9  ledger detail -> damaged / disposed / missing
 * 10  backend fees                           11  monthly FBA reimbursements report (from the 4th of the month, once per month)
 *
 * Fix #53: the "more shipments" loop gives up after 3 failed calls in a row; a report document is fetched only for a report that finished; the
 * refreshed access token is saved. Fix #15: the seller-name scrape stops after the first success.
 */
import { gunzipSync } from 'node:zlib';
import { addMonths, formatSpApiDate, formatLogStamp } from '../common/dates.js';
import { dotnetTrim, isNullOrWhiteSpace } from '../common/dotnetString.js';
import { minDateTime } from '../db/csharpDefaults.js';
import type { PersonTokens } from '../db/schema/entities.js';
import type { LwaClient } from '../integrations/lwa.js';
import type { RawHttp } from '../integrations/rawHttp.js';
import type { SpApiRequest } from '../integrations/spapi.js';
import {
  newCreateReportViewModel, newListingItemResponseViewModel, newShipmentItemsResponseViewModel, newShipmentResponseViewModel,
  type AmazonRegionViewModel, type CreateReportResponseViewModel, type GetReportResponseViewModel, type ListingItemResponseViewModel,
  type ReportDocumentResponseViewModel, type ShipmentItemsResponseViewModel, type ShipmentResponseViewModel, type UnitsSoldResponseViewModel,
} from '../models/viewModels.js';
import type { Repositories } from '../repositories/index.js';
import { getSellerUrl, tryDecompressGzip } from './amazonMarketplace.js';

export interface PipelineDeps {
  repos: Repositories;
  spapi: { callWithStatus<T>(r: SpApiRequest): Promise<{ status: number; data: T }> };
  /** gap between two sales-number (orderMetrics) calls of one seller: Amazon allows about one every 2 s, faster only earns 429s and retry waits */
  orderMetricsIntervalMs?: number;
  lwa: LwaClient;
  lwaCredentials: { clientId: string; clientSecret: string };
  http: RawHttp;
  newSellerNameMethod: boolean;
  /** DateTime.Now / DateTime.Today (naive, APP_TZ) */
  now: () => Date;
  today: () => Date;
  /** epoch ms, for the IST log stamps only */
  nowMs: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (message: string) => void;
}

const REPORTS = '/reports/2021-06-30/reports';
const DOCUMENTS = '/reports/2021-06-30/documents';
const POLL_MAX = 600;
const POLL_SLEEP_MS = 10_000;

/** message + stack, then the nested causes (drizzle wraps MySQL's own error: its code and sqlMessage are what explain a "Failed query"). */
const errText = (e: unknown) => {
  if (!(e instanceof Error)) return String(e);
  let out = `${e.message}\n${e.stack ?? ''}`;
  let cause = (e as { cause?: unknown }).cause;
  for (let depth = 0; cause && depth < 3; depth++) {
    const c = cause as { code?: string; errno?: number; sqlMessage?: string; message?: string; cause?: unknown };
    out += `\nCaused by: ${[c.code, c.errno, c.sqlMessage ?? c.message].filter((x) => x !== undefined).join(' ')}`;
    cause = c.cause;
  }
  return out;
};
const blank = (s: string | null | undefined) => isNullOrWhiteSpace(s);

export async function processToken(token: PersonTokens, region: AmazonRegionViewModel, d: PipelineDeps): Promise<void> {
  // DateTimeOffset.Now.ToOffset(+05:30) stamp used by the original log lines
  const stamp = () => formatLogStamp(new Date(d.nowMs() + 5.5 * 3_600_000));
  const who = () => `${token.sellerName} - ${token.sellerPartnerId}`;
  const log = (m: string) => d.log(m);

  // ------------------------------------------------------------------ step 0: RegenerateToken
  let last = new Date(d.now().getTime() - 3_600_000); // DateTime.Now.AddHours(-1)
  async function regenerate(): Promise<void> {
    try {
      if ((d.now().getTime() - last.getTime()) / 60_000 > 58.0) {
        if (!blank(token.refreshToken)) {
          const t = await d.lwa.getAccessToken({ clientId: d.lwaCredentials.clientId, clientSecret: d.lwaCredentials.clientSecret, refreshToken: token.refreshToken, grantType: 'refresh_token' });
          token.lastAccessToken = t.accessToken;
          await d.repos.personTokens.saveAccessToken(token.id, t.accessToken); // fix #53: kept in the database too (was memory only)
        }
        last = d.now();
        return;
      }
    } catch (exc) {
      log(`${stamp()}:${token.sellerPartnerId} Error in re-generating token: ${errText(exc)}`);
      await d.repos.personTokens.storeTokenInError(token, token.createdBy);
      last = minDateTime();
    }
  }

  log(`${stamp()} Entering Thread - ${region.region} :${token.sellerName ?? ''} - ${token.sellerPartnerId}`);
  await regenerate();
  if (last.getTime() === minDateTime().getTime()) return;

  const callWithStatus = <T>(method: 'GET' | 'POST', resource: string, query: [string, string][], model: string, body?: object) =>
    d.spapi.callWithStatus<T>({ region, accessToken: token.lastAccessToken ?? '', method, resource, query, model, context: token.sellerPartnerId, ...(body ? { body } : {}) });
  const call = async <T>(method: 'GET' | 'POST', resource: string, query: [string, string][], model: string, body?: object): Promise<T> =>
    (await callWithStatus<T>(method, resource, query, model, body)).data;
  const twelveMonthsAgo = () => formatSpApiDate(addMonths(d.today(), -12));
  const todayText = () => formatSpApiDate(d.today());

  // ------------------------------------------------------------------ step 1: seller name
  if (d.newSellerNameMethod) {
    if (blank(token.sellerName)) {
      const url = getSellerUrl(region.region, token.sellerPartnerId);
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      };
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const webContent = tryDecompressGzip(await d.http.getBytes(url, headers));
          if (webContent.includes('"isEmpty":true') || webContent.includes('"products":[]')) { // Amazon's JSON fallback page
            log(`Seller page returned no data (Attempt ${attempt}). Retrying...`);
            await d.sleep(1000 * attempt);
            continue;
          }
          const match = /<h1[^>]*id\s*=\s*["']seller-name["'][^>]*>([\s\S]*?)<\/h1>/i.exec(webContent);
          if (match) {
            await d.repos.personTokens.saveSellerName(token.id, dotnetTrim(match[1]!));
            break; // fix #15: stop after the first success (the original ran all 3 attempts and saved 3 times)
          }
          log('Seller Name Not Found:- SellerPartnerId: ' + token.sellerPartnerId);
        } catch (exc) {
          log(`${stamp()} ${token.sellerPartnerId} Error in getting seller name: ${errText(exc)}`);
        }
      }
    }
  } else if (blank(token.sellerName)) {
    try {
      const responseZip = await d.http.getBytes(`https://www.amazon.com/s?me=${token.sellerPartnerId}`, {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36',
      });
      const webContent = gunzipSync(responseZip).toString('utf8'); // throws when the page is not gzip
      const ind = webContent.indexOf(`me=${token.sellerPartnerId}`);
      const gtInd = webContent.indexOf('>', ind);
      const ltInd = webContent.indexOf('<', gtInd);
      const name = webContent.substring(gtInd + 1, ltInd);
      await d.repos.personTokens.saveSellerName(token.id, name);
    } catch (exc) {
      log(`${stamp()} ${token.sellerPartnerId} Error in getting seller name: ${errText(exc)}`);
    }
  }

  // ------------------------------------------------------------------ step 2: shipments
  let vm: ShipmentResponseViewModel | null = newShipmentResponseViewModel();
  let allShipments: string[] = [];
  let newShipments: string[] = [];
  const shipmentsCall = async (query: [string, string][]) => {
    await regenerate();
    return call<ShipmentResponseViewModel>('GET', '/fba/inbound/v0/shipments', query, 'ShipmentResponseViewModel');
  };
  try {
    vm = await shipmentsCall([['ShipmentStatusList', 'CLOSED'], ['LastUpdatedBefore', todayText()], ['LastUpdatedAfter', twelveMonthsAgo()], ['QueryType', 'DATE_RANGE'], ['MarketplaceId', region.marketPlaceId]]);
  } catch (exc) {
    log(`${stamp()} ${who()} Error in calling shipments API: ${errText(exc)}`);
  }
  try {
    allShipments = vm?.payload?.shipmentData?.map((s) => s.shipmentId ?? '') ?? [];
    newShipments = await d.repos.allShipments.upsertShipments(vm ?? newShipmentResponseViewModel(), token);
  } catch (exc) {
    log(`${stamp()} ${who()} Error in processing shipments data: ${errText(exc)}`);
  }
  let failures = 0;
  while (vm && vm.payload && vm.payload.shipmentData && vm.payload.shipmentData.length > 0 && !blank(vm.payload.nextToken)) {
    try {
      vm = await shipmentsCall([['ShipmentStatusList', 'CLOSED'], ['LastUpdatedBefore', todayText()], ['LastUpdatedAfter', twelveMonthsAgo()], ['QueryType', 'NEXT_TOKEN'], ['NextToken', vm.payload.nextToken as string], ['MarketplaceId', region.marketPlaceId]]);
    } catch (exc) {
      log(`${stamp()} ${who()} Error in calling shipments API (Getting more shipments): ${errText(exc)}`);
      // fix #53: the original retried the same NextToken forever; give up after 3 failures in a row
      if (++failures >= 3) break;
      await d.sleep(1000 * failures);
      continue;
    }
    failures = 0;
    try {
      allShipments.push(...(vm?.payload?.shipmentData?.map((s) => s.shipmentId ?? '') ?? []));
      newShipments.push(...(await d.repos.allShipments.upsertShipments(vm ?? newShipmentResponseViewModel(), token)));
    } catch (exc) {
      log(`${stamp()} ${who()} Error in processing shipments data (Getting more shipments): ${errText(exc)}`);
    }
  }
  log(`${stamp()} ${who()} Point 1`);

  // ------------------------------------------------------------------ step 3: items + listings of the new shipments
  // a 403 on one SKU can be that SKU (an odd character); 3 in a row means the seller has not granted listings access, so the rest is skipped
  let listingRefusals = 0;
  for (const ship of newShipments) {
    let itemViewModel: ShipmentItemsResponseViewModel = newShipmentItemsResponseViewModel();
    try {
      await regenerate();
      itemViewModel = await call<ShipmentItemsResponseViewModel>('GET', `/fba/inbound/v0/shipments/${ship}/items`, [['MarketplaceId', region.marketPlaceId]], 'ShipmentItemsResponseViewModel');
    } catch (exc) {
      log(`${stamp()} ${who()} Error in calling API for Shipment Items for shipment ${ship}: ${errText(exc)}`);
    }
    try {
      await d.repos.shipmentItems.upsertShipmentItems(itemViewModel, token);
    } catch (exc) {
      log(`${stamp()} ${who()} Error in processing shipment item data for shipment ${ship}: ${errText(exc)}`);
    }
    if (itemViewModel.payload !== null) {
      const sellerSKUs = (itemViewModel.payload?.itemData?.map((i) => i.sellerSKU ?? '') ?? []);
      for (const sku of sellerSKUs) {
        if (listingRefusals >= 3) break;
        let listing: ListingItemResponseViewModel = newListingItemResponseViewModel();
        try {
          await regenerate();
          // the SKU is one path segment: a "/" (or space) inside it must be encoded or Amazon reads a different path and answers 403
          const r = await callWithStatus<ListingItemResponseViewModel>('GET', `/listings/2021-08-01/items/${token.sellerPartnerId}/${encodeURIComponent(sku)}`, [['marketplaceIds', region.marketPlaceId]], 'ListingItemResponseViewModel');
          listing = r.data;
          listingRefusals = r.status === 403 ? listingRefusals + 1 : 0;
          if (listingRefusals === 3) log(`${stamp()} ${who()} Listings answered 403 three times in a row: the remaining listings of this seller are skipped`);
        } catch (exc) {
          log(`${stamp()} ${who()} Error in processing listing item API for SKU ${sku}: ${errText(exc)}`);
        }
        try {
          await d.repos.listingItems.upsertListingItems(listing, token, ship);
        } catch (exc) {
          log(`${stamp()} ${who()} Error in processing listing item data for SKU ${sku}: ${errText(exc)}`);
        }
        await d.sleep(100);
      }
    }
  }
  log(`${stamp()} ${who()} Point 2`);

  // ------------------------------------------------------------------ report helpers (the same create / poll / document dance in every step)
  const createReport = async (reportType: string, start: string, end: string): Promise<CreateReportResponseViewModel> => {
    await regenerate();
    const body = newCreateReportViewModel({ reportOptions: null, reportType, dataStartTime: start, dataEndTime: end, marketplaceIds: [region.marketPlaceId] });
    return call<CreateReportResponseViewModel>('POST', REPORTS, [], 'CreateReportResponseViewModel', body);
  };
  /** for (count < 600 && (docId blank || status != DONE)) { GET report; sleep 10 s unless done; FATAL/CANCELLED -> null } */
  const pollReport = async (reportId: string, label: string): Promise<GetReportResponseViewModel | null> => {
    let got: GetReportResponseViewModel | null = { reportDocumentId: null, processingStatus: null } as GetReportResponseViewModel;
    for (let count = 0; count < POLL_MAX && (blank(got.reportDocumentId) || got.processingStatus !== 'DONE'); count++) {
      await regenerate();
      got = await call<GetReportResponseViewModel>('GET', `${REPORTS}/${reportId}`, [], 'GetReportResponseViewModel');
      if (blank(got.reportDocumentId) || got.processingStatus !== 'DONE') await d.sleep(POLL_SLEEP_MS);
      if (got.processingStatus === 'FATAL' || got.processingStatus === 'CANCELLED') {
        if (label) log(`${stamp()} ${who()} Error in processing ${label} report, processing FATAL/CANCELLED`);
        got = null;
        break;
      }
    }
    // fix #53: a report that never became DONE has no document worth fetching (the original fetched one anyway)
    if (got !== null && (blank(got.reportDocumentId) || got.processingStatus !== 'DONE')) {
      log(`${stamp()} ${who()} Report ${reportId} not ready after ${POLL_MAX} checks`);
      return null;
    }
    return got;
  };
  const getDocument = async (documentId: string | null): Promise<ReportDocumentResponseViewModel> => {
    await regenerate();
    return call<ReportDocumentResponseViewModel>('GET', `${DOCUMENTS}/${documentId ?? ''}`, [], 'ReportDocumentResponseViewModel');
  };
  /** GZIP documents are inflated, anything else is decoded as UTF-8. */
  const download = async (doc: ReportDocumentResponseViewModel): Promise<string> => {
    const bytes = await d.http.getBytes(doc.url as string);
    return !blank(doc.compressionAlgorithm) && doc.compressionAlgorithm === 'GZIP' ? gunzipSync(bytes).toString('utf8') : bytes.toString('utf8');
  };
  const hasUrl = (doc: ReportDocumentResponseViewModel | null) => doc !== null && !blank(doc.url);
  /** create -> poll -> document. No report, or a report that did not finish: no document (fix #53). */
  const fetchDocument = async (reportId: string | null, label: string): Promise<ReportDocumentResponseViewModel | null> => {
    if (reportId === null) return null;
    const got = await pollReport(reportId, label);
    return got === null ? null : getDocument(got.reportDocumentId);
  };

  // ------------------------------------------------------------------ step 5: fees report
  try {
    const created = await createReport('GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA', twelveMonthsAgo(), todayText());
    const doc = await fetchDocument(created.reportId, 'GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA');
    if (doc !== null) {
      try {
        if (hasUrl(doc)) await d.repos.feeProtector.storeAmazonTabbedData(await download(doc), token);
      } catch (exc) {
        log(`${stamp()} ${who()} Error in processing Fee Protector Data: ${errText(exc)}`);
      }
    }
  } catch (exc) {
    log(`${stamp()} ${who()} Error in calling fee protector APIs: ${errText(exc)}`);
  }
  log(`${stamp()} ${who()} Point 3`);

  // ------------------------------------------------------------------ step 6: units sold per ASIN (duplicates are queried again)
  const asins = await d.repos.feeProtector.getAllASINs(token.personId);
  if (asins !== null && asins.length > 0) {
    for (const asin of asins) {
      let forbidden = false;
      try {
        await regenerate();
        const { status, data } = await callWithStatus<UnitsSoldResponseViewModel>('GET', '/sales/v1/orderMetrics', [
          ['marketplaceIds', region.marketPlaceId], ['interval', twelveMonthsAgo() + '--' + todayText()], ['granularity', 'Total'], ['asin', asin],
        ], 'UnitsSoldResponseViewModel');
        // a refusal is not "0 sold": storing its empty answer used to reset UnitsSold to 0, so only a real answer is stored
        if (status >= 200 && status <= 299) await d.repos.feeProtector.storeUnitsSold(data, asin, token.personId);
        forbidden = status === 403;
      } catch (exc) {
        log(`${stamp()} ${who()} Error in Units Sold: ${errText(exc)}`);
      }
      if (forbidden) { // the seller has not granted the Sales API: every other ASIN would be refused too
        log(`${stamp()} ${who()} Sales numbers answered 403: the remaining ${asins.length - asins.indexOf(asin) - 1} ASINs of this seller are skipped`);
        break;
      }
      await d.sleep(d.orderMetricsIntervalMs ?? 2000);
    }
  }
  log(`${stamp()} ${who()} Point 4`);

  // ------------------------------------------------------------------ step 7: ledger summary + FBA reimbursements (both created first, then polled)
  try {
    const ledger = await createReport('GET_LEDGER_SUMMARY_VIEW_DATA', twelveMonthsAgo(), todayText());
    const fba = await createReport('GET_FBA_REIMBURSEMENTS_DATA', twelveMonthsAgo(), todayText());
    const ledgerGet = ledger.reportId !== null ? await pollReport(ledger.reportId, 'GET_LEDGER_SUMMARY_VIEW_DATA') : null;
    const fbaGet = fba.reportId !== null ? await pollReport(fba.reportId, '') : null;
    if (ledgerGet !== null) {
      const doc = await getDocument(ledgerGet.reportDocumentId);
      try {
        if (hasUrl(doc)) await d.repos.backendLostInventory.storeLedgerTabbedData(await download(doc), token);
      } catch (exc) {
        log(`${stamp()} ${who()} Error in processing Ledger Summary data: ${errText(exc)}`);
      }
    }
    if (fbaGet !== null) {
      const doc = await getDocument(fbaGet.reportDocumentId);
      if (hasUrl(doc)) {
        const tabData = await download(doc);
        try {
          await d.repos.backendLostInventory.storeFBATabbedData(tabData, token);
        } catch (exc) {
          log(`${stamp()} ${who()} Error in processing FBA reimbursements for lost inventory: ${errText(exc)}`);
        }
        try {
          await d.repos.backendUnderpaid.storeTabularData(tabData, token);
        } catch (exc) {
          log(`${stamp()} ${who()} Error in processing underpaid reimbursements: ${errText(exc)}`);
        }
      }
    }
  } catch (exc) {
    log(`${stamp()} ${who()} Error in calling ledger summary / FBA reimbursement APIs: ${errText(exc)}`);
  }

  // ------------------------------------------------------------------ step 8
  try {
    await d.repos.backendLostInventory.deleteUnusedBackendLostInventoryData(token);
  } catch (exc) {
    log(`${stamp()} ${who()} Error in deleting unused lost inventory data: ${errText(exc)}`);
  }

  // ------------------------------------------------------------------ step 9: ledger detail
  try {
    const created = await createReport('GET_LEDGER_DETAIL_VIEW_DATA', twelveMonthsAgo(), todayText());
    const doc = await fetchDocument(created.reportId, '');
    if (doc !== null) {
      try {
        if (hasUrl(doc)) await d.repos.backendDamagedInventory.storeTabularData(await download(doc), token);
      } catch (exc) {
        log(`${stamp()} ${who()} Error in processing damaged inventory data: ${errText(exc)}`);
      }
    }
  } catch (exc) {
    log(`${stamp()} ${who()} Error in calling damaged inventory APIs: ${errText(exc)}`);
  }

  // ------------------------------------------------------------------ step 10
  try {
    await d.repos.backendFees.fetchAndStoreData(token);
  } catch (exc) {
    log(`${stamp()} ${who()} Error in processing backend fees: ${errText(exc)}`);
  }

  // ------------------------------------------------------------------ step 11: last month's FBA reimbursements report, once, from the 4th
  try {
    const today = d.today();
    if (today.getUTCDate() >= 4) {
      const prev = addMonths(today, -1);
      const first = new Date(Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth(), 1));
      const second = new Date(Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth() + 1, 0));
      const exist = await d.repos.reports.checkIfReportExists('FBA Reimbursements', first, second, token);
      if (!exist) {
        const created = await createReport('GET_FBA_REIMBURSEMENTS_DATA', formatSpApiDate(first), formatSpApiDate(second));
        const doc = await fetchDocument(created.reportId, '');
        if (doc !== null) {
          try {
            if (hasUrl(doc)) await d.repos.reports.storeFBAReimbursementsReportData(await download(doc), first, second, token);
          } catch (exc) {
            log(`${stamp()} ${who()} Error in processing monthly FBA reimbursements report: ${errText(exc)}`);
          }
        }
      }
    }
  } catch (exc) {
    log(`${stamp()} ${who()} Error in calling monthly FBA reimbursements report APIs: ${errText(exc)}`);
  }

  log(`${stamp()} Exiting Thread  - ${region.region} :${token.sellerName ?? ''} - ${token.sellerPartnerId}`);
}
