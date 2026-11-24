/**
 * READ-ONLY data audit for damage the cross-tenant bugs (QUIRKS #3, #4, #7, #12, #37) may already have caused. Writes a markdown report; changes nothing.
 *
 *   npm run audit:data [-- --out=audit-report.md]
 *
 * Every section lists suspicious rows, not proven damage: a shared ASIN between two sellers is normal, but it is exactly where the old code could
 * have updated the wrong seller's row. Review the report and decide on repairs case by case.
 */
import { writeFileSync } from 'node:fs';
import { loadEnv } from '../src/config/env.js';
import { createPool } from '../src/db/connection.js';

const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) ?? 'audit-report.md';
const env = loadEnv();
const pool = createPool(env, 2);
const q = async (sql: string): Promise<Record<string, unknown>[]> => ((await pool.query(sql)) as unknown as [Record<string, unknown>[]])[0];

interface Check { title: string; why: string; sql: string }
const ZERO = "'00000000-0000-0000-0000-000000000000'";
const checks: Check[] = [
  {
    title: 'FeeProtector Amazon rows: same SKU + FnSKU + ASIN under several persons',
    why: '#3: the fees import looked the Amazon row up without a PersonId, so one seller\'s import could overwrite another seller\'s row (and never create its own).',
    sql: `SELECT SKU, FnSKU, ASIN, COUNT(DISTINCT PersonId) persons, GROUP_CONCAT(DISTINCT PersonId) person_ids, MAX(ModifiedOn) last_modified
          FROM FeeProtector WHERE FeeProtectorType = 'Amazon' GROUP BY SKU, FnSKU, ASIN HAVING COUNT(DISTINCT PersonId) > 1`,
  },
  {
    title: 'FeeProtector Amazon rows last modified by somebody other than their owner',
    why: '#3: an update made during another person\'s import is stamped with that person\'s id.',
    sql: `SELECT Id, PersonId, ModifiedBy, SKU, ASIN, ModifiedOn FROM FeeProtector
          WHERE FeeProtectorType = 'Amazon' AND ModifiedBy <> PersonId AND ModifiedBy <> ${ZERO}`,
  },
  {
    title: 'BackendShipmentItems: same ASIN under several persons',
    why: '#3: the merchant-listing import and the fees import matched by ASIN (and FnSKU) only.',
    sql: `SELECT ASIN, COUNT(DISTINCT PersonId) persons, GROUP_CONCAT(DISTINCT PersonId) person_ids FROM BackendShipmentItems
          GROUP BY ASIN HAVING COUNT(DISTINCT PersonId) > 1`,
  },
  {
    title: 'BackendShipmentItems last modified by somebody other than their owner',
    why: '#3: price / fee values written by another seller\'s import.',
    sql: `SELECT Id, PersonId, ModifiedBy, ASIN, FnSKU, SalesPrice, EstimatedFeesTotal, ModifiedOn FROM BackendShipmentItems
          WHERE ModifiedBy <> PersonId AND ModifiedBy <> ${ZERO}`,
  },
  {
    title: 'AllShipments: same ShipmentId under several persons, or owner differs from creator',
    why: '#3: the shipments upsert matched ShipmentId of any tenant and rewrote the owner.',
    sql: `SELECT ShipmentId, COUNT(*) rows_, COUNT(DISTINCT PersonId) persons, GROUP_CONCAT(DISTINCT PersonId) person_ids FROM AllShipments
          GROUP BY ShipmentId HAVING COUNT(*) > 1
          UNION ALL
          SELECT ShipmentId, 1, 1, CONCAT('owner ', PersonId, ' created by ', CreatedBy) FROM AllShipments WHERE CreatedBy <> PersonId AND CreatedBy <> ${ZERO}`,
  },
  {
    title: 'BackendFees rows whose ASIN has no FeeProtector row of the same person',
    why: '#3: BackendFees compared against other sellers\' Amazon rows for the same ASIN.',
    sql: `SELECT b.Id, b.PersonId, b.ASIN, b.ExpectedAmount FROM BackendFees b
          WHERE NOT EXISTS (SELECT 1 FROM FeeProtector f WHERE f.ASIN = b.ASIN AND f.PersonId = b.PersonId)`,
  },
  {
    title: 'FeeProtector Actual rows without a PersonTokenId',
    why: '#12: rows created by the edit dialog / CSV upload never got a token id (they are invisible per-token).',
    sql: `SELECT Id, PersonId, ASIN, FnSKU, CreatedOn FROM FeeProtector WHERE FeeProtectorType = 'Actual' AND PersonTokenId = ${ZERO}`,
  },
  {
    title: 'Soft-deleted rows that are active again (resurrected by an update)',
    why: '#4: every update forced IsActive = 1; rows modified after a dismissal / delete may have come back. Only rows with a case are listed.',
    sql: `SELECT 'BackendLostInventory' tbl, Id, PersonId, CaseId, ModifiedOn FROM BackendLostInventory WHERE IsActive = 1 AND CaseId <> '' AND ModifiedBy <> PersonId
          UNION ALL SELECT 'BackendUnderpaid', Id, PersonId, CaseId, ModifiedOn FROM BackendUnderpaid WHERE IsActive = 1 AND CaseId <> '' AND ModifiedBy <> PersonId`,
  },
  {
    title: 'Duplicate Ids (should be impossible after the migration, which added primary keys)',
    why: '#37: production had no primary keys.',
    sql: `SELECT 'Persons' tbl, Id, COUNT(*) n FROM Persons GROUP BY Id HAVING n > 1
          UNION ALL SELECT 'PersonTokens', Id, COUNT(*) FROM PersonTokens GROUP BY Id HAVING COUNT(*) > 1`,
  },
  {
    title: 'Lost-inventory cases that may have been hard-deleted',
    why: '#7: rows with ExpectedAmount <= 0 were hard-deleted even with an open case. A case id in the Reports CSVs or the case history that has no row anymore is the sign; this lists case ids still present per type for comparison.',
    sql: `SELECT PersonId, COUNT(*) cases FROM BackendLostInventory WHERE CaseId <> '' GROUP BY PersonId`,
  },
];

let md = `# Data audit (read-only)\n\nDatabase: \`${env.DB_NAME}\` on \`${env.DB_HOST}\` · generated ${new Date().toISOString()}\n\n`;
let total = 0;
for (const c of checks) {
  const rows = await q(c.sql);
  total += rows.length;
  md += `## ${c.title}\n\n${c.why}\n\n**${rows.length} row(s)**\n\n`;
  if (rows.length) {
    const cols = Object.keys(rows[0]!);
    md += `| ${cols.join(' | ')} |\n| ${cols.map(() => '---').join(' | ')} |\n`;
    for (const r of rows.slice(0, 500)) md += `| ${cols.map((k) => (r[k] instanceof Date ? (r[k] as Date).toISOString().slice(0, 19) : String(r[k] ?? '')).replace(/\|/g, '\\|')).join(' | ')} |\n`;
    if (rows.length > 500) md += `\n… ${rows.length - 500} more\n`;
  }
  md += '\n';
}
writeFileSync(out, md);
console.log(`wrote ${out}: ${total} suspicious row(s) across ${checks.length} checks`);
await pool.end();
