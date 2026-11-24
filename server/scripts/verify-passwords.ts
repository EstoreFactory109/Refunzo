/**
 * Decrypts the sample Persons.Password blobs in .private/persons_password_samples.csv with AES_KEY/AES_IV from .env.
 * Prints only PASS/FAIL per row. Never prints plaintext, key or IV.
 *   npx tsx scripts/verify-passwords.ts
 */
import { readFileSync } from 'node:fs';
import { createPasswordCrypto } from '../src/common/encryption.js';

function readEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2] ?? '';
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}

const env = readEnvFile('.env');
const key = env.AES_KEY ?? '';
const iv = env.AES_IV ?? '';
if (Buffer.byteLength(key) < 24 || Buffer.byteLength(iv) < 16) {
  console.error(`AES_KEY/AES_IV missing or too short in .env (key bytes=${Buffer.byteLength(key)}, iv bytes=${Buffer.byteLength(iv)}).`);
  process.exit(2);
}
const crypto = createPasswordCrypto(key, iv);

const lines = readFileSync('.private/persons_password_samples.csv', 'utf8').trim().split(/\r?\n/).slice(1);
let pass = 0;
for (const line of lines) {
  const [id, hex] = line.split(',') as [string, string];
  const blob = Buffer.from(hex.replace(/^0x/i, ''), 'hex');
  let status: string;
  try {
    const plain = crypto.decrypt(blob);
    if (plain === null) status = 'FAIL (null)';
    else if (!crypto.encrypt(plain).equals(blob)) status = 'FAIL (re-encrypt differs)';
    else { status = 'PASS (decrypts; re-encrypts to identical bytes)'; pass++; }
  } catch (e) {
    status = `FAIL (${(e as Error).message.split('\n')[0]})`;
  }
  console.log(`${id.slice(0, 8)}…  ${status}`);
}
console.log(`\n${pass}/${lines.length} passed`);
process.exit(pass === lines.length ? 0 : 1);
