import { Router } from 'express';
import type { AdminDeps } from './deps.js';
import { adminAuthenticationRoutes } from './controllers/authenticationController.js';
import { esfAdminSessionRoutes } from '../esf/adminSessionRoutes.js';
import { personRoutes } from './controllers/personController.js';
import { ticketRoutes } from './controllers/ticketController.js';
import { notificationRoutes } from './controllers/notificationController.js';
import { dashboardRoutes } from './controllers/dashboardController.js';
import { shipmentRoutes } from './controllers/shipmentController.js';
import { reconciliationRoutes } from './controllers/reconciliationController.js';
import { registerAdminModels } from './models/register.js';

/**
 * The admin tool's API, mounted at /admin/api (controller names as in eStore.Refunds.Backend: `api/[controller]`, paths are case-insensitive).
 * Every route except login / forgot-password / reset-password calls requireAdmin first.
 */
export function adminRoutes(d: AdminDeps): Router {
  registerAdminModels();
  const r = Router();
  r.use('/authentication', adminAuthenticationRoutes(d));
  r.use('/esf', esfAdminSessionRoutes(d));
  r.use('/person', personRoutes(d));
  r.use('/ticket', ticketRoutes(d));
  r.use('/backendnotification', notificationRoutes(d));
  r.use('/dashboard', dashboardRoutes(d));
  r.use('/shipment', shipmentRoutes(d));
  // LostInventory, DisposedInventory, MissingInventory, DamagedInventory, Underpaid, Fees: one router, same five routes each
  r.use('/', reconciliationRoutes(d));
  return r;
}
