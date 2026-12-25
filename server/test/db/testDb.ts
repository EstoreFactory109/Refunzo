import { readFileSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { createDb, createPool, type Db } from '../../src/db/connection.js';

/** Set TEST_MYSQL_URL=mysql://user:pass@host:port (server level, no database). Each run creates and drops its own throw-away database. */
export const TEST_MYSQL_URL = process.env.TEST_MYSQL_URL;

export interface TestDb {
  db: Db;
  pool: mysql.Pool;
  name: string;
  drop(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const url = new URL(TEST_MYSQL_URL!);
  const base = { host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
  const name = `refunds_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = await mysql.createConnection({ ...base, multipleStatements: true });
  try {
    await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci`);
    await admin.query(`USE \`${name}\``);
    await admin.query(readFileSync('sql/schema.mysql.sql', 'utf8'));
    await admin.query(readFileSync('sql/migrations/004_fetch_status.sql', 'utf8')); // hand-written tables (no C# model behind them)
    await admin.query(readFileSync('sql/migrations/005_fetch_collation.sql', 'utf8'));
    await admin.query(readFileSync('sql/migrations/006_sales_daily.sql', 'utf8'));
    await admin.query(readFileSync('sql/migrations/012_sales_fetched_at.sql', 'utf8'));
    await admin.query(readFileSync('sql/migrations/013_esf_report_rows.sql', 'utf8'));
    await admin.query(readFileSync('sql/migrations/016_claim_deadlines.sql', 'utf8')); // claim deadline / valuation columns
    await admin.query(readFileSync('sql/migrations/017_product_costs.sql', 'utf8')); // the seller's cost per product
    await admin.query(readFileSync('sql/migrations/018_removal_orders_inbound_paid.sql', 'utf8')); // removal orders, inbound paid amounts
    await admin.query(readFileSync('sql/migrations/019_fee_protector_fulfillment_fee.sql', 'utf8')); // fulfillment-only fee, price, product group
    await admin.query(readFileSync('sql/migrations/020_other_claims.sql', 'utf8')); // returns / removals / storage claims, return events
    await admin.query(readFileSync('sql/migrations/021_fee_credits.sql', 'utf8')); // fee claim net of Amazon's re-measurement credits
    await admin.query(readFileSync('sql/migrations/022_removal_problems_eligible_hazmat.sql', 'utf8')); // removal problems, eligible tick, hazmat flag
  } finally {
    await admin.end();
  }
  const pool = createPool({ DB_HOST: base.host, DB_PORT: base.port, DB_USER: base.user, DB_PASSWORD: base.password, DB_NAME: name }, 5);
  return {
    db: createDb(pool),
    pool,
    name,
    async drop() {
      await pool.end();
      const c = await mysql.createConnection(base);
      try { await c.query(`DROP DATABASE IF EXISTS \`${name}\``); } finally { await c.end(); }
    },
  };
}
