import { Router } from 'express';
import { FileResult, NotFoundResult, action, bodyModel, routeGuid, routeInt } from '../../http/mvc.js';
import { requireAdmin } from '../../http/session.js';
import { RECONCILIATION_TYPES } from '../repositories/adminReconciliationRepository.js';
import { adminScope } from '../scope.js';
import { assertCaseStatus } from '../caseNotification.js';
import type { AdminDeps } from '../deps.js';
import { DATE_EXTRA } from '../../grids/dateWindow.js';
import { gridAction } from '../../grids/paged.js';
import { reconciliationSpecs } from '../../grids/specs/admin.js';
import type { Row } from '../../grids/specs/customer.js';

/**
 * LostInventory / DamagedInventory / DisposedInventory / MissingInventory / Underpaid / Fees controllers of eStore.Refunds.Backend: the same four routes each
 * (`/admin/api/<Name>/grid/view/model`, `update/case/information`, `highlight/{id}/{color}`, `delete/{id}`). Mounted at '/'.
 * The grid pages the rows of every client the user may see (IsAdmin: all; others: their granted merchants, fix ADMIN_QUIRKS 19), pre-filtered by the page's client / merchant,
 * searched, sorted and paged by MySQL (ADMIN_QUIRKS 27).
 */
export function reconciliationRoutes(d: AdminDeps): Router {
  const root = Router();
  const rec = d.admin.reconciliation;
  for (const type of RECONCILIATION_TYPES) {
    const r = Router();
    // a page comes straight from SQL (the table is never loaded whole); without `page` the old bare array of every row
    r.get('/grid/view/model', gridAction<Row>({
      spec: reconciliationSpecs[type.path]!, extra: ['personId', 'personTokenId', ...DATE_EXTRA],
      load: async (ctx) => rec.getGridViewModel(type.path, await adminScope(d, ctx.session)),
      sqlPage: async (ctx, q) => rec.getGridPage(type.path, q, await adminScope(d, ctx.session)),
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
    if (type.path === 'otherclaims') {
      // the seller's photos of a removal order that came back damaged or wrongly graded, to attach to the case (RemovalProblemsRepository)
      r.get('/photos/:id', action(async (ctx) => d.repos.removalProblems.photosOfClaim(routeGuid(ctx.req, 'id'), await adminScope(d, ctx.session))));
      r.get('/photo/:photoId', action(async (ctx) => {
        const f = await d.repos.removalProblems.photoForAdmin(routeGuid(ctx.req, 'photoId'), await adminScope(d, ctx.session));
        return f === null ? new NotFoundResult() : new FileResult(f.data, f.contentType, f.fileName);
      }));
    }
    root.use(`/${type.path}`, r);
  }
  return root;
}
