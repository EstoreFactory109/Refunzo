import { z } from 'zod';
import type { Repositories } from '../repositories/index.js';
import type { EsfStore } from './store.js';
import { HttpError } from '../http/httpError.js';

/**
 * Central fetch, "one last updated date": eStore Factory (SellerQI) sends the last marketplace day for which every kind of the seller's
 * data (sales and fees, Ads, refunds) is complete (POST /internal/v1/data/state, scope data:write). Kept per person and marketplace;
 * the data status eStore Factory's services page reads carries it, so all three apps say the same "data up to" day.
 */
const stateSchema = z.object({
  sfUserId: z.string().uuid(),
  marketplaceId: z.string().min(1).max(20),
  through: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).passthrough();

export async function receiveDataState(deps: { repos: Pick<Repositories, 'persons'>; store: EsfStore }, body: unknown): Promise<{ stored: boolean; reason?: string }> {
  const parsed = stateSchema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, `Invalid data state: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  const person = await deps.repos.persons.getBySfUserId(parsed.data.sfUserId);
  if (!person) return { stored: false, reason: 'no Refunzo account for this eStore Factory user' };
  await deps.store.saveDataThrough(person.id, parsed.data.marketplaceId, parsed.data.through);
  return { stored: true };
}
