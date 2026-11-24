import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import type { Env } from '../config/env.js';

export type Db = MySql2Database<Record<string, unknown>>;

/**
 * Pool settings that matter for parity:
 *  - FOUND_ROWS: UPDATE reports *matched* rows (like SQL Server's @@ROWCOUNT), so an unchanged full-row update still counts as 1 and
 *    "0 rows" reliably means "row not found" (-> ConcurrencyError, as EF throws DbUpdateConcurrencyException).
 *  - timezone 'Z' + utf8mb4: naive DATETIME values round-trip as written (the app stores wall-clock times in APP_TZ, see common/dates.ts).
 */
export function createPool(env: Pick<Env, 'DB_HOST' | 'DB_PORT' | 'DB_USER' | 'DB_PASSWORD' | 'DB_NAME'>, connectionLimit = 10): mysql.Pool {
  return mysql.createPool({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    charset: 'utf8mb4',
    timezone: 'Z',
    flags: ['+FOUND_ROWS'],
    connectionLimit,
  });
}

export type DbCheckResult = { ok: true; version: string; database: string; ms: number } | { ok: false; error: string; ms: number };

/** One round trip to MySQL; never throws. Run after every deploy (src/dbCheck.ts) and logged when the API / worker start. */
export async function checkDatabase(pool: mysql.Pool, timeoutMs = 10_000): Promise<DbCheckResult> {
  const started = Date.now();
  try {
    const [rows] = await Promise.race([
      pool.query('SELECT VERSION() AS version, DATABASE() AS db'),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs).unref()),
    ]);
    const row = (rows as Array<{ version: string; db: string }>)[0];
    return { ok: true, version: row?.version ?? '?', database: row?.db ?? '?', ms: Date.now() - started };
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return { ok: false, error: [err.code, err.message].filter(Boolean).join(': ') || String(e), ms: Date.now() - started };
  }
}

/** One log line; shows host, port and database name, never the user or password. */
export function formatDbCheck(env: Pick<Env, 'DB_HOST' | 'DB_PORT' | 'DB_NAME'>, r: DbCheckResult): string {
  const target = `${env.DB_HOST}:${env.DB_PORT}/${env.DB_NAME}`;
  return r.ok
    ? `Database connection OK: ${target} (MySQL ${r.version}, ${r.ms} ms)`
    : `Database connection FAILED: ${target} - ${r.error} (${r.ms} ms)`;
}

export function createDb(pool: mysql.Pool): Db {
  return drizzle(pool, { mode: 'default' }) as unknown as Db;
}
