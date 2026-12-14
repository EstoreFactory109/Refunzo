/**
 * The eStore Factory report look, as the reports SellerQI sends eStore Factory clients have it (SellerQI server/Services/Reports/reportBrand.js):
 * white page, blue headings and figures, a red accent rule and section bars, grey stat tiles, a pale blue Key Takeaway box, a blue-headed table
 * and a navy/red footer band, set in Poppins. Keep the palette in step with SellerQI so a client's reports look like one family.
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const BRAND = Object.freeze({
  blue: '#0B4F8C', // headings, figures, table header
  navy: '#0A3A66', // footer end blocks
  red: '#E3342F', // accent rule, section bars, footer centre
  teal: '#12A3B4', // good news
  ink: '#1F2937', // body text
  muted: '#6B7280', // labels, subtitles, notes
  faint: '#9CA3AF',
  tile: '#F3F5F8',
  tileBorder: '#DCE1E8',
  takeaway: '#EAF1F8',
  zebra: '#F5F7FA',
  grid: '#E1E6ED',
  white: '#FFFFFF',
});

export const COMPANY = 'eStore Factory';

/** server/assets, from src/services/monthlyReport (tsx, tests) and from dist/services/monthlyReport (production) alike. */
export const ASSETS_DIR = fileURLToPath(new URL('../../../assets/', import.meta.url));
export const FONT_DIR = path.join(ASSETS_DIR, 'fonts', 'poppins');
export const FONT_FILES = Object.freeze({
  normal: path.join(FONT_DIR, 'Poppins-Regular.ttf'),
  bold: path.join(FONT_DIR, 'Poppins-Bold.ttf'),
  italics: path.join(FONT_DIR, 'Poppins-Italic.ttf'),
  bolditalics: path.join(FONT_DIR, 'Poppins-SemiBoldItalic.ttf'),
});
export const BRAND_DIR = path.join(ASSETS_DIR, 'brand');
/** The eStore Factory logo (800 x 116, transparent), the same file SellerQI ships. */
export const LOGO_FILE = path.join(BRAND_DIR, 'esf-logo.png');

export const escapeXml = (value: unknown): string =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** An axis ceiling whose four gridlines land on round numbers: 3,250 -> 4,000; 44,692 -> 50,000. */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const raw = value / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * power >= raw)! * power;
  return step * 4;
}

/**
 * Bars with the value printed over each, one per category; a null value draws no bar (no data, which is not the same as zero).
 * SellerQI's barChartSvg with one series and a width of the caller's choosing.
 */
export function barChartSvg(o: {
  categories: string[];
  values: (number | null)[];
  color?: string;
  legend: string;
  width: number;
  height?: number;
  formatValue: (n: number) => string;
  formatAxis: (n: number) => string;
}): string {
  const W = o.width, H = o.height ?? 170;
  const plot = { left: 44, right: W - 8, top: 30, bottom: H - 20 };
  const color = o.color ?? BRAND.blue;
  const max = niceMax(Math.max(0, ...o.values.map((v) => v ?? 0)));
  const groupWidth = (plot.right - plot.left) / Math.max(o.categories.length, 1);
  const barWidth = Math.min(46, groupWidth * 0.55);
  const scaleY = (v: number) => plot.bottom - ((plot.bottom - plot.top) * Math.max(v, 0)) / max;

  const grid: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const value = (max / 4) * i;
    const y = plot.bottom - ((plot.bottom - plot.top) * i) / 4;
    grid.push(`<line x1="${plot.left}" y1="${y}" x2="${plot.right}" y2="${y}" stroke="${BRAND.grid}" stroke-width="0.6"/>`);
    grid.push(`<text x="${plot.left - 4}" y="${y + 2.4}" text-anchor="end" font-family="Poppins" font-size="6" fill="${BRAND.muted}">${escapeXml(o.formatAxis(value))}</text>`);
  }
  const bars = o.categories.map((category, i) => {
    const cx = plot.left + groupWidth * (i + 0.5);
    const v = o.values[i];
    const label = `<text x="${cx.toFixed(1)}" y="${plot.bottom + 11}" text-anchor="middle" font-family="Poppins" font-size="7" fill="${BRAND.ink}">${escapeXml(category)}</text>`;
    if (v === null || v === undefined) {
      return label + `<text x="${cx.toFixed(1)}" y="${(plot.bottom - 4).toFixed(1)}" text-anchor="middle" font-family="Poppins" font-size="5.5" fill="${BRAND.faint}">no data</text>`;
    }
    const y = scaleY(v);
    return `<rect x="${(cx - barWidth / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${(plot.bottom - y).toFixed(1)}" fill="${color}"/>`
      + `<text x="${cx.toFixed(1)}" y="${(y - 2.5).toFixed(1)}" text-anchor="middle" font-family="Poppins" font-size="6" fill="${BRAND.ink}">${escapeXml(o.formatValue(v))}</text>`
      + label;
  }).join('');
  const legend = `<rect x="${plot.left}" y="8" width="8" height="8" rx="1.5" fill="${color}"/>`
    + `<text x="${plot.left + 11}" y="15" font-family="Poppins" font-size="7" fill="${BRAND.ink}">${escapeXml(o.legend)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + legend + grid.join('') + bars
    + `<line x1="${plot.left}" y1="${plot.bottom}" x2="${plot.right}" y2="${plot.bottom}" stroke="${BRAND.faint}" stroke-width="0.7"/>`
    + '</svg>';
}
