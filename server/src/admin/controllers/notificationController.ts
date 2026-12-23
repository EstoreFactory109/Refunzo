import { Router } from 'express';
import { action, routeGuid, routeInt } from '../../http/mvc.js';
import { requireAdmin } from '../../http/session.js';
import { adminScope } from '../scope.js';
import type { AdminDeps } from '../deps.js';
import { DATE_EXTRA } from '../../grids/dateWindow.js';
import { notificationsByDate } from '../../grids/specs/customer.js';
import { gridAction } from '../../grids/paged.js';
import { adminNotificationsSpec } from '../../grids/specs/admin.js';
import type { Row } from '../../grids/specs/customer.js';

/** BackendNotificationController of eStore.Refunds.Backend (`/admin/api/BackendNotification/...`; the UI calls the page "Notifications"). */
export function notificationRoutes(d: AdminDeps): Router {
  const r = Router();
  const n = d.admin.notifications;

  r.get('/grid/data', gridAction<Row>({ spec: adminNotificationsSpec, extra: DATE_EXTRA, prefilter: notificationsByDate, load: async (ctx) => n.getNotificationGridData(await adminScope(d, ctx.session)) }));
  /** POST (was GET). */
  r.post('/dismiss/:notificationId', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    await n.updateDismissStatus(routeGuid(ctx.req, 'notificationId'), adminId, await adminScope(d, ctx.session));
  }));
  r.post('/highlight/:notificationId/:color', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    await n.saveHighlightColor(routeGuid(ctx.req, 'notificationId'), routeInt(ctx.req, 'color'), adminId, await adminScope(d, ctx.session));
  }));
  return r;
}
