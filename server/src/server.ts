import { IoRedisSessionStore } from './http/redisSessionStore.js';
import { createApp } from './http/app.js';
import { buildContainer } from './container.js';
import { checkDatabase, formatDbCheck } from './db/connection.js';
import { startWatchdog } from './services/watchdog.js';
import { todayNaive } from './common/dates.js';

const c = await buildContainer();
// logged only (the API still starts): the deploy script runs the same check and fails the deploy if MySQL is unreachable
void checkDatabase(c.pool).then((r) => (r.ok ? console.log : console.error)(formatDbCheck(c.env, r)));
const app = createApp(c.deps, {
  basePath: c.env.API_BASE_PATH,
  sessionSecret: c.env.SESSION_SECRET,
  sessionStore: new IoRedisSessionStore(c.redis, c.env.SESSION_IDLE_MINUTES * 60),
  idleMinutes: c.env.SESSION_IDLE_MINUTES,
  secureCookie: c.env.NODE_ENV === 'production',
  clientDir: c.env.CLIENT_DIST_DIR || undefined,
  admin: {
    deps: c.adminDeps,
    sessionSecret: c.env.ADMIN_SESSION_SECRET || c.env.SESSION_SECRET,
    sessionStore: new IoRedisSessionStore(c.redis, c.env.SESSION_IDLE_MINUTES * 60, 'refunds:admin-sess:'),
  },
  imageDir: c.env.FILE_STORAGE_ROOT,
  slowRequestMs: c.env.SLOW_REQUEST_MS,
});
startWatchdog({
  redis: c.redis,
  sendAlert: (subject, body) => c.email.sendOpsAlert(subject, body),
  previousRunsOpen: async () => {
    const today = todayNaive().toISOString().slice(0, 10);
    const runs = (await c.repos.fetch.unfinishedRuns()).filter((r) => r < today);
    return Promise.all(runs.map(async (runDate) => ({ runDate, open: await c.repos.fetch.openCount(runDate) })));
  },
  storageRoot: c.env.FILE_STORAGE_ROOT,
  log: (m) => console.log(`${new Date().toISOString()} ${m}`),
});
const server = app.listen(c.env.PORT, () => console.log(`API listening on :${c.env.PORT}${c.env.API_BASE_PATH}`));
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { server.close(() => { void c.close().then(() => process.exit(0)); }); });
}
