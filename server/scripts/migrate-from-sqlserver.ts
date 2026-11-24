/**
 * Copy of the 25 mapped tables from the Azure SQL database into the MySQL schema (sql/schema.mysql.sql): the whole database, or only some accounts.
 *
 *   npm i -D mssql
 *   export MSSQL_URL='Server=tcp:<server>.database.windows.net,1433;Database=<db>;User Id=<u>;Password=<p>;Encrypt=true'
 *   # DB_HOST / DB_USER / DB_PASSWORD / DB_NAME (the MySQL to fill) come from .env or the shell
 *
 *   npx tsx --env-file-if-exists=.env scripts/migrate-from-sqlserver.ts --list [--search=<text>]     which accounts exist (read-only)
 *   npx tsx --env-file-if-exists=.env scripts/migrate-from-sqlserver.ts --check [--person=<id>]      counts rows, looks for duplicate Ids (read-only)
 *   npx tsx --env-file-if-exists=.env scripts/migrate-from-sqlserver.ts --person=<id> --person=<id> --anonymize [--test-password=<pw>]
 *   npx tsx --env-file-if-exists=.env scripts/migrate-from-sqlserver.ts                              everything (the real migration, to AWS)
 *
 *   --list           the accounts with merchants / shipments / tickets counts (newest data first), to pick Ids from
 *   --search=<text>  with --list: only accounts whose name, e-mail or seller name contains the text
 *   --check          read-only: counts rows and looks for duplicate Ids in every table (MySQL gets a PRIMARY KEY on Id, production has none)
 *   --person=<id>    only this account (a Persons.Id; repeatable, or comma separated): its own rows in every table that has a PersonId, plus the small
 *                    lookup tables AmazonRegions and BackendPersons whole. Re-running replaces that account's rows and leaves other copied accounts alone.
 *   --anonymize      fake names / e-mails, blank Amazon refresh tokens, fake Stripe ids, fake addresses, placeholder file contents; every login gets
 *                    --test-password (default: Local#Test1). Ticket messages and other typed free text are NOT changed.
 *   --keep-merchant-names  with --anonymize: keep the merchants' real SellerName / SellerPartnerId (the Amazon tokens are still blanked)
 *   --table=<name>   only one table (with --person: only that account's rows of it)
 *
 * What it changes on the way: Guids to lower case, bit to 0/1, smalldatetime/datetime to naive 'YYYY-MM-DD HH:MM:SS.mmm' strings (the SQL Server driver
 * hands back UTC-flagged Dates whose fields ARE the stored wall clock), varbinary as Buffer, then `ALTER TABLE Tickets AUTO_INCREMENT` past the largest
 * ReadableTicketId. Everything is checked BEFORE anything is written and the run stops on a problem.
 * Persons.PasswordHash / BackendPersons.PasswordHash exist only in MySQL: without --anonymize run `npm run rehash:passwords` afterwards.
 * Not yet run against a real SQL Server instance (the logic is tested against an in-memory source): do --list and --check first.
 */
import { loadEnv } from '../src/config/env.js';
import { createPool } from '../src/db/connection.js';
import { argon2Hasher } from '../src/common/passwordHash.js';
import { buildEntries, checkSource, listAccounts, makeAnonymizer, mssqlSource, parsePersonIds, runCopy } from './lib/accountCopy.js';

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);

const mssqlUrl = process.env.MSSQL_URL;
if (!mssqlUrl) throw new Error('Set MSSQL_URL (ADO style connection string).');
const mssqlModule: any = await import('mssql').catch(() => { throw new Error('Install the SQL Server driver first: npm i -D mssql'); });
const mssql = mssqlModule.default ?? mssqlModule; // a CommonJS package: its exports sit under .default when imported from ESM
const sql = await mssql.connect(mssqlUrl);

try {
  if (flag('list')) {
    const rows = await listAccounts(sql, opt('search'));
    console.table(rows.map((r) => ({ Id: r.Id, Name: r.Name, Email: r.Email, Active: r.IsActive, Client: r.IsClient, Merchants: r.Merchants, Shipments: r.Shipments, Tickets: r.Tickets })));
    console.log(`${rows.length} account(s) shown (at most 200). Copy one with: --person=<Id> --anonymize`);
  } else {
    const personIds = parsePersonIds(args);
    const entries = buildEntries(opt('table'));
    const source = mssqlSource(sql);
    if (flag('check')) {
      const { problems } = await checkSource({ source, target: { query: async () => [] }, entries, personIds, log: console.log });
      if (problems > 0) { console.error(`${problems} problem(s): fix them before copying.`); process.exitCode = 1; } else console.log('Check passed.');
    } else {
      const env = loadEnv({ ...process.env, AES_KEY: process.env.AES_KEY ?? 'x'.repeat(24), AES_IV: process.env.AES_IV ?? 'x'.repeat(16), REDIS_URL: process.env.REDIS_URL ?? 'redis://unused', SESSION_SECRET: process.env.SESSION_SECRET ?? 'x' });
      const pool = createPool(env, 4);
      try {
        const anonymize = flag('anonymize') ? makeAnonymizer(await argon2Hasher.hash(opt('test-password') ?? 'Local#Test1'), { keepMerchantNames: flag('keep-merchant-names') }) : undefined;
        console.log(`Copying ${personIds.length ? `${personIds.length} account(s)` : 'ALL accounts'} into MySQL ${env.DB_NAME}@${env.DB_HOST}${anonymize ? ' (anonymized)' : ''} ...`);
        await runCopy({ source, target: pool as unknown as { query(s: string, p?: unknown[]): Promise<unknown> }, entries, personIds, anonymize, log: console.log });
        console.log('Done.');
      } finally { await pool.end(); }
    }
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally { await sql.close(); }
