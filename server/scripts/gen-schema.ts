/**
 * Generates, from (a) the 24 C# model classes and (b) the live-DB catalog export in sql/source-export/columns.csv/indexes.csv:
 *   sql/schema.mysql.sql            MySQL DDL
 *   src/db/schema/tables.ts         Drizzle table definitions (physical shape)
 *   src/db/schema/entities.ts       entity interfaces + new<Entity>() factories (C# nullability and C# property initialisers)
 *   src/db/schema/meta.ts           per-table metadata used by the CommonRepository (computed / smalldatetime / guid columns)
 *
 *   npx tsx scripts/gen-schema.ts [path to eStore.Refunds.Database/Models]
 *
 * Fails loudly if a model property and a DB column do not line up, so a schema drift is never silently ignored.
 */
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const MODELS_DIR = process.argv[2] ?? '../eStore.Refunds/eStore.Refunds.Database/Models';
/** The admin tool's own table model (BackendPersonsTokensAccess): the only Backend model that is not in the Refunds models. */
const BACKEND_MODELS_DIR = process.argv[3] ?? '../eStore.Refunds.Backend/eStore.Refunds.Backend.Database/Models';
const BACKEND_ONLY_MODEL_FILES = ['BackendPersonsTokensAccess.cs'];
const EXPORT_DIR = 'sql/source-export';

// ---------- tiny CSV reader ----------
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r[0] ?? '') !== '');
}
const asBool = (v: string | undefined) => (v ?? '').trim().toLowerCase() === 'true';

// ---------- System.Text.Json CamelCase naming policy ----------
const isUpper = (c: string) => c !== c.toLowerCase();
export function stjCamel(name: string): string {
  if (!name || !isUpper(name[0]!)) return name;
  const chars = [...name];
  for (let i = 0; i < chars.length; i++) {
    if (i === 1 && !isUpper(chars[i]!)) break;
    const hasNext = i + 1 < chars.length;
    if (i > 0 && hasNext && !isUpper(chars[i + 1]!)) break;
    chars[i] = chars[i]!.toLowerCase();
  }
  return chars.join('');
}

// ---------- C# models ----------
interface Prop { name: string; csType: string; nullable: boolean; init?: string; computed: boolean }
interface Model { cls: string; table: string; props: Prop[] }

function parseModels(dir: string, only?: string[]): Model[] {
  const models: Model[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.cs') && x !== 'IBaseModel.cs' && (!only || only.includes(x))).sort()) {
    const full = readFileSync(join(dir, f), 'utf8').replace(/^\uFEFF/, '');
    // Only the [Table] class: PersonTokens.cs also declares the projection subclass PersonTokenWithPersonName (not a table).
    const second = [...full.matchAll(/^\s*public class \w+/gm)][1];
    const text = second ? full.slice(0, second.index) : full;
    const table = /\[Table\("([^"]+)"\)\]/.exec(text)?.[1];
    const cls = /public class (\w+)/.exec(text)?.[1];
    if (!table || !cls) throw new Error(`${f}: no [Table] / class found`);
    const props: Prop[] = [];
    let computed = false;
    for (const line of text.split(/\r?\n/)) {
      if (/\[DatabaseGenerated\(DatabaseGeneratedOption\.Computed\)\]/.test(line)) { computed = true; continue; }
      const m = /^\s*public\s+([A-Za-z0-9_<>?[\]]+)\s+(\w+)\s*\{\s*get\s*;\s*set\s*;\s*\}\s*(?:=\s*([^;]+);)?/.exec(line);
      if (!m) continue;
      const csType = m[1]!;
      props.push({ name: m[2]!, csType: csType.replace('?', ''), nullable: csType.endsWith('?'), init: m[3]?.trim(), computed });
      computed = false;
    }
    models.push({ cls, table, props });
  }
  return models;
}

// ---------- DB catalog ----------
interface Col { table: string; id: number; name: string; type: string; maxLen: number; scale: number; nullable: boolean; identity: boolean }
function readColumns(): Map<string, Col[]> {
  const rows = parseCsv(readFileSync(join(EXPORT_DIR, 'columns.csv'), 'utf8'));
  const head = rows.shift()!;
  const ix = (n: string) => head.indexOf(n);
  const out = new Map<string, Col[]>();
  for (const r of rows) {
    const c: Col = {
      table: r[ix('TableName')]!, id: Number(r[ix('column_id')]), name: r[ix('ColumnName')]!, type: r[ix('TypeName')]!,
      maxLen: Number(r[ix('max_length')]), scale: Number(r[ix('scale')]), nullable: asBool(r[ix('is_nullable')]), identity: asBool(r[ix('is_identity')]),
    };
    (out.get(c.table) ?? out.set(c.table, []).get(c.table)!).push(c);
  }
  for (const v of out.values()) v.sort((a, b) => a.id - b.id);
  return out;
}
function readCaseStatusIndexTables(): Set<string> {
  const rows = parseCsv(readFileSync(join(EXPORT_DIR, 'indexes.csv'), 'utf8'));
  const head = rows.shift()!;
  const t = head.indexOf('TableName'), n = head.indexOf('IndexName'), c = head.indexOf('ColumnName');
  return new Set(rows.filter((r) => r[n] === 'index_casestatus' && r[c] === 'CaseStatus').map((r) => r[t]!));
}

// ---------- mapping ----------
function mysqlType(c: Col, asText = false): string {
  if (asText) return 'TEXT';
  switch (c.type) {
    case 'uniqueidentifier': return 'CHAR(36)';
    case 'bit': return 'TINYINT(1)';
    case 'int': return 'INT';
    case 'float': return 'DOUBLE';
    case 'smalldatetime': return 'DATETIME';
    case 'datetime': return 'DATETIME(3)';
    case 'nvarchar': return c.maxLen === -1 ? 'LONGTEXT' : `VARCHAR(${c.maxLen / 2})`;
    case 'varbinary': return c.maxLen === -1 ? 'LONGBLOB' : `VARBINARY(${c.maxLen})`;
    default: throw new Error(`unmapped SQL Server type ${c.type} (${c.table}.${c.name})`);
  }
}
function drizzleType(c: Col, asText = false): string {
  const n = JSON.stringify(c.name);
  if (asText) return `text(${n})`;
  switch (c.type) {
    case 'uniqueidentifier': return `char(${n}, { length: 36 })`;
    case 'bit': return `boolean(${n})`;
    case 'int': return `int(${n})`;
    case 'float': return `double(${n})`;
    case 'smalldatetime': return `datetime(${n}, { mode: 'date' })`;
    case 'datetime': return `datetime(${n}, { mode: 'date', fsp: 3 })`;
    case 'nvarchar': return c.maxLen === -1 ? `longtext(${n})` : `varchar(${n}, { length: ${c.maxLen / 2} })`;
    case 'varbinary': return c.maxLen === -1 ? `longblobBuffer(${n})` : `varbinaryBuffer(${n}, { length: ${c.maxLen} })`;
    default: throw new Error(`unmapped type ${c.type}`);
  }
}
const TS_TYPE: Record<string, string> = { Guid: 'string', string: 'string', int: 'number', double: 'number', bool: 'boolean', DateTime: 'Date', 'byte[]': 'Buffer' };
function tsType(p: Prop): string {
  const t = TS_TYPE[p.csType];
  if (!t) throw new Error(`unmapped C# type ${p.csType} (${p.name})`);
  return p.nullable ? `${t} | null` : t;
}
function tsDefault(p: Prop): string {
  if (p.nullable && p.init === undefined) return 'null';
  if (p.init === 'string.Empty') return "''";
  if (p.init === 'Array.Empty<byte>()') return 'Buffer.alloc(0)';
  if (p.init === '(int)PersonsStatus.Active') return '1 /* PersonsStatus.Active */';
  if (p.init !== undefined) throw new Error(`unhandled initialiser "${p.init}" on ${p.name}`);
  switch (p.csType) {
    case 'Guid': return 'ZERO_GUID';
    case 'string': return 'null as never'; // non-nullable string without initialiser would be null in C# (none exist today)
    case 'int': case 'double': return '0';
    case 'bool': return 'false';
    case 'DateTime': return 'minDateTime()';
    case 'byte[]': return 'null as never';
    default: throw new Error(`no default for ${p.csType}`);
  }
}

// ---------- MySQL 65,535-byte row limit ----------
/** Approximate InnoDB row bytes of a column (utf8mb4 = 4 bytes/char). BLOB/TEXT columns count ~10 bytes in-row. */
function rowBytes(c: Col, asText: boolean): number {
  if (asText) return 10;
  switch (c.type) {
    case 'uniqueidentifier': return 36 * 4;
    case 'bit': return 1;
    case 'int': return 4;
    case 'float': return 8;
    case 'smalldatetime': return 5;
    case 'datetime': return 7;
    case 'nvarchar': { if (c.maxLen === -1) return 10; const chars = c.maxLen / 2; return chars * 4 + (chars * 4 > 255 ? 2 : 1); }
    case 'varbinary': return c.maxLen === -1 ? 10 : c.maxLen + 2;
    default: return 8;
  }
}
const ROW_LIMIT = 65535 - 512; // margin for the NULL bitmap and row header
/** Columns (by name) that must become TEXT so the table fits. Largest first; ties -> later column first. */
function chooseTextColumns(cols: Col[]): Set<string> {
  const asText = new Set<string>();
  const total = () => cols.reduce((n, c) => n + rowBytes(c, asText.has(c.name)), 0);
  const candidates = cols.filter((c) => c.type === 'nvarchar' && c.maxLen !== -1).sort((a, b) => b.maxLen - a.maxLen || b.id - a.id);
  for (const c of candidates) { if (total() <= ROW_LIMIT) break; asText.add(c.name); }
  if (total() > ROW_LIMIT) throw new Error(`cannot fit ${cols[0]?.table} into a MySQL row`);
  return asText;
}

// ---------- main ----------
const models = parseModels(MODELS_DIR);
{
  // the admin-only table goes right after BackendPersons (keeps the generated files' order stable)
  const at = models.findIndex((m) => m.table === 'BackendPersons') + 1;
  models.splice(at, 0, ...parseModels(BACKEND_MODELS_DIR, BACKEND_ONLY_MODEL_FILES));
}
const columns = readColumns();

/**
 * Columns added by the Node port on purpose (not in the .NET model or the live DB). Each one also has a migration in sql/migrations/.
 *  - Persons.PasswordHash: argon2id hash replacing the reversible AES `Password` blob (fix #21, sql/migrations/001_password_hash.sql).
 */
const PORT_ADDITIONS: { table: string; prop: Prop; col: Omit<Col, 'table' | 'id'> }[] = [
  { table: 'Persons', prop: { name: 'PasswordHash', csType: 'string', nullable: true, computed: false },
    col: { name: 'PasswordHash', type: 'nvarchar', maxLen: 510, scale: 0, nullable: true, identity: false } },
  { table: 'BackendPersons', prop: { name: 'PasswordHash', csType: 'string', nullable: true, computed: false },
    col: { name: 'PasswordHash', type: 'nvarchar', maxLen: 510, scale: 0, nullable: true, identity: false } },
  // eStore Factory's id for the person (set when eStore Factory provisions the account; sql/migrations/007_sf_user_id.sql).
  { table: 'Persons', prop: { name: 'SfUserId', csType: 'string', nullable: true, computed: false },
    col: { name: 'SfUserId', type: 'nvarchar', maxLen: 72, scale: 0, nullable: true, identity: false } },
];
/** Unique keys the port adds (besides PRIMARY KEY and the identity columns). */
const PORT_UNIQUE_KEYS: Record<string, string[]> = { Persons: ['SfUserId'] };
/** Plain indexes the port adds (sql/migrations/008_page_indexes.sql: what the pages filter by). Keep the two in step (test/db/schemaGenerated.test.ts checks it). */
const PORT_INDEXES: Record<string, [name: string, columns: string][]> = {
  BackendShipments: [['ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn'], ['ix_token_active_saved', 'PersonTokenId, IsActive, CaseLastSavedOn'], ['ix_active_saved', 'IsActive, CaseLastSavedOn'], ['ix_person_shipment', 'PersonId, ShipmentId(64)']],
  BackendLostInventory: [['ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn'], ['ix_token_active_saved', 'PersonTokenId, IsActive, CaseLastSavedOn'], ['ix_active_saved', 'IsActive, CaseLastSavedOn']],
  BackendDamagedInventory: [['ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn'], ['ix_token_active_saved', 'PersonTokenId, IsActive, CaseLastSavedOn'], ['ix_active_saved', 'IsActive, CaseLastSavedOn']],
  BackendDisposedInventory: [['ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn'], ['ix_token_active_saved', 'PersonTokenId, IsActive, CaseLastSavedOn'], ['ix_active_saved', 'IsActive, CaseLastSavedOn']],
  BackendMissingInventory: [['ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn'], ['ix_token_active_saved', 'PersonTokenId, IsActive, CaseLastSavedOn'], ['ix_active_saved', 'IsActive, CaseLastSavedOn']],
  BackendUnderpaid: [['ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn'], ['ix_token_active_saved', 'PersonTokenId, IsActive, CaseLastSavedOn'], ['ix_active_saved', 'IsActive, CaseLastSavedOn']],
  BackendFees: [['ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn'], ['ix_token_active_saved', 'PersonTokenId, IsActive, CaseLastSavedOn'], ['ix_active_saved', 'IsActive, CaseLastSavedOn']],
  AllShipments: [['ix_person_active_shipment', 'PersonId, IsActive, ShipmentId(64)']],
  ShipmentItems: [['ix_person_shipment_active', 'PersonId, ShipmentId(64), IsActive']],
  ShipmentAdjustments: [['ix_item_active_modified', 'ShipmentItemId, IsActive, ModifiedOn']],
  ShipmentUploads: [['ix_allshipment_active', 'AllShipmentId, IsActive'], ['ix_shipment_active', 'ShipmentId(64), IsActive']],
  FeeProtector: [['idx_fee_person_asin', 'PersonId, ASIN(100)']],
  ListingItems: [['ix_person_fnsku_asin', 'PersonId, FnSKU(64), ASIN(16)'], ['ix_person_shipment', 'PersonId, ShipmentId(64)']],
  Reports: [['ix_person_active', 'PersonId, IsActive'], ['ix_token_active', 'PersonTokenId, IsActive']],
  Notifications: [['ix_person_active_dismissed', 'PersonId, IsActive, IsDismissed']],
  BackendNotifications: [['ix_active_dismissed_date', 'IsActive, IsDismissed, NotificationDate']],
  Tickets: [['ix_person_active', 'PersonId, IsActive'], ['ix_active_archived_created', 'IsActive, IsArchivedByAdmin, CreatedOn']],
  TicketDetails: [['ix_ticket_active_created', 'TicketId, IsActive, CreatedOn']],
  PersonTokens: [['ix_person_active', 'PersonId, IsActive']],
  PersonCreditCards: [['ix_person_active', 'PersonId, IsActive']],
  Persons: [['ix_email', 'Email']],
  BackendPersonsTokensAccess: [['ix_backend_active', 'BackendPersonId, IsActive']],
};
/**
 * Model properties the Refunds .NET model lacks although the live DB has the column (the admin tool's BackendPersons model declares them).
 * The admin tool needs IsAdmin to decide who may manage token access.
 */
const MODEL_ONLY_ADDITIONS: { table: string; prop: Prop }[] = [
  { table: 'BackendPersons', prop: { name: 'IsAdmin', csType: 'bool', nullable: false, computed: false } },
];
for (const a of MODEL_ONLY_ADDITIONS) {
  const m = models.find((x) => x.table === a.table);
  if (!m) throw new Error(`MODEL_ONLY_ADDITIONS: unknown table ${a.table}`);
  const at = m.props.findIndex((p) => p.name === 'Password') + 1; // keep the DB column order
  m.props.splice(at, 0, a.prop);
}
for (const a of PORT_ADDITIONS) {
  const m = models.find((x) => x.table === a.table);
  const cols = columns.get(a.table);
  if (!m || !cols) throw new Error(`PORT_ADDITIONS: unknown table ${a.table}`);
  m.props.push(a.prop);
  cols.push({ ...a.col, table: a.table, id: Math.max(...cols.map((c) => c.id)) + 1 });
}
const caseStatusTables = readCaseStatusIndexTables();
const problems: string[] = [];
/** DB columns the Refunds model does not declare. Kept in the DDL (DB truth). Never written by Refunds, exactly like the .NET app. */
const DB_ONLY_COLUMNS = new Set<string>();
const nullMismatch: string[] = [];

for (const m of models) {
  const cols = columns.get(m.table);
  if (!cols) { problems.push(`${m.table}: table not found in columns.csv`); continue; }
  const dbNames = new Set(cols.map((c) => c.name));
  const csNames = new Set(m.props.map((p) => p.name));
  for (const n of csNames) if (!dbNames.has(n)) problems.push(`${m.table}.${n}: model property has no DB column`);
  for (const n of dbNames) if (!csNames.has(n) && !DB_ONLY_COLUMNS.has(`${m.table}.${n}`)) problems.push(`${m.table}.${n}: DB column has no model property`);
  for (const p of m.props) {
    const c = cols.find((x) => x.name === p.name);
    if (c && p.nullable && !c.nullable) nullMismatch.push(`${m.table}.${p.name} (C# ${p.csType}? / DB NOT NULL)`);
  }
}
if (problems.length) { console.error('SCHEMA MISMATCH:\n  ' + problems.join('\n  ')); process.exit(1); }

const lc = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

// DDL
let ddl = `-- GENERATED by scripts/gen-schema.ts from the live Azure SQL catalog export + the C# models. Do not edit by hand.
-- Collation: the live DB is SQL_Latin1_General_CP1_CI_AS (case-insensitive, accent-sensitive) -> utf8mb4_0900_as_ci.
-- smalldatetime -> DATETIME (the repository rounds to the minute on write); datetime -> DATETIME(3).
-- Deliberate difference from production: PRIMARY KEY (Id) on every table (production has none; duplicate-Id check was 0 on Persons/PersonTokens/Tickets).
-- Tickets.ReadableTicketId is an IDENTITY in production: on data migration run  ALTER TABLE Tickets AUTO_INCREMENT = <max+1>.
SET NAMES utf8mb4;

`;
for (const m of models) {
  const cols = columns.get(m.table)!;
  const asText = chooseTextColumns(cols);
  if (asText.size) ddl += `-- ${m.table}: ${[...asText].join(', ')} stored as TEXT (MySQL 65,535-byte row limit); the repository still enforces the original nvarchar length.\n`;
  const lines = cols.map((c) => {
    const ai = c.identity ? ' AUTO_INCREMENT' : '';
    return `  \`${c.name}\` ${mysqlType(c, asText.has(c.name))} ${c.nullable ? 'NULL' : 'NOT NULL'}${ai}`;
  });
  lines.push('  PRIMARY KEY (`Id`)');
  for (const c of cols) if (c.identity) lines.push(`  UNIQUE KEY \`UX_${m.table}_${c.name}\` (\`${c.name}\`)`);
  for (const name of PORT_UNIQUE_KEYS[m.table] ?? []) lines.push(`  UNIQUE KEY \`UX_${m.table}_${name}\` (\`${name}\`)`);
  if (caseStatusTables.has(m.table)) lines.push('  KEY `index_casestatus` (`CaseStatus`)');
  for (const [name, cols] of PORT_INDEXES[m.table] ?? []) lines.push(`  KEY \`${name}\` (${cols.split(', ').map((c) => c.replace(/^(\w+)/, '`$1`')).join(', ')})`);
  ddl += `CREATE TABLE \`${m.table}\` (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci;\n\n`;
}
writeFileSync('sql/schema.mysql.sql', ddl);

// Drizzle tables
mkdirSync('src/db/schema', { recursive: true });
const BANNER = '// GENERATED by scripts/gen-schema.ts. Do not edit by hand.\n';
let tbl = `${BANNER}import { mysqlTable, char, varchar, text, longtext, boolean, int, double, datetime } from 'drizzle-orm/mysql-core';
import { varbinaryBuffer, longblobBuffer } from '../columnTypes.js';

`;
for (const m of models) {
  const cols = columns.get(m.table)!;
  const asText = chooseTextColumns(cols);
  tbl += `export const ${lc(m.cls)} = mysqlTable(${JSON.stringify(m.table)}, {\n`;
  for (const c of cols) {
    const key = stjCamel(c.name);
    let def = drizzleType(c, asText.has(c.name));
    if (!c.nullable) def += '.notNull()';
    if (c.name === 'Id') def += '.primaryKey()';
    if (c.identity) def += '.autoincrement()';
    tbl += `  ${key}: ${def},\n`;
  }
  tbl += '});\n\n';
}
writeFileSync('src/db/schema/tables.ts', tbl);

// Entities
let ent = `${BANNER}import { minDateTime, ZERO_GUID } from '../csharpDefaults.js';

`;
for (const m of models) {
  ent += `/** C# model ${m.cls} (table ${m.table}). Types follow the C# nullability, not the DB's. */\nexport interface ${m.cls} {\n`;
  for (const p of m.props) ent += `  ${stjCamel(p.name)}: ${tsType(p)};\n`;
  ent += '}\n';
  ent += `/** new ${m.cls}() with the C# property initialisers / default(T) values. */\nexport function new${m.cls}(init: Partial<${m.cls}> = {}): ${m.cls} {\n  return {\n`;
  for (const p of m.props) ent += `    ${stjCamel(p.name)}: ${tsDefault(p)},\n`;
  ent += '    ...init,\n  };\n}\n\n';
}
writeFileSync('src/db/schema/entities.ts', ent);

// Meta
let meta = `${BANNER}export interface TableMeta {
  /** Real table name. */ readonly table: string;
  /** Properties marked [DatabaseGenerated(Computed)]: never written by INSERT/UPDATE, re-read after INSERT (EF behaviour). */ readonly computed: readonly string[];
  /** Properties stored in SQL Server smalldatetime: rounded to the minute on write. */ readonly smallDateTime: readonly string[];
  /** Guid properties: normalised to lower case on write (a .NET Guid always prints lower case). */ readonly guid: readonly string[];
  /** SQL Server length limits (nvarchar chars = UTF-16 code units, varbinary bytes). Exceeding one fails like SQL Server error 8152. */ readonly limits: Readonly<Record<string, number>>;
}
export const tableMeta = {
`;
for (const m of models) {
  const cols = columns.get(m.table)!;
  const q = (xs: string[]) => '[' + xs.map((x) => JSON.stringify(stjCamel(x))).join(', ') + ']';
  meta += `  ${lc(m.cls)}: {\n    table: ${JSON.stringify(m.table)},\n    computed: ${q(m.props.filter((p) => p.computed).map((p) => p.name))},\n    smallDateTime: ${q(cols.filter((c) => c.type === 'smalldatetime').map((c) => c.name))},\n    guid: ${q(cols.filter((c) => c.type === 'uniqueidentifier').map((c) => c.name))},\n    limits: { ${cols.filter((c) => (c.type === 'nvarchar' || c.type === 'varbinary') && c.maxLen !== -1).map((c) => `${stjCamel(c.name)}: ${c.type === 'nvarchar' ? c.maxLen / 2 : c.maxLen}`).join(', ')} },\n  },\n`;
}
meta += '} as const satisfies Record<string, TableMeta>;\n';
writeFileSync('src/db/schema/meta.ts', meta);

console.log(`generated ${models.length} tables`);
console.log(`C#-nullable but DB NOT NULL (${nullMismatch.length}):\n  ` + nullMismatch.join('\n  '));
