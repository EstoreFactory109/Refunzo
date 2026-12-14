/**
 * The monthly client report: the data (MonthlyReportRepository), the PDF (renderPdf), the e-mail around it (email). Sent by the
 * `monthly-report` job (src/workers/jobs.ts) through EmailService.sendClientMonthlyReportEmail; previewed with `npm run report:monthly`.
 */
import type { Repositories } from '../../repositories/index.js';
import { monthlyReportEmailHtml, monthlyReportEmailText, monthlyReportSubject } from './email.js';
import { monthlyReportFilename, renderMonthlyReportPdf } from './renderPdf.js';
import type { MonthlyReportData, ReportPeriod } from './types.js';

export { monthPeriod, previousMonth } from './money.js';
export type { MonthlyReportData, ReportPeriod } from './types.js';

export interface PreparedMonthlyReport {
  data: MonthlyReportData;
  subject: string;
  html: string;
  text: string;
  pdf: Buffer;
  filename: string;
}

/** Everything one client's e-mail needs; null when the person does not exist. */
export async function prepareMonthlyReport(repos: Repositories, personId: string, period: ReportPeriod, o: { now: Date; portalUrl: string }): Promise<PreparedMonthlyReport | null> {
  const data = await repos.monthlyReport.buildMonthlyReport(personId, period, o.now);
  if (!data) return null;
  return {
    data,
    subject: monthlyReportSubject(data),
    html: monthlyReportEmailHtml(data, o.portalUrl),
    text: monthlyReportEmailText(data, o.portalUrl),
    pdf: await renderMonthlyReportPdf(data),
    filename: monthlyReportFilename(data),
  };
}
