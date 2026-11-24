import { guidEq } from '../common/guid.js';
import type { Repositories } from '../repositories/index.js';
import { HttpError } from './httpError.js';

/**
 * Ownership checks for ids that arrive in a route or body (fixes PARITY-QUIRK 22: the original acted on any id it was given).
 * Something that does not exist, is inactive, or belongs to another person answers 404, so ids of other tenants cannot be probed.
 */
export type Owned = 'shipmentItem' | 'allShipment' | 'shipmentUpload' | 'ticket' | 'ticketDetail' | 'report' | 'notification' | 'feeProtector';

export async function ownerOf(repos: Repositories, kind: Owned, id: string): Promise<string | null> {
  switch (kind) {
    case 'shipmentItem': return (await repos.shipmentItems.getById(id))?.personId ?? null;
    case 'allShipment': return (await repos.allShipments.getById(id))?.personId ?? null;
    case 'shipmentUpload': return (await repos.shipmentUploads.getById(id))?.personId ?? null;
    case 'ticket': return (await repos.tickets.getById(id))?.personId ?? null;
    case 'ticketDetail': {
      const detail = await repos.ticketDetails.getById(id);
      return detail ? ((await repos.tickets.getById(detail.ticketId))?.personId ?? null) : null;
    }
    case 'report': return (await repos.reports.getById(id))?.personId ?? null;
    case 'notification': return (await repos.notifications.getById(id))?.personId ?? null;
    case 'feeProtector': return (await repos.feeProtector.getById(id))?.personId ?? null;
  }
}

export async function assertOwns(repos: Repositories, kind: Owned, id: string, personId: string): Promise<void> {
  const owner = await ownerOf(repos, kind, id);
  if (owner === null || !guidEq(owner, personId)) throw new HttpError(404, 'Not Found');
}
