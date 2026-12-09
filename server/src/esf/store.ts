import type { Redis } from 'ioredis';

/** What eStore Factory last said about a person's commission payments (POST /internal/v1/billing-state). */
export interface EsfBillingState {
  seq: number;
  status: 'active' | 'payment_failed';
  unpaid: { invoiceId: string; period: string; currency: string; amount: number; hostedUrl: string | null; lastError: string | null }[];
  receivedAt: string;
}

/**
 * Small pieces of eStore Factory state that need no table: the last billing state per person (shown in the app, and its `seq` keeps an
 * older message from overwriting a newer one), and who eStore Factory paused (IsClient 1 -> 2), so only those are resumed when paid.
 */
export interface EsfStore {
  billing(personId: string): Promise<EsfBillingState | null>;
  saveBilling(personId: string, state: EsfBillingState): Promise<void>;
  hold(personId: string): Promise<void>;
  /** true when the person was on hold (and no longer is). */
  release(personId: string): Promise<boolean>;
}

const id = (personId: string) => personId.toLowerCase();

export class RedisEsfStore implements EsfStore {
  constructor(private readonly redis: Redis, private readonly prefix = 'refunds:esf:') {}
  async billing(personId: string) {
    const raw = await this.redis.get(`${this.prefix}billing:${id(personId)}`);
    return raw ? JSON.parse(raw) as EsfBillingState : null;
  }
  async saveBilling(personId: string, state: EsfBillingState) {
    await this.redis.set(`${this.prefix}billing:${id(personId)}`, JSON.stringify(state));
  }
  async hold(personId: string) { await this.redis.sadd(`${this.prefix}held`, id(personId)); }
  async release(personId: string) { return (await this.redis.srem(`${this.prefix}held`, id(personId))) === 1; }
}

export class MemoryEsfStore implements EsfStore {
  readonly states = new Map<string, EsfBillingState>();
  readonly held = new Set<string>();
  async billing(personId: string) { return this.states.get(id(personId)) ?? null; }
  async saveBilling(personId: string, state: EsfBillingState) { this.states.set(id(personId), state); }
  async hold(personId: string) { this.held.add(id(personId)); }
  async release(personId: string) { return this.held.delete(id(personId)); }
}
