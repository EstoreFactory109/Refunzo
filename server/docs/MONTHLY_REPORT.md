# Monthly client report

On the 6th of each month, every active client (`Persons.IsClient = 1`, with at least one active Amazon account) gets an eStore Factory email for the month before. A PDF report is attached.

The email and PDF use the same look as the eStore Factory reports SellerQI sends:
- **Email:** the eStore Factory frame (white card, red `#B3261E` accent, eStore Factory logo as an inline `cid:` image, "© eStore Factory" footer; src/common/emailBrand.ts), Arial. Sent from `"eStore Factory" <support@estorefactory.com>`; no product name anywhere in the mail or the attachment name.
- **PDF:** blue `#0B4F8C` with a red accent, Poppins font, the eStore Factory logo.

## What the PDF contains

| Section | Source |
|---|---|
| Executive summary: stat tiles, a key takeaway, a 6-month chart | everything below |
| Reimbursements this month, by marketplace | `Reports` rows named `FBA Reimbursements` (Amazon's monthly report, counting only our cases). "Pending" until that report has arrived. |
| Work done by our team, by claim type | `Notifications` rows written when an admin saves a case (`BackendPersonId` set), and the case rows saved in the month |
| Still in progress | the 7 case tables: Open/Pending cases, items found but not claimed, items found this month |
| Your Amazon accounts and data | `PersonTokens` (`IsInError`), `SellerAccess` (no access), the last `done` row in `FetchTasks`, listing and shipment counts |
| Cases worked this month | the case rows saved in the month, newest first, at most 40 |

Money is kept per currency and never added across currencies. `BackendFees` has no currency column, so its rows use the currency of their marketplace.

## Code

| What | Where |
|---|---|
| Data | `src/repositories/monthlyReportRepository.ts` |
| PDF (pdfmake; no browser needed) | `src/services/monthlyReport/renderPdf.ts` |
| Brand colours, logo, chart | `src/services/monthlyReport/brand.ts` |
| Fonts and logo files | `assets/` (copied from SellerQI) |
| Email | `src/services/monthlyReport/email.ts` |
| Send method | `EmailService.sendClientMonthlyReportEmail` |
| Attachment sending | `src/integrations/ses.ts`, SES `SendRawEmail` |
| Job | `monthlyReport` in `src/workers/jobs.ts`, scheduled as `monthly-report` in `src/queues/index.ts` |

The job records each client it has sent to in Redis (`refunds:state:monthly-report:YYYY-MM`). Running it again (after a restart, a retry or by hand) sends only to clients who haven't received the report yet. Failed sends are not recorded, so the next run tries them again, and failures are emailed to `EMAIL_OPS_RECIPIENTS`.

## Settings

| Variable | Meaning |
|---|---|
| `EMAIL_TOGGLE_SendClientMonthlyReportEmail` | The on/off switch. `IS_EMAIL_SEND` must also be `true`. |
| `MONTHLY_REPORT_CRON` | When the job runs, in `APP_TZ`. Default `0 8 6 * *`. Amazon's report for the month before is requested from the 4th. |
| `ESF_FROM_EMAIL` | Sender and Reply-To of every mail, the report included (`MONTHLY_REPORT_FROM` is no longer used). Default `support@estorefactory.com`; the domain must be verified in SES. |
| `MONTHLY_REPORT_TEST_RECIPIENT` | Testing only: every report goes to this address instead of the client. |

## Running it by hand

```bash
npm run report:monthly -- --person=<personId> --out=./preview        # writes PDF, HTML and text files; sends nothing
npm run report:monthly -- --person=<personId> --to=me@estorefactory.com   # test send to yourself
npm run report:monthly -- --month=2026-11                            # the job: every client not sent yet
npm run report:monthly -- --month=2026-11 --person=<id> --force      # send again to one client
```

In the container, use `node dist/monthlyReportCli.js ...` instead of `npm run report:monthly --`.

## Rollout

1. Deploy with `EMAIL_TOGGLE_SendClientMonthlyReportEmail=false`.
2. Preview a small client with `--out`. Check the figures against their Dashboard and Cases pages.
3. Test-send with `--to` to a team inbox. Check the email in Gmail and Outlook.
4. Before the 6th, set the toggle to `true` and restart the worker.
