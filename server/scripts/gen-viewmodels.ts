/**
 * Generates src/models/viewModels.ts (interfaces + new<X>() factories with the C# initialisers) and src/models/viewModelMeta.ts (runtime
 * metadata used by src/http/json.ts to (de)serialise exactly like ASP.NET Core System.Text.Json web defaults / Newtonsoft) from every class in
 * eStore.Refunds/eStore.Refunds/Shared/*.cs.
 *
 *   npx tsx scripts/gen-viewmodels.ts [path to .../eStore.Refunds/Shared]
 *
 * Property names are kept EXACTLY as in C# (typos included: NotificattionMessage, isAttchment, ChartLables ...) and camel-cased with the STJ rule.
 * Newtonsoft [JsonProperty("X")] names are recorded as aliases (inbound SP-API payloads).
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const DIR = process.argv[2] ?? '../eStore.Refunds/eStore.Refunds/Shared';
/**
 * Output folder (default src/models) and a prefix for every generated class / enum name (default none). The admin tool's view models reuse names of the
 * customer ones with a different shape (LoginViewModel, DashboardDataViewModel ...), so they are generated with prefix "Admin" into src/admin/models and
 * registered under the prefixed name (see register.ts). JSON property names on the wire are unaffected.
 *
 *   npx tsx scripts/gen-viewmodels.ts ../eStore.Refunds.Backend/eStore.Refunds.Backend/Shared src/admin/models Admin
 */
const OUT_DIR = process.argv[3] ?? 'src/models';
const PFX = process.argv[4] ?? '';
const N = (name: string) => PFX + name;

const isUpper = (c: string) => c !== c.toLowerCase();
function stjCamel(name: string): string {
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

type Kind = 'string' | 'guid' | 'int' | 'double' | 'bool' | 'datetime' | 'bytes' | 'object';
type TypeRef = { k: Kind } | { list: TypeRef } | { model: string } | { enum: string };
interface Prop { csName: string; key: string; type: TypeRef; nullable: boolean; init?: string; alias?: string }
interface Cls { name: string; base?: string; props: Prop[]; file: string }

const PRIMS: Record<string, Kind> = { string: 'string', Guid: 'guid', int: 'int', long: 'int', Int64: 'int', double: 'double', bool: 'bool', DateTime: 'datetime', 'byte[]': 'bytes', object: 'object' };
const enums = new Map<string, string[]>();

function parseType(raw: string): { type: TypeRef; nullable: boolean } {
  let t = raw.trim();
  let nullable = false;
  if (t.endsWith('?')) { nullable = true; t = t.slice(0, -1); }
  if (PRIMS[t]) return { type: { k: PRIMS[t]! }, nullable };
  let m = /^(?:I?List|IEnumerable|ICollection)<(.+)>$/.exec(t);
  if (m) return { type: { list: parseType(m[1]!).type }, nullable };
  m = /^(.+)\[\]$/.exec(t);
  if (m) return { type: { list: parseType(m[1]!).type }, nullable };
  return { type: { model: t }, nullable }; // resolved to model/enum after all classes are known
}

const classes: Cls[] = [];
for (const f of readdirSync(DIR, { recursive: true }) as string[]) {
  if (!f.endsWith('.cs')) continue;
  const text = readFileSync(join(DIR, f), 'utf8').replace(/^﻿/, '');
  // enums
  for (const m of text.matchAll(/public enum (\w+)\s*\{([^}]*)\}/g)) {
    enums.set(m[1]!, m[2]!.split(',').map((s) => s.trim().split('=')[0]!.trim()).filter(Boolean));
  }
  let cur: Cls | undefined;
  let alias: string | undefined;
  let ctor: { depth: number; opened: boolean } | undefined; // inside `public ClassName() { ... }`
  for (const line of text.split(/\r?\n/)) {
    const c = /^\s*public (?:partial )?class (\w+)(?:\s*:\s*(\w+))?/.exec(line);
    if (c) { cur = { name: c[1]!, base: c[2], props: [], file: f }; classes.push(cur); alias = undefined; ctor = undefined; continue; }
    if (cur && !ctor && new RegExp(`^\\s*public ${cur.name}\\(\\)`).test(line)) { ctor = { depth: 0, opened: false }; continue; }
    if (cur && ctor) {
      // constructor body: `Prop = <initialiser>;` statements become property initialisers (anything else is not supported and must fail loudly)
      const opens = (line.match(/\{/g) ?? []).length, closes = (line.match(/\}/g) ?? []).length;
      if (opens > 0) ctor.opened = true;
      const asg = /^\s*(\w+)\s*=\s*([^;]+);/.exec(line);
      if (asg) {
        const target = cur.props.find((p) => p.csName === asg[1]);
        if (!target) throw new Error(`constructor of ${cur.name} assigns unknown property ${asg[1]}`);
        if (target.init !== undefined) throw new Error(`${cur.name}.${asg[1]} is initialised twice`);
        target.init = asg[2]!.trim();
      } else if (line.trim() !== '' && !/^\s*[{}]\s*$/.test(line)) {
        throw new Error(`unsupported statement in constructor of ${cur.name}: ${line.trim()}`);
      }
      ctor.depth += opens - closes;
      if (ctor.opened && ctor.depth <= 0) ctor = undefined;
      continue;
    }
    const jp = /\[JsonProperty\("([^"]+)"\)\]/.exec(line);
    if (jp) { alias = jp[1]; continue; }
    const p = /^\s*public\s+([A-Za-z0-9_<>?[\],. ]+?)\s+(\w+)\s*\{\s*get\s*;\s*set\s*;\s*\}\s*(?:=\s*([^;]+);)?/.exec(line);
    if (p && cur) {
      const { type, nullable } = parseType(p[1]!);
      cur.props.push({ csName: p[2]!, key: stjCamel(p[2]!), type, nullable, init: p[3]?.trim(), alias });
      alias = undefined;
    }
  }
}

// Self-check: every `{ get; set; }` line in the source must have been parsed (guards against formatting quirks like `{ get ; set; }`).
{
  let loose = 0;
  for (const f of readdirSync(DIR, { recursive: true }) as string[]) {
    if (f.endsWith('.cs')) loose += readFileSync(join(DIR, f), 'utf8').split(/\r?\n/).filter((l) => /^\s*public\s+.+\{\s*get\s*;\s*set\s*;/.test(l)).length;
  }
  const parsed = classes.reduce((n, c) => n + c.props.length, 0);
  if (loose !== parsed) throw new Error(`parsed ${parsed} properties but the sources contain ${loose} accessor lines`);
}
const byName = new Map(classes.map((c) => [c.name, c]));
function resolve(t: TypeRef, where: string): TypeRef {
  if ('model' in t) {
    if (enums.has(t.model)) return { enum: t.model };
    if (!byName.has(t.model)) throw new Error(`unknown type ${t.model} (${where})`);
    return t;
  }
  if ('list' in t) return { list: resolve(t.list, where) };
  return t;
}
const dups = classes.map((c) => c.name).filter((n, i, a) => a.indexOf(n) !== i);
if (dups.length) throw new Error(`duplicate class names: ${dups.join(', ')}`);

function allProps(c: Cls): Prop[] {
  const base = c.base && byName.get(c.base) ? allProps(byName.get(c.base)!) : [];
  return [...base, ...c.props];
}
for (const c of classes) for (const p of c.props) p.type = resolve(p.type, `${c.name}.${p.csName}`);

function tsType(t: TypeRef): string {
  if ('k' in t) return { string: 'string', guid: 'string', int: 'number', double: 'number', bool: 'boolean', datetime: 'Date', bytes: 'Buffer', object: 'unknown' }[t.k];
  if ('list' in t) return `${tsType(t.list)}[]`;
  if ('enum' in t) return 'number';
  return N(t.model);
}
function tsDefault(p: Prop): string {
  const t = p.type;
  const init = p.init;
  if (init === 'string.Empty') return "''";
  if (init === 'null') return 'null';
  if (init === 'false') return 'false';
  if (init && /^-?\d+(\.\d+)?$/.test(init)) return init;
  if (init === '(int)PersonsStatus.Active') return '1 /* PersonsStatus.Active */';
  if (init === 'true') return 'true';
  if (init && /^Array\.Empty<byte>\(\)$/.test(init)) return 'Buffer.alloc(0)';
  if (init && /^Array\.Empty<.+>\(\)$/.test(init)) return '[]';
  if (init && /^new List<.+>\(\)$/.test(init)) return '[]';
  const nm = init ? /^new (\w+)\(\)$/.exec(init)?.[1] : undefined;
  if (nm) return `new${N(nm)}()`;
  if (init) throw new Error(`unhandled initialiser "${init}" on ${p.csName}`);
  if (p.nullable) return 'null';
  if ('k' in t) {
    switch (t.k) {
      case 'guid': return 'ZERO_GUID';
      case 'int': case 'double': return '0';
      case 'bool': return 'false';
      case 'datetime': return 'minDateTime()';
      default: return 'null as never'; // C# reference type without initialiser: null at runtime
    }
  }
  if ('enum' in t) return '0';
  return 'null as never';
}
function metaType(t: TypeRef): string {
  if ('k' in t) return JSON.stringify(t.k);
  if ('list' in t) return `{ list: ${metaType(t.list)} }`;
  if ('enum' in t) return `{ enum: ${JSON.stringify(N(t.enum))} }`;
  return `{ model: ${JSON.stringify(N(t.model))} }`;
}

const BANNER = '// GENERATED by scripts/gen-viewmodels.ts from the C# Shared/*.cs view models. Do not edit by hand.\n';
const defaultsImport = relative(OUT_DIR, 'src/db/csharpDefaults').split('\\').join('/');
let out = `${BANNER}import { minDateTime, ZERO_GUID } from '${defaultsImport.startsWith('.') ? defaultsImport : './' + defaultsImport}.js';\n\n`;
for (const [name, members] of enums) {
  out += `export const ${N(name)} = { ${members.map((m, i) => `${m}: ${i}`).join(', ')} } as const;\n\n`;
}
for (const c of classes) {
  const props = allProps(c);
  out += `export interface ${N(c.name)} {\n${props.map((p) => `  ${p.key}: ${tsType(p.type)}${p.nullable ? ' | null' : ''};`).join('\n')}\n}\n`;
  out += `export function new${N(c.name)}(init: Partial<${N(c.name)}> = {}): ${N(c.name)} {\n  return {\n${props.map((p) => `    ${p.key}: ${tsDefault(p)},`).join('\n')}\n    ...init,\n  };\n}\n\n`;
}
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, 'viewModels.ts'), out);

let meta = `${BANNER}export type MetaType = 'string' | 'guid' | 'int' | 'double' | 'bool' | 'datetime' | 'bytes' | 'object' | { list: MetaType } | { model: string } | { enum: string };
export interface MetaProp { key: string; cs: string; type: MetaType; nullable: boolean; alias?: string }
export const enumMembers: Record<string, readonly string[]> = {\n${[...enums].map(([n, m]) => `  ${N(n)}: ${JSON.stringify(m)},`).join('\n')}\n};
export const modelMeta: Record<string, readonly MetaProp[]> = {\n`;
for (const c of classes) {
  meta += `  ${N(c.name)}: [\n${allProps(c).map((p) => `    { key: ${JSON.stringify(p.key)}, cs: ${JSON.stringify(p.csName)}, type: ${metaType(p.type)}, nullable: ${p.nullable}${p.alias ? `, alias: ${JSON.stringify(p.alias)}` : ''} },`).join('\n')}\n  ],\n`;
}
meta += '};\n';
writeFileSync(join(OUT_DIR, 'viewModelMeta.ts'), meta);
if (PFX) {
  // prefixed sets are not found by json.ts's built-in lookup: register every class once (idempotent) with its meta + factory
  let reg = `${BANNER}import { registerModel } from '../../http/json.js';\nimport { modelMeta } from './viewModelMeta.js';\nimport * as vm from './viewModels.js';\n\nlet done = false;\n/** Makes bodyModel(req, '${PFX}...') / bindModel work for the ${PFX} view models. */\nexport function register${PFX}Models(): void {\n  if (done) return;\n  done = true;\n  const factories = vm as unknown as Record<string, () => Record<string, unknown>>;\n  for (const [name, props] of Object.entries(modelMeta)) registerModel(name, props, factories[\`new\${name}\`]!);\n}\n`;
  writeFileSync(join(OUT_DIR, 'register.ts'), reg);
}
console.log(`generated ${classes.length} classes, ${enums.size} enums from ${new Set(classes.map((c) => c.file)).size} files`);
