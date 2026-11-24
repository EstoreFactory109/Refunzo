import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTimeZone } from '../../src/common/dates.js';
import { minDateTime } from '../../src/db/csharpDefaults.js';
import { bindModel, escapeJsonString, JsonBindError, parseJson, registerModel, toJson, writeDateTime, writeDouble } from '../../src/http/json.js';
import type { MetaProp } from '../../src/models/viewModelMeta.js';

interface BindCase { kind: 'bind'; prop: string; json: string; ok: boolean; result: string }
interface BodyCase { kind: 'body'; label: string; body: string; ok: boolean; result: string }
interface SerCase { kind: string; [k: string]: unknown }
const golden = JSON.parse(readFileSync('test/fixtures/jsonGolden.json', 'utf8')) as { localTz: string; cases: (BindCase | BodyCase)[]; ser: SerCase[] };

// The C# Probe class from scripts/golden/jsonharness, as a view-model meta + factory.
const P = (key: string, cs: string, type: MetaProp['type'], nullable = false): MetaProp => ({ key, cs, type, nullable });
const probeProps: MetaProp[] = [
  P('s', 'S', 'string'), P('i', 'I', 'int'), P('l', 'L', 'int'), P('d', 'D', 'double'), P('b', 'B', 'bool'), P('g', 'G', 'guid'), P('dt', 'Dt', 'datetime'),
  P('by', 'By', 'bytes'), P('ni', 'NI', 'int', true), P('nd', 'ND', 'double', true), P('ng', 'NG', 'guid', true), P('nDt', 'NDt', 'datetime', true),
  P('ls', 'Ls', { list: 'string' }), P('li', 'Li', { list: 'int' }), P('child', 'Child', { model: 'Probe' }, false),
];
const newProbe = (): Record<string, unknown> => ({
  s: 'unset', i: -777, l: -777, d: -777.5, b: false, g: '00000000-0000-0000-0000-000000000000', dt: minDateTime(), by: Buffer.from([9]),
  ni: -1, nd: -1, ng: null, nDt: null, ls: [], li: [], child: null,
});

const keyOf = (prop: string) => probeProps.find((p) => p.key.toLowerCase() === prop.toLowerCase())!.key;
/** Expected DateTime text from .NET: strip the zone suffix (Z = Utc kind, +hh:mm = Local kind): TS holds naive digits either way. */
const stripZone = (j: string) => j.replace(/(Z|[+-]\d{2}:\d{2})"$/, '"');
/** JS Dates hold milliseconds (the DB stores at most that): truncate the .NET 100 ns fraction the same way. */
const toMs = (j: string) => j.replace(/\.(\d+)"$/, (_m, f: string) => { const t = f.slice(0, 3).replace(/0+$/, ''); return t ? `.${t}"` : '"'; });

beforeAll(() => {
  registerModel('Probe', probeProps, newProbe);
  setTimeZone(golden.localTz); // the zone the fixture was generated in (offset inputs are converted to it, like STJ -> DateTime.Local)
});
afterAll(() => setTimeZone('UTC'));

describe('bind: System.Text.Json web defaults', () => {
  const binds = golden.cases.filter((c): c is BindCase => c.kind === 'bind' && c.prop.toLowerCase() !== 'l'); // long beyond 2^53 is not representable
  it.each(binds)('$prop <- $json', (c) => {
    const body = `{"${c.prop}":${c.json}}`;
    if (!c.ok) {
      expect(() => bindModel('Probe', parseJson(body))).toThrow(JsonBindError);
      return;
    }
    const bound = bindModel<Record<string, unknown>>('Probe', parseJson(body));
    const v = bound[keyOf(c.prop)];
    if (c.prop.toLowerCase() === 'd') {
      const want = c.result === 'NaN' ? NaN : Number(c.result);
      expect(v).toBe(want === 0 && c.result.startsWith('-') ? -0 : want);
      if (Number.isNaN(want)) expect(v).toBeNaN();
    } else if (['dt', 'ndt'].includes(c.prop.toLowerCase())) {
      expect(toJson(v)).toBe(toMs(stripZone(c.result)));
    } else {
      expect(toJson(v)).toBe(c.result);
    }
  });
});

describe('bind: whole bodies', () => {
  const bodies = golden.cases.filter((c): c is BodyCase => c.kind === 'body');
  it.each(bodies)('$label', (c) => {
    if (!c.ok) {
      expect(() => bindModel('Probe', parseJson(c.body))).toThrow(JsonBindError);
      return;
    }
    expect(toJson(bindModel('Probe', parseJson(c.body)))).toBe(c.result);
  });
});

describe('write: System.Text.Json', () => {
  it('doubles (bit-exact inputs)', () => {
    const rows = golden.ser.filter((s) => s.kind === 'double');
    expect(rows.length).toBeGreaterThan(30);
    for (const r of rows) {
      const view = new DataView(new ArrayBuffer(8));
      view.setBigInt64(0, BigInt(r.bits as number | string));
      expect(writeDouble(view.getFloat64(0)), String(r.input)).toBe(r.json);
    }
  });
  it('datetimes (millisecond-exact ticks; Utc adds Z, Local is zone-dependent and skipped)', () => {
    let n = 0;
    for (const r of golden.ser.filter((s) => s.kind === 'datetime')) {
      const ticks = BigInt(r.ticks as number | string);
      if (ticks % 10000n !== 0n || r.dtKind === 'Local') continue; // sub-millisecond ticks cannot be held by a JS Date
      const ms = Number((ticks - 621355968000000000n) / 10000n);
      const expected = r.dtKind === 'Utc' ? String(r.json).replace(/Z"$/, '"') : String(r.json);
      expect(`"${writeDateTime(new Date(ms))}"`, `${r.ticks} ${r.dtKind}`).toBe(expected);
      n++;
    }
    expect(n).toBeGreaterThanOrEqual(6);
  });
  it('byte[], Guid, int, strings (default encoder escaping), the full printable-ASCII table', () => {
    for (const r of golden.ser) {
      if (r.kind === 'bytes') expect(typeof r.json).toBe('string');
    }
    expect(toJson(Buffer.from([0, 1, 2, 250, 255]))).toBe(golden.ser.find((s) => s.kind === 'bytes')!.json);
    expect(toJson(Buffer.alloc(0))).toBe('""');
    expect(toJson('123e4567-e89b-12d3-a456-426614174000')).toBe(golden.ser.find((s) => s.kind === 'guid')!.json);
    expect(toJson(-2147483648)).toBe(golden.ser.find((s) => s.kind === 'int')!.json);
    for (const k of ['string', 'ascii'] as const) {
      const r = golden.ser.find((s) => s.kind === k)!;
      expect(escapeJsonString(r.input as string)).toBe(r.json);
    }
  });
  it('NaN / Infinity cannot be written', () => {
    expect(() => toJson(NaN)).toThrow();
    expect(() => toJson(Infinity)).toThrow();
  });
  it('object: null written, property order preserved, nested', () => {
    const r = golden.ser.find((s) => s.kind === 'object')!;
    const probe = { ...newProbe(), s: null, child: newProbe() };
    expect(toJson(probe)).toBe(r.json);
  });
});
