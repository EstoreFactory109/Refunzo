/**
 * Saves the customer and back-office Dashboard answers (POST Dashboard/data) of a running server for many ranges and selections, with timings, so a change to the
 * dashboard queries can be proven to give byte-identical figures:
 *   npx tsx scripts/dashboard-baseline.ts <outDir>          then   diff -r <before> <after>   (ignore _timings.json)
 * Env: BASE (default http://localhost:5000), CUSTOMER_EMAIL / CUSTOMER_PASSWORD, ADMIN_EMAIL / ADMIN_PASSWORD (a super admin), STAFF_EMAIL / STAFF_PASSWORD (optional,
 * a non-admin back-office user: checks the scoped figures). Read-only apart from the logins.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:5000';
const out = process.argv[2] ?? './dashboard-baseline';
mkdirSync(out, { recursive: true });
const ZERO = '00000000-0000-0000-0000-000000000000';

async function login(path: string, email: string, password: string): Promise<string> {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!r.ok) throw new Error(`login ${path} ${email} -> ${r.status}`);
  return (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
}
async function get(cookie: string, url: string): Promise<any> {
  const r = await fetch(BASE + url, { headers: { cookie } });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}

const RANGES: [string, string][] = [
  ['2026-12-01', '2026-12-14'], // this month only
  ['2026-01-01', '2026-12-31'], // one calendar year
  ['2025-12-15', '2026-12-14'], // the default "last 12 months" crossing a year end
  ['2024-08-16', '2026-01-13'], // starts and ends inside a month
  ['2020-01-01', '2026-12-31'], // everything (seven years of chart points)
  ['2025-04-08', '2025-04-08'], // a single day
];

const timings: Record<string, number> = {};
async function post(cookie: string, side: 'app' | 'admin', name: string, body: unknown) {
  const t0 = performance.now();
  const r = await fetch(`${BASE}/${side}/api/Dashboard/data`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  timings[name] = Math.round(performance.now() - t0);
  if (!r.ok) throw new Error(`${name} -> ${r.status} ${text}`);
  writeFileSync(join(out, `${name}.json`), text);
  console.log(name.padEnd(70), String(timings[name]).padStart(6), 'ms');
}
const day = (d: string) => `${d}T00:00:00`;

// ---- customer: all merchants and every single merchant of the account
const customer = await login('/app/api/Authentication/perform/login', process.env.CUSTOMER_EMAIL ?? 'ankanmandal2001@gmail.com', process.env.CUSTOMER_PASSWORD ?? 'Ankan@12345');
const tokens = ((await get(customer, '/app/api/Authentication/person/tokens')) as Array<{ id?: string; Id?: string }>).map((t) => String(t.id ?? t.Id));
for (const [s, e] of RANGES) {
  for (const tok of [ZERO, ...tokens.slice(0, 5)]) await post(customer, 'app', `app__${s}_${e}__${tok}`, { merchantToken: tok, startDate: day(s), endDate: day(e) });
}

// ---- back office: everybody, one client, one client + merchant, a merchant alone (ADMIN_QUIRKS 24), for a super admin and (optionally) a scoped staff user
async function admin(label: string, email: string, password: string) {
  const cookie = await login('/admin/api/Authentication/perform/login', email, password);
  const clients = ((await get(cookie, '/admin/api/Person/clients')) as Array<Record<string, unknown>>).map((c) => String(c['personId']));
  const merchants = ((await get(cookie, '/admin/api/Person/merchants')) as Array<Record<string, unknown>>).map((m) => ({
    id: String(m['personTokenId']), person: String(m['personId'] ?? ''),
  }));
  const picks: [string, string | null, string | null][] = [['all', null, null]];
  for (const c of clients.slice(0, 3)) picks.push([`client-${c}`, c, ZERO]);
  for (const m of merchants.slice(0, 3)) {
    if (m.person) picks.push([`both-${m.id}`, m.person, m.id]);
    picks.push([`merchant-${m.id}`, ZERO, m.id]);
  }
  for (const [s, e] of RANGES) {
    for (const [name, personId, personTokenId] of picks) {
      await post(cookie, 'admin', `admin-${label}__${s}_${e}__${name}`, { personId, personTokenId, startDate: day(s), endDate: day(e) });
    }
  }
}
await admin('super', process.env.ADMIN_EMAIL ?? 'staff-a7d4470b@example.test', process.env.ADMIN_PASSWORD ?? 'Local#Test1');
if (process.env.STAFF_EMAIL) await admin('staff', process.env.STAFF_EMAIL, process.env.STAFF_PASSWORD ?? 'Local#Test1');

writeFileSync(join(out, '_timings.json'), JSON.stringify(timings, null, 2));
const all = Object.values(timings);
console.log(`\n${all.length} answers, total ${all.reduce((a, b) => a + b, 0)} ms, slowest ${Math.max(...all)} ms`);
