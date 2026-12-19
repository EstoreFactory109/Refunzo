/**
 * One-time cleanup of existing accounts: pause the daily fetch of people who do not use Refunzo (src/esf/pauseInactive.ts).
 * Run AFTER sql/migrations/014_fetch_paused.sql and after eStore Factory sent its served marks.
 *
 *   npm run esf:pause-inactive              dry run: counts only, nothing written
 *   npm run esf:pause-inactive -- --apply   pause them
 *
 * In the container: node dist/esfPauseInactiveCli.js [--apply]
 */
import { getEnv } from './config/env.js';
import { nowNaive, setTimeZone, todayNaive } from './common/dates.js';
import { createDb, createPool } from './db/connection.js';
import { ACTIVE_DAYS, pauseInactive } from './esf/pauseInactive.js';

const apply = process.argv.includes('--apply');
const env = getEnv();
setTimeZone(env.APP_TZ);
const pool = createPool(env, 2);
try {
  const r = await pauseInactive(createDb(pool), { apply, today: todayNaive(), now: nowNaive() });
  console.log(`People with a working connection: ${r.withConnection}`);
  console.log(`Kept: fetched OK in the last ${ACTIVE_DAYS} days ${r.keptFetched}, served by eStore Factory ${r.keptServed}, data-only ${r.keptDataOnly}`);
  console.log(apply ? `Paused: ${r.paused} (of ${r.pause.length} found)` : `[dry run] would pause: ${r.pause.length}. Run again with --apply to pause them.`);
} finally {
  await pool.end();
}
