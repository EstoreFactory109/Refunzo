import { Router } from 'express';
import { ZERO_GUID } from '../../db/csharpDefaults.js';
import { isNullOrWhiteSpace } from '../../common/dotnetString.js';
import { isStrongPassword } from '../../common/passwordRules.js';
import { HttpError } from '../../http/httpError.js';
import { LIMITS, enforce } from '../../http/rateLimit.js';
import { action, bodyFields, bodyList, bodyModel } from '../../http/mvc.js';
import { requireAdmin, requireSuperAdmin, setInt32, setString } from '../../http/session.js';
import { randomOtp } from '../../controllers/authenticationController.js';
import { tryParseGuid } from '../../common/guid.js';
import {
  newAdminBackendPersonsViewModel, newAdminCommonBooleanResult,
  type AdminBackendPersonsTokenAccessViewModel, type AdminBackendPersonsViewModel, type AdminLoginViewModel, type AdminPasswordChangeViewModel, type AdminPasswordResetViewModel,
} from '../models/viewModels.js';
import type { AdminDeps } from '../deps.js';

/** AuthenticationController of eStore.Refunds.Backend (`/admin/api/Authentication/...`). */
export function adminAuthenticationRoutes(d: AdminDeps): Router {
  const r = Router();
  const people = d.admin.backendPersons;

  r.post('/perform/login', action(async (ctx) => {
    const vm = bodyModel<AdminLoginViewModel>(ctx.req, 'AdminLoginViewModel');
    await enforce(d.limiter, `admin-login:${ctx.req.ip}:${String(vm.email ?? '').toLowerCase()}`, LIMITS.login);
    const result = await people.performLogin(vm);
    if (result.personId !== ZERO_GUID) {
      // a new session id at sign-in (no session fixation); IsAdmin is kept server-side
      await new Promise<void>((done, fail) => ctx.req.session.regenerate((e: unknown) => (e ? fail(e as Error) : done())));
      setString(ctx.session, 'AdminId', result.personId);
      setInt32(ctx.session, 'AdminIsAdmin', result.isAdmin ? 1 : 0);
    }
    return result;
  }));

  /** Who is signed in, so the UI can restore its state after a browser refresh (new: the Blazor client kept it in memory and lost it). 401 without a session. */
  r.get('/session', action(async (ctx) => {
    const id = requireAdmin(ctx.session);
    const p = await people.getByPersonId(id);
    if (!p || !p.isActive) throw new HttpError(401, 'Unauthorized');
    return { personId: p.id, name: p.name, email: p.email, isAdmin: p.isAdmin };
  }));

  r.post('/logout', action((ctx) => new Promise<void>((done) => ctx.req.session.destroy(() => done()))));

  r.post('/change/password', action(async (ctx) => {
    const vm = bodyModel<AdminPasswordChangeViewModel>(ctx.req, 'AdminPasswordChangeViewModel');
    const id = requireAdmin(ctx.session);
    const result = newAdminCommonBooleanResult();
    if (!isStrongPassword(vm.newPassword)) return result; // the same server-side rule as the customer app
    result.result = await people.changePassword(vm, id);
    return result;
  }));

  /**
   * Forgot password: POST (was a GET), rate-limited. Always answers true (fix ADMIN_QUIRKS 6: "false" for an unknown e-mail told anybody which admin e-mails exist);
   * only a real active account gets a code.
   */
  r.post('/Send/ForgotPassword/Email', action(async (ctx) => {
    const email = bodyFields(ctx.req).str('email');
    await enforce(d.limiter, `admin-mail-ip:${ctx.req.ip}`, LIMITS.sendEmailIp);
    await enforce(d.limiter, `admin-mail:${email.toLowerCase()}`, LIMITS.sendEmail);
    try {
      const p = await people.sendForgotPasswordEmail(email);
      if (p) {
        const otp = randomOtp();
        await d.otp.store('admin-reset', email, otp, 10 * 60_000);
        await d.email.sendPersonForgotPinEmail(p.name, p.email, otp);
      }
    } catch (e) {
      console.error('admin forgot-password failed', e); // logged; the answer stays the same
    }
    return true;
  }));

  r.post('/reset/password', action(async (ctx) => {
    const vm = bodyModel<AdminPasswordResetViewModel>(ctx.req, 'AdminPasswordResetViewModel');
    const result = newAdminCommonBooleanResult();
    await enforce(d.limiter, `admin-otp:${ctx.req.ip}`, LIMITS.otpCheck);
    if (vm.email != null && vm.otp !== 0 && vm.newPassword != null && vm.confirmPassword != null
      && vm.newPassword === vm.confirmPassword && isStrongPassword(vm.newPassword)) {
      result.result = (await d.otp.validate('admin-reset', vm.email, vm.otp)) ? await people.resetPassword(vm) : false;
    }
    return result;
  }));

  /** POST with the password in the body (was a GET with the password in the URL). */
  r.post('/password/correct', action(async (ctx) => {
    const id = requireAdmin(ctx.session);
    const pass = bodyFields(ctx.req).str('password');
    return newAdminCommonBooleanResult({ result: await people.checkPasswordIsCorrect(id, pass) });
  }));

  /** The grants of one backend person. IsAdmin only (the page is menu-hidden for others; the original let anyone call it). */
  r.get('/token/access', action(async (ctx) => {
    requireSuperAdmin(ctx.session);
    const id = tryParseGuid(String(ctx.req.query.backendPersonId ?? ''));
    if (id === null) throw new HttpError(400, 'One or more validation errors occurred.', { backendPersonId: ['The value is not valid.'] });
    return d.admin.backendPersonsTokenAccess.getAllTokenAccesses(id);
  }));

  r.post('/token/save/access', action(async (ctx) => {
    const id = requireSuperAdmin(ctx.session);
    await d.admin.backendPersonsTokenAccess.storeAccessTokens(bodyList<AdminBackendPersonsTokenAccessViewModel>(ctx.req, 'AdminBackendPersonsTokenAccessViewModel'), id);
  }));

  r.get('/get/profile', action(async (ctx) => {
    const id = requireAdmin(ctx.session);
    const p = await people.getByPersonId(id);
    return p ? newAdminBackendPersonsViewModel({ id: p.id, name: p.name, email: p.email, isAdmin: p.isAdmin }) : newAdminBackendPersonsViewModel();
  }));

  /** Updates the SIGNED-IN account (fix, ADMIN_QUIRKS 4: the original took the id from the body, so any admin could rewrite another admin's e-mail). */
  r.post('/update/profile', action(async (ctx) => {
    const id = requireAdmin(ctx.session);
    const vm = bodyModel<AdminBackendPersonsViewModel>(ctx.req, 'AdminBackendPersonsViewModel');
    if (isNullOrWhiteSpace(vm.name) || isNullOrWhiteSpace(vm.email)) throw new HttpError(400, 'One or more validation errors occurred.', { name: ['Name and e-mail are required.'] });
    await people.updateProfile(vm.name, vm.email, id);
  }));

  return r;
}
