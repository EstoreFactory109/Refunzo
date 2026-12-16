import { eq } from 'drizzle-orm';
import { argon2Hasher, type PasswordHasher } from '../../common/passwordHash.js';
import type { PasswordCrypto } from '../../common/encryption.js';
import { compareCulture, isNullOrWhiteSpace } from '../../common/dotnetString.js';
import { CommonRepository } from '../../db/commonRepository.js';
import { backendPersons } from '../../db/schema/tables.js';
import { tableMeta } from '../../db/schema/meta.js';
import type { BackendPersons } from '../../db/schema/entities.js';
import type { RepoDeps } from '../../repositories/support.js';
import { newAdminBackendPersonsViewModel, newAdminLoginResultViewModel, type AdminBackendPersonsViewModel, type AdminLoginResultViewModel, type AdminLoginViewModel, type AdminPasswordChangeViewModel, type AdminPasswordResetViewModel } from '../models/viewModels.js';

/**
 * BackendPersonsDatabase (the admin tool's own account list, separate from Persons).
 * Passwords: argon2id `PasswordHash`, exactly like PersonsRepository. A row that only has the old AES blob still logs in once (AES_KEY/AES_IV set)
 * and is upgraded on that login; `npm run rehash:passwords` converts all rows at once.
 */
export class BackendPersonsRepository extends CommonRepository<BackendPersons> {
  private readonly hasher: PasswordHasher;
  private readonly crypto: PasswordCrypto | undefined;

  constructor(deps: RepoDeps) {
    super(deps.db, backendPersons, tableMeta.backendPersons, { now: deps.now, rewrapUpdateRangeErrors: false });
    this.hasher = deps.passwords ?? argon2Hasher;
    this.crypto = deps.crypto;
  }

  private async passwordMatches(p: BackendPersons, typed: string): Promise<boolean> {
    if (isNullOrWhiteSpace(typed)) return false;
    if (p.passwordHash) return this.hasher.verify(p.passwordHash, typed);
    if (!this.crypto || p.password.length === 0) return false;
    const dec = this.crypto.decrypt(p.password) ?? '';
    if (isNullOrWhiteSpace(dec) || dec !== typed) return false;
    await this.setPassword(p, typed);
    return true;
  }
  private async setPassword(p: BackendPersons, password: string): Promise<void> {
    p.passwordHash = await this.hasher.hash(password);
    p.password = Buffer.alloc(0);
    await this.update(p, p.id);
  }

  /** The first row with this e-mail (case-insensitive: `Email.ToLower().Equals(email.ToLower())`). */
  private async byEmail(email: string): Promise<BackendPersons | null> {
    return (await this.get((p) => p.email.toLowerCase() === email.toLowerCase(), eq(backendPersons.email, email)))[0] ?? null;
  }

  getByPersonId(id: string): Promise<BackendPersons | null> { return this.getById(id); }

  /** eStore Factory's admin sign-in: the active admin (IsAdmin) with this e-mail, or null. */
  async getActiveAdminByEmail(email: string): Promise<BackendPersons | null> {
    const p = email ? await this.byEmail(email) : null;
    return p && p.isActive && p.isAdmin ? p : null;
  }

  /**
   * PerformLogin: a failed login answers PersonId = Guid.Empty. Fix (ADMIN_QUIRKS 1): the original never checked IsActive, so a deactivated admin
   * could still sign in; here only active accounts can.
   */
  async performLogin(vm: AdminLoginViewModel): Promise<AdminLoginResultViewModel> {
    const result = newAdminLoginResultViewModel();
    const person = await this.byEmail(vm.email);
    if (person && person.isActive && (await this.passwordMatches(person, vm.password))) {
      result.personId = person.id;
      result.email = person.email;
      result.name = person.name;
      result.isAdmin = person.isAdmin;
    }
    return result;
  }

  async changePassword(vm: AdminPasswordChangeViewModel, backendPersonId: string): Promise<boolean> {
    const existing = await this.getById(backendPersonId);
    if (existing && vm.newPassword === vm.confirmPassword && (await this.passwordMatches(existing, vm.existingPassword))) {
      await this.setPassword(existing, vm.newPassword);
      return true;
    }
    return false;
  }

  /** UpdateProfile: name and e-mail of the given (session) account. */
  async updateProfile(name: string, email: string, backendPersonId: string): Promise<boolean> {
    const existing = await this.getById(backendPersonId);
    if (!existing) return false;
    existing.name = name;
    existing.email = email;
    await this.update(existing, existing.id);
    return true;
  }

  /** SendForgotPasswordEmail: the account to mail the code to. Fix: active accounts only. */
  async sendForgotPasswordEmail(email: string): Promise<BackendPersons | null> {
    const p = await this.byEmail(email);
    return p && p.isActive ? p : null;
  }

  async resetPassword(vm: AdminPasswordResetViewModel): Promise<boolean> {
    const existing = await this.byEmail(vm.email);
    if (existing && existing.isActive && vm.newPassword === vm.confirmPassword) {
      await this.setPassword(existing, vm.newPassword);
      return true;
    }
    return false;
  }

  async checkPasswordIsCorrect(backendPersonId: string, pass: string): Promise<boolean> {
    const existing = await this.getById(backendPersonId);
    return existing ? this.passwordMatches(existing, pass) : false;
  }

  /** GetAllBackendPersons: active accounts ordered by name, then e-mail (culture order). */
  async getAllBackendPersons(): Promise<AdminBackendPersonsViewModel[]> {
    const rows = await this.get((p) => p.isActive === true, eq(backendPersons.isActive, true));
    return [...rows].sort((a, b) => compareCulture(a.name, b.name) || compareCulture(a.email, b.email))
      .map((p) => newAdminBackendPersonsViewModel({ id: p.id, name: p.name, email: p.email, isAdmin: p.isAdmin }));
  }
}
