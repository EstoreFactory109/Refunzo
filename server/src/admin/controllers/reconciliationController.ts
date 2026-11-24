import { Router } from 'express';
import { action, bodyModel, routeGuid, routeInt } from '../../http/mvc.js';
import { requireAdmin } from '../../http/session.js';
import { RECONCILIATION_TYPES } from '../repositories/adminReconciliationRepository.js';
import { adminScope } from '../scope.js';
import { assertCaseStatus } from '../caseNotification.js';
import type { AdminDeps } from '../deps.js';
import { gridAction } from '../../grids/paged.js';
import { reconciliationSpecs, byClientMerchant } from '../../grids/specs/admin.js';
import { ADMIN_RECONCILIATION_DEPS } from '../../grids/dependencies.js';
import type { Row } from '../../grids/specs/customer.js';
import { scopeKey } from '../scope.js';

/**
 * LostInventory / DamagedInventory / DisposedInventory / MissingInventory / Underpaid / Fees controllers of eStore.Refunds.Backend: the same four routes each
 * (`/admin/api/<Name>/grid/view/model`, `update/case/information`, `highlight/{id}/{color}`, `delete/{id}`). Mounted at '/'.
 * The grid sends the rows of every client the user may see (IsAdmin: all; others: their granted merchants, fix ADMIN_QUIRKS 19) and the UI filters by client / merchant in the browser.
 */
export function reconciliationRoutes(d: AdminDeps): Router {
  const root = Router();
  const rec = d.admin.reconciliation;
  for (const type of RECONCILIATION_TYPES) {
    const r = Router();
    r.get('/grid/view/model', gridAction<Row>({
      spec: reconciliationSpecs[type.path]!, extra: ['personId', 'personTokenId'], prefilter: byClientMerchant,
      load: async (ctx) => rec.getGridViewModel(type.path, await adminScope(d, ctx.session)),
      cached: { cache: d.cache, grid: `admin-${type.path}`, deps: ADMIN_RECONCILIATION_DEPS[type.path]!, owner: async (ctx) => scopeKey(await adminScope(d, ctx.session)) },
    }));
    r.post('/update/case/information', action(async (ctx) => {
      const adminId = requireAdmin(ctx.session);
      const model = bodyModel<{ caseStatus: string | null }>(ctx.req, type.updateModel);
      assertCaseStatus(model.caseStatus);
      await rec.updateCaseInformation(type.path, model, adminId, await adminScope(d, ctx.session));
    }));
    /** POST (was GET). */
    r.post('/highlight/:id/:color', action(async (ctx) => {
      const adminId = requireAdmin(ctx.session);
      await rec.saveHighlightColor(type.path, routeGuid(ctx.req, 'id'), routeInt(ctx.req, 'color'), adminId, await adminScope(d, ctx.session));
    }));
    r.delete('/delete/:id', action(async (ctx) => {
      const adminId = requireAdmin(ctx.session);
      await rec.deleteRow(type.path, routeGuid(ctx.req, 'id'), adminId, await adminScope(d, ctx.session));
    }));
    root.use(`/${type.path}`, r);
  }
  return root;
}
