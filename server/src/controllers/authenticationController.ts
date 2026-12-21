import { Router } from 'express';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { guidEq } from '../common/guid.js';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import { FormatError } from '../common/dotnetParse.js';
import { NullReferenceError } from '../common/dotnetErrors.js';
import { HttpError } from '../http/httpError.js';
import { LIMITS, enforce } from '../http/rateLimit.js';
import { isStrongPassword } from '../common/passwordRules.js';
import { action, bodyFields, bodyModel, queryRequiredString, routeString, tryParseGuid, type ActionContext } from '../http/mvc.js';
import { getInt32, getString, requirePerson, setInt32, setString } from '../http/session.js';
import {
  newCommonBooleanResult, newConsentUrlViewModel, newGenerateTokenViewModel, newLoginResultViewModel, newProfilePersonViewModel,
  type AuthenticationViewModel, type GenerateTokenViewModel, type LoginViewModel, type ProfilePersonViewModel, type RedirectRequestViewModel, type RefreshTokenViewModel,
} from '../models/viewModels.js';
import type { AppDeps } from '../http/deps.js';
import { esfLinks } from '../esf/platform.js';
import { esfSignUpGuard, markSignedOut } from '../esf/sessionRoutes.js';

/** The fixed Guid the client treats as "App Store login in progress". */
export const APP_STORE_LOGIN = '997e9c25-dbc7-4b2a-8117-7c3c80d579c0';

/** DateTime.Now.Ticks.ToString(): 100 ns ticks since 0001-01-01 of the (naive) app-local clock. */
export function dotnetTicks(naiveNow: Date): string {
  return ((BigInt(naiveNow.getTime()) + 62135596800000n) * 10000n).toString();
}

export function authenticationRoutes(d: AppDeps): Router {
  const r = Router();

  /** AuthenticationController.GenerateToken, also called directly by account/create and perform/login (PARITY-QUIRK 27). */
  async function generateToken(ctx: ActionContext, vm: GenerateTokenViewModel): Promise<string> {
    const s = ctx.session;
    const localState = getString(s, 'AppStoreLocalState') ?? '';
    if (!isNullOrWhiteSpace(localState) && localState === vm.state) {
      setString(s, 'SpApiAuthCode', vm.spApiAuthCode);
      setString(s, 'State', vm.state);
      setString(s, 'SellingPartnerId', vm.sellingPartnerId);
      setString(s, 'AppStoreLocalState', '');
      return APP_STORE_LOGIN;
    }
    const region = getString(s, 'Region') ?? '';
    const tokens = await d.lwa.getAccessToken({
      clientId: d.lwaCredentials.clientId, clientSecret: d.lwaCredentials.clientSecret, code: vm.spApiAuthCode, grantType: 'authorization_code',
    });
    const personId = tryParseGuid(getString(s, 'PersonId') ?? ZERO_GUID);
    if (personId === null) throw new FormatError('Unrecognized Guid format.');
    let client = null;
    if (!guidEq(personId, ZERO_GUID)) {
      await d.repos.personTokens.storeToken(personId, region, tokens.refreshToken, tokens.accessToken, vm.sellingPartnerId);
      await d.repos.persons.resumeFetch(personId); // a reconnect lifts the one-time cleanup's pause
      client = await d.repos.persons.getPersonById(personId);
    }
    setString(s, 'AuthenticationToken', tokens.accessToken);
    setString(s, 'AuthenticationRefreshToken', tokens.refreshToken);
    if (client) {
      await d.email.sendAccountConfirmationEmailToClient(client.name, client.email as string, vm.sellingPartnerId);
      await d.email.sendInternalEmail(client.name, client.email as string, vm.sellingPartnerId);
      await d.email.sendInternalAdminEmail(client.name, client.email as string, vm.sellingPartnerId);
    }
    return ZERO_GUID;
  }

  async function appStoreTokenFlow(ctx: ActionContext): Promise<boolean> {
    const fromAppStore = getInt32(ctx.session, 'IsFromAppStore');
    if (fromAppStore !== null && fromAppStore === 1) {
      const vm = newGenerateTokenViewModel({
        spApiAuthCode: getString(ctx.session, 'SpApiAuthCode') ?? '', state: getString(ctx.session, 'State') ?? '', sellingPartnerId: getString(ctx.session, 'SellingPartnerId') ?? '',
      });
      // the App Store values are used once (fixes PARITY-QUIRK 27: a later login replayed the spent LWA code and failed with 500)
      for (const k of ['IsFromAppStore', 'SpApiAuthCode', 'State', 'SellingPartnerId']) ctx.session[k] = undefined;
      await generateToken(ctx, vm);
      return true;
    }
    return false;
  }

  // new people sign up on eStore Factory once ESF_SELF_SERVE_CLOSED is on (403 SELF_SERVE_CLOSED with the page to go to)
  r.post('/account/create', esfSignUpGuard(d), action(async (ctx) => {
    const vm = bodyModel<AuthenticationViewModel>(ctx.req, 'AuthenticationViewModel');
    // fixes PARITY-QUIRK 25: the e-mail must have been verified with an OTP in this session, and the password must be strong
    if (typeof vm.email !== 'string' || getString(ctx.session, 'VerifiedEmail') !== vm.email.trim().toLowerCase()) {
      throw new HttpError(400, 'One or more validation errors occurred.', { email: ['The e-mail address has not been verified.'] });
    }
    if (!isStrongPassword(vm.password)) {
      throw new HttpError(400, 'One or more validation errors occurred.', { password: ['1 uppercase, 1 lowercase, 1 special char, at least 8 chars.'] });
    }
    const personId = await d.repos.persons.createSubscriberAccount(vm);
    if (!guidEq(personId, ZERO_GUID)) {
      setString(ctx.session, 'UserEmail', vm.email);
      setString(ctx.session, 'PersonId', personId);
    }
    if (await appStoreTokenFlow(ctx)) return APP_STORE_LOGIN;
    return personId;
  }));

  r.get('/account/duplicate/check', action(async (ctx) => {
    const email = queryRequiredString(ctx.req, 'email');
    return newCommonBooleanResult({ result: await d.repos.persons.checkIfAccountExists(email) });
  }));

  r.post('/perform/login', action(async (ctx) => {
    const vm = bodyModel<LoginViewModel>(ctx.req, 'LoginViewModel');
    await enforce(d.limiter, `login:${ctx.req.ip}:${String(vm.email ?? '').toLowerCase()}`, LIMITS.login);
    // AuthenticationService.PerformLogin
    let result = newLoginResultViewModel();
    const found = await d.repos.persons.performLogin(vm);
    // A data-only person (eStore Factory fetches for them; they never started Refunzo) has no Refunzo sign-in: same answer as a wrong password
    const person = found?.dataOnly ? null : found;
    // A customer eStore Factory took over signs in there (checked after the password, so this never tells whether an e-mail exists)
    if (person?.sfUserId && d.esf?.platform.sharedLogin) {
      throw new HttpError(409, 'Sign in on eStore Factory.', undefined, { code: 'USE_ESF_SIGN_IN', message: 'Your Refunzo account is now part of eStore Factory. Please sign in there.', url: d.esf.platform.signInUrl });
    }
    if (person) {
      result.personId = person.id;
      result.emailId = person.email ?? '';
      result.name = person.name;
      const tokens = await d.repos.personTokens.getTokensForPerson(person.id);
      result.tokenCount = tokens.length;
    }
    if (result.personId === ZERO_GUID || isNullOrWhiteSpace(result.emailId)) {
      result = newLoginResultViewModel();
      result.tokenCount = -1;
    } else {
      setString(ctx.session, 'UserEmail', result.emailId);
      setString(ctx.session, 'PersonId', result.personId);
    }
    if (await appStoreTokenFlow(ctx)) result.personId = APP_STORE_LOGIN;
    return result;
  }));

  /**
   * Who is logged in, so the client can restore its state after a browser refresh (new: the Blazor client kept it in memory only and lost it).
   * 401 without a session.
   */
  r.get('/session', action(async (ctx) => {
    const personId = requirePerson(ctx.session);
    // both reads at once (the tokens are only used once the person is known to be active)
    const [person, tokens] = await Promise.all([d.repos.persons.getPersonById(personId), d.repos.personTokens.getTokensForPerson(personId)]);
    if (!person || person.isActive !== true) throw new HttpError(401, 'Unauthorized');
    // people eStore Factory bills: where their card and invoices are, and whether a commission payment failed
    const esf = d.esf && person.sfUserId ? {
      ...esfLinks(d.esf.platform),
      sharedLogin: d.esf.platform.sharedLogin,
      billing: await d.esf.store.billing(personId).then((b) => (b ? { status: b.status, unpaid: b.unpaid } : { status: 'active', unpaid: [] })),
      loginSource: getString(ctx.session, 'LoginSource') ?? 'password',
    } : null;
    return { personId, name: person.name, email: person.email ?? '', tokenCount: tokens.length, esf };
  }));

  /** Ends the server session (new: the client only forgot its own state, the cookie session stayed valid for 20 minutes). */
  r.post('/logout', action((ctx) => {
    // signed in through eStore Factory: remember the person left, or its cookie would sign them straight back in
    if (ctx.req.res) markSignedOut(ctx.req, ctx.req.res);
    return new Promise<void>((done) => ctx.req.session.destroy(() => done()));
  }));

  r.get('/login/is/complete', action((ctx) => {
    const authToken = getString(ctx.session, 'AuthenticationToken') ?? '';
    const refToken = getString(ctx.session, 'AuthenticationRefreshToken') ?? '';
    return newCommonBooleanResult({ result: !isNullOrWhiteSpace(authToken) && !isNullOrWhiteSpace(refToken) });
  }));

  r.get('/consent/url', action(async (ctx) => {
    const region = queryRequiredString(ctx.req, 'region');
    setString(ctx.session, 'Region', region);
    const info = await d.repos.amazonRegions.getByRegion(region);
    // fix #52: the region's own app (AUS, GBR have their own solution ids); any other region uses the USA app as before
    const appId = { AUS: d.env.SP_APP_SOLUTION_ID_AUS, GBR: d.env.SP_APP_SOLUTION_ID_GBR }[region.trim().toUpperCase()] ?? d.env.SP_APP_SOLUTION_ID_USA;
    return newConsentUrlViewModel({ url: `${info.sellerCentralUrl}/apps/authorize/consent?application_id=${appId}` });
  }));

  r.post('/redirect/request', action((ctx) => {
    const vm = bodyModel<RedirectRequestViewModel>(ctx.req, 'RedirectRequestViewModel');
    const response = newConsentUrlViewModel();
    const personId = getString(ctx.session, 'PersonId') ?? '';
    const returnUrl = `${d.env.APP_PUBLIC_URL}/results`;
    if (isNullOrWhiteSpace(personId)) {
      setInt32(ctx.session, 'IsFromAppStore', 1);
      const localState = dotnetTicks(d.now());
      setString(ctx.session, 'AppStoreLocalState', localState);
      if (vm.amazonCallbackUrl === null || vm.amazonCallbackUrl === undefined) throw new NullReferenceError();
      if (vm.amazonCallbackUrl.includes(d.env.SP_APP_SOLUTION_ID_USA)) setString(ctx.session, 'Region', 'USA');
      else if (vm.amazonCallbackUrl.includes(d.env.SP_APP_SOLUTION_ID_AUS)) setString(ctx.session, 'Region', 'AUS');
      else if (vm.amazonCallbackUrl.includes(d.env.SP_APP_SOLUTION_ID_GBR)) setString(ctx.session, 'Region', 'GBR');
      response.url = vm.amazonCallbackUrl + `?redirect_uri=${returnUrl}&amazon_state=${vm.amazonState ?? ''}&state=${localState}`;
      return response;
    }
    response.url = (vm.amazonCallbackUrl ?? '') + `?redirect_uri=${returnUrl}&amazon_state=${vm.amazonState ?? ''}&state=${dotnetTicks(d.now())}`;
    return response;
  }));

  r.post('/generate/token', action((ctx) => generateToken(ctx, bodyModel<GenerateTokenViewModel>(ctx.req, 'GenerateTokenViewModel'))));

  /** Needs a session and only stores tokens for the session person (fixes PARITY-QUIRK 23: was open to anybody, for any person id). */
  r.post('/generate/tokenViaRefresh', action(async (ctx) => {
    const vm = bodyModel<RefreshTokenViewModel>(ctx.req, 'RefreshTokenViewModel');
    vm.personId = requirePerson(ctx.session);
    const tokens = await d.lwa.getAccessToken({
      grantType: 'refresh_token', clientId: d.lwaCredentials.clientId, clientSecret: d.lwaCredentials.clientSecret, refreshToken: vm.refreshToken,
    });
    if (!guidEq(vm.personId, ZERO_GUID)) {
      await d.repos.personTokens.storeToken(vm.personId, vm.region, tokens.refreshToken, tokens.accessToken, vm.sellingPartnerId);
      await d.repos.persons.resumeFetch(vm.personId);
    }
    return ZERO_GUID;
  }));

  // getNullSellerPartnerId is no longer an HTTP endpoint (fixes PARITY-QUIRK 23: it returned client names and e-mails to anybody);
  // the weekly job reads the repository directly.

  r.get('/person/tokens', action((ctx) => d.repos.personTokens.getTokensViewModelsForPerson(requirePerson(ctx.session))));
  r.get('/regions/all', action(() => d.repos.amazonRegions.getAllRegions()));
  r.get('/regions/one/:region', action((ctx) => d.repos.amazonRegions.getByRegion(routeString(ctx.req, 'region'))));

  r.post('/Send/ForgotPassword/Email', action(async (ctx) => {
    const email = bodyFields(ctx.req).str('email');
    await enforce(d.limiter, `mail-ip:${ctx.req.ip}`, LIMITS.sendEmailIp);
    await enforce(d.limiter, `mail:${email.toLowerCase()}`, LIMITS.sendEmail);
    // AuthenticationService.SendForgotPasswordEmail: every failure becomes `false`
    try {
      const p = await d.repos.persons.sendForgotPasswordEmail(email);
      // an eStore Factory customer resets their password there: no Refunzo code (same answer as an unknown e-mail)
      if (p?.sfUserId && d.esf?.platform.sharedLogin) return false;
      // a data-only person never gets a Refunzo password (same answer as an unknown e-mail), whatever the shared-login setting
      if (p?.dataOnly) return false;
      if (p) {
        const otp = randomOtp();
        await d.otp.store('reset', email, otp, 10 * 60_000);
        await d.email.sendPersonForgotPinEmail(p.name, p.email as string, otp);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }));

  // the first step of sign-up: once sign-up is on eStore Factory (ESF_SELF_SERVE_CLOSED) no code is mailed, the page goes there instead
  r.post('/Send/VerifyEmail', esfSignUpGuard(d), action(async (ctx) => {
    const email = bodyFields(ctx.req).str('email');
    await enforce(d.limiter, `mail-ip:${ctx.req.ip}`, LIMITS.sendEmailIp);
    await enforce(d.limiter, `mail:${email.toLowerCase()}`, LIMITS.sendEmail);
    const otp = randomOtp();
    await d.otp.store('verify', email, otp, 10 * 60_000);
    await d.email.sendVerifyEmail(email, otp);
    return true;
  }));

  r.post('/Person/VerifyEmailOTP', action(async (ctx) => {
    const body = bodyFields(ctx.req);
    const email = body.str('email');
    const otp = body.int('otp');
    await enforce(d.limiter, `otp:${ctx.req.ip}`, LIMITS.otpCheck);
    if (otp !== 0 && (await d.otp.validate('verify', email, otp))) {
      ctx.session.VerifiedEmail = email.trim().toLowerCase(); // account/create checks this
      return true;
    }
    return false;
  }));

  r.get('/get/profile', action(async (ctx) => {
    return d.repos.persons.getProfilePerson(requirePerson(ctx.session));
  }));

  r.post('/update/profile', action(async (ctx) => {
    const list = bodyModel<ProfilePersonViewModel>(ctx.req, 'ProfilePersonViewModel');
    list.id = requirePerson(ctx.session); // the session decides whose profile changes, never the body (PARITY-QUIRK 22 fixed)
    await d.repos.persons.updateProfilePerson(list);
  }));

  return r;
}

/** `new Random().Next(100000, 999999)`: 100000..999998 inclusive. */
export function randomOtp(rand: () => number = Math.random): number {
  return 100000 + Math.floor(rand() * (999999 - 100000));
}
