import { RedisEsfStore, RedisSharedDocumentStore } from './esf/store.js';
import { Redis } from 'ioredis';
import { buildContainer } from './container.js';
import { checkDatabase, formatDbCheck } from './db/connection.js';
import { HttpLwaClient } from './integrations/lwa.js';
import { nodeHttp } from './integrations/rawHttp.js';
import { SpApiClient, createStsRoleAssumer } from './integrations/spapi.js';
import { nowNaive, todayNaive } from './common/dates.js';
import { RedisJobState, createQueues, enqueueBootJobs, registerSchedulers, startWorkers } from './queues/index.js';
import type { JobDeps } from './workers/jobs.js';
import { heartbeat } from './services/watchdog.js';
import type { EngineDeps } from './workers/fetchEngine.js';
import { Pacer } from './workers/pacer.js';
import { TokenCache } from './workers/tokenCache.js';
import { pushUsage } from './esf/usage.js';

const c = await buildContainer();
const { env } = c;
void checkDatabase(c.pool).then((r) => (r.ok ? console.log : console.error)(formatDbCheck(env, r)));
const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
const queues = createQueues(connection);
const beat = heartbeat(connection);
const log = (m: string) => { console.log(`${new Date().toISOString()} ${m}`); beat(); };
const lwa = new HttpLwaClient();
const spapi = new SpApiClient({
  sigV4Enabled: env.SPAPI_SIGV4_ENABLED,
  log: (m) => log(m),
  assumer: createStsRoleAssumer({ roleArn: env.SPAPI_ROLE_ARN, accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY }),
});
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const engine: EngineDeps = {
  repos: c.repos,
  spapi,
  tokens: new TokenCache({ redis: connection, lwa, lwaCredentials: c.lwaCredentials, repos: c.repos }),
  // Amazon's per-seller limits: sales numbers about one call every 2 s, listings about 5 a second
  pacer: new Pacer(connection, {
    orderMetrics: { perSecond: 1000 / Math.max(env.ORDER_METRICS_INTERVAL_MS, 1), burst: 10 },
    listings: { perSecond: 5, burst: 10 },
    // Finances API listFinancialEvents: 0.5 requests a second, burst 30
    financialEvents: { perSecond: 0.5, burst: 30 },
  }),
  redis: connection,
  http: nodeHttp,
  newSellerNameMethod: env.NEW_SELLER_NAME_METHOD,
  now: nowNaive,
  today: todayNaive,
  sleep,
  log,
  firstCollectDelayMs: env.FETCH_FIRST_COLLECT_MINUTES * 60_000,
  collectRetryMs: env.FETCH_COLLECT_RETRY_MINUTES * 60_000,
  reportGiveUpMs: 24 * 3_600_000,
  // orders and fee files eStore Factory shares (needs ESF_BASE_URL; ESF_SHARED_ORDERS / ESF_SHARED_FEES own = not used)
  ...(env.ESF_BASE_URL && (env.ESF_SHARED_ORDERS !== 'own' || env.ESF_SHARED_FEES !== 'own')
    ? { shared: { mode: env.ESF_SHARED_ORDERS, fees: env.ESF_SHARED_FEES, store: new RedisSharedDocumentStore(connection), baseUrl: env.ESF_BASE_URL.replace(/\/+$/, '') } }
    : {}),
  unitsSoldChunk: 200,
  sales: {
    source: env.FETCH_SALES_SOURCE,
    pilot: new Set(env.FETCH_SALES_PILOT.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)),
    firstCollectMs: 10 * 60_000,
    retryMs: 15 * 60_000,
    maxReports: 60,
    resyncDays: 7,
  },
  regions: () => c.repos.amazonRegions.getAllRegions(),
  plan: {
    windowHours: { api: env.FETCH_WINDOW_API_HOURS, reportRequest: env.FETCH_WINDOW_REPORT_REQUEST_HOURS, reportCollect: env.FETCH_WINDOW_REPORT_COLLECT_HOURS },
    maxConcurrency: { api: env.FETCH_MAX_API, reportRequest: env.FETCH_MAX_REPORT_REQUEST, reportCollect: env.FETCH_MAX_REPORT_COLLECT },
    fallbackSeconds: { api: env.FETCH_T_API_SECONDS, reportRequest: env.FETCH_T_REPORT_REQUEST_SECONDS, reportCollect: env.FETCH_T_REPORT_COLLECT_SECONDS },
    workerCount: env.FETCH_WORKER_COUNT,
    safety: 0.8,
    probeEveryDays: 7,
  },
  sendOpsAlert: (subject, body) => c.email.sendOpsAlert(subject, body),
};
const esfStore = new RedisEsfStore(connection);
const jobs: JobDeps = { repos: c.repos, email: c.email, lwa, lwaCredentials: c.lwaCredentials, state: new RedisJobState(connection), firstFetchWaiting: (personId) => esfStore.firstFetchWaiting(personId), today: todayNaive, sleep, log };

// eStore Factory bills the commission: send it each month's reimbursements (needs ESF_BASE_URL + ESF_CLIENT_ID/SECRET)
const esfCall = c.deps.esf?.platform.call ?? null;
// Central fetch: tell eStore Factory about each ledger / reimbursement report, so SellerQI reads it instead of asking Amazon
engine.keepReportRows = env.ESF_KEEP_REPORT_ROWS;
if (esfCall && env.ESF_SHARE_REFUNDS) engine.announce = async (report) => { await esfCall('POST', '/data/reports', { ...report }); };
const esfUsage = esfCall ? () => pushUsage({ repos: c.repos, call: esfCall, state: jobs.state, now: () => new Date(), log }) : undefined;
const workers = startWorkers({ connection, queues, jobs, engine, esfUsage, concurrency: { api: env.FETCH_MAX_API, reportRequest: env.FETCH_MAX_REPORT_REQUEST, reportCollect: env.FETCH_MAX_REPORT_COLLECT } });
await registerSchedulers(queues, env.APP_TZ, { esfUsage: Boolean(esfUsage), monthlyReportCron: env.MONTHLY_REPORT_CRON });
await enqueueBootJobs(queues, todayNaive());
log('Workers started (stage-by-stage fetch)');

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { void (async () => { await workers.close(); await queues.close(); await connection.quit(); await c.close(); process.exit(0); })(); });
}
