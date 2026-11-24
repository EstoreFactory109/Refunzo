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

export function createDb(pool: mysql.Pool): Db {
  return drizzle(pool, { mode: 'default' }) as unknown as Db;
}
