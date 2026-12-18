import { isEmailMethodEnabled, type EmailToggleName, type Env } from '../config/env.js';
import type { EmailCommon } from '../integrations/ses.js';
import type { Repositories } from '../repositories/index.js';
import type { PersonTokenWithPersonName } from '../repositories/personTokensRepository.js';
import type { Persons, PersonTokens, Tickets } from '../db/schema/entities.js';
import type { NoSellerPartnerPersonViewModel } from '../models/viewModels.js';
import { s as escapeHtml, templates as T } from './emailTemplates.generated.js';
import { adminTicketMailBody } from '../admin/services/adminTicketMail.js';
import { nowNaive } from '../common/dates.js';
import { withBrandHeader } from '../common/emailBrand.js';
import { prepareMonthlyReport, type ReportPeriod } from './monthlyReport/index.js';

/** string.Replace(old, new) for the [[...]] placeholders; the value is HTML-escaped (PARITY-QUIRK 29 fixed). */
const rep = (s: string, token: string, value: string | null | undefined): string => s.replaceAll(token, () => escapeHtml(value ?? ''));

/** double.ToString("N2") / int.ToString("N0") in en-US. TODO(verify): production culture; ties are checked by test/services/emailService.test.ts against .NET. */
const n2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const n0 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
export const formatN2 = (v: number): string => n2.format(v);
export const formatN0 = (v: number): string => n0.format(v);

/** "Name <address>, Name <address>" -> parallel name / address lists (an entry without <> is an address with an empty name). */
export function parseRecipients(list: string): { names: string[]; emails: string[] } {
  const names: string[] = [], emails: string[] = [];
  for (const part of list.split(',').map((p) => p.trim()).filter(Boolean)) {
    const m = /^(.*)<([^>]+)>$/.exec(part);
    names.push(m ? m[1]!.trim() : '');
    emails.push(m ? m[2]!.trim() : part);
  }
  return { names, emails };
}

/** EmailService. Every method is gated by SPConfigurationManager.IsEmailMethodEnabled (IS_EMAIL_SEND && EMAIL_TOGGLE_<name>). Recipients come from EMAIL_*_RECIPIENTS (defaults: the addresses the original hard-coded). */
export class EmailService {
  /**
   * `sendSignInMails`: sign-in / account mails (password-reset PIN, e-mail verification PIN) are sent by eStore Factory now, so by default their methods
   * only log "skipped: handled by eStore Factory" (code and templates kept). `true` sends them again (tests of the old PIN flows use it).
   */
  constructor(private readonly deps: { repos: Repositories; common: EmailCommon; env: Env; log?: (message: string) => void; sendSignInMails?: boolean }) {}
  private get signInMailsByEsf(): boolean { return !this.deps.sendSignInMails; }

  private on(name: EmailToggleName): boolean { return isEmailMethodEnabled(name, this.deps.env); }
  /** Recipient lists from config (the original hard-coded them). */
  private get support() { return parseRecipients(this.deps.env.EMAIL_SUPPORT_RECIPIENTS); }
  private get admins() { return parseRecipients(this.deps.env.EMAIL_ADMIN_RECIPIENTS); }
  private get ops() { return parseRecipients(this.deps.env.EMAIL_OPS_RECIPIENTS); }
  private both(a: { names: string[]; emails: string[] }, b: { names: string[]; emails: string[] }) {
    return { names: [...a.names, ...b.names], emails: [...a.emails, ...b.emails] };
  }
  /** Name used in "Dear [[name]]" of the internal reports: the first ops recipient. */
  private get opsName() { return this.ops.names[0] ?? ''; }
  /**
   * Every mail but the monthly report (which has its own branded layout) goes through here: the body is put in the eStore Factory frame (logo header,
   * footer). Mails read as eStore Factory's: subjects and text never name the product (templates: esfTemplateText in src/common/emailBrand.ts).
   */
  private send(names: string[], emails: string[], subject: string, body: string) {
    return this.deps.common.trySendingEmail(names, emails, subject, withBrandHeader(body));
  }
  /** Mails that are no longer sent because eStore Factory does that job now; the code stays, the call only logs. */
  private skipped(name: EmailToggleName): void {
    this.log(`E-mail ${name} skipped: handled by eStore Factory`);
  }
  private get log(): (message: string) => void { return this.deps.log ?? ((m) => console.info(m)); }

  // ---------------------------------------------------------------- Admin / internal

  /** Operational alert (worker silent, disk full, queue backlog, failed jobs) to the ops recipients. */
  async sendOpsAlert(subject: string, body: string): Promise<void> {
    if (this.on('OpsAlert')) await this.send(this.ops.names, this.ops.emails, `[eStore Factory alert] ${subject}`, body);
  }

  async sampleTestEMail(body: string): Promise<void> {
    if (this.on('SampleTestEMail')) {
      const r = this.both(this.ops, this.support);
      await this.send(r.names, r.emails, 'eStore Factory new account added', `${body}`);
    }
  }

  async sendInternalEmail(clientName: string, _clientEmail: string, sellerPartnerId: string): Promise<void> {
    if (this.on('SendInternalEmail')) {
      await this.send(this.support.names, this.support.emails, 'eStore Factory new account added', `Client : ${clientName} has successfully added Account ${sellerPartnerId}`);
    }
  }

  async sendInternalAdminEmail(clientName: string, clientEmail: string, sellerPartnerId: string): Promise<void> {
    if (this.on('SendInternalAdminEmail')) {
      await this.send(
        this.admins.names,
        this.admins.emails,
        'eStore Factory new account added',
        `Client : ${clientName}, with email = ${clientEmail}, has successfully added Account ${sellerPartnerId}`,
      );
    }
  }

  async sendAdminWeeklyIsInErrorTokenSummaryEmail(allErrorTokensForEmail: PersonTokenWithPersonName[] | null): Promise<void> {
    if (this.on('SendAdminWeeklyIsInErrorTokenSummaryEmail') && allErrorTokensForEmail != null) {
      const [head, row, tail] = T.SendAdminWeeklyIsInErrorTokenSummaryEmail;
      let eBody: string = head;
      for (const item of allErrorTokensForEmail) eBody += row(item);
      eBody += tail;
      eBody = rep(eBody, '[[name]]', this.opsName);
      const r = this.both(this.support, this.ops);
      await this.send(r.names, r.emails, 'eStore Factory Weekly Update - Error in account integration', eBody);
    }
  }

  async sendAdminWeeklyDoneProcessTokenSummaryEmail(allErrorTokens: PersonTokens[] | null, action: string): Promise<void> {
    if (this.on('SendAdminWeeklyDoneProcessTokenSummaryEmail') && allErrorTokens != null) {
      const [head, row, tail] = T.SendAdminWeeklyDoneProcessTokenSummaryEmail;
      let eBody: string = head(action);
      for (const item of allErrorTokens) eBody += row(item);
      eBody += tail;
      eBody = rep(eBody, '[[name]]', this.opsName);
      const r = this.both(this.support, this.ops);
      await this.send(r.names, r.emails, "Seller's isInError Weekly Work Update - eStore Factory", eBody);
    }
  }

  async sendAdminWeeklyNoSellerDetailsSummaryEmail(noSellerDetails: NoSellerPartnerPersonViewModel[] | null): Promise<void> {
    if (this.on('SendAdminWeeklyNoSellerDetailsSummaryEmail') && noSellerDetails != null) {
      const [head, row, tail] = T.SendAdminWeeklyNoSellerDetailsSummaryEmail;
      let eBody: string = head;
      for (const item of noSellerDetails) eBody += row(item);
      eBody += tail;
      eBody = rep(eBody, '[[name]]', this.opsName);
      await this.send(this.ops.names, this.ops.emails, 'eStore Factory Weekly Update - Subscribers without account connection', eBody);
    }
  }

  // ---------------------------------------------------------------- Client

  async sendAccountConfirmationEmailToClient(clientName: string, clientEmail: string, sellerPartnerId: string): Promise<void> {
    if (this.on('SendAccountConfirmationEmailToClient')) {
      let eBody: string = T.SendAccountConfirmationEmailToClient[0];
      eBody = rep(eBody, '[[name]]', clientName);
      eBody = rep(eBody, '[[number]]', sellerPartnerId);
      await this.send([clientName], [clientEmail], 'Thank you for adding your Amazon Account to eStore Factory', eBody);
    }
  }

  async sendClientWeeklySummaryEmail(token: PersonTokens): Promise<void> {
    if (this.on('SendClientWeeklySummaryEmail')) {
      const per = await this.deps.repos.persons.getPersonById(token.personId);
      if (per) {
        const summary = await this.deps.repos.reports.getClientEmailSummary(token, 0);
        let eBody: string = T.SendClientWeeklySummaryEmail[0];
        eBody = rep(eBody, '[[name]]', per.name);
        eBody = rep(eBody, '[[noofcases]]', formatN0(summary.numberOfCasesOpened));
        eBody = rep(eBody, '[[reimbursedamount]]', formatN2(summary.amountReimbursed));
        await this.send([per.name], [per.email as string], '[UPDATE] Weekly Work Update - eStore Factory', eBody);
      }
    }
  }

  /**
   * The monthly report of one client: a short summary in the e-mail, the full report as a PDF attachment. Goes to the client, or to
   * MONTHLY_REPORT_TEST_RECIPIENT when that is set. `to` overrides both (manual test sends). Never throws for a send error: the outcome says what happened.
   */
  async sendClientMonthlyReportEmail(personId: string, period: ReportPeriod, o: { to?: string } = {}): Promise<{ status: 'sent' | 'disabled' | 'no-person' | 'failed'; error?: string }> {
    if (!this.on('SendClientMonthlyReportEmail')) return { status: 'disabled' };
    const env = this.deps.env;
    const report = await prepareMonthlyReport(this.deps.repos, personId, period, { now: nowNaive(), portalUrl: env.APP_PUBLIC_URL });
    if (!report || !report.data.person.email) return { status: 'no-person' };
    const to = o.to || env.MONTHLY_REPORT_TEST_RECIPIENT || report.data.person.email;
    const error = await this.deps.common.trySendingEmail([report.data.person.name], [to], report.subject, report.html, {
      text: report.text,
      attachments: [{ filename: report.filename, contentType: 'application/pdf', content: report.pdf }],
    });
    return error ? { status: 'failed', error } : { status: 'sent' };
  }

  private async personMail(toggle: EmailToggleName, personId: string, template: string, subject: string): Promise<void> {
    if (!this.on(toggle)) return;
    const per = await this.deps.repos.persons.getPersonById(personId);
    if (per) {
      await this.send([per.name], [per.email as string], subject, rep(template, '[[name]]', per.name));
    }
  }

  sendWeeklyEmailForNonAmazonClients(person: Persons): Promise<void> {
    return this.personMail('SendWeeklyEmailForNonAmazonClients', person.id, T.SendWeeklyEmailForNonAmazonClients[0], 'eStore Factory - Pending Amazon Account Integration');
  }
  sendWeeklyEmailForNonCCClients(person: Persons): Promise<void> {
    return this.personMail('SendWeeklyEmailForNonCCClients', person.id, T.SendWeeklyEmailForNonCCClients[0], 'eStore Factory - Seller Central Account Connected');
  }
  sendEmailAfterDataArrived(personId: string): Promise<void> {
    return this.personMail('SendEmailAfterDataArrived', personId, T.SendEmailAfterDataArrived[0], 'eStore Factory - Your data has arrived!');
  }
  sendEmailAfterCCConnected(personId: string): Promise<void> {
    return this.personMail('SendEmailAfterCCConnected', personId, T.SendEmailAfterCCConnected[0], 'eStore Factory - One Last Step!');
  }

  /**
   * NOT SENT ANY MORE (18 Dec 2026): sign-in, password reset and e-mail verification are handled by eStore Factory, which sends its own mails.
   * The PIN is still created and stored by the caller, so the flow answers as before; only the mail is skipped. `sendSignInMails: true` sends it again.
   */
  async sendPersonForgotPinEmail(clientName: string, clientEmail: string, pin: number): Promise<void> {
    if (this.signInMailsByEsf) return this.skipped('SendPersonForgotPinEmail');
    if (this.on('SendPersonForgotPinEmail')) {
      await this.send([clientName], [clientEmail], 'Password Reset Code - eStore Factory', T.SendPersonForgotPinEmail[0](clientName, pin));
    }
  }

  /** NOT SENT ANY MORE (18 Dec 2026): see sendPersonForgotPinEmail. */
  async sendVerifyEmail(clientEmail: string, pin: number): Promise<void> {
    if (this.signInMailsByEsf) return this.skipped('SendVerifyEmail');
    if (this.on('SendVerifyEmail')) {
      await this.send([''], [clientEmail], 'Email Verification Code - eStore Factory', T.SendVerifyEmail[0](pin));
    }
  }

  /**
   * Admin tool: the ticket mail goes to the CLIENT (the customer app's sendEmailForTicket goes to support). Same SendEmailForTicket toggle; the .NET admin
   * tool had no toggles at all (ADMIN-QUIRK: now gated by IS_EMAIL_SEND and EMAIL_TOGGLE_SendEmailForTicket like every other mail).
   */
  async sendAdminTicketEmailToClient(clientName: string, clientEmail: string, status: string | null, valueMessage: string | null, model: Tickets, appPublicUrl: string): Promise<void> {
    if (this.on('SendEmailForTicket')) {
      await this.send([clientName], [clientEmail], `${status ?? ''} Ticket - [ ${model.readableTicketId ?? ''} ] - eStore Factory`, adminTicketMailBody(clientName, status, valueMessage, model, appPublicUrl));
    }
  }

  async sendEmailForTicket(clientName: string, _clientEmail: string, status: string | null, valueMessage: string | null, model: Tickets): Promise<void> {
    if (this.on('SendEmailForTicket')) {
      const eBody = T.SendEmailForTicket[0](clientName, model, status, valueMessage);
      await this.send(this.support.names, this.support.emails, `${status ?? ''} Ticket - [ ${model.readableTicketId ?? ''} ] - eStore Factory`, eBody);
    }
  }
}
