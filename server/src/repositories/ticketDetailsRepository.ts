import { and, eq, sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import { CommonRepository } from '../db/commonRepository.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { ticketDetails } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendNotifications, newTicketDetails, type TicketDetails } from '../db/schema/entities.js';
import { newEditTicketDetailsViewModel, type CreateNewTicketViewModel, type EditTicketDetailsViewModel, type EditTicketViewModel, type UpdateTicketViewModel } from '../models/viewModels.js';
import { dbBool, dbDate, rawRows, type RepoDeps } from './support.js';
import type { Repositories } from './index.js';

/** TicketDetailsDatabase */
export class TicketDetailsRepository extends CommonRepository<TicketDetails> {
  constructor(private readonly deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, ticketDetails, tableMeta.ticketDetails, { now: deps.now });
  }

  async createNewTicket(viewModel: CreateNewTicketViewModel, ticketId: string): Promise<string> {
    const model = newTicketDetails({
      id: newGuid(), ticketId, personId: viewModel.personId, backendPersonId: viewModel.backendPersonId, ticketConversation: viewModel.ticketConversation,
      attachment: viewModel.attachment, fileName: isNullOrWhiteSpace(viewModel.fileName) ? null : viewModel.fileName,
    });
    await this.insert(model, viewModel.personId ?? ZERO_GUID);
    return model.id;
  }

  /**
   * Conversation of a ticket, oldest first. SQL from EF Core 6 (scripts/golden/efprobe): both name lookups are LEFT JOINs without IsActive;
   * `CASE WHEN PersonId IS NULL` picks the back-office name; DATALENGTH -> LENGTH. ORDER BY CreatedOn only: smalldatetime stamps tie within a
   * minute, so Id (creation order) breaks ties, like the heap order SQL Server returned (PARITY-QUIRK 36).
   * viewModel.ticketDetails is only filled when the ticket has at least one active message.
   */
  async getEditDetails(viewModel: EditTicketViewModel): Promise<EditTicketViewModel> {
    const models = await this.get((t) => t.isActive === true && guidEq(t.ticketId, viewModel.ticketId), and(eq(ticketDetails.ticketId, viewModel.ticketId.toLowerCase()), eq(ticketDetails.isActive, true)));
    if (models.length > 0) {
      const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
        SELECT td.Id AS TicketDetailsId,
               CASE WHEN td.PersonId IS NULL THEN ad.Name ELSE ur.Name END AS MessageFrom,
               td.CreatedOn AS MessageTime,
               COALESCE(td.TicketConversation, '') AS Message,
               COALESCE(LENGTH(td.Attachment) > 0, 0) AS IsAttchment,
               (td.PersonId IS NOT NULL) AS IsUser,
               COALESCE(td.FileName, '') AS FileName
        FROM TicketDetails td
        LEFT JOIN Persons ur ON td.PersonId = ur.Id
        LEFT JOIN BackendPersons ad ON td.BackendPersonId = ad.Id
        WHERE td.TicketId = ${viewModel.ticketId.toLowerCase()} AND td.IsActive = 1
        ORDER BY td.CreatedOn, td.Id`);
      viewModel.ticketDetails = rows.map((r) =>
        newEditTicketDetailsViewModel({
          ticketDetailsId: String(r.TicketDetailsId), messageFrom: r.MessageFrom as string, messageTime: dbDate(r.MessageTime), message: String(r.Message),
          isAttchment: dbBool(r.IsAttchment), // sic
          isUser: dbBool(r.IsUser), fileName: String(r.FileName),
        }),
      );
    }
    return viewModel;
  }

  /** null when the message does not exist / is inactive. (FileName may be null for old attachments.) */
  async getAttachmentData(ticketDetailsId: string): Promise<EditTicketDetailsViewModel | null> {
    const model = (await this.get((t) => guidEq(t.id, ticketDetailsId) && t.isActive, eq(ticketDetails.id, ticketDetailsId.toLowerCase())))[0];
    if (!model || model.attachment === null || model.attachment === undefined) return null;
    return newEditTicketDetailsViewModel({ attachment: model.attachment, fileName: model.fileName });
  }

  /** Adds a customer message and notifies the back office with the ticket's readable number (0 if the ticket is gone). */
  async appendExistingTicket(viewModel: UpdateTicketViewModel): Promise<void> {
    const model = newTicketDetails({
      id: newGuid(), ticketId: viewModel.ticketId, personId: viewModel.personId, ticketConversation: viewModel.conversation,
      attachment: viewModel.attachmentData, fileName: isNullOrWhiteSpace(viewModel.fileName) ? null : viewModel.fileName,
    });
    await this.insert(model, viewModel.personId);
    const ticket = await this.repos.tickets.getTicketById(viewModel.ticketId);
    await this.repos.backendNotifications.insertNotification(newBackendNotifications({
      personId: viewModel.personId, region: '', personTokenId: ZERO_GUID, notificationId: String(ticket?.readableTicketId ?? 0),
      notificationMessage: 'A ticket with this number is created / updated by customer.', notificationDate: this.nowFn(), isDismissed: false, highlightColor: 1,
    }));
  }
}
