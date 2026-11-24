import { Router } from 'express';
import { action, bodyModel } from '../../http/mvc.js';
import { adminScope } from '../scope.js';
import type { AdminDashboardRequestViewModel } from '../models/viewModels.js';
import type { AdminDeps } from '../deps.js';

/**
 * DashboardController of eStore.Refunds.Backend (`POST /admin/api/Dashboard/data`).
 * The .NET read the session key "PersonId", which the admin login never sets ("UserId" was set); the signed-in admin is checked here and the figures are limited to
 * what that admin may see (ADMIN_QUIRKS 19).
 */
export function dashboardRoutes(d: AdminDeps): Router {
  const r = Router();
  r.post('/data', action(async (ctx) => {
    const scope = await adminScope(d, ctx.session); // also the session check (401)
    return d.admin.dashboard.getDashboardViewModel(bodyModel<AdminDashboardRequestViewModel>(ctx.req, 'AdminDashboardRequestViewModel'), scope);
  }));
  return r;
}
