/**
 * Run the monthly client report by hand.
 *
 *   npm run report:monthly -- --person=<id> --out=./preview          write the PDF, HTML and text to a folder; sends nothing
 *   npm run report:monthly -- --person=<id> --to=me@example.com      send one client's report to another address (a test send)
 *   npm run report:monthly -- --month=2026-11                        the job itself: every active client not sent yet
 *   npm run report:monthly -- --month=2026-11 --person=<id> --force  send again to a client who already got it
 *
 * --month defaults to the month before today. --person takes several ids separated by commas.
 * Sending still needs IS_EMAIL_SEND=true and EMAIL_TOGGLE_SendClientMonthlyReportEmail=true. In the container: node dist/monthlyReportCli.js ...
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Redis } from 'ioredis';
import { getEnv } from './config/env.js';
import { nowNaive, setTimeZone, todayNaive } from './common/dates.js';
import { createDb, createPool } from './db/connection.js';
import { Repositories } from './repositories/index.js';
import { EmailCommon, createSesTransport } from './integrations/ses.js';
import { EmailService } from './services/emailService.js';
import { RedisJobState } from './queues/index.js';
import { monthlyReport, type JobDeps } from './workers/jobs.js';
import { monthPeriod, prepareMonthlyReport, previousMonth } from './services/monthlyReport/index.js';

const args = new Map(process.argv.slice(2).map((a) => {
  const m = /^--([\w-]+)(?:=(.*))?$/.exec(a);
  if (!m) throw new Error(`Unknown argument ${a}`);
  return [m[1]!, m[2] ?? 'true'] as const;
}));
const env = getEnv();
setTimeZone(env.APP_TZ);
const period = args.has('month') ? monthPeriod(args.get('month')!) : previousMonth(todayNaive());
const personIds = args.get('person')?.split(',').map((s) => s.trim()).filter(Boolean);
const pool = createPool(env);
const repos = new Repositories({ db: createDb(pool) });

try {
  if (args.has('out')) {
    if (!personIds?.length) throw new Error('--out needs --person=<id>');
    const dir = path.resolve(args.get('out')!);
    await mkdir(dir, { recursive: true });
    for (const id of personIds) {
      const r = await prepareMonthlyReport(repos, id, period, { now: nowNaive(), portalUrl: env.APP_PUBLIC_URL });
      if (!r) { console.log(`${id}: no such person`); continue; }
      const base = path.join(dir, `${period.key}-${id}`);
      await writeFile(`${base}.pdf`, r.pdf);
      await writeFile(`${base}.html`, r.html);
      await writeFile(`${base}.txt`, `Subject: ${r.subject}\n\n${r.text}`);
      console.log(`${r.data.person.name}: ${base}.pdf / .html / .txt`);
    }
  } else {
    const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
    try {
      const email = new EmailService({ repos, env, common: new EmailCommon(createSesTransport(env), env) });
      const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
      const deps = { repos, email, state: new RedisJobState(redis), today: todayNaive, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), log } as unknown as JobDeps;
      const result = await monthlyReport(deps, {
        period, ...(personIds ? { personIds } : {}), ...(args.has('to') ? { to: args.get('to')! } : {}), force: args.has('force'),
      });
      console.log(JSON.stringify(result));
    } finally {
      await redis.quit();
    }
  }
} finally {
  await pool.end();
}
