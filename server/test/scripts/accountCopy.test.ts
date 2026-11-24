import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import type { AnyMySqlTable } from 'drizzle-orm/mysql-core';
import * as tables from '../../src/db/schema/tables.js';
import * as E from '../../src/db/schema/entities.js';
import { argon2Hasher } from '../../src/common/passwordHash.js';
import { TEST_MYSQL_URL, createTestDb, type TestDb } from '../db/testDb.js';
import { buildEntries, makeAnonymizer, parsePersonIds, runCopy, whereFor, type Source, type Where } from '../../scripts/lib/accountCopy.js';

const g = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = g(1), B = g(2), TA = g(11), TB = g(12);

/** An in-memory stand-in for the SQL Server: rows are keyed by the real column names, like the `mssql` driver returns them. */
class FakeSource implements Source {
  data = new Map<string, Record<string, unknown>[]>();
  selected: { table: string; columns: string[] }[] = [];
  add(key: keyof typeof tables, entity: object) {
    const table = (tables[key] as unknown as { [k: symbol]: unknown } & AnyMySqlTable);
    const cols = getTableColumns(table);
    const rec: Record<string, unknown> = {};
    for (const [prop, c] of Object.entries(cols)) rec[(c as { name: string }).name] = (entity as Record<string, unknown>)[prop];
    const name = buildEntries().find((e) => e.key === key)!.table;
    this.data.set(name, [...(this.data.get(name) ?? []), rec]);
  }
  private rows(t: string, w?: Where) { return (this.data.get(t) ?? []).filter((r) => !w || w.values.includes(String(r[w.column]).toLowerCase())); }
  async hasTable(t: string) { return t !== 'BackendPersonsTokensAccess' || this.hasAccessTable; }
  hasAccessTable = true;
  async count(t: string, w?: Where) { return this.rows(t, w).length; }
  async duplicateIds(t: string, w?: Where) { const ids = this.rows(t, w).map((r) => r.Id); return ids.length - new Set(ids).size; }
  async select(t: string, columns: string[], w?: Where) { this.selected.push({ table: t, columns }); return this.rows(t, w).map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))); }
}

describe('parsePersonIds / whereFor', () => {
  it('reads repeated and comma separated Ids, lower-cased, once each', () => {
    expect(parsePersonIds(['--check', `--person=${A.toUpperCase()}`, `--person=${B},${A}`])).toEqual([A, B]);
    expect(parsePersonIds(['--check'])).toEqual([]);
  });
  it('refuses anything that is not a Guid (the value ends up in SQL text)', () => {
    expect(() => parsePersonIds(["--person=x'; DROP TABLE Persons;--"])).toThrow(/Guids/);
    expect(() => parsePersonIds(['--person='])).toThrow();
  });
  it('filters Persons by Id, tables with a PersonId by PersonId, lookup tables not at all; no accounts = no filter', () => {
    const by = (t: string) => buildEntries().find((e) => e.table === t)!;
    expect(whereFor(by('Persons'), [A])).toEqual({ column: 'Id', values: [A] });
    expect(whereFor(by('BackendShipments'), [A])).toEqual({ column: 'PersonId', values: [A] });
    expect(whereFor(by('BackendPersonsTokensAccess'), [A])).toEqual({ column: 'PersonId', values: [A] });
    expect(whereFor(by('AmazonRegions'), [A])).toBeUndefined();
    expect(whereFor(by('BackendPersons'), [A])).toBeUndefined();
    expect(whereFor(by('Persons'), [])).toBeUndefined();
  });
});

describe('makeAnonymizer', () => {
  const anon = makeAnonymizer('HASH');
  it('replaces identities, tokens and Stripe ids; keeps everything else', () => {
    const p = anon('Persons', { Id: A, Name: 'Real Person', Email: 'real@x.com', MobileNumber: '555', Password: Buffer.from('aes'), IsActive: 1 });
    expect(p).toMatchObject({ Name: 'Test Client 00000001', Email: 'client-00000001@example.test', MobileNumber: '0000000000', PasswordHash: 'HASH', IsActive: 1 });
    expect((p.Password as Buffer).length).toBe(0);
    expect(anon('Persons', { Id: A, MobileNumber: null }).MobileNumber).toBeNull();
    expect(anon('PersonTokens', { Id: TA, RefreshToken: 'Atzr|real', LastAccessToken: 'Atza|real', SellerName: 'Real Seller', SellerPartnerId: 'A1REAL', Region: 'USA' }))
      .toMatchObject({ RefreshToken: '', LastAccessToken: '', SellerName: 'Test Seller 00000011', SellerPartnerId: 'TEST00000011', Region: 'USA' });
    expect(makeAnonymizer('HASH', { keepMerchantNames: true })('PersonTokens', { Id: TA, RefreshToken: 'Atzr|real', LastAccessToken: 'Atza|real', SellerName: 'Real Seller', SellerPartnerId: 'A1REAL', Region: 'USA' }))
      .toMatchObject({ RefreshToken: '', LastAccessToken: '', SellerName: 'Real Seller', SellerPartnerId: 'A1REAL', Region: 'USA' });
    expect(anon('PersonCreditCards', { Id: A, CustomerStripeId: 'cus_real', PaymentIntentId: 'pi_1', PaymentClientSecretId: 's', Last4Digits: '1234', ExpiryDate: '12/30' }))
      .toMatchObject({ CustomerStripeId: 'cus_test_00000001', PaymentIntentId: null, PaymentClientSecretId: null, Last4Digits: '4242', ExpiryDate: '12/30' });
    expect(anon('ShipmentUploads', { Id: A, OriginalFileName: 'Invoice Acme.PDF', DocumentData: Buffer.from('secret') })).toMatchObject({ OriginalFileName: 'document-00000001.PDF', DocumentData: Buffer.from('anonymized') });
    expect(anon('AllShipments', { Id: A, FromAddressName: 'Bob', FromAddressLine1: '1 Real Rd', FromAddressLine2: null, FromAddressCity: 'Paris' }))
      .toMatchObject({ FromAddressName: 'Test Warehouse', FromAddressLine1: '1 Test Street', FromAddressLine2: null, FromAddressCity: 'Paris' });
    expect(anon('BackendShipments', { Id: A, CaseId: 'C1' })).toEqual({ Id: A, CaseId: 'C1' });
  });
});

describe.skipIf(!TEST_MYSQL_URL)('runCopy into a real MySQL', () => {
  let t: TestDb;
  const src = new FakeSource();
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t?.drop(); });

  const person = (id: string, name: string, tok: string) => {
    src.add('persons', E.newPersons({ id, name, email: `${name}@real.com`, password: Buffer.from('aes-blob'), isActive: true, isClient: 1 }));
    src.add('personTokens', E.newPersonTokens({ id: tok, personId: id, region: 'USA', refreshToken: `Atzr|${name}`, lastAccessToken: 'Atza|x', sellerPartnerId: `P-${name}`, sellerName: `${name} Store` }));
    src.add('backendShipments', E.newBackendShipments({ id: g(Number(tok.slice(-2)) * 10 + 1), personId: id, personTokenId: tok.toUpperCase(), region: 'USA', shipmentId: `FBA-${name}`, expectedAmount: 5 }));
    src.add('personCreditCards', E.newPersonCreditCards({ id: g(Number(tok.slice(-2)) * 10 + 2), personId: id, customerStripeId: `cus_${name}`, last4Digits: '9999', expiryDate: '01/30' }));
    src.add('backendPersonsTokensAccess', E.newBackendPersonsTokensAccess({ id: g(Number(tok.slice(-2)) * 10 + 3), backendPersonId: g(99), personTokenId: tok, personId: id, permissionGranted: true, isActive: true }));
  };
  beforeEach(async () => {
    src.data.clear(); src.selected = []; src.hasAccessTable = true;
    src.add('amazonRegions', E.newAmazonRegions({ id: g(50), region: 'USA', visibleName: 'United States', sellerCentralUrl: 'u', apiEndpoint: 'x', marketPlaceId: 'M', requestSignedBy: 'NA' }));
    src.add('backendPersons', E.newBackendPersons({ id: g(99), name: 'Real Staff', email: 'staff@real.com', password: Buffer.from('aes'), isAdmin: true, isActive: true }));
    person(A, 'alice', TA); person(B, 'bob', TB);
    for (const e of buildEntries()) await t.pool.query(`DELETE FROM \`${e.table}\``);
  });
  const ids = async (table: string, col = 'PersonId') => ((await t.pool.query(`SELECT \`${col}\` AS v FROM \`${table}\``))[0] as { v: string }[]).map((r) => r.v).sort();
  const opts = (more: Partial<Parameters<typeof runCopy>[0]> = {}) => ({ source: src, target: t.pool as never, entries: buildEntries(), ...more });

  it('without accounts: copies everything, normalises Guids to lower case, never asks the source for PasswordHash', async () => {
    const { copied } = await runCopy(opts());
    expect(copied).toMatchObject({ Persons: 2, PersonTokens: 2, BackendShipments: 2, AmazonRegions: 1, BackendPersons: 1 });
    expect(await ids('BackendShipments', 'PersonTokenId')).toEqual([TA, TB]);
    for (const s of src.selected.filter((x) => x.table === 'Persons' || x.table === 'BackendPersons')) expect(s.columns).not.toContain('PasswordHash');
  });

  it('with one account: only its rows, plus the lookup tables whole', async () => {
    await runCopy(opts({ personIds: [A] }));
    expect(await ids('Persons', 'Id')).toEqual([A]);
    expect(await ids('PersonTokens')).toEqual([A]);
    expect(await ids('BackendShipments')).toEqual([A]);
    expect(await ids('PersonCreditCards')).toEqual([A]);
    expect(await ids('BackendPersonsTokensAccess')).toEqual([A]);
    expect(await ids('AmazonRegions', 'Region')).toEqual(['USA']);
    expect(await ids('BackendPersons', 'Id')).toEqual([g(99)]);
  });

  it('a second account is added next to the first; re-running one account replaces its rows without duplicating', async () => {
    await runCopy(opts({ personIds: [A] }));
    await runCopy(opts({ personIds: [B] }));
    await runCopy(opts({ personIds: [A] }));
    expect(await ids('Persons', 'Id')).toEqual([A, B]);
    expect(await ids('BackendShipments')).toEqual([A, B]);
  });

  it('--anonymize: nothing real is left in the copy and the test password logs in', async () => {
    await runCopy(opts({ personIds: [A], anonymize: makeAnonymizer(await argon2Hasher.hash('Local#Test1')) }));
    const [[p]] = (await t.pool.query('SELECT Name, Email, PasswordHash, Password FROM Persons')) as unknown as [{ Name: string; Email: string; PasswordHash: string; Password: Buffer }[]];
    expect(p!.Email).toBe('client-00000001@example.test');
    expect(p!.Name).toBe('Test Client 00000001');
    expect(Buffer.from(p!.Password).length).toBe(0);
    expect(await argon2Hasher.verify(p!.PasswordHash, 'Local#Test1')).toBe(true);
    const [[tok]] = (await t.pool.query('SELECT RefreshToken, SellerName, SellerPartnerId FROM PersonTokens')) as unknown as [{ RefreshToken: string; SellerName: string; SellerPartnerId: string }[]];
    expect(tok).toEqual({ RefreshToken: '', SellerName: 'Test Seller 00000011', SellerPartnerId: 'TEST00000011' });
    const [[staff]] = (await t.pool.query('SELECT Email, PasswordHash FROM BackendPersons')) as unknown as [{ Email: string; PasswordHash: string }[]];
    expect(staff!.Email).toBe('staff-00000099@example.test');
    expect(await argon2Hasher.verify(staff!.PasswordHash, 'Local#Test1')).toBe(true);
    const [[card]] = (await t.pool.query('SELECT CustomerStripeId, Last4Digits FROM PersonCreditCards')) as unknown as [{ CustomerStripeId: string; Last4Digits: string }[]];
    expect(card).toEqual({ CustomerStripeId: 'cus_test_00000112', Last4Digits: '4242' });
    expect(JSON.stringify((await t.pool.query('SELECT * FROM PersonTokens'))[0])).not.toContain('alice');
  });

  it('an unknown account stops the run before anything is written', async () => {
    await runCopy(opts({ personIds: [A] }));
    await expect(runCopy(opts({ personIds: [g(777)] }))).rejects.toThrow(/problem/);
    expect(await ids('Persons', 'Id')).toEqual([A]); // untouched
  });

  it('duplicate Ids in the source stop the run before anything is written', async () => {
    src.add('persons', E.newPersons({ id: A, name: 'twin', email: 't@x.com', password: Buffer.from('x') }));
    await expect(runCopy(opts({ personIds: [A] }))).rejects.toThrow(/problem/);
    expect(await ids('Persons', 'Id')).toEqual([]);
  });

  it('--check writes nothing', async () => {
    const lines: string[] = [];
    const r = await runCopy(opts({ personIds: [A], checkOnly: true, log: (l) => lines.push(l) }));
    expect(r.copied).toEqual({});
    expect(await ids('Persons', 'Id')).toEqual([]);
    expect(lines.join('\n')).toContain('Check passed.');
  });

  it('a table missing in the source is skipped, the rest is copied', async () => {
    src.hasAccessTable = false;
    const { copied } = await runCopy(opts({ personIds: [A] }));
    expect(copied.BackendPersonsTokensAccess).toBeUndefined();
    expect(copied.Persons).toBe(1);
  });
});
