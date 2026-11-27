import { Redis } from 'ioredis';
import { buildContainer } from './container.js';
import { checkDatabase, formatDbCheck } from './db/connection.js';
import { HttpLwaClient } from './integrations/lwa.js';
import { nodeHttp } from './integrations/rawHttp.js';
import { SpApiClient, createStsRoleAssumer } from './integrations/spapi.js';
import { nowNaive, todayNaive } from './common/dates.js';
import { RedisJobState, createQueues, enqueueBootFanout, enqueueBootWeekly, registerSchedulers, startWorkers, tokenEnqueuer } from './queues/index.js';
import type { JobDeps } from './workers/jobs.js';
import { heartbeat } from './services/watchdog.js';
import type { PipelineDeps } from './workers/tokenPipeline.js';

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

const pipeline: PipelineDeps = {
  repos: c.repos, spapi, lwa, lwaCredentials: c.lwaCredentials, http: nodeHttp, newSellerNameMethod: env.NEW_SELLER_NAME_METHOD, orderMetricsIntervalMs: env.ORDER_METRICS_INTERVAL_MS,
  now: nowNaive, today: todayNaive, nowMs: Date.now, sleep, log,
};
const jobs: JobDeps = {
  repos: c.repos, email: c.email, lwa, lwaCredentials: c.lwaCredentials, state: new RedisJobState(connection),
  enqueueToken: tokenEnqueuer(queues, todayNaive), today: todayNaive, sleep, log,
};

const workers = startWorkers({ connection, redis: connection, pipeline, jobs });
await registerSchedulers(queues, env.APP_TZ);
await enqueueBootFanout(queues, todayNaive());
await enqueueBootWeekly(queues, todayNaive());
log('Workers started (token concurrency 5, one start every 15 s)');

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { void (async () => { await workers.close(); await queues.close(); await connection.quit(); await c.close(); process.exit(0); })(); });
}
