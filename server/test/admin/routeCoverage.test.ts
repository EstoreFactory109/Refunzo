import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Router } from 'express';
import type { AdminDeps } from '../../src/admin/deps.js';
import { adminAuthenticationRoutes } from '../../src/admin/controllers/authenticationController.js';
import { personRoutes } from '../../src/admin/controllers/personController.js';
import { ticketRoutes } from '../../src/admin/controllers/ticketController.js';
import { notificationRoutes } from '../../src/admin/controllers/notificationController.js';
import { dashboardRoutes } from '../../src/admin/controllers/dashboardController.js';
import { shipmentRoutes } from '../../src/admin/controllers/shipmentController.js';
import { reconciliationRoutes } from '../../src/admin/controllers/reconciliationController.js';
import { RECONCILIATION_TYPES } from '../../src/admin/repositories/adminReconciliationRepository.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';

/** Routes that must work WITHOUT an admin session (sign-in, the forgot-password flow, and logout, which only ends a session if there is one); everything else has to answer 401. */
const PUBLIC = new Set(['POST /authentication/perform/login', 'POST /authentication/send/forgotpassword/email', 'POST /authentication/reset/password', 'POST /authentication/logout']);

interface Layer { route?: { path: string; methods: Record<string, boolean> }; name: string; handle: { stack?: Layer[] } }
/** The (METHOD, path) pairs defined directly on a router (Express 5 does not expose where a nested router is mounted, so mounts are given by the caller). */
const own = (router: Router, prefix: string) => ((router as unknown as { stack: Layer[] }).stack)
  .filter((l) => l.route)
  .flatMap((l) => Object.keys(l.route!.methods).map((m) => ({ method: m.toUpperCase(), path: prefix + l.route!.path })));
/** Every admin route, built from the same controller factories routes.ts mounts (and the same mount points). */
function listRoutes(d: AdminDeps): { method: string; path: string }[] {
  const out = [
    ...own(adminAuthenticationRoutes(d), '/authentication'), ...own(personRoutes(d), '/person'), ...own(ticketRoutes(d), '/ticket'),
    ...own(notificationRoutes(d), '/backendnotification'), ...own(dashboardRoutes(d), '/dashboard'), ...own(shipmentRoutes(d), '/shipment'),
  ];
  const root = reconciliationRoutes(d) as unknown as { stack: Layer[] };
  root.stack.forEach((l, i) => out.push(...own(l.handle as unknown as Router, `/${RECONCILIATION_TYPES[i]!.path}`)));
  return out;
}

describe.skipIf(!TEST_MYSQL_URL)('admin API: no route is reachable without an admin session', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(async () => { await k.reset(); x = makeApps(k); });

  it('finds the routes (sanity check of the walker)', () => {
    const routes = listRoutes(x.adminDeps);
    expect(routes.length).toBe(68); // shipment eligible tick and other-claim photos (2) added; 18 auth/person/ticket/notification/dashboard/shipment routes + 7 x 4 reconciliation routes (otherclaims added) + ...
    expect(routes).toContainEqual({ method: 'POST', path: '/authentication/perform/login' });
    expect(routes).toContainEqual({ method: 'DELETE', path: '/fees/delete/:id' });
    expect(routes).toContainEqual({ method: 'POST', path: '/dashboard/data' });
    expect(routes).toContainEqual({ method: 'POST', path: '/shipment/eligible/:shipmentId' });
    expect(routes).toContainEqual({ method: 'GET', path: '/otherclaims/photos/:id' });
  });

  it('every route except sign-in / forgot / reset answers 401 to a caller with no session and to a customer session', async () => {
    const routes = listRoutes(x.adminDeps);
    const guid = '11111111-1111-4111-8111-111111111111';
    const customer = await x.loginCustomer();
    const bad: string[] = [];
    for (const r of routes) {
      const key = `${r.method} ${r.path.toLowerCase()}`;
      const url = ADMIN_BASE + r.path.replace(/:\w+/g, (p) => (/color/i.test(p) ? '1' : guid));
      for (const who of [x.adminAgent(), customer.agent]) {
        const res = await (who as unknown as Record<string, (u: string) => { send: (b: unknown) => Promise<{ status: number }> }>)[r.method.toLowerCase()]!(url).send({});
        const open = res.status !== 401;
        if (PUBLIC.has(key)) { if (res.status === 401) bad.push(`${key} must be public`); } else if (open) bad.push(`${key} -> ${res.status}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
