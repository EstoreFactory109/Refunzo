import { Router } from 'express';
import { guidEq } from '../common/guid.js';
import { formatDdMMMyyyy, todayNaive } from '../common/dates.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { FileResult, NotFoundResult, OK_EMPTY, action, bodyList, bodyModel, bodyText, routeGuid, routeInt, routeString } from '../http/mvc.js';
import { HttpError } from '../http/httpError.js';
import { getString, requirePerson } from '../http/session.js';
import { assertOwns } from '../http/ownership.js';
import { newEditTicketViewModel } from '../models/viewModels.js';
import type {
  CreateNewTicketViewModel, DashboardDataRequestModel, FeeProtectorUploadViewModel, FeeProtectorViewModel, ShipmentAdjustRequestViewModel, ShipmentUploadViewModel,
  UpdateTicketViewModel,
} from '../models/viewModels.js';
import type { Tickets } from '../db/schema/entities.js';
import type { AppDeps } from '../http/deps.js';
import { gridAction } from '../grids/paged.js';
import { CASES_DEPS, FEES_DEPS, REPORTS_DEPS, SHIPMENTS_DEPS } from '../grids/dependencies.js';
import {
  amazonRowsByToken, byToken, casesByDate, casesSpec, feeProtectorSpec, notificationsByDate, notificationsSpec, reportsByMonth, reportsSpec, shipmentsByDate, shipmentsSpec,
  ticketsByDate, ticketsSpec, withMoneyLostFromActual, relatedFeeRows, type Row,
} from '../grids/specs/customer.js';
import { chain, DATE_EXTRA } from '../grids/dateWindow.js';

export function dashboardRoutes(d: AppDeps): Router {
  const r = Router();
  r.post('/data', action((ctx) => {
    const vm = bodyModel<DashboardDataRequestModel>(ctx.req, 'DashboardDataRequestModel');
    return d.repos.reports.getDashboardViewModel(requirePerson(ctx.session), vm);
  }));
  return r;
}

export function feeRoutes(d: AppDeps): Router {
  const r = Router();
  r.get('/fees/grid', gridAction<Row>({
    spec: feeProtectorSpec, extra: ['token'], prefilter: amazonRowsByToken, shape: withMoneyLostFromActual, decorate: relatedFeeRows,
    load: (ctx) => d.repos.feeProtector.getFeeProtectorGridViewModel(requirePerson(ctx.session)),
    cached: { cache: d.cache, grid: 'fees', deps: FEES_DEPS, owner: (ctx) => requirePerson(ctx.session) },
  }));
  r.get('/download/template', action(async (ctx) => {
    const csv = await d.repos.feeProtector.downloadFeeProtectorTemplate(requirePerson(ctx.session));
    return new FileResult(Buffer.from(csv, 'utf8'), 'text/csv', 'FeeProtectorTemplate_' + formatDdMMMyyyy(todayNaive()) + '.csv');
  }));
  r.post('/upload/template', action(async (ctx) => {
    const vm = bodyModel<FeeProtectorUploadViewModel>(ctx.req, 'FeeProtectorUploadViewModel');
    await d.repos.feeProtector.uploadFeeProtectorTemplate(vm.csvFile ?? '', requirePerson(ctx.session));
  }));
  r.post('/save/actual/row', action(async (ctx) => {
    const list = bodyList<FeeProtectorViewModel>(ctx.req, 'FeeProtectorViewModel');
    await d.repos.feeProtector.saveEditedRow(list, requirePerson(ctx.session));
  }));
  r.post('/highlight/:feeProtectorId/:color', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'feeProtectorId'), color = routeInt(ctx.req, 'color');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'feeProtector', id, personId);
    await d.repos.feeProtector.saveHighlightColor(id, color, personId);
  }));
  return r;
}

export function notificationRoutes(d: AppDeps): Router {
  const r = Router();
  r.get('/grid/data', gridAction<Row>({ spec: notificationsSpec, extra: DATE_EXTRA, prefilter: notificationsByDate, load: (ctx) => d.repos.notifications.getNotificationGridData(requirePerson(ctx.session)) }));
  r.post('/dismiss/:notificationId', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'notificationId');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'notification', id, personId);
    await d.repos.notifications.updateDismissStatus(id, personId);
  }));
  r.post('/highlight/:notificationId/:color', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'notificationId'), color = routeInt(ctx.req, 'color');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'notification', id, personId);
    await d.repos.notifications.saveHighlightColor(id, color, personId);
  }));
  return r;
}

export function reportsRoutes(d: AppDeps): Router {
  const r = Router();
  r.get('/grid', gridAction<Row>({
    spec: reportsSpec, extra: DATE_EXTRA, prefilter: reportsByMonth, load: (ctx) => d.repos.reports.getGridViewModel(requirePerson(ctx.session)),
    cached: { cache: d.cache, grid: 'reports', deps: REPORTS_DEPS, owner: (ctx) => requirePerson(ctx.session) },
  }));
  r.get('/download/:reportsId', action(async (ctx) => {
    const reportsId = routeGuid(ctx.req, 'reportsId');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'report', reportsId, personId);
    const data = await d.repos.reports.getReportsData(reportsId);
    return data === null ? new NotFoundResult() : new FileResult(data, 'text/csv', 'Reports.csv');
  }));
  r.get('/grid/cases', gridAction<Row>({
    spec: casesSpec, extra: ['token', ...DATE_EXTRA], prefilter: chain(byToken, casesByDate), load: (ctx) => d.repos.reports.getGridViewModelsCases(requirePerson(ctx.session)),
    cached: { cache: d.cache, grid: 'cases', deps: CASES_DEPS, owner: (ctx) => requirePerson(ctx.session) },
  }));
  return r;
}

export function shipmentRoutes(d: AppDeps): Router {
  const r = Router();
  r.get('/load/grid', gridAction<Row>({
    spec: shipmentsSpec, extra: ['token', ...DATE_EXTRA], prefilter: chain(byToken, shipmentsByDate), load: (ctx) => d.repos.allShipments.getGridViewModel(requirePerson(ctx.session)),
    cached: { cache: d.cache, grid: 'shipments', deps: SHIPMENTS_DEPS, owner: (ctx) => requirePerson(ctx.session) },
  }));
  r.get('/shipment/details/:shipmentId', action((ctx) => d.repos.listingItems.getGridDetailViewModel(routeString(ctx.req, 'shipmentId'), requirePerson(ctx.session))));
  /** A missing adjustment answers 204 (null). */
  r.get('/item/adjust/:shipmentItemId', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'shipmentItemId');
    await assertOwns(d.repos, 'shipmentItem', id, requirePerson(ctx.session));
    return d.repos.shipmentAdjustments.getAdjustment(id);
  }));
  r.post('/item/store/adjustments', action(async (ctx) => {
    const vm = bodyModel<ShipmentAdjustRequestViewModel>(ctx.req, 'ShipmentAdjustRequestViewModel');
    vm.personId = requirePerson(ctx.session);
    vm.region = getString(ctx.session, 'Region') ?? '';
    await assertOwns(d.repos, 'shipmentItem', vm.shipmentItemId, vm.personId);
    await d.repos.shipmentAdjustments.storeAdjustments(vm);
  }));
  r.post('/upload/file', action(async (ctx) => {
    const vm = bodyModel<ShipmentUploadViewModel>(ctx.req, 'ShipmentUploadViewModel');
    vm.personId = requirePerson(ctx.session);
    vm.region = getString(ctx.session, 'Region') ?? '';
    await assertOwns(d.repos, 'allShipment', vm.allShipmentId, vm.personId);
    await d.repos.shipmentUploads.uploadShipmentFile(vm);
  }));
  r.get('/view/uploaded/files/:allShipmentId', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'allShipmentId');
    await assertOwns(d.repos, 'allShipment', id, requirePerson(ctx.session));
    return d.repos.shipmentUploads.getUploadedFiles(id);
  }));
  r.get('/download/file/:shipmentUploadId', action(async (ctx) => {
    const uploadId = routeGuid(ctx.req, 'shipmentUploadId');
    await assertOwns(d.repos, 'shipmentUpload', uploadId, requirePerson(ctx.session));
    const f = await d.repos.shipmentUploads.getActualFile(uploadId);
    return new FileResult(f.data, 'application/octet-stream', f.fileName);
  }));
  r.post('/highlight/:allShipmentId/:color', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'allShipmentId'), color = routeInt(ctx.req, 'color');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'allShipment', id, personId);
    await d.repos.allShipments.saveHighlightColor(id, color, personId);
  }));
  return r;
}

export function ticketRoutes(d: AppDeps): Router {
  const r = Router();

  /** TicketService.CommonEmailSend: the support e-mail is sent before the answer (fix #51: it was fire-and-forget); a failure is logged, never thrown. */
  async function commonEmailSend(model: Tickets | null, status: string, message: string | null): Promise<void> {
    if (model !== null) {
      const client = await d.repos.persons.getPersonById(model.personId);
      const valueStatus = status === '' ? model.status : status;
      const valueMessage = message === '' ? '' : message;
      if (client) await d.email.sendEmailForTicket(client.name, client.email as string, valueStatus, valueMessage, model).catch((e: unknown) => console.error('ticket e-mail failed', e));
    }
  }

  r.post('/create/new', action(async (ctx) => {
    const vm = bodyModel<CreateNewTicketViewModel>(ctx.req, 'CreateNewTicketViewModel');
    vm.personId = requirePerson(ctx.session);
    const model = await d.repos.tickets.createNewTicket(vm);
    await commonEmailSend(model, '', vm.ticketConversation);
    return model.id;
  }));
  r.get('/my/active', gridAction<Row>({ spec: ticketsSpec, extra: DATE_EXTRA, prefilter: ticketsByDate, load: (ctx) => d.repos.tickets.getMyActiveTickets(requirePerson(ctx.session)) }));
  r.get('/my/archived', gridAction<Row>({ spec: ticketsSpec, extra: DATE_EXTRA, prefilter: ticketsByDate, load: (ctx) => d.repos.tickets.getMyArchivedTickets(requirePerson(ctx.session)) }));
  r.post('/make/archived/:ticketId', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'ticketId');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'ticket', id, personId);
    await commonEmailSend(await d.repos.tickets.makeTicketArchived(id, personId), 'Archive', '');
    return true;
  }));
  r.post('/make/active/:ticketId', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'ticketId');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'ticket', id, personId);
    await commonEmailSend(await d.repos.tickets.makeTicketUnarchived(id, personId), 'Unarchive', '');
    return true;
  }));
  r.get('/edit/ticket/:ticketId', action(async (ctx) => {
    const ticketId = routeGuid(ctx.req, 'ticketId');
    const personId = requirePerson(ctx.session);
    if (ticketId === ZERO_GUID) return newEditTicketViewModel(); // the "new ticket" page asks for the empty Guid
    await assertOwns(d.repos, 'ticket', ticketId, personId);
    const vm = await d.repos.tickets.getEditDetails(ticketId);
    return d.repos.ticketDetails.getEditDetails(vm);
  }));
  r.get('/download/attachment/:ticketDetailsId', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'ticketDetailsId');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'ticketDetail', id, personId);
    {
      const attachment = await d.repos.ticketDetails.getAttachmentData(id);
      if (attachment === null) return new NotFoundResult();
      // OLD RECORDS (no file name) were always zipped
      if (attachment.fileName === null || attachment.fileName === '') return new FileResult(attachment.attachment, 'application/zip', 'Attachment.zip');
      return new FileResult(attachment.attachment, 'application/octet-stream', attachment.fileName);
    }
    return OK_EMPTY;
  }));
  r.post('/update', action(async (ctx) => {
    const vm = bodyModel<UpdateTicketViewModel>(ctx.req, 'UpdateTicketViewModel');
    vm.personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'ticket', vm.ticketId, vm.personId);
    const model = await d.repos.tickets.appendExistingTicket(vm);
    await d.repos.ticketDetails.appendExistingTicket(vm);
    await commonEmailSend(model, '', vm.conversation);
    return true;
  }));
  r.post('/highlight/:ticketsId/:color', action(async (ctx) => {
    const id = routeGuid(ctx.req, 'ticketsId'), color = routeInt(ctx.req, 'color');
    const personId = requirePerson(ctx.session);
    await assertOwns(d.repos, 'ticket', id, personId);
    await d.repos.tickets.saveHighlightColor(id, color, personId); // no support e-mail for a colour change (PARITY-QUIRK 29 fixed)
  }));
  return r;
}

/** The Removal orders tab of the Shipments page: units of a removal order that came back damaged or wrongly graded (RemovalProblemsRepository). */
export function removalProblemRoutes(d: AppDeps): Router {
  const r = Router();
  r.get('/list', action((ctx) => {
    const token = typeof ctx.req.query['token'] === 'string' && ctx.req.query['token'] !== '' && ctx.req.query['token'] !== ZERO_GUID ? ctx.req.query['token'] : undefined;
    return d.repos.removalProblems.list(requirePerson(ctx.session), token);
  }));
  r.post('/save', action(async (ctx) => {
    let body: unknown;
    try { body = JSON.parse(bodyText(ctx.req)); } catch { throw new HttpError(400, 'The body must be JSON.', {}); }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'A problem report is required.', {});
    const o = body as Record<string, unknown>;
    const edit = {
      personTokenId: String(o['personTokenId'] ?? ''), orderId: String(o['orderId'] ?? ''), fnSku: String(o['fnSku'] ?? ''), problemType: String(o['problemType'] ?? ''),
      units: o['units'] as number | string | null, receivedDate: (o['receivedDate'] as string | null | undefined) ?? null, note: (o['note'] as string | null | undefined) ?? null,
    };
    return { saved: await asBadRequest(() => d.repos.removalProblems.save(requirePerson(ctx.session), edit)) };
  }));
  // photos of the units, the box and the label, which Amazon asks for on the case: JPEG, PNG or PDF as base64 (readAsBase64)
  r.post('/photo', action(async (ctx) => {
    let body: unknown;
    try { body = JSON.parse(bodyText(ctx.req)); } catch { throw new HttpError(400, 'The body must be JSON.', {}); }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'A photo is required.', {});
    const o = body as Record<string, unknown>;
    const upload = { personTokenId: String(o['personTokenId'] ?? ''), orderId: String(o['orderId'] ?? ''), fnSku: String(o['fnSku'] ?? ''), fileName: String(o['fileName'] ?? ''), data: String(o['data'] ?? '') };
    return asBadRequest(() => d.repos.removalProblems.addPhoto(requirePerson(ctx.session), upload));
  }));
  r.get('/photo/:photoId', action(async (ctx) => {
    const f = await d.repos.removalProblems.photo(requirePerson(ctx.session), routeGuid(ctx.req, 'photoId'));
    return f === null ? new NotFoundResult() : new FileResult(f.data, f.contentType, f.fileName);
  }));
  r.post('/photo/:photoId/delete', action(async (ctx) => {
    const removed = await d.repos.removalProblems.deletePhoto(requirePerson(ctx.session), routeGuid(ctx.req, 'photoId'));
    return removed ? { removed } : new NotFoundResult();
  }));
  return r;
}

/** A RangeError from the product-cost repository (a bad cost, someone else's account) is the caller's mistake: 400 with its message. */
async function asBadRequest<T>(f: () => Promise<T>): Promise<T> {
  try { return await f(); } catch (e) {
    if (e instanceof RangeError) throw new HttpError(400, e.message, { cost: [e.message] });
    throw e;
  }
}

/** The Product costs page: the seller's cost per product, which values claims for units lost before an order (ProductCostsRepository). */
export function productCostRoutes(d: AppDeps): Router {
  const r = Router();
  r.get('/list', action((ctx) => {
    const token = typeof ctx.req.query['token'] === 'string' && ctx.req.query['token'] !== '' && ctx.req.query['token'] !== ZERO_GUID ? ctx.req.query['token'] : undefined;
    return d.repos.productCosts.list(requirePerson(ctx.session), token);
  }));
  r.post('/save', action(async (ctx) => {
    let body: unknown;
    try { body = JSON.parse(bodyText(ctx.req)); } catch { throw new HttpError(400, 'The body must be JSON.', {}); }
    if (!Array.isArray(body)) throw new HttpError(400, 'A list of costs is required.', {});
    const edits = body.map((e) => {
      const o = (e ?? {}) as Record<string, unknown>;
      // isHazmat only when sent: an older page that leaves it out keeps the flag
      return { personTokenId: String(o['personTokenId'] ?? ''), sku: String(o['sku'] ?? ''), cost: o['cost'] as number | null, ...('isHazmat' in o ? { isHazmat: o['isHazmat'] as boolean | null } : {}) };
    });
    return { saved: await asBadRequest(() => d.repos.productCosts.save(requirePerson(ctx.session), edits)) };
  }));
  r.get('/download/template', action(async (ctx) => {
    const csv = await d.repos.productCosts.downloadTemplate(requirePerson(ctx.session));
    return new FileResult(Buffer.from(csv, 'utf8'), 'text/csv', 'ProductCosts_' + formatDdMMMyyyy(todayNaive()) + '.csv');
  }));
  r.post('/upload/template', action(async (ctx) => {
    let body: unknown;
    try { body = JSON.parse(bodyText(ctx.req)); } catch { throw new HttpError(400, 'The body must be JSON.', {}); }
    const csv = (body as Record<string, unknown> | null)?.['csvFile'];
    if (typeof csv !== 'string' || csv.trim() === '') throw new HttpError(400, 'Please choose a .csv file to upload.', {});
    return { saved: await asBadRequest(() => d.repos.productCosts.uploadTemplate(csv, requirePerson(ctx.session))) };
  }));
  return r;
}
