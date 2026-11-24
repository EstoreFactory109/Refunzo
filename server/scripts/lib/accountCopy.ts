/**
 * The logic of scripts/migrate-from-sqlserver.ts, split from the command line so it can be tested without a SQL Server:
 * a `Source` (SQL Server in real life, an in-memory fake in the tests) is copied into a MySQL `Target`, either whole tables or only the rows of chosen accounts.
 */
import { getTableColumns } from 'drizzle-orm';
import type { AnyMySqlTable } from 'drizzle-orm/mysql-core';
import * as tables from '../../src/db/schema/tables.js';
import { tableMeta } from '../../src/db/schema/meta.js';

/** Rows to read: only those whose `column` is one of `values` (all rows when absent). */
export interface Where { column: string; values: string[] }

export interface Source {
  /** False when the table is not in the source database (the copy then skips it with a warning). */
  hasTable(table: string): Promise<boolean>;
  count(table: string, where?: Where): Promise<number>;
  duplicateIds(table: string, where?: Where): Promise<number>;
  /** `columns` are the SQL Server column names; every returned record is keyed by them. */
  select(table: string, columns: string[], where?: Where): Promise<Record<string, unknown>[]>;
}

export interface Target { query(sql: string, params?: unknown[]): Promise<unknown> }

export interface Entry { key: string; table: string; cols: { prop: string; name: string }[]; guid: Set<string> }

/** Columns the MySQL port added. The live SQL Server tables do not have them, so they are never read from the source (the hash is filled by `npm run rehash:passwords`). */
export const NOT_IN_SOURCE: Readonly<Record<string, readonly string[]>> = { Persons: ['PasswordHash'], BackendPersons: ['PasswordHash'] };

export function buildEntries(only?: string): Entry[] {
  return Object.entries(tableMeta).map(([key, m]) => ({
    key, table: m.table, guid: new Set<string>(m.guid),
    cols: Object.entries(getTableColumns((tables as unknown as Record<string, AnyMySqlTable>)[key]!)).map(([prop, c]) => ({ prop, name: (c as { name: string }).name })),
  })).filter((e) => !only || e.table === only);
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `--person=<guid>[,<guid>]`, repeatable. Lower-cased, de-duplicated; anything that is not a Guid is an error (the values end up inside SQL text). */
export function parsePersonIds(args: string[]): string[] {
  const out = new Set<string>();
  for (const a of args) {
    if (!a.startsWith('--person=')) continue;
    for (const raw of a.slice('--person='.length).split(',')) {
      const v = raw.trim();
      if (!GUID.test(v)) throw new Error(`--person needs account Ids (Guids), got "${v}".`);
      out.add(v.toLowerCase());
    }
  }
  return [...out];
}

/** Persons are matched by their own Id, every table with a PersonId by that column; the rest (AmazonRegions, BackendPersons) are small lookup tables and are copied whole. */
export function whereFor(e: Entry, personIds: string[]): Where | undefined {
  if (personIds.length === 0) return undefined;
  if (e.table === 'Persons') return { column: 'Id', values: personIds };
  if (e.cols.some((c) => c.name === 'PersonId')) return { column: 'PersonId', values: personIds };
  return undefined;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
/** The SQL Server driver hands back UTC-flagged Dates whose fields ARE the stored wall clock. */
const naive = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;

export function toMysqlValue(v: unknown, isGuid: boolean): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return naive(v);
  if (typeof v === 'string' && isGuid) return v.toLowerCase();
  return v;
}

type Row = Record<string, unknown>;
export type Anonymizer = (table: string, row: Row) => Row;

/**
 * `--anonymize`: replaces what identifies a person or lets the app talk to Amazon / Stripe, so a local copy of an account cannot message anybody or act as them.
 * `keepMerchantNames` leaves the merchants' SellerName / SellerPartnerId (business labels, not secrets) as they are; the Amazon tokens are blanked either way.
 * Fake names / e-mails come from the row's own Id (stable between runs, unique). Everyone gets `passwordHash` (an argon2id hash of a password you choose).
 * NOT touched: free text a person typed (ticket messages, case ids, product names, report contents). Do not share a copy beyond your own machine.
 */
export function makeAnonymizer(passwordHash: string, opts: { keepMerchantNames?: boolean } = {}): Anonymizer {
  return (table, row) => {
    const id = String(row.Id ?? '').toLowerCase().slice(0, 8);
    const r = { ...row };
    const set = (col: string, value: unknown) => { if (col in r) r[col] = value; };
    const setIfPresent = (col: string, value: unknown) => { if (r[col] !== null && r[col] !== undefined) r[col] = value; };
    switch (table) {
      case 'Persons':
        set('Name', `Test Client ${id}`); set('Email', `client-${id}@example.test`); setIfPresent('MobileNumber', '0000000000');
        set('Password', Buffer.alloc(0)); r.PasswordHash = passwordHash; break;
      case 'BackendPersons':
        set('Name', `Test Staff ${id}`); set('Email', `staff-${id}@example.test`);
        set('Password', Buffer.alloc(0)); r.PasswordHash = passwordHash; break;
      case 'PersonTokens':
        set('RefreshToken', ''); set('LastAccessToken', ''); // the Amazon tokens are always blanked
        if (!opts.keepMerchantNames) { set('SellerName', `Test Seller ${id}`); set('SellerPartnerId', `TEST${id.toUpperCase()}`); }
        break;
      case 'PersonCreditCards':
        set('CustomerStripeId', `cus_test_${id}`); setIfPresent('PaymentIntentId', null); setIfPresent('PaymentClientSecretId', null); set('Last4Digits', '4242'); break;
      case 'AllShipments':
        setIfPresent('FromAddressName', 'Test Warehouse'); setIfPresent('FromAddressLine1', '1 Test Street'); setIfPresent('FromAddressLine2', null); break;
      case 'ShipmentUploads': {
        const name = String(r.OriginalFileName ?? '');
        const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
        set('OriginalFileName', `document-${id}${ext}`); set('DocumentData', Buffer.from('anonymized')); break;
      }
    }
    return r;
  };
}

export interface CopyOptions {
  source: Source;
  target: Target;
  entries: Entry[];
  personIds?: string[];
  anonymize?: Anonymizer;
  checkOnly?: boolean;
  log?: (line: string) => void;
}

/** Everything is checked BEFORE anything is written: unknown accounts, duplicate Ids. Returns the number of problems (0 = fine). */
export async function checkSource(o: CopyOptions): Promise<{ problems: number; present: Entry[] }> {
  const log = o.log ?? (() => {});
  const personIds = o.personIds ?? [];
  let problems = 0;
  const present: Entry[] = [];
  const persons = o.entries.find((e) => e.table === 'Persons');
  if (personIds.length > 0 && persons) {
    const found = await o.source.count('Persons', { column: 'Id', values: personIds });
    if (found !== personIds.length) { log(`  Persons: ${personIds.length} account(s) asked for, ${found} found in the source: check the Ids.`); problems++; }
  }
  log(`Checking ${o.entries.length} tables for duplicate Ids ...`);
  for (const e of o.entries) {
    if (!(await o.source.hasTable(e.table))) { log(`  ${e.table.padEnd(26)} not in the source database: skipped`); continue; }
    present.push(e);
    const where = whereFor(e, personIds);
    const total = await o.source.count(e.table, where), dup = await o.source.duplicateIds(e.table, where);
    log(`  ${e.table.padEnd(26)} rows=${String(total).padStart(8)}  duplicate Ids=${dup}`);
    if (dup > 0) problems++;
  }
  return { problems, present };
}

export async function runCopy(o: CopyOptions): Promise<{ copied: Record<string, number> }> {
  const log = o.log ?? (() => {});
  const personIds = o.personIds ?? [];
  const { problems, present } = await checkSource(o);
  if (problems > 0) throw new Error(`${problems} problem(s) found in the source (see above): nothing was copied.`);
  const copied: Record<string, number> = {};
  if (o.checkOnly) { log('Check passed.'); return { copied }; }

  for (const e of present) {
    const where = whereFor(e, personIds);
    const readCols = e.cols.map((c) => c.name).filter((c) => !(NOT_IN_SOURCE[e.table] ?? []).includes(c));
    const records = await o.source.select(e.table, readCols, where);
    const rows = records.map((rec) => {
      const r = o.anonymize ? o.anonymize(e.table, rec) : rec;
      return e.cols.map((c) => toMysqlValue(r[c.name], e.guid.has(c.prop)));
    });
    // Whole-table copy replaces the table; an account copy replaces only that account's rows, so earlier copies of other accounts stay.
    if (where) await o.target.query(`DELETE FROM \`${e.table}\` WHERE \`${where.column}\` IN (?)`, [where.values]);
    else await o.target.query(`DELETE FROM \`${e.table}\``);
    const insertCols = e.cols.map((c) => `\`${c.name}\``).join(', ');
    for (let i = 0; i < rows.length; i += 500) await o.target.query(`INSERT INTO \`${e.table}\` (${insertCols}) VALUES ?`, [rows.slice(i, i + 500)]);
    copied[e.table] = rows.length;
    log(`  copied ${e.table}: ${rows.length}`);
  }
  if (present.some((e) => e.table === 'Tickets')) {
    const [r] = (await o.target.query('SELECT COALESCE(MAX(ReadableTicketId), 0) + 1 AS n FROM Tickets')) as [{ n: number }[]];
    await o.target.query(`ALTER TABLE Tickets AUTO_INCREMENT = ${Number(r[0]!.n)}`);
    log(`  Tickets.ReadableTicketId continues at ${r[0]!.n}`);
  }
  return { copied };
}

/** Real SQL Server (the `mssql` package). Guids in `where` are validated by `parsePersonIds`, so they are safe to put in the text. */
export function mssqlSource(sql: { request(): { query(q: string): Promise<{ recordset: Record<string, unknown>[] }> } }): Source {
  const clause = (w?: Where) => {
    if (!w) return '';
    if (!w.values.every((v) => GUID.test(v))) throw new Error('Refusing a filter value that is not a Guid.');
    return ` WHERE [${w.column}] IN (${w.values.map((v) => `'${v}'`).join(', ')})`;
  };
  const q = async (text: string) => (await sql.request().query(text)).recordset;
  return {
    hasTable: async (t) => (await q(`SELECT 1 AS x FROM sys.tables WHERE name = '${t}'`)).length > 0,
    count: async (t, w) => Number((await q(`SELECT COUNT(*) AS n FROM [${t}]${clause(w)}`))[0]!.n),
    duplicateIds: async (t, w) => Number((await q(`SELECT COUNT(*) AS n FROM (SELECT Id FROM [${t}]${clause(w)} GROUP BY Id HAVING COUNT(*) > 1) d`))[0]!.n),
    select: (t, cols, w) => q(`SELECT ${cols.map((c) => `[${c}]`).join(', ')} FROM [${t}]${clause(w)}`),
  };
}

/** `--list`: the accounts of the source with how much data each has, to pick the ones to copy. `search` matches name / e-mail / seller name. */
export async function listAccounts(sql: { request(): { query(q: string): Promise<{ recordset: Record<string, unknown>[] }> } }, search?: string): Promise<Record<string, unknown>[]> {
  const like = search ? `'%${search.replace(/[^\p{L}\p{N}@.\-_ ]/gu, '').replace(/[%_\[]/g, '')}%'` : null;
  const filter = like ? `WHERE p.Name LIKE ${like} OR p.Email LIKE ${like} OR EXISTS (SELECT 1 FROM PersonTokens t2 WHERE t2.PersonId = p.Id AND t2.SellerName LIKE ${like})` : '';
  return (await sql.request().query(`
    SELECT TOP 200 p.Id, p.Name, p.Email, p.IsActive, p.IsClient,
      (SELECT COUNT(*) FROM PersonTokens t WHERE t.PersonId = p.Id AND t.IsActive = 1) AS Merchants,
      (SELECT COUNT(*) FROM AllShipments s WHERE s.PersonId = p.Id) AS Shipments,
      (SELECT COUNT(*) FROM Tickets k WHERE k.PersonId = p.Id) AS Tickets
    FROM Persons p ${filter} ORDER BY Shipments DESC`)).recordset;
}
