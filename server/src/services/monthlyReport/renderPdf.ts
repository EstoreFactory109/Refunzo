/**
 * The monthly client report as a PDF, in the eStore Factory report layout SellerQI uses (server/Services/Reports/reportPdf.js there):
 *
 *   every page   logo and title over a red rule; a navy/red footer band "eStore Factory · Page x of y"
 *   page 1       Executive Summary: stat tiles, Key Takeaway, six-month reimbursement chart
 *   then         Reimbursements this month, Work done by our team, Still in progress, Your Amazon accounts and data,
 *                Cases worked this month (first 40 rows), notes and issue date
 *
 * pdfmake is pure JS: no headless browser, so it runs in the read-only, capability-free worker container. It may read only the built-in
 * PDF fonts and the shipped font and logo folders, and never fetches a URL.
 */
import pdfmake from 'pdfmake';
type TDocumentDefinitions = Parameters<typeof pdfmake.createPdf>[0];
import { BRAND, BRAND_DIR, COMPANY, FONT_DIR, FONT_FILES, LOGO_FILE, barChartSvg } from './brand.js';
import { amountIn, formatDay, formatMoney, formatMoneyList, formatNumber } from './money.js';
import { MAX_CASE_ROWS, type Money, type MonthlyReportData } from './types.js';

type Block = Record<string, unknown>;

const MARGIN_X = 40;
const PAGE_W = 595; // A4 portrait
const CONTENT_W = PAGE_W - MARGIN_X * 2;

const STANDARD_PDF_FONTS = new Set([
  'Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique', 'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique',
  'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic', 'Symbol', 'ZapfDingbats',
]);

let configured = false;
/** pdfmake is a singleton: fonts and the access allow-list are set once. */
function ensureConfigured(): void {
  if (configured) return;
  pdfmake.addFonts({ Poppins: { ...FONT_FILES } });
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((name: string) => STANDARD_PDF_FONTS.has(name) || String(name).startsWith(FONT_DIR) || String(name).startsWith(BRAND_DIR));
  configured = true;
}

/* ------------------------------------------------------------ page chrome */

const header = (title: string, subtitle: string) => (_page: number, _pages: number, pageSize: { width: number }): Block => ({
  margin: [MARGIN_X, 22, MARGIN_X, 0],
  stack: [
    {
      columns: [
        { image: LOGO_FILE, width: 132 },
        {
          width: '*',
          stack: [
            { text: title.toUpperCase(), bold: true, fontSize: 10.5, color: BRAND.blue, alignment: 'right', characterSpacing: 0.4 },
            { text: subtitle, fontSize: 7.5, color: BRAND.muted, alignment: 'right', margin: [0, 2, 0, 0] },
          ],
        },
      ],
    },
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: pageSize.width - MARGIN_X * 2, y2: 0, lineWidth: 1.4, lineColor: BRAND.red }], margin: [0, 7, 0, 0] },
  ],
});

const footer = (page: number, pages: number): Block => ({
  margin: [MARGIN_X, 10, MARGIN_X, 0],
  table: {
    widths: [70, '*', 70],
    body: [[
      { text: '', fillColor: BRAND.navy, border: [false, false, false, false] },
      {
        text: [{ text: `${COMPANY}  ·  Page ` }, { text: String(page), fontSize: 9 }, { text: ' of ' }, { text: String(pages), fontSize: 9 }],
        color: BRAND.white, fontSize: 7.5, alignment: 'center', fillColor: BRAND.red, border: [false, false, false, false], margin: [0, 4, 0, 3],
      },
      { text: '', fillColor: BRAND.navy, border: [false, false, false, false] },
    ]],
  },
  layout: 'noBorders',
});

/* --------------------------------------------------------------- sections */

let sectionCount = 0;
/**
 * `keepWithNext`: the title of a section long enough to flow over pages (the case list) gets an id starting "keep-", so keepHeadingsWithContent
 * can move it off the bottom of a page. Not for a keepTogether section: that moves as a whole already, and both rules at once left a blank page.
 */
const sectionTitle = (title: string, subtitle?: string | null, o: { color?: string; pageBreak?: 'before'; keepWithNext?: boolean } = {}): Block => ({
  ...(o.keepWithNext ? { id: `keep-${++sectionCount}` } : {}),
  ...(o.pageBreak ? { pageBreak: o.pageBreak } : {}),
  margin: [0, 6, 0, subtitle ? 8 : 6],
  stack: [
    {
      columns: [
        { width: 6, canvas: [{ type: 'rect', x: 0, y: 0, w: 3.2, h: 15, color: o.color ?? BRAND.red }] },
        { width: '*', text: title.toUpperCase(), bold: true, fontSize: 12.5, color: BRAND.blue, margin: [4, 0, 0, 0] },
      ],
    },
    ...(subtitle ? [{ text: subtitle, italics: true, fontSize: 8, color: BRAND.muted, margin: [10, 2, 0, 0] }] : []),
  ],
});

interface Tile { label: string; value: string; note?: string; tone?: 'good' | 'watch' }

const TILES_PER_ROW = 4;
const TILE_GAP = 7;
/** Grey bordered tiles, four to a row, never split across a page. */
function statTiles(tiles: Tile[]): Block[] {
  const layout = {
    hLineWidth: () => 0.75, vLineWidth: () => 0.75, hLineColor: () => BRAND.tileBorder, vLineColor: () => BRAND.tileBorder,
    paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0,
  };
  const rows: Tile[][] = [];
  for (let i = 0; i < tiles.length; i += TILES_PER_ROW) rows.push(tiles.slice(i, i + TILES_PER_ROW));
  return rows.map((slice, index) => ({
    columns: slice.map((t) => ({
      width: '*',
      table: {
        widths: ['*'],
        body: [[{
          fillColor: BRAND.tile,
          margin: [8, 7, 6, 7],
          stack: [
            { text: t.label.toUpperCase(), fontSize: 6.5, bold: true, color: BRAND.muted, characterSpacing: 0.2 },
            { text: t.value, fontSize: t.value.length > 11 ? 12 : 17, bold: true, color: BRAND.blue, margin: [0, 3, 0, 0] },
            // every tile carries a note line (blank if need be) so a row of tiles is even
            { text: t.note || ' ', fontSize: 6.8, bold: Boolean(t.tone), color: t.tone === 'good' ? BRAND.teal : t.tone === 'watch' ? BRAND.red : BRAND.muted, margin: [0, 2, 0, 0] },
          ],
        }]],
      },
      layout,
    })),
    columnGap: TILE_GAP,
    unbreakable: true,
    margin: [0, 0, 0, index === rows.length - 1 ? 12 : TILE_GAP],
  }));
}

const takeawayBox = (text: string): Block => ({
  table: {
    widths: ['*'],
    body: [[{
      stack: [
        { text: 'KEY TAKEAWAY', bold: true, fontSize: 7, color: BRAND.blue, characterSpacing: 0.3 },
        { text, fontSize: 8.5, color: BRAND.ink, margin: [0, 3, 0, 0], lineHeight: 1.25 },
      ],
      fillColor: BRAND.takeaway,
      margin: [10, 7, 10, 8],
    }]],
  },
  layout: {
    hLineWidth: () => 0, vLineWidth: (i: number) => (i === 0 ? 3 : 0), vLineColor: () => BRAND.blue,
    paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0,
  },
  margin: [0, 0, 0, 14],
});

interface Column { label: string; align?: 'left' | 'right'; width?: '*' | 'auto' | number }

/** Blue header with white capitals, the first column bold blue, zebra rows, a fine grid; `total` is a bold last row. */
function dataTable(columns: Column[], rows: string[][], total?: string[]): Block {
  const cell = (text: string, i: number, o: { zebra?: boolean; bold?: boolean } = {}): Block => ({
    text,
    fontSize: 7.5,
    bold: i === 0 || o.bold,
    color: i === 0 ? BRAND.blue : BRAND.ink,
    alignment: columns[i]!.align ?? (i === 0 ? 'left' : 'right'),
    fillColor: o.bold ? BRAND.tile : o.zebra ? BRAND.zebra : null,
    margin: [4, 4, 4, 4],
  });
  const head = columns.map((c, i) => ({
    text: c.label.toUpperCase(), fillColor: BRAND.blue, color: BRAND.white, bold: true, fontSize: 6.5,
    alignment: c.align ?? (i === 0 ? 'left' : 'right'), margin: [4, 5, 4, 5],
  }));
  const body = rows.map((r, ri) => r.map((t, i) => cell(t, i, { zebra: ri % 2 === 1 })));
  if (total) body.push(total.map((t, i) => cell(t, i, { bold: true })));
  return {
    table: { headerRows: 1, widths: columns.map((c) => c.width ?? 'auto'), body: [head, ...body], dontBreakRows: true },
    layout: {
      hLineWidth: () => 0.5, vLineWidth: () => 0.5, hLineColor: () => BRAND.grid, vLineColor: () => BRAND.grid,
      paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0,
    },
    margin: [0, 0, 0, 6],
  };
}

/** A section that is never split across pages (its title, table and notes move over whole). */
const keepTogether = (...blocks: Block[]): Block => ({ stack: blocks, unbreakable: true });
/** A forced page break goes on the kept-together block, never inside it: inside one pdfmake adds an empty page. */
const onNewPage = (block: Block): Block => ({ ...block, pageBreak: 'before' });

/** pdfmake's pageBreakBefore hook: a section title in the bottom fifth of a page starts the next page instead of sitting there alone. */
const keepHeadingsWithContent = (node: { id?: string; startPosition?: { verticalRatio?: number } }): boolean =>
  String(node.id ?? '').startsWith('keep-') && (node.startPosition?.verticalRatio ?? 0) > 0.8;

const note = (text: string, margin: number[] = [0, 0, 0, 12]): Block => ({ text, fontSize: 7, italics: true, color: BRAND.muted, margin });
const plain = (text: string): Block => ({ text, fontSize: 8.5, color: BRAND.ink, margin: [0, 0, 0, 12] });

/* -------------------------------------------------------------- content */

const list = (m: Money[], decimals = 2) => formatMoneyList(m, decimals);
/** "$1.2k" on the chart */
function compactMoney(currency: string, v: number): string {
  const abs = Math.abs(v);
  const n = abs >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : abs >= 1_000 ? `${(v / 1_000).toFixed(1)}k` : formatNumber(v, 0);
  const symbol = formatMoney({ currency, amount: 0 }, 0).replace(/[\d.,\s]/g, '').trim();
  return `${symbol || currency + ' '}${n}`;
}
/** The main currency's amount for a tile, the other currencies as its note. */
function mainAndOthers(m: Money[], main: string): { value: string; others: string } {
  const value = formatMoney({ currency: main, amount: amountIn(m, main) }, 0);
  const rest = m.filter((x) => x.currency !== main);
  return { value, others: rest.length ? `+ ${formatMoneyList(rest, 0)}` : '' };
}

export function takeaway(d: MonthlyReportData): string {
  const p = d.period.label;
  const parts: string[] = [];
  if (d.work.worked > 0) {
    parts.push(`In ${p} our team worked ${formatNumber(d.work.worked)} case${d.work.worked === 1 ? '' : 's'} for you`
      + ` (${formatNumber(d.work.opened)} newly filed, ${formatNumber(d.work.resolved)} resolved).`);
  } else {
    parts.push(`No cases needed action from our team in ${p}; we keep auditing your account every day.`);
  }
  if (d.amazon.totals.length) parts.push(`Amazon reimbursed ${list(d.amazon.totals, 0)} on the cases we filed.`);
  else if (d.amazon.pending === d.marketplaces.length && d.marketplaces.length) parts.push(`Amazon's reimbursement report for ${p} is not in yet; it will show on your Reports page as soon as it arrives.`);
  if (d.pipeline.openCount > 0) parts.push(`${formatNumber(d.pipeline.openCount)} case${d.pipeline.openCount === 1 ? ' is' : 's are'} waiting on Amazon, worth an expected ${list(d.pipeline.openExpected, 0)}.`);
  const broken = d.marketplaces.filter((m) => m.health !== 'ok');
  if (broken.length) parts.push(`Action needed: ${broken.map((m) => m.marketplace).join(', ')} ${broken.length === 1 ? 'needs' : 'need'} to be reconnected so we can keep finding money for you.`);
  return parts.join(' ');
}

const HEALTH: Record<string, string> = { ok: 'Connected', reconnect: 'Reconnect needed', no_access: 'No access to reports' };

export function buildMonthlyReportDoc(d: MonthlyReportData): TDocumentDefinitions {
  sectionCount = 0;
  const main = d.mainCurrency;
  const content: Block[] = [];
  const places = d.marketplaces.map((m) => m.marketplace).join(', ') || 'No Amazon account connected';

  // ---- Executive summary
  content.push(sectionTitle('Executive Summary', `${d.period.label}  ·  ${places}`));
  const amazon = mainAndOthers(d.amazon.totals, main);
  const lifetime = mainAndOthers(d.lifetime.recovered, main);
  const unfiled = mainAndOthers(d.pipeline.unfiledExpected, main);
  const allPending = d.marketplaces.length > 0 && d.amazon.pending === d.marketplaces.length;
  content.push(...statTiles([
    allPending
      ? { label: 'Reimbursed by Amazon', value: 'Pending', note: "Amazon's report is not in yet" }
      : { label: 'Reimbursed by Amazon', value: amazon.value, note: amazon.others || (d.amazon.pending ? `${d.amazon.pending} marketplace report(s) pending` : 'on cases we filed') },
    { label: 'Units reimbursed', value: formatNumber(d.amazon.units), note: 'units Amazon paid for' },
    { label: 'Cases worked', value: formatNumber(d.work.worked), note: `${formatNumber(d.work.opened)} newly filed` },
    { label: 'Cases resolved', value: formatNumber(d.work.resolved), note: d.work.recovered.length ? `${list(d.work.recovered, 0)} recorded` : ' ', tone: d.work.resolved ? 'good' : undefined },
    { label: 'Waiting on Amazon', value: formatNumber(d.pipeline.openCount), note: d.pipeline.openExpected.length ? `${list(d.pipeline.openExpected, 0)} expected` : 'no open cases' },
    { label: 'Not yet claimed', value: unfiled.value, note: unfiled.others || `${formatNumber(d.pipeline.unfiledCount)} item(s) found` },
    { label: 'Recovered to date', value: lifetime.value, note: lifetime.others || `${formatNumber(d.lifetime.casesFiled)} cases filed in total`, tone: 'good' },
    { label: 'Recovery rate', value: d.lifetime.recoveryRate === null ? '-' : `${d.lifetime.recoveryRate}%`, note: 'of expected, on resolved cases' },
  ]));
  content.push(takeawayBox(takeaway(d)));
  content.push({ text: `Amazon reimbursements, last six months (${main})`, bold: true, fontSize: 9, color: BRAND.blue, margin: [0, 0, 0, 4] });
  content.push({
    svg: barChartSvg({
      categories: d.trend.months.map((m) => m.label), values: d.trend.months.map((m) => m.value), legend: `Reimbursed by Amazon (${main})`,
      width: CONTENT_W, height: 180, formatValue: (v) => compactMoney(main, v), formatAxis: (v) => compactMoney(main, v),
    }),
    width: CONTENT_W,
    margin: [0, 0, 0, 10],
  });

  // ---- Reimbursements this month
  content.push(onNewPage(keepTogether(
    sectionTitle('Reimbursements this month', "From Amazon's FBA Reimbursements report, counting only the cases our team filed"),
    ...(d.amazon.rows.length ? [dataTable(
      [{ label: 'Marketplace', width: '*' }, { label: 'Seller', align: 'left', width: '*' }, { label: 'Reimbursed' }, { label: 'Units' }],
      d.amazon.rows.map((r) => [r.marketplace, r.sellerName, r.amount === null ? 'Pending' : formatMoney({ currency: r.currency, amount: r.amount }), r.units === null ? '-' : formatNumber(r.units)]),
      d.amazon.rows.length > 1 ? ['Total', '', list(d.amazon.totals), formatNumber(d.amazon.units)] : undefined,
    )] : []),
    note(`Amounts our team recorded on the cases resolved in ${d.period.label}: ${list(d.work.recovered)}. Amazon can pay a case in a later month than it was resolved, so the two figures can differ.${d.amazon.pending ? ' "Pending": Amazon\'s report for the month has not arrived yet; it will be on your Reports page when it does.' : ''}`),
  )));

  // ---- Work done by our team
  content.push(keepTogether(
    sectionTitle('Work done by our team', `Cases our account managers filed, followed up and closed with Amazon in ${d.period.label}`),
    dataTable(
      [{ label: 'Claim type', width: '*' }, { label: 'Cases worked' }, { label: 'Newly filed' }, { label: 'Resolved' }, { label: 'Recovered' }],
      d.work.byType.map((w) => [w.label, formatNumber(w.worked), formatNumber(w.opened), formatNumber(w.resolved), list(w.recovered)]),
      ['Total', formatNumber(d.work.worked), formatNumber(d.work.opened), formatNumber(d.work.resolved), list(d.work.recovered)],
    ),
    note(`Support tickets: ${formatNumber(d.work.tickets.opened)} opened and ${formatNumber(d.work.tickets.closed)} closed in ${d.period.label}.`),
  ));

  // ---- Still in progress
  content.push(keepTogether(
    sectionTitle('Still in progress', 'What is waiting on Amazon, and what our audit has found that is not claimed yet'),
    dataTable(
      [{ label: 'Claim type', width: '*' }, { label: 'Waiting on Amazon' }, { label: 'Expected' }, { label: 'Not yet claimed' }, { label: 'Expected' }, { label: `Found in ${d.period.label.split(' ')[0]}` }],
      d.pipeline.byType.map((p) => [p.label, formatNumber(p.openCount), list(p.openExpected), formatNumber(p.unfiledCount), list(p.unfiledExpected), formatNumber(p.newCount)]),
      ['Total', formatNumber(d.pipeline.openCount), list(d.pipeline.openExpected), formatNumber(d.pipeline.unfiledCount), list(d.pipeline.unfiledExpected), formatNumber(d.pipeline.newCount)],
    ),
    note('Expected amounts are our estimate of what Amazon owes; Amazon decides the final amount. Not every item found qualifies for a claim: our team checks each one before filing.'),
  ));

  // ---- Accounts and data
  const broken = d.marketplaces.some((m) => m.health !== 'ok');
  content.push(keepTogether(
    sectionTitle('Your Amazon accounts and data', 'We refresh your data from Amazon every day and audit the last 12 months'),
    d.marketplaces.length
      ? dataTable(
        [{ label: 'Marketplace' }, { label: 'Seller', align: 'left', width: '*' }, { label: 'Status', align: 'left' }, { label: 'Last refresh' }, { label: 'Listings' }, { label: 'Shipments' }, { label: 'Connected' }],
        d.marketplaces.map((m) => [m.marketplace, m.sellerName, HEALTH[m.health]!, formatDay(m.lastRefresh), formatNumber(m.listings), formatNumber(m.shipments), formatDay(m.connectedOn)]),
      )
      : plain('No Amazon account is connected yet.'),
    broken
      ? { text: 'An account marked "Reconnect needed" or "No access to reports" stops us from finding new claims for it. Please reconnect it from your dashboard, or reply to this e-mail and we will help.', fontSize: 8, bold: true, color: BRAND.red, margin: [0, 0, 0, 12] }
      : { text: '', margin: [0, 0, 0, 6] },
  ));

  // ---- Cases worked this month
  content.push(sectionTitle('Cases worked this month', `Every case our team updated in ${d.period.label}, most recent first`, { keepWithNext: true }));
  if (d.cases.rows.length) {
    content.push(dataTable(
      [{ label: 'Case ID' }, { label: 'Claim type', align: 'left', width: '*' }, { label: 'Marketplace', align: 'left' }, { label: 'Status', align: 'left' }, { label: 'Expected' }, { label: 'Reimbursed' }, { label: 'Updated' }],
      d.cases.rows.map((c) => [c.caseId, c.type, c.marketplace, c.status || '-', formatMoney({ currency: c.currency, amount: c.expected }), formatMoney({ currency: c.currency, amount: c.reimbursed }), formatDay(c.lastUpdated)]),
    ));
    if (d.cases.total > d.cases.rows.length) content.push(note(`Showing the ${MAX_CASE_ROWS} most recent of ${formatNumber(d.cases.total)} cases. The full list is on your Cases page.`));
  } else {
    content.push(plain(`No case needed an update in ${d.period.label}.`));
  }

  // ---- notes
  content.push({
    unbreakable: true,
    stack: [
      { text: 'NOTES', bold: true, fontSize: 6.5, color: BRAND.muted, characterSpacing: 0.3, margin: [0, 10, 0, 3] },
      ...[
        'Each marketplace is shown in its own currency; amounts in different currencies are listed side by side and never added together.',
        `Figures cover ${d.period.label} (${formatDay(d.period.start)} to ${formatDay(new Date(d.period.end.getTime() - 86_400_000))}). "Recovered to date" and the recovery rate cover every case since you joined.`,
        'Your dashboard on eStore Factory has the live figures and every case in full.',
      ].map((t) => ({ text: t, fontSize: 6.5, color: BRAND.muted, margin: [0, 0, 0, 2.5], lineHeight: 1.15 })),
      { text: `Issued ${formatDay(d.generatedOn)}`, fontSize: 7.5, color: BRAND.muted, margin: [0, 8, 0, 0] },
    ],
  });

  return {
    info: { title: `Monthly Recovery Report - ${d.period.label}`, author: COMPANY, subject: `eStore Factory monthly recovery report for ${d.person.name}` },
    pageSize: 'A4',
    pageOrientation: 'portrait',
    pageMargins: [MARGIN_X, 74, MARGIN_X, 46],
    defaultStyle: { font: 'Poppins', fontSize: 8.5, color: BRAND.ink },
    header: header('Monthly Recovery Report', `${d.person.name}  ·  ${d.period.label}`),
    footer,
    content,
    pageBreakBefore: keepHeadingsWithContent,
  } as unknown as TDocumentDefinitions;
}

export async function renderMonthlyReportPdf(d: MonthlyReportData): Promise<Buffer> {
  ensureConfigured();
  return pdfmake.createPdf(buildMonthlyReportDoc(d)).getBuffer();
}

/** "eStoreFactory-Recovery-Report-2026-11.pdf" (the attachment name never shows the product name: the mail is eStore Factory's) */
export const monthlyReportFilename = (d: MonthlyReportData): string => `eStoreFactory-Recovery-Report-${d.period.key}.pdf`;
