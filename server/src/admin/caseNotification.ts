import { HttpError } from '../http/httpError.js';

/** The case statuses the back office offers (fix of ADMIN_QUIRKS 20: any text used to be stored). */
export const CASE_STATUSES = ['Open', 'Pending', 'Resolved'] as const;

export function assertCaseStatus(status: string | null | undefined): asserts status is (typeof CASE_STATUSES)[number] {
  if (!CASE_STATUSES.includes(status as never)) {
    throw new HttpError(400, 'One or more validation errors occurred.', { caseStatus: ['Case status must be Open, Pending or Resolved.'] });
  }
}

/**
 * The text of the client notification after an admin saved a case. Wording as in the .NET, except (ADMIN_QUIRKS 20): the refund amount has two decimals and the
 * row's currency ("You got 12.50 USD refund." instead of the raw double "12.5"), and the shipment label reads "Shipment Id" in all three texts.
 */
export function caseMessage(label: string, name: string, status: string, amount: number | null, currency: string | null | undefined): string {
  if (status === 'Open') return `A new case with this Id has been opened for ${label}: ${name}`;
  if (status === 'Resolved') return `A case with this Id is resolved for ${label}: ${name}. You got ${(amount ?? 0).toFixed(2)}${currency ? ` ${currency}` : ''} refund.`;
  return `A case with this Id is updated for ${label}: ${name}.`;
}
