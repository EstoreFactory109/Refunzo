import type { SQL } from 'drizzle-orm';
import type { PasswordCrypto } from '../common/encryption.js';
import type { PasswordHasher } from '../common/passwordHash.js';
import type { Db } from '../db/connection.js';

/** Everything the repositories need from the outside world. */
export interface RepoDeps {
  db: Db;
  /** AES decryption of passwords that have not been re-hashed yet (fix #21). Optional: without it such passwords simply do not match. */
  crypto?: PasswordCrypto;
  /** Password hashing; defaults to argon2id. */
  passwords?: PasswordHasher;
  /** Clock override (tests). Defaults to DateTime.Now in APP_TZ. */
  now?: () => Date;
  stripe?: StripeGateway;
  /** Listing-image download + file storage (ListingItemsDatabase). */
  images?: ImageStore;
}

/** HttpClient.GetByteArrayAsync + FileStream(FileMode.CreateNew) for listing images. */
export interface ImageStore {
  /** Throws (HttpRequestError) on a non-success status, like GetByteArrayAsync. */
  download(url: string): Promise<Buffer>;
  /** FileMode.CreateNew: throws when the file already exists. `relativeFileName` is relative to the image folder (e.g. `<guid>.jpg`). */
  saveNew(relativeFileName: string, bytes: Buffer): Promise<void>;
  /** FileMode.OpenOrCreate + StreamWriter (UTF-8, no BOM): writes a text file, replacing an existing one of the same name. */
  writeText(relativeFileName: string, content: string): Promise<void>;
  /** The bytes of a stored file, or null when it does not exist. */
  read(relativeFileName: string): Promise<Buffer | null>;
}

/** The Stripe calls the data layer makes (Stripe.net CustomerService / PaymentIntentService / PaymentMethodService). */
export interface StripePaymentMethod {
  type: string;
  card?: { last4: string; expMonth: number; expYear: number; brand: string; country: string | null } | null;
  usBankAccount?: { last4: string; accountType: string | null; bankName: string | null } | null;
}
export interface StripeGateway {
  createCustomer(opts: { name: string; email: string; description: string }): Promise<{ id: string } | null>;
  getPaymentIntent(id: string): Promise<{ paymentMethodId: string | null }>;
  getPaymentMethod(id: string): Promise<StripePaymentMethod | null>;
  attachPaymentMethod(paymentMethodId: string | null, customerId: string): Promise<void>;
}

/** Run a raw SQL statement and return its rows. mysql2 hands DATETIME back as 'YYYY-MM-DD HH:MM:SS[.fff]' text and DECIMAL as text: see dbDate / dbNum. */
export async function rawRows<T = Record<string, unknown>>(db: Db, query: SQL): Promise<T[]> {
  const res = (await db.execute(query)) as unknown;
  return (Array.isArray(res) ? res[0] : res) as T[];
}

/** DATETIME text -> naive Date (UTC fields hold the wall clock). */
export function dbDate(v: unknown): Date {
  if (v instanceof Date) return v;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(String(v));
  if (!m) throw new Error(`Unexpected DATETIME value: ${String(v)}`);
  const d = new Date(0);
  d.setUTCFullYear(+m[1]!, +m[2]! - 1, +m[3]!);
  d.setUTCHours(+m[4]!, +m[5]!, +m[6]!, Number(((m[7] ?? '') + '000').slice(0, 3)));
  return d;
}
export const dbNum = (v: unknown): number => Number(v);
export const dbBool = (v: unknown): boolean => Number(v) !== 0;
