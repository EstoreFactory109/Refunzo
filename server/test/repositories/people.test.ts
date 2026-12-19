import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InvalidOperationError } from '../../src/db/errors.js';
import { newPersonCreditCards, newPersonTokens, newPersons } from '../../src/db/schema/entities.js';
import { ZERO_GUID } from '../../src/db/csharpDefaults.js';
import { newAuthenticationViewModel, newLoginViewModel, newPasswordChangeViewModel, newPasswordResetViewModel, newProfilePersonViewModel } from '../../src/models/viewModels.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, crypto, U, at, uid, type Kit } from './kit.js';

describe.skipIf(!TEST_MYSQL_URL)('PersonsRepository + PersonTokensRepository (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const signup = (over = {}) => newAuthenticationViewModel({ name: "jOHN o'NEIL", email: 'John@Example.com', password: 'S3cret!', countryCode: '+1', mobileNumber: '555', ...over });
  const mkPerson = async (email: string, over = {}) => {
    const p = newPersons({ id: uid(), name: 'N', email, password: crypto.encrypt('pw-' + email), ...over });
    await k.repos.persons.insert(p, ZERO_GUID);
    return p;
  };
  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];

  describe('accounts', () => {
    it('createSubscriberAccount: title-cases the name, stores the encrypted password, stamps the zero Guid as creator', async () => {
      const id = await k.repos.persons.createSubscriberAccount(signup());
      expect(id).not.toBe(ZERO_GUID);
      const row = (await raw('SELECT * FROM Persons WHERE Id = ?', [id]))[0];
      expect(row.Name).toBe("John O'neil");
      expect(row.Email).toBe('John@Example.com'); // e-mail is stored as typed
      expect(row.IsClient).toBe(1);
      expect(row.CreatedBy).toBe(ZERO_GUID);
      expect(row.CountryCode).toBe('+1');
      expect(String(row.PasswordHash)).toMatch(/^\$argon2id\$/); // fix #21: one-way hash
      expect(Buffer.from(row.Password).length).toBe(0);
      expect(await k.repos.persons.checkPasswordIsCorrect('John@Example.com', 'S3cret!')).toBe(true);
    });

    it('createSubscriberAccount returns the zero Guid for an existing e-mail, ignoring case and trailing spaces (SQL Server `=` semantics)', async () => {
      const first = await k.repos.persons.createSubscriberAccount(signup());
      expect(first).not.toBe(ZERO_GUID);
      expect(await k.repos.persons.createSubscriberAccount(signup({ email: 'JOHN@EXAMPLE.COM' }))).toBe(ZERO_GUID);
      expect(await k.repos.persons.createSubscriberAccount(signup({ email: 'john@example.com   ' }))).toBe(ZERO_GUID);
      expect((await raw('SELECT COUNT(*) c FROM Persons'))[0].c).toBe(1);
    });

    it('checkIfAccountExists counts inactive people too', async () => {
      const p = await mkPerson('x@y.com');
      await k.repos.persons.delete(p, ZERO_GUID);
      expect(await k.repos.persons.checkIfAccountExists('X@Y.com')).toBe(true);
      expect(await k.repos.persons.checkIfAccountExists('nobody@y.com')).toBe(false);
    });

    it('performLogin: case-insensitive e-mail, exact (case-sensitive) password, inactive accounts cannot log in (fix #25)', async () => {
      const p = await mkPerson('Login@x.com', { password: crypto.encrypt('Pa$$') });
      expect((await k.repos.persons.performLogin(newLoginViewModel({ email: 'login@X.COM', password: 'Pa$$' })))?.id).toBe(p.id);
      expect(await k.repos.persons.performLogin(newLoginViewModel({ email: 'login@x.com', password: 'pa$$' }))).toBeNull();
      expect(await k.repos.persons.performLogin(newLoginViewModel({ email: 'other@x.com', password: 'Pa$$' }))).toBeNull();
      await k.repos.persons.delete(p, ZERO_GUID);
      expect(await k.repos.persons.performLogin(newLoginViewModel({ email: 'login@x.com', password: 'Pa$$' }))).toBeNull(); // fixed #25 (was: inactive people could log in)
    });

    it('an old AES password still works once and is upgraded to a hash on that login (fix #21); without the AES key it never matches', async () => {
      const p = await mkPerson('aes@x.com', { password: crypto.encrypt('Old!pass1') });
      expect(await k.repos.persons.performLogin(newLoginViewModel({ email: 'aes@x.com', password: 'wrong' }))).toBeNull();
      expect((await raw('SELECT PasswordHash h FROM Persons WHERE Id = ?', [p.id]))[0].h).toBeNull(); // a failed login does not upgrade
      expect((await k.repos.persons.performLogin(newLoginViewModel({ email: 'aes@x.com', password: 'Old!pass1' })))?.id).toBe(p.id);
      const row = (await raw('SELECT PasswordHash h, Password b FROM Persons WHERE Id = ?', [p.id]))[0];
      expect(String(row.h)).toMatch(/^\$argon2id\$/);
      expect(Buffer.from(row.b).length).toBe(0);
      const { PersonsRepository } = await import('../../src/repositories/personsRepository.js');
      const noKey = new PersonsRepository({ db: k.t.db, now: () => k.clock.now });
      await mkPerson('aes2@x.com', { password: crypto.encrypt('Old!pass1') });
      expect(await noKey.performLogin(newLoginViewModel({ email: 'aes2@x.com', password: 'Old!pass1' }))).toBeNull();
      expect((await noKey.performLogin(newLoginViewModel({ email: 'aes@x.com', password: 'Old!pass1' })))?.id).toBe(p.id); // hashed rows need no key
    });

    it('performLogin rejects a blank stored password even when the typed one is blank too', async () => {
      await mkPerson('blank@x.com', { password: crypto.encrypt('   ') });
      expect(await k.repos.persons.performLogin(newLoginViewModel({ email: 'blank@x.com', password: '   ' }))).toBeNull();
    });

    it('changePassword needs the old password and a matching confirmation; then the new one works', async () => {
      const p = await mkPerson('cp@x.com', { password: crypto.encrypt('old') });
      const vm = (o = {}) => newPasswordChangeViewModel({ existingPassword: 'old', newPassword: 'new1', confirmPassword: 'new1', ...o });
      expect(await k.repos.persons.changePassword(vm({ existingPassword: 'nope' }), 'cp@x.com')).toBe(false);
      expect(await k.repos.persons.changePassword(vm({ confirmPassword: 'different' }), 'cp@x.com')).toBe(false);
      expect(await k.repos.persons.changePassword(vm(), 'CP@x.com')).toBe(true);
      expect(await k.repos.persons.checkPasswordIsCorrect('cp@x.com', 'new1')).toBe(true);
      expect(await k.repos.persons.checkPasswordIsCorrect('cp@x.com', 'old')).toBe(false);
      expect((await raw('SELECT ModifiedBy FROM Persons WHERE Id = ?', [p.id]))[0].ModifiedBy).toBe(p.id); // stamped by the person themself
    });

    it('resetPassword does not check the old password', async () => {
      await mkPerson('rp@x.com', { password: crypto.encrypt('old') });
      expect(await k.repos.persons.resetPassword(newPasswordResetViewModel({ email: 'rp@x.com', newPassword: 'a', confirmPassword: 'b' }))).toBe(false);
      expect(await k.repos.persons.resetPassword(newPasswordResetViewModel({ email: 'rp@x.com', newPassword: 'fresh', confirmPassword: 'fresh' }))).toBe(true);
      expect(await k.repos.persons.checkPasswordIsCorrect('rp@x.com', 'fresh')).toBe(true);
      expect(await k.repos.persons.checkPasswordIsCorrect('rp@x.com', 'old')).toBe(false);
    });

    it('profile: get / update, with the original error messages', async () => {
      const p = await mkPerson('pf@x.com', { name: 'Pat' });
      expect((await k.repos.persons.getProfilePerson(p.id)).name).toBe('Pat');
      await expect(k.repos.persons.getProfilePerson(U(999))).rejects.toThrow(new InvalidOperationError('Backend person not found.'));
      await k.repos.persons.updateProfilePerson(newProfilePersonViewModel({ id: p.id, name: 'Patty', email: 'pf2@x.com' }));
      expect((await raw('SELECT Name, Email FROM Persons WHERE Id = ?', [p.id]))[0]).toMatchObject({ Name: 'Patty', Email: 'pf2@x.com' });
      await expect(k.repos.persons.updateProfilePerson(newProfilePersonViewModel({ id: U(999) }))).rejects.toThrow('Person not found.');
      await expect(k.repos.persons.updateProfilePerson(null)).rejects.toThrow(/cannot be null/);
    });

    it('sendForgotPasswordEmail', async () => {
      const p = await mkPerson('f@x.com', { password: crypto.encrypt('abc') });
      expect((await k.repos.persons.sendForgotPasswordEmail('F@X.com'))?.id).toBe(p.id);
      expect(await k.repos.persons.sendForgotPasswordEmail('zzz@x.com')).toBeNull();
    });
  });

  describe('person lists', () => {
    it('getPersonsWithoutAnyToken: active clients with no token row at all', async () => {
      const a = await mkPerson('a@x.com'); // no token
      const b = await mkPerson('b@x.com'); // has an (inactive) token: still counts as having one
      await mkPerson('c@x.com', { isClient: 2 }); // not a client
      const d = await mkPerson('d@x.com');
      await k.repos.persons.delete(d, ZERO_GUID); // inactive person
      const tk = newPersonTokens({ id: U(1), personId: b.id, region: 'USA', sellerPartnerId: 'S1' });
      await k.repos.personTokens.insert(tk, b.id);
      await k.repos.personTokens.delete(tk, b.id);
      expect((await k.repos.persons.getPersonsWithoutAnyToken()).map((p) => p.id)).toEqual([a.id]);
    });

    it('getPersonsWithoutCreditCards: blank placeholder cards (even all-space ones) count; a row per token x card pair', async () => {
      const p = await mkPerson('cc@x.com');
      const q = await mkPerson('ok@x.com');
      for (const [id, person] of [[U(1), p], [U(2), p], [U(3), q]] as const) {
        await k.repos.personTokens.insert(newPersonTokens({ id, personId: person.id, region: 'USA', sellerPartnerId: id }), person.id);
      }
      await k.repos.personCreditCards.insert(newPersonCreditCards({ id: U(10), personId: p.id, customerStripeId: 'c', last4Digits: ' ', expiryDate: ' ', paymentIntentId: ' ', paymentClientSecretId: ' ' }), p.id);
      await k.repos.personCreditCards.insert(newPersonCreditCards({ id: U(11), personId: q.id, customerStripeId: 'c', last4Digits: '4242', expiryDate: '1/2030', paymentIntentId: 'x', paymentClientSecretId: 'y' }), q.id);
      const res = await k.repos.persons.getPersonsWithoutCreditCards();
      expect(res.map((x) => x.id)).toEqual([p.id, p.id]); // two tokens x one blank card
    });

    it('getErrorPerson no longer exposes passwords (fix #21) and skips tokens whose person is missing', async () => {
      const p = await mkPerson('err@x.com', { password: crypto.encrypt('hunter2') });
      const t1 = newPersonTokens({ id: U(1), personId: p.id, region: 'USA', sellerPartnerId: 'SP1', sellerName: 'Shop' });
      const t2 = newPersonTokens({ id: U(2), personId: U(404), region: 'USA', sellerPartnerId: 'SP2' });
      const res = await k.repos.persons.getErrorPerson([t1, t2]);
      expect(res).toHaveLength(1);
      expect(res[0]).toMatchObject({ sellerPartnerId: 'SP1', sellerName: 'Shop', email: 'err@x.com', password: '' });
    });
  });

  describe('tokens', () => {
    const setCreated = (id: string, iso: string) => k.t.pool.query('UPDATE PersonTokens SET CreatedOn = ? WHERE Id = ?', [iso.replace('T', ' ').replace('Z', ''), id]);
    const startOfTodayUtc = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d; };
    const iso = (d: Date) => d.toISOString().slice(0, 19);
    const daysAgoAt = (n: number, hhmmss: string) => { const d = startOfTodayUtc(); d.setUTCDate(d.getUTCDate() - n); return `${iso(d).slice(0, 10)}T${hhmmss}`; };

    it('storeToken inserts, then updates by (person, region, sellerPartnerId) and clears IsInError', async () => {
      const p = await mkPerson('t@x.com');
      await k.repos.personTokens.storeToken(p.id, 'USA', 'r1', 'a1', 'SP');
      let rows = await raw('SELECT * FROM PersonTokens');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ RefreshToken: 'r1', LastAccessToken: 'a1', IsInError: 0, SellerPartnerId: 'SP', Region: 'USA', IsActive: 1 });
      await k.t.pool.query('UPDATE PersonTokens SET IsInError = 1');
      await k.repos.personTokens.storeToken(p.id, 'USA', 'r2', 'a2', 'SP');
      rows = await raw('SELECT * FROM PersonTokens');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ RefreshToken: 'r2', LastAccessToken: 'a2', IsInError: 0 });
      await k.repos.personTokens.storeToken(p.id, 'usa', 'r3', 'a3', 'SP'); // region compare is case-SENSITIVE (in memory) -> a second row
      await k.repos.personTokens.storeToken(p.id, 'USA', 'r4', 'a4', 'OTHER');
      expect(await raw('SELECT COUNT(*) c FROM PersonTokens')).toEqual([{ c: 3 }]);
    });

    it('retrieveRefreshToken: first token of the person+region (case-sensitive region), inactive included, else empty', async () => {
      const p = await mkPerson('t@x.com');
      await k.repos.personTokens.storeToken(p.id, 'USA', 'r1', 'a1', 'SP');
      expect(await k.repos.personTokens.retrieveRefreshToken(p.id, 'USA')).toBe('r1');
      expect(await k.repos.personTokens.retrieveRefreshToken(p.id, 'usa')).toBe('');
      expect(await k.repos.personTokens.retrieveRefreshToken(U(9), 'USA')).toBe('');
    });

    it('storeTokenInError marks the token and stamps the given user', async () => {
      const p = await mkPerson('t@x.com');
      await k.repos.personTokens.storeToken(p.id, 'USA', 'r', 'a', 'SP');
      const tok = (await k.repos.personTokens.getAllTokens())[0]!;
      await k.repos.personTokens.storeTokenInError(tok, U(77));
      expect((await raw('SELECT IsInError, ModifiedBy FROM PersonTokens'))[0]).toEqual({ IsInError: 1, ModifiedBy: U(77) });
    });

    it('getAllTokensWithoutError: SQL day-BOUNDARY rule (created yesterday 23:59 is only 1 boundary away; two days ago 23:59 counts), newest first', async () => {
      const client = await mkPerson('c@x.com');
      const nonClient = await mkPerson('n@x.com', { isClient: 2 });
      const mk = async (id: string, owner = client.id, over = {}) => { await k.repos.personTokens.insert(newPersonTokens({ id, personId: owner, region: 'USA', sellerPartnerId: id, ...over }), owner); };
      await mk(U(1)); await setCreated(U(1), daysAgoAt(2, '23:59:00')); // 2 boundaries -> in
      await mk(U(2)); await setCreated(U(2), daysAgoAt(1, '23:59:00')); // 1 boundary -> out
      await mk(U(3)); await setCreated(U(3), daysAgoAt(5, '08:00:00')); // in
      await mk(U(4), client.id, { isInError: true }); await setCreated(U(4), daysAgoAt(5, '09:00:00')); // in error -> out
      await mk(U(5), nonClient.id); await setCreated(U(5), daysAgoAt(5, '10:00:00')); // not a client -> out
      await mk(U(6)); await setCreated(U(6), daysAgoAt(9, '10:00:00')); await k.t.pool.query('UPDATE PersonTokens SET IsActive = 0 WHERE Id = ?', [U(6)]); // inactive -> out
      await mk(U(7)); await setCreated(U(7), daysAgoAt(8, '10:00:00')); // in, oldest
      expect((await k.repos.personTokens.getAllTokensWithoutError()).map((t) => t.id)).toEqual([U(1), U(3), U(7)]);
    });

    it('a person the one-time cleanup paused is not fetched, emailed or retried until resumed (FetchPausedAt)', async () => {
      const active = await mkPerson('a@x.com', { name: 'Active' });
      const paused = await mkPerson('p@x.com', { name: 'Paused' });
      const mk = async (id: string, owner: string, inError = false) => {
        await k.repos.personTokens.insert(newPersonTokens({ id, personId: owner, region: 'USA', sellerPartnerId: id, isInError: inError }), owner);
        await k.t.pool.query('UPDATE PersonTokens SET CreatedOn = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 DAY) WHERE Id = ?', [id]);
      };
      await mk(U(1), active.id); await mk(U(2), paused.id); await mk(U(3), active.id, true); await mk(U(4), paused.id, true);
      await k.t.pool.query('UPDATE Persons SET FetchPausedAt = UTC_TIMESTAMP() WHERE Id = ?', [paused.id]);
      expect((await k.repos.personTokens.getAllTokensWithoutError()).map((t) => t.id)).toEqual([U(1)]);
      expect((await k.repos.personTokens.getAllTokensWithError()).map((t) => t.id)).toEqual([U(3)]);
      expect((await k.repos.personTokens.getAllErrorTokensForEmail()).map((t) => t.id)).toEqual([U(3)]);

      expect(await k.repos.persons.resumeFetch(paused.id.toUpperCase())).toBe(true);
      expect(await k.repos.persons.resumeFetch(paused.id)).toBe(false); // not paused any more
      expect((await k.repos.personTokens.getAllTokensWithoutError()).map((t) => t.id).sort()).toEqual([U(1), U(2)]);
    });

    it('setServed: served lifts a pause and keeps the first stamp; not served only removes the mark', async () => {
      const p = await mkPerson('s@x.com');
      await k.t.pool.query('UPDATE Persons SET FetchPausedAt = UTC_TIMESTAMP() WHERE Id = ?', [p.id]);
      expect(await k.repos.persons.setServed(p.id, true)).toBe(true);
      const [first] = await raw('SELECT FetchPausedAt, EsfServedAt FROM Persons WHERE Id = ?', [p.id]);
      expect(first.FetchPausedAt).toBeNull();
      expect(first.EsfServedAt).not.toBeNull();
      expect(await k.repos.persons.setServed(p.id, true)).toBe(false); // already served, nothing to change
      expect(await k.repos.persons.setServed(p.id, false)).toBe(true);
      const [after] = await raw('SELECT FetchPausedAt, EsfServedAt FROM Persons WHERE Id = ?', [p.id]);
      expect(after).toEqual({ FetchPausedAt: null, EsfServedAt: null }); // never paused by losing the mark
      expect(await k.repos.persons.setServed(p.id, false)).toBe(false);
    });

    it('getNewClientTokens: created within one day boundary either way', async () => {
      const client = await mkPerson('c@x.com');
      const mk = async (id: string) => { await k.repos.personTokens.insert(newPersonTokens({ id, personId: client.id, region: 'USA', sellerPartnerId: id }), client.id); };
      await mk(U(1)); await setCreated(U(1), daysAgoAt(0, '00:00:01'));
      await mk(U(2)); await setCreated(U(2), daysAgoAt(1, '23:00:00'));
      await mk(U(3)); await setCreated(U(3), daysAgoAt(2, '23:59:59')); // 2 boundaries -> out
      expect((await k.repos.personTokens.getNewClientTokens()).map((t) => t.id).sort()).toEqual([U(1), U(2)]);
    });

    it('getAllTokensWithError and getAllErrorTokensForEmail: same calendar-day rule on the DB clock (fix #41 #42)', async () => {
      const client = await mkPerson('c@x.com', { name: 'Client Name' });
      const mk = async (id: string, daysAgo: number, inError = true) => {
        await k.repos.personTokens.insert(newPersonTokens({ id, personId: client.id, region: 'USA', sellerPartnerId: id, isInError: inError }), client.id);
        await k.t.pool.query('UPDATE PersonTokens SET CreatedOn = DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) WHERE Id = ?', [daysAgo, id]);
      };
      await mk(U(1), 2);
      await mk(U(2), 1); // too new
      await mk(U(3), 9);
      await mk(U(4), 9, false); // not in error
      expect((await k.repos.personTokens.getAllTokensWithError()).map((t) => t.id)).toEqual([U(1), U(3)]);
      const forEmail = await k.repos.personTokens.getAllErrorTokensForEmail(); // used to always throw
      expect(forEmail.map((t) => [t.id, t.personName])).toEqual([[U(1), 'Client Name'], [U(3), 'Client Name']]);
    });

    it('getTokensForPerson / view models / saveSellerName (stamped with the zero Guid)', async () => {
      const p = await mkPerson('t@x.com');
      await k.repos.personTokens.storeToken(p.id, 'USA', 'r', 'a', 'SP');
      const tok = (await k.repos.personTokens.getTokensForPerson(p.id))[0]!;
      expect((await k.repos.personTokens.getTokensViewModelsForPerson(p.id))[0]).toMatchObject({ id: tok.id, region: 'USA', sellerPartnerId: 'SP', sellerName: '', isInError: false });
      await k.repos.personTokens.saveSellerName(tok.id, 'My Shop');
      expect((await raw('SELECT SellerName, ModifiedBy FROM PersonTokens'))[0]).toEqual({ SellerName: 'My Shop', ModifiedBy: ZERO_GUID });
    });

    it('getNullSellerPartnerId: people without any token, newest person first', async () => {
      const a = await mkPerson('a@x.com'); await k.t.pool.query('UPDATE Persons SET CreatedOn = ? WHERE Id = ?', ['2026-01-01 00:00:00', a.id]);
      const b = await mkPerson('b@x.com'); await k.t.pool.query('UPDATE Persons SET CreatedOn = ? WHERE Id = ?', ['2026-02-01 00:00:00', b.id]);
      const c = await mkPerson('c@x.com');
      await k.repos.personTokens.storeToken(c.id, 'USA', 'r', 'a', 'SP'); // has a token with a partner id -> excluded
      const res = await k.repos.personTokens.getNullSellerPartnerId();
      expect(res.map((r) => r.email)).toEqual(['b@x.com', 'a@x.com']);
      expect(res[0]).toMatchObject({ sellerPartnerId: null, sellerName: null, name: 'N' });
    });
  });
});
