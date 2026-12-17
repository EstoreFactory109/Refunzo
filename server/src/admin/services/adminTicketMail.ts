import { s as esc } from '../../services/emailTemplates.generated.js';
import type { Tickets } from '../../db/schema/entities.js';
import { ESF_TEAM } from '../../common/emailBrand.js';

/**
 * The ticket e-mail of the admin tool (EmailService.SendEmailForTicket of eStore.Refunds.Backend): it goes to the CLIENT, with a "View Ticket" button
 * (the customer app's mail of the same name goes to support). Every interpolated value is HTML-escaped (the .NET pasted ticket text in as raw HTML).
 */
export function adminTicketMailBody(clientName: string, status: string | null, valueMessage: string | null, model: Tickets, appPublicUrl: string): string {
  const ticketUrl = `${appPublicUrl}?returnUrl=/app/edittickets/${model.id}`;
  return `
<!DOCTYPE html>
<html lang='en'>
<head>
    <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333333; }
        .container { width: 80%; margin: auto; padding: 20px; border: 1px solid #dddddd; border-radius: 10px; background-color: #f9f9f9; }
        table { width: 100%; border-collapse: collapse; }
        table, th, td { border: 1px solid #ddd; }
        th, td { padding: 10px; text-align: left; }
        th { background-color: #f2f2f2; }
    </style>
</head>
<body>
    <div class='container'>
        <h2>Ticket Notification</h2>
        <p>Hello ${esc(clientName)},</p>
        <p>The following ticket has been <strong>${esc(status)}</strong>:</p>
        <table>
            <tr><th>Ticket ID</th><td>${esc(model.readableTicketId)}</td></tr>
            <tr><th>Status</th><td>${esc(status)}</td></tr>
            <tr><th>Subject</th><td>${esc(model.ticketSubject)}</td></tr>
            <tr><th>Message</th><td>${esc(valueMessage)}</td></tr>
        </table>
        <div style='text-align:center;'>
            <a href='${esc(ticketUrl)}'
               style='display:inline-block; margin-top:20px; padding:12px 20px; background-color:#dc3545; color:#ffffff; text-decoration:none; border-radius:6px; font-weight:bold;'>
                View Ticket
            </a>
        </div>
        <p style='margin-top:20px;'>
            Thanks &amp; Regards,<br/>
            <strong>${ESF_TEAM}</strong>
        </p>
        <p><em>This is an automated email, please do not reply.</em></p>
    </div>
</body>
</html>`;
}
