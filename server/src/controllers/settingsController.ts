import { Router } from 'express';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import { FormatError } from '../common/dotnetParse.js';
import { action, bodyFields, bodyModel } from '../http/mvc.js';
import { LIMITS, enforce } from '../http/rateLimit.js';
import { isStrongPassword } from '../common/passwordRules.js';
import { getString, requirePerson, setString } from '../http/session.js';
import {
  newCommonBooleanResult, newPaymentIntentCreateResponse,
  type PasswordChangeViewModel, type PasswordResetViewModel, type PaymentIntentCreateRequest, type StoreCreditCardRequest,
} from '../models/viewModels.js';
import type { AppDeps } from '../http/deps.js';
import { esfCardGuard } from '../esf/sessionRoutes.js';

/** Convert.FromBase64String: whitespace is ignored, padding is mandatory, anything else throws FormatException. */
export function fromBase64Strict(s: string): Buffer {
  const t = s.replace(/[ \t\r\n]/g, '');
  if (t.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(t)) throw new FormatError('The input is not a valid Base-64 string.');
  return Buffer.from(t, 'base64');
}

export function settingsRoutes(d: AppDeps): Router {
  const r = Router();

  /** POST with the password in the JSON body (was a GET with a base64 query value: PARITY-QUIRK 24 fixed). */
  r.post('/password/correct', action(async (ctx) => {
    const pass = bodyFields(ctx.req).str('password');
    const result = newCommonBooleanResult();
    const userEmail = getString(ctx.session, 'UserEmail') ?? '';
    result.result = !isNullOrWhiteSpace(userEmail) ? await d.repos.persons.checkPasswordIsCorrect(userEmail, pass) : false;
    return result;
  }));

  r.post('/change/password', action(async (ctx) => {
    const vm = bodyModel<PasswordChangeViewModel>(ctx.req, 'PasswordChangeViewModel');
    const result = newCommonBooleanResult();
    if (!isStrongPassword(vm.newPassword)) return result; // false, like a wrong current password (rule enforced server-side: PARITY-QUIRK 25 fixed)
    const userEmail = getString(ctx.session, 'UserEmail') ?? '';
    result.result = !isNullOrWhiteSpace(userEmail) ? await d.repos.persons.changePassword(vm, userEmail) : false;
    return result;
  }));

  /**
   * Forgot-password reset. Fixes PARITY-QUIRK 26: new and confirm password are compared (and the password rule checked) BEFORE the OTP is used up,
   * and only a reset code works here (not an e-mail verification code).
   */
  r.post('/reset/password', action(async (ctx) => {
    const vm = bodyModel<PasswordResetViewModel>(ctx.req, 'PasswordResetViewModel');
    const result = newCommonBooleanResult();
    await enforce(d.limiter, `otp:${ctx.req.ip}`, LIMITS.otpCheck);
    if (vm.email != null && vm.otp !== 0 && vm.newPassword != null && vm.confirmPassword != null
      && vm.newPassword === vm.confirmPassword && isStrongPassword(vm.newPassword)) {
      result.result = (await d.otp.validate('reset', vm.email, vm.otp)) ? await d.repos.persons.resetPassword(vm) : false;
    } else result.result = false;
    return result;
  }));

  r.get('/person/cards', action((ctx) => d.repos.personCreditCards.getAllPersonCards(requirePerson(ctx.session))));

  // people eStore Factory bills keep their card on eStore Factory (409 CARD_AT_ESF with the page to go to)
  r.post(['/create/payment/intent', '/store/credit/card'], esfCardGuard(d));

  r.post('/create/payment/intent', action(async (ctx) => {
    bodyModel<PaymentIntentCreateRequest>(ctx.req, 'PaymentIntentCreateRequest'); // bound (and validated) but otherwise ignored
    const personId = requirePerson(ctx.session);
    const customerId = await d.repos.personCreditCards.getCustomerIdFromPerson(personId);
    setString(ctx.session, 'StripeCustomerId', customerId);
    const pi = await d.stripe.createPaymentIntent(customerId);
    return newPaymentIntentCreateResponse({ clientSecret: pi.clientSecret as string });
  }));

  r.post('/store/credit/card', action(async (ctx) => {
    const request = bodyModel<StoreCreditCardRequest>(ctx.req, 'StoreCreditCardRequest');
    const personId = requirePerson(ctx.session);
    const customerId = getString(ctx.session, 'StripeCustomerId') ?? '';
    request.personId = personId;
    request.customerId = customerId;
    if (!isNullOrWhiteSpace(customerId)) {
      await d.repos.personCreditCards.storeCreditCard(request);
      await d.email.sendEmailAfterCCConnected(request.personId);
    }
  }));

  return r;
}
