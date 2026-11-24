import { Router } from 'express';
import { tryParseGuid } from '../../common/guid.js';
import { FileResult, NotFoundResult, action, bodyModel, routeInt, routeString } from '../../http/mvc.js';
import { requireAdmin } from '../../http/session.js';
import { HttpError } from '../../http/httpError.js';
import { adminScope } from '../scope.js';
import { assertCaseStatus } from '../caseNotification.js';
import { routeGuid } from '../../http/mvc.js';
import type { AdminUpdateCaseViewModel } from '../models/viewModels.js';
import type { AdminDeps } from '../deps.js';
import { gridAction } from '../../grids/paged.js';
import { reconciliationSpecs, byClientMerchant } from '../../grids/specs/admin.js';
import { ADMIN_RECONCILIATION_DEPS } from '../../grids/dependencies.js';
import type { Row } from '../../grids/specs/customer.js';
import { scopeKey } from '../scope.js';

/** The merchant of the shipment (`personTokenId`: query for highlight / delete, JSON field for the update). Required: ShipmentId alone is not unique (ADMIN_QUIRKS 22). */
function requireToken(value: unknown): string {
  const g = typeof value === 'string' ? tryParseGuid(value) : null;
  if (g === null) throw new HttpError(400, 'One or more validation errors occurred.', { personTokenId: ['The merchant (personTokenId) is required.'] });
  return g;
}

export function shipmentRoutes(d: AdminDeps): Router {
  const r = Router();
  const sh = d.admin.shipments;

  r.get('/grid/view/model', gridAction<Row>({
    spec: reconciliationSpecs['shipment']!, extra: ['personId', 'personTokenId'], prefilter: byClientMerchant,
    load: async (ctx) => sh.getGridViewModel(await adminScope(d, ctx.session)),
    cached: { cache: d.cache, grid: 'admin-shipment', deps: ADMIN_RECONCILIATION_DEPS['shipment']!, owner: async (ctx) => scopeKey(await adminScope(d, ctx.session)) },
  }));

  /** An unknown upload is a 404 (the .NET answered 200 with an empty, unnamed file). */
  r.get('/download/file/:shipmentUploadId', action(async (ctx) => {
    const file = await sh.getActualFile(routeGuid(ctx.req, 'shipmentUploadId'), await adminScope(d, ctx.session));
    return file === null ? new NotFoundResult() : new FileResult(file.data, 'application/octet-stream', file.name);
  }));

  r.post('/update/case/information', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    const model = bodyModel<AdminUpdateCaseViewModel>(ctx.req, 'AdminUpdateCaseViewModel');
    let extra: unknown = null;
    try { extra = (JSON.parse(ctx.req.body.toString('utf8')) as Record<string, unknown>).personTokenId; } catch { /* the model already parsed it */ }
    const token = requireToken(extra);
    assertCaseStatus(model.caseStatus);
    await sh.updateCaseInformation(model, token, adminId, await adminScope(d, ctx.session));
  }));

  /** POST (was GET). */
  r.post('/highlight/:shipmentId/:color', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    await sh.saveHighlightColor(routeString(ctx.req, 'shipmentId'), routeInt(ctx.req, 'color'), requireToken(ctx.req.query.personTokenId), adminId, await adminScope(d, ctx.session));
  }));

  r.delete('/delete/:shipmentId', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    await sh.deleteShipment(routeString(ctx.req, 'shipmentId'), requireToken(ctx.req.query.personTokenId), adminId, await adminScope(d, ctx.session));
  }));

  return r;
}
