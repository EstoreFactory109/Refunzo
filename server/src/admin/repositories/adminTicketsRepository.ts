import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { guidEq, newGuid } from '../../common/guid.js';
import { isNullOrWhiteSpace } from '../../common/dotnetString.js';
import { ZERO_GUID } from '../../db/csharpDefaults.js';
import { newNotifications, newTicketDetails, newTickets, type Tickets } from '../../db/schema/entities.js';
import { persons, tickets } from '../../db/schema/tables.js';
import type { Repositories } from '../../repositories/index.js';
import type { RepoDeps } from '../../repositories/support.js';
import {
  newAdminTicketGridViewModel,
  type AdminCreateNewTicketViewModel, type AdminEditTicketDetailsViewModel, type AdminEditTicketViewModel, type AdminTicketGridViewModel, type AdminUpdateTicketViewModel,
} from '../models/viewModels.js';
import type { AdminCoreRepos } from './index.js';
import { SCOPE_ALL, inScope, scopeSql, type AdminScope } from '../scope.js';
import { ticketDetails } from '../../db/schema/tables.js';

/** TicketsDatabase + TicketDetailsDatabase of the admin tool. The conversation / attachment reads are the same queries as the customer side and are reused. */
export class AdminTicketsRepository {
  constructor(protected readonly deps: RepoDeps, protected readonly repos: Repositories, protected readonly core: AdminCoreRepos) {}
  private now(): Date { return (this.deps.now ?? (() => new Date()))(); }

  /**
   * Tickets of the clients the user may see (fix ADMIN_QUIRKS 19 / 10), newest first, with the client's name. Fixes ADMIN_QUIRKS 10: tickets of a deactivated client
   * stay listed (the .NET joined to active persons only and lost them) and a ticket whose IsArchivedByAdmin is NULL counts as not archived (it was in neither list).
   */
  private async list(archived: boolean, scope: AdminScope): Promise<AdminTicketGridViewModel[]> {
    const archivedSql = archived ? eq(tickets.isArchivedByAdmin, true) : or(eq(tickets.isArchivedByAdmin, false), isNull(tickets.isArchivedByAdmin));
    const rows = await this.deps.db.select({ t: tickets, name: persons.name }).from(tickets)
      .leftJoin(persons, eq(tickets.personId, persons.id))
      .where(and(eq(tickets.isActive, true), archivedSql, scopeSql(scope, tickets.personId)))
      .orderBy(desc(tickets.createdOn));
    return rows.map(({ t, name }) => newAdminTicketGridViewModel({
      ticketId: t.id, personId: t.personId, personName: name, readableTicketId: t.readableTicketId ?? 0, ticketSubject: t.ticketSubject, status: t.status,
      highlightColor: t.highlightColor, creationDate: t.createdOn ?? undefined, isArchived: archived,
    }));
  }
  getMyActiveTickets(scope: AdminScope = SCOPE_ALL): Promise<AdminTicketGridViewModel[]> { return this.list(false, scope); }
  getMyArchivedTickets(scope: AdminScope = SCOPE_ALL): Promise<AdminTicketGridViewModel[]> { return this.list(true, scope); }

  /** The active ticket, if the user may see its client (otherwise it is treated as missing). */
  private async activeById(id: string, scope: AdminScope): Promise<Tickets | undefined> {
    return (await this.repos.tickets.get((t) => t.isActive === true && guidEq(t.id, id), eq(tickets.id, id.toLowerCase()))).find((t) => inScope(scope, t.personId));
  }

  /**
   * CreateNewTicket (the admin opens a ticket FOR a client): the ticket (status NEW), its first message from the admin, and a client-visible Notifications row.
   * The notification tells the client the ticket was opened by support (fix ADMIN_QUIRKS 11: it said "created / updated by customer").
   * The client must exist, be active and be one the user may see (the .NET stored a ticket for the zero Guid or an unknown id).
   */
  async createNewTicket(vm: AdminCreateNewTicketViewModel, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<Tickets | null> {
    const clientId = vm.personId ?? ZERO_GUID;
    if (clientId === ZERO_GUID || !inScope(scope, clientId) || !(await this.repos.persons.getById(clientId))) return null;
    vm.backendPersonId = adminId;
    const model = newTickets({ id: newGuid(), personId: clientId, status: 'NEW', ticketSubject: vm.ticketSubject, isArchivedByUser: false, isArchivedByAdmin: false });
    await this.repos.tickets.insert(model, clientId);
    await this.repos.ticketDetails.insert(newTicketDetails({
      id: newGuid(), ticketId: model.id, personId: vm.personId, backendPersonId: vm.backendPersonId, ticketConversation: vm.ticketConversation,
      attachment: vm.attachment, fileName: isNullOrWhiteSpace(vm.fileName) ? null : vm.fileName,
    }), clientId);
    await this.repos.notifications.insertNotification(newNotifications({
      personId: clientId, highlightColor: 1, region: '', personTokenId: ZERO_GUID, notificationId: model.readableTicketId === null ? '' : String(model.readableTicketId),
      notificationMessage: 'A new ticket with this number was opened for you by our support team.', notificationDate: this.now(), isDismissed: false,
    }));
    return model;
  }

  private async setArchived(ticketId: string, archived: boolean, adminId: string, scope: AdminScope): Promise<Tickets | null> {
    const model = await this.activeById(ticketId, scope);
    if (!model) return null;
    model.isArchivedByAdmin = archived;
    await this.repos.tickets.update(model, adminId);
    return model;
  }
  makeTicketArchived(ticketId: string, adminId: string, scope: AdminScope = SCOPE_ALL) { return this.setArchived(ticketId, true, adminId, scope); }
  makeTicketActive(ticketId: string, adminId: string, scope: AdminScope = SCOPE_ALL) { return this.setArchived(ticketId, false, adminId, scope); }

  /** The ticket with its conversation (an unknown ticket, or one the user may not see, answers the empty model, like the .NET for unknown ids). */
  async getEditDetails(ticketId: string, scope: AdminScope = SCOPE_ALL): Promise<AdminEditTicketViewModel> {
    if (!(await this.activeById(ticketId, scope))) ticketId = ZERO_GUID;
    const vm = await this.repos.tickets.getEditDetails(ticketId);
    const full = await this.repos.ticketDetails.getEditDetails(vm);
    return full as unknown as AdminEditTicketViewModel;
  }

  /** null when the message does not exist / is inactive / belongs to a client the user may not see. */
  async getAttachmentData(ticketDetailsId: string, scope: AdminScope = SCOPE_ALL): Promise<AdminEditTicketDetailsViewModel | null> {
    if (!scope.all) {
      const [d] = await this.deps.db.select({ ticketId: ticketDetails.ticketId }).from(ticketDetails).where(eq(ticketDetails.id, ticketDetailsId.toLowerCase()));
      if (!d || !(await this.activeById(d.ticketId, scope))) return null;
    }
    return (await this.repos.ticketDetails.getAttachmentData(ticketDetailsId)) as unknown as AdminEditTicketDetailsViewModel | null;
  }

  /**
   * AppendExistingTicket (admin reply): status becomes CLOSED or OPEN, the message is stored, a client-visible Notifications row is added.
   * Deviation: an unknown / inactive ticket answers null (the .NET stored an orphan message and a notification for the zero Guid).
   */
  async appendExistingTicket(vm: AdminUpdateTicketViewModel, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<Tickets | null> {
    const model = await this.activeById(vm.ticketId, scope);
    if (!model) return null;
    vm.backendPersonId = adminId;
    model.status = vm.isClosed === true ? 'CLOSED' : 'OPEN';
    await this.repos.tickets.update(model, adminId);
    await this.repos.ticketDetails.insert(newTicketDetails({
      id: newGuid(), ticketId: vm.ticketId, backendPersonId: adminId, ticketConversation: vm.conversation, attachment: vm.attachmentData,
      fileName: isNullOrWhiteSpace(vm.fileName) ? null : vm.fileName,
    }), adminId);
    await this.repos.notifications.insertNotification(newNotifications({
      backendPersonId: adminId, personId: model.personId, region: '', personTokenId: ZERO_GUID, notificationId: String(model.readableTicketId ?? 0),
      notificationMessage: 'The ticket with this id was created / updated.', notificationDate: this.now(), isDismissed: false, highlightColor: 1,
    }));
    return model;
  }

  async saveHighlightColor(ticketId: string, color: number, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<Tickets | null> {
    const model = await this.activeById(ticketId, scope);
    if (!model) return null;
    model.highlightColor = color;
    await this.repos.tickets.update(model, adminId);
    return model;
  }
}
