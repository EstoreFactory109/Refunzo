/**
 * Fix #21, step 2: turn every AES-encrypted `Persons.Password` and `BackendPersons.Password` (admin tool) into an argon2id `PasswordHash`
 * (run sql/migrations/001_password_hash.sql and 002_admin.sql first).
 *
 *   npm run rehash:passwords [-- --dry-run]
 *
 * Uses DB_* and AES_KEY / AES_IV from .env. Rows that already have a hash are skipped, so the script can be re-run. A row whose blob cannot be
 * decrypted, or decrypts to a blank password, is reported and left alone (that person could not log in before either).
 * When the only rows left are the reported undecryptable / blank ones, remove AES_KEY / AES_IV from the environment.
 */
import { createPasswordCrypto } from '../src/common/encryption.js';
import { argon2Hasher } from '../src/common/passwordHash.js';
import { isNullOrWhiteSpace } from '../src/common/dotnetString.js';
import { loadEnv } from '../src/config/env.js';
import { createPool } from '../src/db/connection.js';

const dryRun = process.argv.includes('--dry-run');
const env = loadEnv();
if (!env.AES_KEY || !env.AES_IV) throw new Error('AES_KEY and AES_IV are needed to read the old passwords.');
const crypto = createPasswordCrypto(env.AES_KEY, env.AES_IV);
const pool = createPool(env, 2);

for (const table of ['Persons', 'BackendPersons'] as const) {
  const [rows] = (await pool.query(`SELECT Id, Password FROM ${table} WHERE PasswordHash IS NULL`)) as unknown as [{ Id: string; Password: Buffer }[]];
  let done = 0;
  const skipped: string[] = [];
  for (const r of rows) {
    let plain: string | null = null;
    try { plain = crypto.decrypt(Buffer.from(r.Password)); } catch { plain = null; }
    if (plain === null || isNullOrWhiteSpace(plain)) { skipped.push(r.Id); continue; }
    if (!dryRun) {
      const hash = await argon2Hasher.hash(plain);
      await pool.query(`UPDATE ${table} SET PasswordHash = ?, Password = x'' WHERE Id = ? AND PasswordHash IS NULL`, [hash, r.Id]);
    }
    done++;
  }
  const [[left]] = (await pool.query(`SELECT COUNT(*) AS n FROM ${table} WHERE PasswordHash IS NULL`)) as unknown as [[{ n: number }]];
  console.log(`${table}: ${dryRun ? '[dry run] would re-hash' : 're-hashed'} ${done} of ${rows.length}; not decryptable / blank: ${skipped.length}${skipped.length ? ` (${skipped.join(', ')})` : ''}; ${left.n} left without a hash`);
}
await pool.end();
