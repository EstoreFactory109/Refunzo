/**
 * JSON in/out exactly like ASP.NET Core's System.Text.Json web defaults (camelCase, case-insensitive binding, numbers readable from strings,
 * strict types, nulls written) for the generated view models (src/models). Behaviour is locked to real .NET output by
 * test/http/json.golden.test.ts (fixtures from scripts/golden/jsonharness).
 *
 *  - parseJson(text): strict RFC 8259 parse (no comments / trailing commas) that keeps number literals (needed to tell 5 from 5.0 and 1e2).
 *  - bindModel(name, node): STJ binding -> view model (defaults from the C# initialisers for missing properties; unknown properties ignored).
 *  - toJson(value): STJ writer (default encoder escaping, double formatting, naive DateTime, base64 byte[]).
 */
import { naiveFromInstant } from '../common/dates.js';
import { enumMembers, modelMeta, type MetaProp, type MetaType } from '../models/viewModelMeta.js';
import * as viewModels from '../models/viewModels.js';

/** A bind/parse failure: ASP.NET answers 400 (ValidationProblemDetails) for these. */
export class JsonBindError extends Error {
  override name = 'JsonException';
  constructor(message: string, readonly path = '$') {
    super(message);
  }
}

/** A JSON number token with its literal text preserved. */
export class JsonNumber {
  constructor(readonly text: string) {}
  valueOf(): number {
    return Number(this.text);
  }
}

const MAX_DEPTH = 64; // JsonSerializerOptions.MaxDepth default

/** Strict JSON.parse that wraps every number in JsonNumber (uses the V8 reviver `context.source`). */
export function parseJson(text: string): unknown {
  if (text.trim() === '') throw new JsonBindError('The input does not contain any JSON tokens.');
  let depth = 0;
  let max = 0;
  for (let i = 0, inStr = false; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') { depth++; if (depth > max) max = depth; }
    else if (c === '}' || c === ']') depth--;
  }
  if (max > MAX_DEPTH) throw new JsonBindError(`The maximum configured depth of ${MAX_DEPTH} has been exceeded.`);
  try {
    return JSON.parse(text, function (_k, v, ctx?: { source?: string }) {
      return typeof v === 'number' ? new JsonNumber(ctx?.source ?? String(v)) : v;
    });
  } catch (e) {
    throw new JsonBindError((e as Error).message);
  }
}

// ------------------------------------------------------------------ binding

const GUID_RE = /^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const INT_LITERAL = /^-?\d+$/;
const INT_STRING = /^[+-]?\d+$/;
const DOUBLE_STRING = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})?)?$/;

const REFERENCE_KINDS = new Set(['string', 'bytes', 'object']);

function fail(path: string, what: string): never {
  throw new JsonBindError(`The JSON value could not be converted to ${what}. Path: ${path}.`, path);
}

function parseInt32(s: string, pattern: RegExp, path: string): number {
  if (!pattern.test(s)) fail(path, 'System.Int32');
  const n = Number(s);
  if (!Number.isInteger(n) || n > 2147483647 || n < -2147483648) fail(path, 'System.Int32');
  return n === 0 ? 0 : n; // "-0" -> 0
}

function parseDouble(s: string, path: string): number {
  if (s === 'NaN') return NaN;
  if (s === 'Infinity') return Infinity;
  if (s === '-Infinity') return -Infinity;
  if (!DOUBLE_STRING.test(s)) fail(path, 'System.Double');
  return Number(s);
}

/** STJ DateTime: ISO 8601 date or date-time; Z keeps the digits (Kind=Utc), an offset is converted to server-local (APP_TZ) time, none = as is. */
function parseDateTime(s: string, path: string): Date {
  const m = DATE_RE.exec(s);
  if (!m) fail(path, 'System.DateTime');
  const [, y, mo, d, h = '00', mi = '00', sec = '00', frac = '', zone] = m;
  const Y = +y!, MO = +mo!, D = +d!, H = +h, MI = +mi, S = +sec;
  const probe = new Date(Date.UTC(2000, 0, 1));
  probe.setUTCFullYear(Y, MO - 1, D);
  if (MO < 1 || MO > 12 || D < 1 || probe.getUTCMonth() !== MO - 1 || probe.getUTCDate() !== D || H > 23 || MI > 59 || S > 59) fail(path, 'System.DateTime');
  const ms = Number((frac + '000').slice(0, 3));
  const wall = new Date(0);
  wall.setUTCFullYear(Y, MO - 1, D);
  wall.setUTCHours(H, MI, S, ms);
  if (!zone || zone === 'Z') return wall;
  const sign = zone[0] === '-' ? -1 : 1;
  const oh = +zone.slice(1, 3), om = +zone.slice(4, 6);
  if (oh > 23 || om > 59) fail(path, 'System.DateTime');
  const instant = wall.getTime() - sign * (oh * 60 + om) * 60_000;
  return naiveFromInstant(instant);
}

export interface BindOptions {
  /** 'stj' (ASP.NET request bodies, default) or 'newtonsoft' (SP-API payloads: [JsonProperty] aliases honoured). */
  mode?: 'stj' | 'newtonsoft';
}

function unwrap(node: unknown): unknown {
  if (node instanceof JsonNumber) return node.valueOf();
  if (Array.isArray(node)) return node.map(unwrap);
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, unwrap(v)]));
  return node;
}

function bindValue(type: MetaType, node: unknown, nullable: boolean, path: string, opts: BindOptions): unknown {
  if (node === null) {
    if (typeof type === 'string' ? REFERENCE_KINDS.has(type) : 'list' in type || 'model' in type) return null;
    if (nullable) return null;
    fail(path, typeof type === 'string' ? type : JSON.stringify(type));
  }
  if (typeof type === 'string') {
    switch (type) {
      case 'string':
        if (typeof node !== 'string') fail(path, 'System.String');
        return node;
      case 'int':
        if (node instanceof JsonNumber) return parseInt32(node.text, INT_LITERAL, path);
        if (typeof node === 'string') return parseInt32(node, INT_STRING, path);
        return fail(path, 'System.Int32');
      case 'double':
        if (node instanceof JsonNumber) return node.valueOf();
        if (typeof node === 'string') return parseDouble(node, path);
        return fail(path, 'System.Double');
      case 'bool':
        if (typeof node !== 'boolean') fail(path, 'System.Boolean');
        return node;
      case 'guid':
        if (typeof node !== 'string' || !GUID_RE.test(node)) fail(path, 'System.Guid');
        return node.toLowerCase();
      case 'datetime':
        if (typeof node !== 'string') fail(path, 'System.DateTime');
        return parseDateTime(node, path);
      case 'bytes':
        if (typeof node !== 'string' || !BASE64_RE.test(node)) fail(path, 'System.Byte[]');
        return Buffer.from(node, 'base64');
      case 'object':
        return unwrap(node);
    }
  }
  const t = type as Exclude<MetaType, string>;
  if ('list' in t) {
    if (!Array.isArray(node)) fail(path, 'System.Collections.Generic.List');
    return node.map((el, i) => bindValue(t.list, el, false, `${path}[${i}]`, opts));
  }
  if ('enum' in t) {
    if (node instanceof JsonNumber) return parseInt32(node.text, INT_LITERAL, path);
    if (typeof node === 'string') return parseInt32(node, INT_STRING, path);
    return fail(path, t.enum);
  }
  return bindModel(t.model, node, path, opts);
}

const extraModels = new Map<string, { props: readonly MetaProp[]; factory: () => Record<string, unknown> }>();
/** Register a model outside the generated set (used by tests). */
export function registerModel(name: string, props: readonly MetaProp[], factory: () => Record<string, unknown>): void {
  extraModels.set(name, { props, factory });
}

/** Deserialize<T>(json) for the generated view model `name` from a node produced by parseJson. */
export function bindModel<T = Record<string, unknown>>(name: string, node: unknown, path = '$', opts: BindOptions = {}): T {
  const extra = extraModels.get(name);
  const props = extra?.props ?? modelMeta[name];
  if (!props) throw new Error(`Unknown view model ${name}`);
  if (node === null) return null as T;
  if (typeof node !== 'object' || Array.isArray(node) || node instanceof JsonNumber) fail(path, name);
  const factory = extra?.factory ?? (viewModels as unknown as Record<string, (() => Record<string, unknown>) | undefined>)[`new${name}`];
  if (!factory) throw new Error(`No factory for view model ${name}`);
  const result = factory();
  const byLower = new Map<string, MetaProp>();
  for (const p of props) {
    byLower.set(p.key.toLowerCase(), p);
    if (opts.mode === 'newtonsoft') {
      byLower.set(p.cs.toLowerCase(), p);
      if (p.alias) byLower.set(p.alias.toLowerCase(), p);
    }
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    const p = byLower.get(k.toLowerCase());
    if (!p) continue; // unknown properties are ignored
    result[p.key] = bindValue(p.type, v, p.nullable, `${path}.${p.key}`, opts);
  }
  return result as T;
}

/** parseJson + bindModel. Returns null for the JSON literal null. */
export function parseBody<T = Record<string, unknown>>(name: string, text: string, opts: BindOptions = {}): T | null {
  return bindModel<T>(name, parseJson(text), '$', opts);
}

export { enumMembers };

// ------------------------------------------------------------------ writing

const SHORT_ESC: Record<string, string> = { '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r', '\\': '\\\\' };
const ESCAPED_ASCII = new Set(['"', '&', "'", '+', '<', '>', '`']);

/** JavaScriptEncoder.Default: escapes control chars, `"&'+<>\`` , DEL and everything outside printable ASCII as \uXXXX (upper-case hex). */
export function escapeJsonString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const c = s.charCodeAt(i);
    const short = SHORT_ESC[ch];
    if (short) out += short;
    else if (c < 0x20 || c > 0x7e || ESCAPED_ASCII.has(ch)) out += '\\u' + c.toString(16).toUpperCase().padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}

/** STJ double writer: shortest round-trip digits; exponent form (E+XX / E-XX, at least two digits) when the exponent is >= 17 or <= -5. */
export function writeDouble(n: number): string {
  if (!Number.isFinite(n)) throw new Error('.NET Core does not support writing NaN or Infinity to JSON.');
  if (Object.is(n, -0)) return '-0';
  if (n === 0) return '0';
  const [mantissa, expText] = n.toExponential().split('e') as [string, string];
  const exp = Number(expText);
  const neg = mantissa.startsWith('-');
  const digits = mantissa.replace('-', '').replace('.', '');
  let body: string;
  if (exp >= 17 || exp <= -5) {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    body = `${m}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
  } else if (exp >= 0) {
    body = digits.length <= exp + 1 ? digits.padEnd(exp + 1, '0') : `${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
  } else {
    body = `0.${'0'.repeat(-exp - 1)}${digits}`;
  }
  return neg ? `-${body}` : body;
}

const p2 = (n: number) => String(n).padStart(2, '0');
/** DateTime (Kind=Unspecified, i.e. everything read from the DB) -> "yyyy-MM-ddTHH:mm:ss[.fff]" (fraction trimmed). */
export function writeDateTime(d: Date): string {
  const frac = String(d.getUTCMilliseconds()).padStart(3, '0').replace(/0+$/, '');
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  return `${year}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}${frac ? '.' + frac : ''}`;
}

/** JsonSerializer.Serialize(value, JsonSerializerDefaults.Web). Properties keep insertion order; null is written; undefined is skipped. */
export function toJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  switch (typeof value) {
    case 'string': return escapeJsonString(value);
    case 'number': return writeDouble(value);
    case 'boolean': return value ? 'true' : 'false';
    case 'bigint': return value.toString();
    case 'object': break;
    default: throw new Error(`Cannot serialise ${typeof value}`);
  }
  if (value instanceof Date) return `"${writeDateTime(value)}"`;
  if (Buffer.isBuffer(value)) return `"${value.toString('base64')}"`;
  if (Array.isArray(value)) return `[${value.map((v) => toJson(v)).join(',')}]`;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    parts.push(`${escapeJsonString(k)}:${toJson(v)}`);
  }
  return `{${parts.join(',')}}`;
}
