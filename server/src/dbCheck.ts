// Post-deploy database check: `docker compose exec -T api node dist/dbCheck.js` (run by .github/scripts/remote-deploy.sh).
// Prints one line (host, port, database, MySQL version, time) and exits 0 when MySQL answers, 1 when it does not.
import { getEnv } from './config/env.js';
import { checkDatabase, createPool, formatDbCheck } from './db/connection.js';

const env = getEnv();
const pool = createPool(env, 1);
const result = await checkDatabase(pool);
(result.ok ? console.log : console.error)(formatDbCheck(env, result));
await pool.end().catch(() => undefined);
process.exit(result.ok ? 0 : 1);
