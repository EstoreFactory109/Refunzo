import { createPasswordCrypto } from '../../src/common/encryption.js';
import type { AnyMySqlTable } from 'drizzle-orm/mysql-core';
import { CommonRepository, type BaseEntity } from '../../src/db/commonRepository.js';
import * as tables from '../../src/db/schema/tables.js';
import { tableMeta } from '../../src/db/schema/meta.js';
import { Repositories, type ImageStore, type StripeGateway, type StripePaymentMethod } from '../../src/repositories/index.js';
import { createTestDb, type TestDb } from '../db/testDb.js';

export const KEY = 'TEST-KEY-0123456789-abcdefghijklmnop'; // throw-away constants (same as the crypto golden vectors), not production
export const IV = 'TEST-IV-0123456789-abcdefghijklmnop';
export const crypto = createPasswordCrypto(KEY, IV);

export const U = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
let seq = 5000;
/** A fresh, valid test Guid. */
export const uid = () => U(seq++);
export const at = (iso: string) => new Date(iso);

export class FakeImages implements ImageStore {
  downloads: string[] = [];
  saved = new Map<string, Buffer>();
  failing = new Set<string>();
  reset() { this.downloads = []; this.saved.clear(); this.failing.clear(); }
  async download(url: string) {
    this.downloads.push(url);
    if (this.failing.has(url)) throw new Error('HttpRequestException: 404');
    return Buffer.from('img:' + url);
  }
  async read(name: string) {
    return this.saved.get(name) ?? null;
  }
  async writeText(name: string, content: string) {
    this.saved.set(name, Buffer.from(content, 'utf8'));
  }
  async saveNew(name: string, bytes: Buffer) {
    if (this.saved.has(name)) throw new Error('IOException: file exists');
    this.saved.set(name, bytes);
  }
}

export interface Kit {
  t: TestDb;
  images: FakeImages;
  repos: Repositories;
  clock: { now: Date };
  stripe: FakeStripe;
  /** Generic repository for a table that has no dedicated repository yet. */
  generic<T extends BaseEntity>(table: keyof typeof tableMeta): CommonRepository<T>;
  reset(): Promise<void>;
}

export class FakeStripe implements StripeGateway {
  reset() { this.customersCreated = []; this.attached = []; this.methods.clear(); this.intents.clear(); }
  customersCreated: { name: string; email: string; description: string }[] = [];
  attached: { pm: string | null; customer: string }[] = [];
  methods = new Map<string, StripePaymentMethod>();
  intents = new Map<string, string | null>();
  async createCustomer(opts: { name: string; email: string; description: string }) {
    this.customersCreated.push(opts);
    return { id: `cus_${this.customersCreated.length}` };
  }
  async getPaymentIntent(id: string) {
    return { paymentMethodId: this.intents.get(id) ?? null };
  }
  async getPaymentMethod(id: string) {
    return this.methods.get(id) ?? null;
  }
  async attachPaymentMethod(pm: string | null, customer: string) {
    this.attached.push({ pm, customer });
  }
}

export async function createKit(): Promise<Kit> {
  const t = await createTestDb();
  const clock = { now: at('2026-03-04T10:00:31.000Z') };
  const stripe = new FakeStripe();
  const images = new FakeImages();
  const repos = new Repositories({ db: t.db, crypto, now: () => clock.now, stripe, images });
  return {
    t, repos, clock, stripe, images,
    generic: <T extends BaseEntity>(table: keyof typeof tableMeta) =>
      new CommonRepository<T>(t.db, (tables as unknown as Record<string, AnyMySqlTable>)[table]!, tableMeta[table], { now: () => clock.now }),
    async reset() {
      for (const name of Object.keys(tableMeta)) await t.pool.query(`DELETE FROM \`${(tableMeta as Record<string, { table: string }>)[name]!.table}\``);
      for (const table of ['FetchRuns', 'FetchTasks', 'ReportRequests', 'SellerAccess', 'SalesDaily', 'EsfReportSets', 'EsfReportRows', 'ProductCosts', 'RemovalOrders', 'RemovalProblems', 'RemovalProblemPhotos', 'ReturnEvents', 'BackendOtherClaims']) await t.pool.query(`DELETE FROM \`${table}\``);
      clock.now = at('2026-03-04T10:00:31.000Z');
      stripe.reset();
      images.reset();
    },
  };
}
