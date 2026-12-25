import { readFileSync } from 'node:fs';
import { getTableColumns } from 'drizzle-orm';
import type { AnyMySqlTable } from 'drizzle-orm/mysql-core';
import { describe, expect, it } from 'vitest';
import { DbUpdateError } from '../../src/db/errors.js';
import * as entities from '../../src/db/schema/entities.js';
import { tableMeta } from '../../src/db/schema/meta.js';
import * as tables from '../../src/db/schema/tables.js';
import { toSmallDateTime } from '../../src/db/sqlServerTypes.js';

const at = (iso: string) => new Date(iso);

describe('toSmallDateTime (SQL Server smalldatetime rounding)', () => {
  it.each([
    ['2026-03-04T10:00:00.000Z', '2026-03-04T10:00:00.000Z'],
    ['2026-03-04T10:00:29.999Z', '2026-03-04T10:00:00.000Z'],
    ['2026-03-04T10:00:30.000Z', '2026-03-04T10:01:00.000Z'],
    ['2026-03-04T10:59:45.000Z', '2026-03-04T11:00:00.000Z'],
    ['2026-12-31T23:59:31.000Z', '2027-01-01T00:00:00.000Z'],
  ])('%s -> %s', (input, want) => expect(toSmallDateTime(at(input)).toISOString()).toBe(want));
  it('rejects values outside 1900-01-01 .. 2079-06-06', () => {
    expect(() => toSmallDateTime(at('1899-12-31T23:59:59.000Z'))).toThrow(DbUpdateError);
    expect(() => toSmallDateTime(at('0001-01-01T00:00:00.000Z'))).toThrow(DbUpdateError);
    expect(() => toSmallDateTime(at('2079-06-06T23:59:30.000Z'))).toThrow(DbUpdateError);
    expect(toSmallDateTime(at('2079-06-06T23:59:29.000Z')).toISOString()).toBe('2079-06-06T23:59:00.000Z');
    expect(toSmallDateTime(at('1900-01-01T00:00:00.000Z')).toISOString()).toBe('1900-01-01T00:00:00.000Z');
  });
});

describe('generated entities replicate the C# models', () => {
  it('uses the C# initialisers and default(T)', () => {
    const p = entities.newPersons();
    expect(p.isClient).toBe(1); // (int)PersonsStatus.Active
    expect(p.name).toBe('');
    expect(p.countryCode).toBe(''); // string? with = string.Empty
    expect(p.password.length).toBe(0);
    expect(entities.newPersons().password).not.toBe(p.password); // a fresh Array.Empty<byte>() equivalent each time
    expect(p.id).toBe('00000000-0000-0000-0000-000000000000');
    expect(p.isActive).toBe(false);
    expect(p.createdOn.getUTCFullYear()).toBe(1);
    expect(entities.newFeeProtector().longest).toBeNull(); // double?
    expect(entities.newFeeProtector().highlightColor).toBe(0);
    expect(entities.newTickets().readableTicketId).toBeNull();
    expect(entities.newTickets().ticketSubject).toBe('');
    expect(entities.newTickets().status).toBeNull();
    expect(entities.newBackendNotifications().notificationId).toBeNull();
  });
  it('property names follow System.Text.Json camelCase (leading acronyms lower-cased)', () => {
    expect(Object.keys(entities.newBackendLostInventory())).toEqual(expect.arrayContaining(['sku', 'fnSKU', 'asin', 'caseId', 'caseLastSavedOn']));
    expect(Object.keys(entities.newShipmentItems())).toEqual(expect.arrayContaining(['sellerSKU', 'fulfillmentNetworkSKU']));
    expect(Object.keys(entities.newListingItems())).toEqual(expect.arrayContaining(['marketPlaceId', 'base64ImageUrl']));
  });
  it('init overrides win', () => expect(entities.newTickets({ ticketSubject: 'x' }).ticketSubject).toBe('x'));
});

describe('schema consistency', () => {
  const factories = Object.keys(entities).filter((k) => k.startsWith('new'));
  const lc = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

  it('has the 26 mapped tables everywhere (25 from the C# models, BackendOtherClaims added by migration 020)', () => {
    expect(factories).toHaveLength(26);
    expect(Object.keys(tableMeta)).toHaveLength(26);
    for (const f of factories) {
      const key = lc(f.slice(3));
      expect(tables).toHaveProperty(key);
      expect(tableMeta).toHaveProperty(key);
    }
  });
  it('every entity property is a table column and every table column is an entity property (BackendPersons.isAdmin is added to the entity by the generator)', () => {
    for (const f of factories) {
      const key = lc(f.slice(3));
      const cols = Object.keys(getTableColumns((tables as unknown as Record<string, AnyMySqlTable>)[key]!));
      const props = Object.keys((entities as unknown as Record<string, () => object>)[f]!());
      for (const p of props) expect(cols, `${key}.${p}`).toContain(p);
      const extra = cols.filter((c) => !props.includes(c));
      expect(extra, key).toEqual([]);
    }
  });
  it('every table stamps CreatedOn/ModifiedOn as smalldatetime and has Guid id/createdBy/modifiedBy', () => {
    for (const m of Object.values(tableMeta)) {
      expect(m.smallDateTime).toEqual(expect.arrayContaining(['createdOn', 'modifiedOn']));
      expect(m.guid).toEqual(expect.arrayContaining(['id', 'createdBy', 'modifiedBy']));
    }
    expect(tableMeta.tickets.computed).toEqual(['readableTicketId']);
    expect(tableMeta.backendLostInventory.smallDateTime).not.toContain('caseLastSavedOn'); // that one is datetime
  });
  it('limits come from the live nvarchar/varbinary sizes', () => {
    expect(tableMeta.tickets.limits).toEqual({ ticketSubject: 1000, status: 10 });
    expect(tableMeta.persons.limits).toMatchObject({ name: 200, email: 200, password: 2000 });
    expect(tableMeta.personCreditCards.limits).toHaveProperty('cardCountry', 4000); // TEXT in MySQL, still limited in code
  });
  it('the DDL has a PRIMARY KEY on Id, the case-insensitive collation and the CaseStatus index where production has it', () => {
    const ddl = readFileSync('sql/schema.mysql.sql', 'utf8');
    const creates = ddl.match(/CREATE TABLE `/g) ?? [];
    expect(creates).toHaveLength(25);
    expect(ddl.match(/PRIMARY KEY \(`Id`\)/g)).toHaveLength(25);
    expect(ddl.match(/COLLATE=utf8mb4_0900_as_ci/g)).toHaveLength(25);
    expect(ddl.match(/KEY `index_casestatus` \(`CaseStatus`\)/g)).toHaveLength(7);
    expect(ddl).toMatch(/`ReadableTicketId` INT NOT NULL AUTO_INCREMENT/);
  });
  it('every index of migration 008 (the page indexes) is in the DDL, on the same table and columns', () => {
    const ddl = readFileSync('sql/schema.mysql.sql', 'utf8');
    const migration = readFileSync('sql/migrations/008_page_indexes.sql', 'utf8');
    const calls = [...migration.matchAll(/CALL refunds_add_index\('(\w+)',\s*'(\w+)',\s*'([^']+)'\);/g)];
    expect(calls.length).toBe(41);
    for (const [, table, name, cols] of calls) {
      const body = ddl.slice(ddl.indexOf(`CREATE TABLE \`${table}\``));
      const create = body.slice(0, body.indexOf(';'));
      const expected = cols!.split(', ').map((c) => c.replace(/^(\w+)/, '`$1`')).join(', ');
      expect(create, `${table}.${name}`).toContain(`KEY \`${name}\` (${expected})`);
    }
  });
  it('seed has the 23 live AmazonRegions rows', () => {
    const seed = readFileSync('sql/seed.amazon_regions.sql', 'utf8');
    expect((seed.match(/^\('/gm) ?? []).length).toBe(23);
    expect(seed).toContain("'ATVPDKIKX0DER'");
  });
});
