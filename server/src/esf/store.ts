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
  /** Hold the person's first fetch while SellerQI's own first fetch runs (same Amazon allowance), at most `ms`. */
  waitFirstFetch(personId: string, ms: number): Promise<void>;
  firstFetchWaiting(personId: string): Promise<boolean>;
  /** true when the person's first fetch was held (and no longer is). */
  releaseFirstFetch(personId: string): Promise<boolean>;
  /** Central fetch: the last day all of the person's data is complete, per marketplace, as eStore Factory last sent it (POST /data/state). */
  saveDataThrough(personId: string, marketplaceId: string, through: string): Promise<void>;
  dataThrough(personId: string): Promise<Record<string, string>>;
}

/** A report file eStore Factory fetched from Amazon and shares (POST /internal/v1/data/documents), waiting for the connection's next fetch run. */
export interface SharedDocument {
  documentId: string;
  type: 'orders' | 'fees';
  marketplaceId: string;
  /** the exact times eStore Factory asked Amazon for (ISO) */
  from: string;
  to: string;
  rows: number;
  /** download path under ESF_BASE_URL and its bearer token */
  path: string;
  token: string;
  expiresAt: string;
  gzip: boolean;
}

/** Shared files per connection (PersonTokens.Id), kept until used or until they expire (3 days). */
export interface SharedDocumentStore {
  addShared(personTokenId: string, doc: SharedDocument): Promise<void>;
  /** Oldest window end first. */
  sharedFor(personTokenId: string): Promise<SharedDocument[]>;
  dropShared(personTokenId: string, documentId: string): Promise<void>;
}

const SHARED_TTL_SECONDS = 3 * 86_400;
const byEnd = (a: SharedDocument, b: SharedDocument) => a.to.localeCompare(b.to);

export class RedisSharedDocumentStore implements SharedDocumentStore {
  constructor(private readonly redis: Redis, private readonly prefix = 'refunds:esf:shared:') {}
  async addShared(personTokenId: string, doc: SharedDocument) {
    const key = `${this.prefix}${id(personTokenId)}`;
    await this.redis.hset(key, doc.documentId, JSON.stringify(doc));
    await this.redis.expire(key, SHARED_TTL_SECONDS);
  }
  async sharedFor(personTokenId: string) {
    const all = await this.redis.hgetall(`${this.prefix}${id(personTokenId)}`);
    return Object.values(all).map((v) => JSON.parse(v) as SharedDocument).sort(byEnd);
  }
  async dropShared(personTokenId: string, documentId: string) { await this.redis.hdel(`${this.prefix}${id(personTokenId)}`, documentId); }
}

export class MemorySharedDocumentStore implements SharedDocumentStore {
  readonly docs = new Map<string, Map<string, SharedDocument>>();
  async addShared(personTokenId: string, doc: SharedDocument) {
    const m = this.docs.get(id(personTokenId)) ?? this.docs.set(id(personTokenId), new Map()).get(id(personTokenId))!;
    m.set(doc.documentId, doc);
  }
  async sharedFor(personTokenId: string) { return [...(this.docs.get(id(personTokenId))?.values() ?? [])].sort(byEnd); }
  async dropShared(personTokenId: string, documentId: string) { this.docs.get(id(personTokenId))?.delete(documentId); }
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
  async waitFirstFetch(personId: string, ms: number) { await this.redis.set(`${this.prefix}firstfetch:${id(personId)}`, '1', 'PX', ms); }
  async firstFetchWaiting(personId: string) { return (await this.redis.exists(`${this.prefix}firstfetch:${id(personId)}`)) === 1; }
  async releaseFirstFetch(personId: string) { return (await this.redis.del(`${this.prefix}firstfetch:${id(personId)}`)) === 1; }
  async saveDataThrough(personId: string, marketplaceId: string, through: string) { await this.redis.hset(`${this.prefix}through:${id(personId)}`, marketplaceId, through); }
  async dataThrough(personId: string) { return this.redis.hgetall(`${this.prefix}through:${id(personId)}`); }
}

export class MemoryEsfStore implements EsfStore {
  readonly states = new Map<string, EsfBillingState>();
  readonly held = new Set<string>();
  async billing(personId: string) { return this.states.get(id(personId)) ?? null; }
  async saveBilling(personId: string, state: EsfBillingState) { this.states.set(id(personId), state); }
  async hold(personId: string) { this.held.add(id(personId)); }
  async release(personId: string) { return this.held.delete(id(personId)); }
  readonly waiting = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}
  async waitFirstFetch(personId: string, ms: number) { this.waiting.set(id(personId), this.now() + ms); }
  async firstFetchWaiting(personId: string) { return (this.waiting.get(id(personId)) ?? 0) > this.now(); }
  readonly through = new Map<string, Record<string, string>>();
  async saveDataThrough(personId: string, marketplaceId: string, day: string) { this.through.set(id(personId), { ...(this.through.get(id(personId)) ?? {}), [marketplaceId]: day }); }
  async dataThrough(personId: string) { return { ...(this.through.get(id(personId)) ?? {}) }; }
  async releaseFirstFetch(personId: string) {
    const was = await this.firstFetchWaiting(personId);
    this.waiting.delete(id(personId));
    return was;
  }
}
