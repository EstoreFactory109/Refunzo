/**
 * Common login: a person signed in on eStore Factory carries the cookie esf_at (RS256, shared parent domain). The Refunzo client calls
 * POST /app/api/esf/session when it has no Refunzo session; this turns a valid esf_at into the usual Refunzo session (PersonId,
 * UserEmail), for the person eStore Factory provisioned (Persons.SfUserId).
 *
 * Signing out of Refunzo sets rfz_signed_out, so the next page load does not sign the person straight back in; only an explicit
 * "Continue with eStore Factory" (explicit: true) does, and clears it.
 *
 * Errors (JSON { code, message, signInUrl, refreshUrl, forgotUrl, servicesUrl, accountUrl, logoutUrl }): ESF_DISABLED 404, ESF_FORBIDDEN_ORIGIN 403, ESF_SIGNED_OUT 401, ESF_NO_SESSION 401 (no or expired
 * esf_at: the client may refresh it on eStore Factory and retry), ESF_UNAVAILABLE 503, ESF_NOT_PROVISIONED 404 (eStore Factory has not
 * created the person here yet), ESF_NOT_ALLOWED 403 (deactivated).
 */
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { AppDeps } from '../http/deps.js';
import { getString, sessionOf, setString } from '../http/session.js';
import { EsfAuthError } from './esfAuth.js';
import { esfLinks } from './platform.js';

export const ESF_COOKIE = 'esf_at';
export const ESF_SIGNED_OUT_COOKIE = 'rfz_signed_out';
/** Session value: how the person signed in ('esf' = through eStore Factory). */
export const LOGIN_SOURCE = 'LoginSource';

export function cookieOf(req: Request, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) {
      try { return decodeURIComponent(part.slice(at + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

const fail = (res: Response, status: number, code: string, message: string) => {
  res.status(status).json({ code, message, ...(res.locals.esfUrls as Record<string, string> | undefined) });
};
const cookieOptions = (req: Request) => ({ httpOnly: true, sameSite: 'lax' as const, secure: req.secure, path: '/' });

/** Logout: remember the person chose to leave, so the eStore Factory cookie does not sign them straight back in. */
export function markSignedOut(req: Request, res: Response): void {
  if (getString(sessionOf(req), LOGIN_SOURCE) === 'esf' || cookieOf(req, ESF_COOKIE)) res.cookie(ESF_SIGNED_OUT_COOKIE, '1', cookieOptions(req));
}

export function esfSessionRoutes(d: AppDeps): Router {
  const r = Router();

  r.post('/session', (async (req, res) => {
    const platform = d.esf?.platform;
    if (!platform?.sharedLogin) return fail(res, 404, 'ESF_DISABLED', 'Signing in with eStore Factory is not enabled.');
    // every other answer says where eStore Factory's sign-in page is (the client sends the person there when they have no session)
    res.locals.esfUrls = esfLinks(platform);
    // another site on the shared parent domain could post here with the person's cookies: only Refunzo's own pages may
    const origin = req.get('origin');
    if (origin && origin !== new URL(d.env.APP_PUBLIC_URL).origin) return fail(res, 403, 'ESF_FORBIDDEN_ORIGIN', 'Not allowed from this page.');
    let explicit = false;
    try { explicit = Buffer.isBuffer(req.body) && req.body.length > 0 && JSON.parse(req.body.toString('utf8'))?.explicit === true; } catch { /* no body */ }
    if (!explicit && cookieOf(req, ESF_SIGNED_OUT_COOKIE)) return fail(res, 401, 'ESF_SIGNED_OUT', 'Signed out of Refunzo.');
    const token = cookieOf(req, ESF_COOKIE);
    if (!token) return fail(res, 401, 'ESF_NO_SESSION', 'Not signed in on eStore Factory.');

    let sfUserId: string;
    try {
      sfUserId = (await platform.auth.verifyUserToken(token)).sub;
    } catch (error) {
      if (error instanceof EsfAuthError && error.code === 'JWKS') return fail(res, 503, 'ESF_UNAVAILABLE', 'eStore Factory could not be reached. Please try again.');
      return fail(res, 401, 'ESF_NO_SESSION', 'Your eStore Factory session has expired.');
    }
    const person = await d.repos.persons.getBySfUserId(sfUserId);
    if (!person) return fail(res, 404, 'ESF_NOT_PROVISIONED', 'Your Refunzo account is still being set up. Please try again in a minute.');
    if (person.isActive !== true) return fail(res, 403, 'ESF_NOT_ALLOWED', 'This Refunzo account is deactivated.');
    // held only for eStore Factory's central fetch: becomes theirs when they start Refunzo (that message may still be on its way)
    if (person.dataOnly) return fail(res, 404, 'ESF_NOT_PROVISIONED', 'Your Refunzo account is still being set up. Please try again in a minute.');

    // a new session id for the signed-in person (no fixation), with the same values the password login sets
    await new Promise<void>((done, reject) => req.session.regenerate((e) => (e ? reject(e) : done())));
    const s = sessionOf(req);
    setString(s, 'UserEmail', person.email ?? '');
    setString(s, 'PersonId', person.id);
    setString(s, LOGIN_SOURCE, 'esf');
    res.clearCookie(ESF_SIGNED_OUT_COOKIE, cookieOptions(req));
    const tokens = await d.repos.personTokens.getTokensForPerson(person.id);
    res.json({ personId: person.id, name: person.name, email: person.email ?? '', tokenCount: tokens.length, loginSource: 'esf', esf: esfLinks(platform) });
  }) as RequestHandler);

  /**
   * One person everywhere: is the person in this Refunzo session still the one signed in on eStore Factory? The client asks when a tab
   * comes back into view. Always 200 (a 401 would reset the client before it can act), { state }:
   *   same       - the same person, or this session is not tied to eStore Factory (Refunzo-only people, no session)
   *   switched   - someone else is signed in there: the client signs in again as them (POST /session)
   *   no_session - no or expired esf_at: the client renews it there (refreshUrl) and asks again, with { end: true } if that failed
   *   ended      - (only with end: true) still nobody signed in on eStore Factory: this session is ended, without rfz_signed_out,
   *                so signing in on eStore Factory again signs them straight back in here
   */
  r.post('/check', (async (req, res) => {
    const platform = d.esf?.platform;
    const same = () => res.json({ state: 'same' });
    if (!platform?.sharedLogin) return same();
    const origin = req.get('origin');
    if (origin && origin !== new URL(d.env.APP_PUBLIC_URL).origin) return fail(res, 403, 'ESF_FORBIDDEN_ORIGIN', 'Not allowed from this page.');
    const personId = getString(sessionOf(req), 'PersonId');
    if (!personId) return same();
    const person = await d.repos.persons.getPersonById(personId);
    if (!person?.sfUserId) return same();
    let end = false;
    try { end = Buffer.isBuffer(req.body) && req.body.length > 0 && JSON.parse(req.body.toString('utf8'))?.end === true; } catch { /* no body */ }

    const token = cookieOf(req, ESF_COOKIE);
    let sfUserId: string | null = null;
    if (token) {
      try {
        sfUserId = (await platform.auth.verifyUserToken(token)).sub;
      } catch (error) {
        // eStore Factory unreachable: never end a session over it
        if (error instanceof EsfAuthError && error.code === 'JWKS') return same();
      }
    }
    if (!sfUserId) {
      if (!end) return res.json({ state: 'no_session', ...esfLinks(platform) });
      await new Promise<void>((done) => req.session.destroy(() => done()));
      return res.json({ state: 'ended', ...esfLinks(platform) });
    }
    if (sfUserId.toLowerCase() === person.sfUserId.toLowerCase()) return same();
    res.json({ state: 'switched' });
  }) as RequestHandler);

  return r;
}

/**
 * Card endpoints for a person eStore Factory bills: their card lives on eStore Factory (one card for every product, saved without the
 * old $0.50 charge), so Refunzo's own card flow answers 409 CARD_AT_ESF with the page to go to.
 */
export function esfCardGuard(d: AppDeps): RequestHandler {
  return (async (req, res, next) => {
    const platform = d.esf?.platform;
    const personId = getString(sessionOf(req), 'PersonId');
    if (!platform || !personId) return next();
    const person = await d.repos.persons.getPersonById(personId);
    if (!person?.sfUserId) return next();
    res.status(409).json({ code: 'CARD_AT_ESF', message: 'Your card is managed on eStore Factory.', url: platform.accountUrl });
  }) as RequestHandler;
}

/**
 * ESF_SELF_SERVE_CLOSED: a new Refunzo account is made on eStore Factory, which then pushes it here (POST /internal/v1/accounts).
 * account/create answers 403 SELF_SERVE_CLOSED with the sign-up page. People who already have an account sign in as before.
 */
export function esfSignUpGuard(d: AppDeps): RequestHandler {
  return ((_req, res, next) => {
    const platform = d.esf?.platform;
    if (!platform?.selfServeClosed) return next();
    res.status(403).json({ code: 'SELF_SERVE_CLOSED', message: 'New Refunzo accounts are created on eStore Factory.', url: platform.signUpUrl });
  }) as RequestHandler;
}
