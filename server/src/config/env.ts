import { z } from 'zod';

/** Mirrors Convert.ToBoolean(config[key]) for the values used: "true"/"false" (case-insensitive). Missing -> false. */
const bool = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v.trim() === '') return false;
    const t = v.trim().toLowerCase();
    if (t === 'true') return true;
    if (t === 'false') return false;
    ctx.addIssue({ code: 'custom', message: `"${v}" is not a valid boolean (Convert.ToBoolean would throw)` });
    return z.NEVER;
  });

export const EMAIL_TOGGLE_NAMES = [
  'SampleTestEMail',
  'SendInternalEmail',
  'SendInternalAdminEmail',
  'SendAdminWeeklyIsInErrorTokenSummaryEmail',
  'SendAdminWeeklyDoneProcessTokenSummaryEmail',
  'SendAdminWeeklyNoSellerDetailsSummaryEmail',
  'SendAccountConfirmationEmailToClient',
  'SendClientWeeklySummaryEmail',
  'SendClientMonthlyReportEmail',
  'SendWeeklyEmailForNonAmazonClients',
  'SendWeeklyEmailForNonCCClients',
  'SendEmailAfterDataArrived',
  'SendEmailAfterCCConnected',
  'SendPersonForgotPinEmail',
  'SendVerifyEmail',
  'SendEmailForTicket',
  'OpsAlert',
] as const;
export type EmailToggleName = (typeof EMAIL_TOGGLE_NAMES)[number];

const nonEmpty = z.string().min(1);
/** A string setting where an empty value (e.g. `KEY=` in .env) also means "use the default". */
const orDefault = (d: string) => z.string().optional().transform((v) => (v === undefined || v.trim() === '' ? d : v));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(5000),
  API_BASE_PATH: z.string().default('/app/api'),
  APP_PUBLIC_URL: z.string().default('https://refunzo.estorefactory.com/app'),
  APP_TZ: z.string().default('UTC'),

  DB_HOST: nonEmpty,
  DB_PORT: z.coerce.number().int().default(3306),
  DB_USER: nonEmpty,
  DB_PASSWORD: z.string(),
  DB_NAME: nonEmpty,

  REDIS_URL: nonEmpty,
  SESSION_SECRET: nonEmpty,
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(20),
  // API requests at least this slow are logged ("slow request GET /app/api/... 200 812 ms"); 0 turns the log off
  SLOW_REQUEST_MS: z.coerce.number().int().min(0).default(300),

  // Only needed until every password is re-hashed (fix #21, scripts/rehash-passwords.ts); leave empty afterwards.
  AES_KEY: z.string().refine((v) => v === '' || v.length >= 24, 'AES_KEY needs >= 24 bytes').default(''),
  AES_IV: z.string().refine((v) => v === '' || v.length >= 16, 'AES_IV needs >= 16 bytes').default(''),

  LWA_CLIENT_ID: z.string().default(''),
  LWA_CLIENT_SECRET: z.string().default(''),
  // SellerQI's original SP-API client (SellerQI's SPAPI_CLIENT_ID/SECRET): only for tokens eStore Factory pushes marked `credentials: 'old'`
  SELLERQI_OLD_LWA_CLIENT_ID: z.string().default(''),
  SELLERQI_OLD_LWA_CLIENT_SECRET: z.string().default(''),
  SPAPI_SECRET_NAME: z.string().default(''),
  SPAPI_SECRET_REGION: z.string().default(''),
  SPAPI_SIGV4_ENABLED: bool.default(false), // fix #54: Amazon no longer requires SigV4; turn on only if a region still needs it
  SPAPI_ROLE_ARN: z.string().default(''),
  AWS_ACCESS_KEY_ID: z.string().default(''),
  AWS_SECRET_ACCESS_KEY: z.string().default(''),
  SP_APP_SOLUTION_ID_USA: z.string().default('amzn1.sp.solution.411a6c02-be99-4ab4-893c-80ca7dd72c24'),
  SP_APP_SOLUTION_ID_AUS: z.string().default('amzn1.sp.solution.52b9bd01-a499-4e7d-864d-94afb352d12c'),
  SP_APP_SOLUTION_ID_GBR: z.string().default('amzn1.sp.solution.454a7d5b-1c7c-453c-8edd-a7df49fcb746'),

  STRIPE_SECRET_KEY: z.string().default(''),

  // eStore Factory (src/esf, docs/ESF_INTEGRATION.md). Empty ESF_BASE_URL = not connected: no /internal/v1 API, no common login,
  // no commission usage sent. ESF_CLIENT_ID/SECRET come from `pnpm service:create-client refunzo` on eStore Factory.
  ESF_BASE_URL: z.string().default(''),
  ESF_CLIENT_ID: z.string().default(''),
  ESF_CLIENT_SECRET: z.string().default(''),
  /** eStore Factory's web app (sign-in, account and card pages); empty = ESF_BASE_URL. */
  ESF_APP_URL: z.string().default(''),
  /** true: a person signed in on eStore Factory (cookie esf_at on the shared parent domain) is signed in here too. */
  ESF_SHARED_LOGIN: bool.default(false),
  /** true (with ESF_BASE_URL set): new accounts are created on eStore Factory; account/create answers 403 SELF_SERVE_CLOSED. */
  ESF_SELF_SERVE_CLOSED: bool.default(false),
  /** Tell eStore Factory (SellerQI) about each ledger / reimbursement report fetched, so it reads it instead of asking Amazon (central fetch). */
  ESF_SHARE_REFUNDS: bool.default(false),
  /** Central fetch step 2: keep the raw ledger / reimbursement lines for eStore Factory-linked people (EsfReportSets/Rows, migration 013). */
  ESF_KEEP_REPORT_ROWS: bool.default(false),
  /** Optional: the Refunzo admin (BackendPersons.Id, IsAdmin = 1) that eStore Factory's admin opens when the e-mails differ; empty = same e-mail. */
  ESF_ADMIN_PERSON_ID: z.string().default(''),

  SES_REGION: z.string().default('us-west-2'),
  /** NOT USED for mail any more: every message is sent from ESF_SENDER (src/common/emailBrand.ts; address from ESF_FROM_EMAIL, default support@estorefactory.com). */
  EMAIL_FROM: z.string().default('eStore Factory <support@refunzo.com>'),
  /** NOT USED for mail any more: Reply-To is ESF_FROM_EMAIL too. */
  EMAIL_REPLY_TO: z.string().default('info@refunzo.com'),
  IS_EMAIL_SEND: bool,
  // Recipients that the .NET code hard-coded, as comma-separated "Name <address>" lists (defaults = the original values)
  EMAIL_SUPPORT_RECIPIENTS: orDefault('Support Refunzo <support@refunzo.com>'),
  EMAIL_ADMIN_RECIPIENTS: orDefault('Brijesh Singha <brijesh@estorefactory.com>, Jimi Patel <jimi@estorefactory.com>, Umang Patel <umang@estorefactory.com>, Hello eStore <hello@estorefactory.com>'),
  EMAIL_OPS_RECIPIENTS: orDefault('Umang Patel <umang@estorefactory.com>'),
  // The SES v1 client in EmailCommon.cs uses its own IAM key pair; empty = the default AWS credential chain
  SES_ACCESS_KEY_ID: z.string().default(''),
  SES_SECRET_ACCESS_KEY: z.string().default(''),
  // Monthly client report (PDF by e-mail, src/services/monthlyReport). Needs EMAIL_TOGGLE_SendClientMonthlyReportEmail=true too.
  /** When it goes out, in APP_TZ. The 6th: Amazon's report of the month before is requested from the 4th and takes a day or two. */
  MONTHLY_REPORT_CRON: orDefault('0 8 6 * *'),
  /** Testing only: every monthly report goes to this address instead of the client. */
  MONTHLY_REPORT_TEST_RECIPIENT: z.string().default(''),
  /** NOT USED any more: the monthly report is sent from ESF_SENDER like every other mail. */
  MONTHLY_REPORT_FROM: z.string().default(''),

  NEW_SELLER_NAME_METHOD: bool.default(true),
  ORDER_METRICS_INTERVAL_MS: z.coerce.number().int().min(0).default(2000),
  // stage-by-stage fetch: the batch formula perWorker = ceil(N / (W x K) x T) per stage group
  FETCH_WORKER_COUNT: z.coerce.number().int().positive().default(1),
  FETCH_WINDOW_API_HOURS: z.coerce.number().positive().default(14),
  FETCH_WINDOW_REPORT_REQUEST_HOURS: z.coerce.number().positive().default(1),
  FETCH_WINDOW_REPORT_COLLECT_HOURS: z.coerce.number().positive().default(9),
  FETCH_MAX_API: z.coerce.number().int().positive().default(15),
  FETCH_MAX_REPORT_REQUEST: z.coerce.number().int().positive().default(15),
  FETCH_MAX_REPORT_COLLECT: z.coerce.number().int().positive().default(5),
  /** T until 7 days of runs have been measured: seconds of work per seller in each group */
  FETCH_T_API_SECONDS: z.coerce.number().positive().default(600),
  FETCH_T_REPORT_REQUEST_SECONDS: z.coerce.number().positive().default(10),
  FETCH_T_REPORT_COLLECT_SECONDS: z.coerce.number().positive().default(30),
  FETCH_FIRST_COLLECT_MINUTES: z.coerce.number().int().positive().default(210),
  FETCH_COLLECT_RETRY_MINUTES: z.coerce.number().int().positive().default(120),
  /** sales numbers: perAsin = one orderMetrics call per product; shadow = the All Orders report runs and is only compared; orders = it writes */
  FETCH_SALES_SOURCE: z.enum(['perAsin', 'shadow', 'orders']).default('perAsin'),
  /** PersonTokenIds (comma separated) the orders report is used for; empty = every seller */
  FETCH_SALES_PILOT: z.string().default(''),
  /**
   * The orders report eStore Factory (SellerQI) already fetched and shares (POST /internal/v1/data/documents), used only when FETCH_SALES_SOURCE
   * is shadow or orders: own = ignore it (today); compare = keep asking Amazon and compare it with what was stored, day by day and ASIN (task note);
   * shared = save it instead of asking Amazon (falls back to asking Amazon when no shared file is waiting).
   */
  ESF_SHARED_ORDERS: z.enum(['own', 'compare', 'shared']).default('own'),
  // fee estimate files (GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA) eStore Factory shares: own = not used, compare = checked against Refunzo's
  // own FEES report, shared = stored instead of asking Amazon
  ESF_SHARED_FEES: z.enum(['own', 'compare', 'shared']).default('own'),
  CLIENT_DIST_DIR: z.string().default(''),
  /** Signs the admin session cookie; empty = SESSION_SECRET. */
  ADMIN_SESSION_SECRET: z.string().default(''),
  FILE_STORAGE_ROOT: z.string().default('./storage/imageupload'),
});

export type Env = z.infer<typeof schema> & { emailToggles: Record<EmailToggleName, boolean> };

let cached: Env | undefined;

/** The only place process.env is read. Throws a readable error listing every missing/invalid key. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  const toggles = {} as Record<EmailToggleName, boolean>;
  for (const name of EMAIL_TOGGLE_NAMES) {
    const raw = source[`EMAIL_TOGGLE_${name}`];
    const r = bool.safeParse(raw);
    if (!r.success) throw new Error(`Invalid environment configuration: EMAIL_TOGGLE_${name}: ${r.error.issues[0]?.message}`);
    toggles[name] = r.data;
  }
  return { ...parsed.data, emailToggles: toggles };
}

export function getEnv(): Env {
  return (cached ??= loadEnv());
}
export function resetEnvCache(): void {
  cached = undefined;
}

/** SPConfigurationManager.IsEmailMethodEnabled(name): IsEmailSend && Convert.ToBoolean(EmailToggles:name) (missing => false). */
export function isEmailMethodEnabled(name: EmailToggleName, env: Env = getEnv()): boolean {
  return env.IS_EMAIL_SEND && env.emailToggles[name];
}
