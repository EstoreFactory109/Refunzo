import { DATE_EXTRA } from '../../grids/dateWindow.js';
import { ticketsByDate } from '../../grids/specs/customer.js';
import { gridAction } from '../../grids/paged.js';
import { adminTicketsActiveSpec, adminTicketsArchivedSpec } from '../../grids/specs/admin.js';
import type { Row } from '../../grids/specs/customer.js';
import { Router } from 'express';
import { HttpError } from '../../http/httpError.js';
import { FileResult, NotFoundResult, action, bodyModel, routeGuid, routeInt } from '../../http/mvc.js';
import { requireAdmin } from '../../http/session.js';
import { adminScope } from '../scope.js';
import { ZERO_GUID } from '../../db/csharpDefaults.js';
import type { Tickets } from '../../db/schema/entities.js';
import { newAdminEditTicketViewModel, type AdminCreateNewTicketViewModel, type AdminUpdateTicketViewModel } from '../models/viewModels.js';
import type { AdminDeps } from '../deps.js';

/** TicketController of eStore.Refunds.Backend (`/admin/api/Ticket/...`). */
export function ticketRoutes(d: AdminDeps): Router {
  const r = Router();
  const t = d.admin.tickets;

  /**
   * TicketService.CommonEmailSend: the mail goes to the client; awaited (the .NET did not await it) and a failure is logged, never thrown.
   * ADMIN-QUIRK: `status` '' means "use the ticket's own status"; an empty message stays empty.
   */
  async function commonEmailSend(model: Tickets | null, status: string, message: string | null): Promise<void> {
    if (model === null) return;
    const client = await d.repos.persons.getPersonById(model.personId);
    if (!client) return;
    const valueStatus = status === '' ? model.status : status;
    await d.email.sendAdminTicketEmailToClient(client.name, client.email as string, valueStatus, message === '' ? '' : message, model, d.env.APP_PUBLIC_URL)
      .catch((e: unknown) => console.error('ticket e-mail failed', e));
  }

  r.post('/create/new', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    const vm = bodyModel<AdminCreateNewTicketViewModel>(ctx.req, 'AdminCreateNewTicketViewModel');
    const model = await t.createNewTicket(vm, adminId, await adminScope(d, ctx.session));
    if (!model) throw new HttpError(400, 'One or more validation errors occurred.', { personId: ['Choose an existing client.'] });
    await commonEmailSend(model, '', vm.ticketConversation);
    return model.id;
  }));

  r.get('/my/active', gridAction<Row>({ spec: adminTicketsActiveSpec, extra: DATE_EXTRA, prefilter: ticketsByDate, load: async (ctx) => t.getMyActiveTickets(await adminScope(d, ctx.session)) }));
  r.get('/my/archived', gridAction<Row>({ spec: adminTicketsArchivedSpec, extra: DATE_EXTRA, prefilter: ticketsByDate, load: async (ctx) => t.getMyArchivedTickets(await adminScope(d, ctx.session)) }));

  /** POST (was GET: a link or image tag could archive tickets). */
  r.post('/make/archived/:ticketId', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    await commonEmailSend(await t.makeTicketArchived(routeGuid(ctx.req, 'ticketId'), adminId, await adminScope(d, ctx.session)), 'Archive', '');
    return true;
  }));
  r.post('/make/active/:ticketId', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    await commonEmailSend(await t.makeTicketActive(routeGuid(ctx.req, 'ticketId'), adminId, await adminScope(d, ctx.session)), 'Unarchive', '');
    return true;
  }));

  r.get('/edit/ticket/:ticketId', action(async (ctx) => {
    const scope = await adminScope(d, ctx.session);
    const id = routeGuid(ctx.req, 'ticketId');
    if (id === ZERO_GUID) return newAdminEditTicketViewModel(); // the "new ticket" page asks for the empty Guid
    return t.getEditDetails(id, scope);
  }));

  /** Old messages (no file name) were always zipped. */
  r.get('/download/attachment/:ticketDetailsId', action(async (ctx) => {
    const a = await t.getAttachmentData(routeGuid(ctx.req, 'ticketDetailsId'), await adminScope(d, ctx.session));
    if (a === null) return new NotFoundResult();
    if (a.fileName === null || a.fileName === '') return new FileResult(a.attachment, 'application/zip', 'Attachment.zip');
    return new FileResult(a.attachment, 'application/octet-stream', a.fileName);
  }));

  r.post('/update', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    const vm = bodyModel<AdminUpdateTicketViewModel>(ctx.req, 'AdminUpdateTicketViewModel');
    const model = await t.appendExistingTicket(vm, adminId, await adminScope(d, ctx.session));
    if (!model) throw new HttpError(400, 'One or more validation errors occurred.', { ticketId: ['The ticket does not exist.'] });
    await commonEmailSend(model, '', vm.conversation);
    return true;
  }));

  /** POST, and NO e-mail to the client for a colour change (the .NET mailed the client every time the colour was changed). */
  r.post('/highlight/:ticketId/:color', action(async (ctx) => {
    const adminId = requireAdmin(ctx.session);
    await t.saveHighlightColor(routeGuid(ctx.req, 'ticketId'), routeInt(ctx.req, 'color'), adminId, await adminScope(d, ctx.session));
  }));

  return r;
}
