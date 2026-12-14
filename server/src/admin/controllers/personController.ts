import { Router } from 'express';
import { HttpError } from '../../http/httpError.js';
import { action, bodyFields, bodyModel, tryParseGuid } from '../../http/mvc.js';
import { isStrongPassword } from '../../common/passwordRules.js';
import { requireAdmin, requireSuperAdmin } from '../../http/session.js';
import { adminScope } from '../scope.js';
import type { AdminPersonsViewModel } from '../models/viewModels.js';
import type { AdminDeps } from '../deps.js';
import { gridAction } from '../../grids/paged.js';
import { paymentsSpec, personsSpec } from '../../grids/specs/admin.js';
import type { Row } from '../../grids/specs/customer.js';

/** PersonController of eStore.Refunds.Backend (`/admin/api/Person/...`). Every route needs an admin session (the .NET checked it on two of seven). */
export function personRoutes(d: AdminDeps): Router {
  const r = Router();
  const people = d.admin.persons;

  r.get('/clients', action((ctx) => people.getAllClients(requireAdmin(ctx.session))));
  r.get('/merchants', action((ctx) => people.getAllMerchants(requireAdmin(ctx.session))));
  r.get('/credit/cards', gridAction<Row>({ spec: paymentsSpec, load: async (ctx) => people.getAllPersonCards(await adminScope(d, ctx.session)) }));

  /** ADMIN-QUIRK: these two feed the token-access page only (menu-hidden unless IsAdmin); now IsAdmin only (403), the .NET let any session call them. */
  r.get('/client/token', action((ctx) => {
    requireSuperAdmin(ctx.session);
    const id = tryParseGuid(String(ctx.req.query.backendPersonId ?? ''));
    if (id === null) throw new HttpError(400, 'One or more validation errors occurred.', { backendPersonId: ['The value is not valid.'] });
    return people.getAllPersonTokens(id);
  }));
  r.get('/backend/persons', action((ctx) => { requireSuperAdmin(ctx.session); return d.admin.backendPersons.getAllBackendPersons(); }));

  r.get('/persons', gridAction<Row>({ spec: personsSpec, load: async (ctx) => people.getAllPersons(await adminScope(d, ctx.session)) }));

  /** ADMIN-QUIRK: IsClient must be 1 (Active), 2 (PartiallyInactive) or 3 (Inactive); the .NET stored any int. */
  r.post('/update/persons', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    const vm = bodyModel<AdminPersonsViewModel>(ctx.req, 'AdminPersonsViewModel');
    if (![1, 2, 3].includes(vm.isClient)) throw new HttpError(400, 'One or more validation errors occurred.', { isClient: ['IsClient must be 1, 2 or 3.'] });
    await people.updatePersons(vm.id, vm.isClient, adminId, await adminScope(d, ctx.session));
  }));

  /** An administrator (IsAdmin) sets a new password for a client. Same strength rule as the customer app; the client is not told and no mail is sent. */
  r.post('/reset/client/password', action(async (ctx) => {
    const adminId = requireSuperAdmin(ctx.session);
    const fields = bodyFields(ctx.req);
    const personId = tryParseGuid(fields.str('personId'));
    const newPassword = fields.str('newPassword');
    if (personId === null) throw new HttpError(400, 'One or more validation errors occurred.', { personId: ['The value is not valid.'] });
    if (!isStrongPassword(newPassword)) throw new HttpError(400, 'One or more validation errors occurred.', { newPassword: ['The password is too weak.'] });
    if (!(await people.setClientPassword(personId, newPassword, adminId, await adminScope(d, ctx.session)))) throw new HttpError(404, 'Not Found');
  }));

  return r;
}
