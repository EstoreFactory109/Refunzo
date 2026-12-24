import type { ReactNode } from 'react';

export type ChipTone = 'neutral' | 'green' | 'amber' | 'red' | 'blue';

/** A small status pill with a colour dot. */
export function Chip({ tone = 'neutral', children, dot = true }: { tone?: ChipTone; children: ReactNode; dot?: boolean }) {
  return <span className={`ui-chip${tone !== 'neutral' ? ` tone-${tone}` : ''}${dot ? '' : ' tone-plain'}`}>{children}</span>;
}

/** Case status of the reconciliation rows and tickets: Open (amber), Pending (blue), Resolved (green); anything else (blank) shows as is. */
export function caseTone(status: string | null | undefined): ChipTone {
  const v = (status ?? '').trim().toLowerCase();
  return v === 'open' ? 'amber' : v === 'pending' ? 'blue' : v === 'resolved' ? 'green' : 'neutral';
}
export function CaseChip({ status }: { status: string | null | undefined }) {
  const text = (status ?? '').trim();
  return text === '' ? null : <Chip tone={caseTone(text)}>{text}</Chip>;
}

/** Ticket status: NEW (blue), OPEN (amber), CLOSED (green); anything else neutral. */
export function ticketTone(status: string | null | undefined): ChipTone {
  const v = (status ?? '').trim().toLowerCase();
  return v === 'new' ? 'blue' : v === 'open' ? 'amber' : v === 'closed' ? 'green' : 'neutral';
}
export function TicketChip({ status }: { status: string | null | undefined }) {
  const text = (status ?? '').trim();
  return text === '' ? null : <Chip tone={ticketTone(text)}>{text}</Chip>;
}

/** A claim's window status (server/src/claims/claimRules.ts CLAIM_STATUS_LABEL): Open (green), Check window (amber), Not yet (blue), Expired (red), Case filed (neutral). */
export function claimTone(status: string | null | undefined): ChipTone {
  const v = (status ?? '').trim().toLowerCase();
  return v === 'open' ? 'green' : v === 'check window' ? 'amber' : v === 'not yet' ? 'blue' : v === 'expired' ? 'red' : 'neutral';
}
export function ClaimChip({ status }: { status: string | null | undefined }) {
  const text = (status ?? '').trim();
  return text === '' ? null : <Chip tone={claimTone(text)}>{text}</Chip>;
}

/** How sure the rule behind a claim is (server/src/claims/claimRules.ts RULE_STATUS_LABEL): Confirmed (green), Secondary (blue), Estimate (amber), Unconfirmed (red). */
export function ruleTone(rule: string | null | undefined): ChipTone {
  const v = (rule ?? '').trim().toLowerCase();
  return v === 'confirmed' ? 'green' : v === 'secondary' ? 'blue' : v === 'estimate' ? 'amber' : v === 'unconfirmed' ? 'red' : 'neutral';
}
/** The rule's status, with its warning (disposals: likely denied) as a hover text and a line under it. */
export function RuleChip({ rule, note }: { rule: string | null | undefined; note?: string | null }) {
  const text = (rule ?? '').trim();
  if (text === '') return null;
  const n = (note ?? '').trim();
  return <span title={n || undefined}><Chip tone={ruleTone(text)}>{text}</Chip>{n && <div className="small text-muted">{n}</div>}</span>;
}
