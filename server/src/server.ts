import { IoRedisSessionStore } from './http/redisSessionStore.js';
import { createApp } from './http/app.js';
import { buildContainer } from './container.js';

const c = await buildContainer();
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
});
const server = app.listen(c.env.PORT, () => console.log(`API listening on :${c.env.PORT}${c.env.API_BASE_PATH}`));
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { server.close(() => { void c.close().then(() => process.exit(0)); }); });
}
