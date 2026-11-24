/**
 * Saves the FULL response of every list endpoint (customer + back office) of a running server, with timings and sizes, so later changes can be diffed against today's behaviour.
 *   npx tsx scripts/grid-baseline.ts <outDir>
 * Env: BASE (default http://localhost:5000), CUSTOMER_EMAIL / CUSTOMER_PASSWORD, ADMIN_EMAIL / ADMIN_PASSWORD. Read-only (only GETs after the two logins).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:5000';
const out = process.argv[2] ?? './baseline';
mkdirSync(out, { recursive: true });

async function login(path: string, body: unknown): Promise<string> {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`login ${path} -> ${r.status}`);
  const cookie = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  if (!cookie) throw new Error('no session cookie');
  return cookie;
}

const customer = await login('/app/api/Authentication/perform/login', { email: process.env.CUSTOMER_EMAIL ?? 'ankanmandal2001@gmail.com', password: process.env.CUSTOMER_PASSWORD ?? 'Ankan@12345' });
const admin = await login('/admin/api/Authentication/perform/login', { email: process.env.ADMIN_EMAIL ?? 'staff-a7d4470b@example.test', password: process.env.ADMIN_PASSWORD ?? 'Local#Test1' });

const customerGrids = ['shipment/load/grid', 'fee/fees/grid', 'Reports/grid/cases', 'Reports/grid', 'Notification/grid/data', 'Ticket/my/active', 'Ticket/my/archived'];
const adminGrids = ['Person/persons', 'Person/credit/cards', 'BackendNotification/grid/data', 'Ticket/my/active', 'Ticket/my/archived', 'Shipment/grid/view/model',
  'lostinventory/grid/view/model', 'damagedinventory/grid/view/model', 'disposedinventory/grid/view/model', 'missinginventory/grid/view/model', 'underpaid/grid/view/model', 'fees/grid/view/model'];

const summary: Record<string, { ms: number[]; bytes: number; rows: number | null }> = {};
async function grab(side: 'app' | 'admin', cookie: string, path: string) {
  const url = `${BASE}/${side}/api/${path}`;
  const ms: number[] = [];
  let text = '';
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const r = await fetch(url, { headers: { cookie } });
    text = await r.text();
    ms.push(Math.round(performance.now() - t0));
    if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  }
  const name = `${side}__${path.replace(/\//g, '_')}.json`;
  writeFileSync(join(out, name), text);
  let rows: number | null = null;
  try { const j = JSON.parse(text); rows = Array.isArray(j) ? j.length : null; } catch { /* not JSON */ }
  summary[name] = { ms, bytes: Buffer.byteLength(text), rows };
  console.log(name.padEnd(52), String(rows).padStart(6), 'rows', String(Buffer.byteLength(text)).padStart(9), 'bytes', ms.join('/'), 'ms');
}
for (const g of customerGrids) await grab('app', customer, g);
for (const g of adminGrids) await grab('admin', admin, g);
writeFileSync(join(out, '_summary.json'), JSON.stringify(summary, null, 2));
