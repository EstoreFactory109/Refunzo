import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { tickets } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendNotifications, newTickets, type Tickets } from '../db/schema/entities.js';
import {
  newEditTicketViewModel, newTicketGridViewModel,
  type CreateNewTicketViewModel, type EditTicketViewModel, type TicketGridViewModel, type UpdateTicketViewModel,
} from '../models/viewModels.js';
import type { RepoDeps } from './support.js';
import type { Repositories } from './index.js';

/** TicketsDatabase */
export class TicketsRepository extends CommonRepository<Tickets> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, tickets, tableMeta.tickets, { now: deps.now });
  }

  async getTicketById(id: string): Promise<Tickets | null> {
    return this.getById(id);
  }

  /** IsArchivedByUser is nullable: `== false` excludes NULL rows, so does `=== false`. Newest first (stable: ties keep table order). */
  private async myTickets(personId: string, archived: boolean): Promise<TicketGridViewModel[]> {
    const rows = await this.get(
      (t) => t.isActive === true && guidEq(t.personId, personId) && t.isArchivedByUser === archived,
      and(eq(tickets.personId, personId.toLowerCase()), eq(tickets.isActive, true)),
    );
    return rows
      .map((t) => newTicketGridViewModel({
        ticketId: t.id, readableTicketId: t.readableTicketId ?? 0, ticketSubject: t.ticketSubject, status: t.status,
        highlightColor: t.highlightColor, isArchived: archived, creationDate: t.createdOn,
      }))
      .sort((a, b) => b.creationDate.getTime() - a.creationDate.getTime());
  }
  getMyActiveTickets(personId: string): Promise<TicketGridViewModel[]> {
    return this.myTickets(personId, false);
  }
  getMyArchivedTickets(personId: string): Promise<TicketGridViewModel[]> {
    return this.myTickets(personId, true);
  }

  private async activeById(id: string): Promise<Tickets | undefined> {
    return (await this.get((t) => t.isActive === true && guidEq(t.id, id), eq(tickets.id, id.toLowerCase())))[0];
  }

  async getEditDetails(ticketId: string): Promise<EditTicketViewModel> {
    const viewModel = newEditTicketViewModel();
    const existing = await this.activeById(ticketId);
    if (existing) {
      viewModel.ticketId = existing.id;
      viewModel.readableTicketId = existing.readableTicketId ?? 0;
      viewModel.ticketSubject = existing.ticketSubject;
      viewModel.status = existing.status ?? '';
    }
    return viewModel;
  }

  /** Inserts the ticket (the DB generates ReadableTicketId), its first message, then notifies the back office. */
  async createNewTicket(viewModel: CreateNewTicketViewModel): Promise<Tickets> {
    const model = newTickets({
      id: newGuid(), personId: viewModel.personId ?? ZERO_GUID, status: 'NEW', ticketSubject: viewModel.ticketSubject,
      isArchivedByUser: false, isArchivedByAdmin: false,
    });
    await this.insert(model, viewModel.personId ?? ZERO_GUID);
    await this.repos.ticketDetails.createNewTicket(viewModel, model.id);
    await this.repos.backendNotifications.insertNotification(newBackendNotifications({
      personId: viewModel.personId ?? ZERO_GUID, region: '', personTokenId: ZERO_GUID,
      notificationId: model.readableTicketId === null ? '' : String(model.readableTicketId),
      notificationMessage: 'A ticket with this number is created / updated by customer.', notificationDate: this.nowFn(), isDismissed: false, highlightColor: 1,
    }));
    return model;
  }

  async makeTicketArchived(ticketId: string, personId: string): Promise<Tickets | null> {
    const model = await this.activeById(ticketId);
    if (!model) return null;
    model.isArchivedByUser = true;
    await this.update(model, personId);
    return model;
  }

  async makeTicketUnarchived(ticketId: string, personId: string): Promise<Tickets | null> {
    const model = await this.activeById(ticketId);
    if (!model) return null;
    model.isArchivedByUser = false;
    await this.update(model, personId);
    return model;
  }

  /** IsClosed true -> CLOSED, otherwise OPEN (a customer reply re-opens a closed ticket). */
  async appendExistingTicket(viewModel: UpdateTicketViewModel): Promise<Tickets | null> {
    const model = await this.activeById(viewModel.ticketId);
    if (!model) return null;
    model.status = viewModel.isClosed === true ? 'CLOSED' : 'OPEN';
    await this.update(model, viewModel.personId);
    return model;
  }

  async saveHighlightColor(ticketsId: string, color: number, personId: string): Promise<Tickets | null> {
    const model = await this.activeById(ticketsId);
    if (!model) return null;
    model.highlightColor = color;
    await this.update(model, personId);
    return model;
  }
}
