/**
 * eStore Factory's admin opens Refunzo's back office: POST /admin/api/esf/session (no body, cookie esf_at only).
 *
 * eStore Factory's admins carry role 'admin' in esf_at. This finds the active Refunzo admin (BackendPersons, IsAdmin = 1) with the same
 * e-mail, or the one ESF_ADMIN_PERSON_ID names, and signs them in exactly as the password login does (new session id, AdminId,
 * AdminIsAdmin = 1). Nothing is created. The password form stays for everyone else.
 *
 * Errors ({ code, message }): ESF_DISABLED 404, ESF_FORBIDDEN_ORIGIN 403, ESF_NO_SESSION 401, ESF_UNAVAILABLE 503,
 * ESF_NOT_ADMIN 403 (signed in on eStore Factory, but not as an admin), ESF_ADMIN_NOT_LINKED 403 (no matching Refunzo admin).
 */
import { Router, type RequestHandler, type Response } from 'express';
import type { AdminDeps } from '../admin/deps.js';
import { sessionOf, setInt32, setString } from '../http/session.js';
import { EsfAuthError } from './esfAuth.js';
import { cookieOf, ESF_COOKIE } from './sessionRoutes.js';

const fail = (res: Response, status: number, code: string, message: string, signInUrl?: string) => {
  res.status(status).json({ code, message, ...(signInUrl ? { signInUrl } : {}) });
};

export function esfAdminSessionRoutes(d: AdminDeps): Router {
  const r = Router();

  r.post('/session', (async (req, res) => {
    const esf = d.esf;
    if (!esf?.platform.sharedLogin) return fail(res, 404, 'ESF_DISABLED', 'Signing in with eStore Factory is not enabled.');
    const origin = req.get('origin');
    if (origin && origin !== new URL(d.env.APP_PUBLIC_URL).origin) return fail(res, 403, 'ESF_FORBIDDEN_ORIGIN', 'Not allowed from this page.');
    const signInUrl = esf.platform.signInUrl;
    const token = cookieOf(req, ESF_COOKIE);
    if (!token) return fail(res, 401, 'ESF_NO_SESSION', 'Not signed in on eStore Factory.', signInUrl);

    let claims: { role?: unknown; email?: unknown };
    try {
      claims = await esf.platform.auth.verifyUserToken(token);
    } catch (error) {
      if (error instanceof EsfAuthError && error.code === 'JWKS') return fail(res, 503, 'ESF_UNAVAILABLE', 'eStore Factory could not be reached. Please try again.');
      return fail(res, 401, 'ESF_NO_SESSION', 'Your eStore Factory session has expired.', signInUrl);
    }
    if (claims.role !== 'admin') return fail(res, 403, 'ESF_NOT_ADMIN', 'Only eStore Factory admins can open the Refunzo admin.');

    const people = d.admin.backendPersons;
    let admin = null;
    if (esf.adminPersonId) {
      const pinned = await people.getByPersonId(esf.adminPersonId);
      admin = pinned && pinned.isActive && pinned.isAdmin ? pinned : null;
    }
    admin ??= await people.getActiveAdminByEmail(typeof claims.email === 'string' ? claims.email : '');
    if (!admin) return fail(res, 403, 'ESF_ADMIN_NOT_LINKED', 'No Refunzo admin matches your eStore Factory account. Sign in with your Refunzo admin password.');

    await new Promise<void>((done, reject) => req.session.regenerate((e) => (e ? reject(e) : done())));
    const s = sessionOf(req);
    setString(s, 'AdminId', admin.id);
    setInt32(s, 'AdminIsAdmin', 1);
    res.json({ personId: admin.id, name: admin.name, email: admin.email, isAdmin: true });
  }) as RequestHandler);

  // Where an admin goes after signing out of the back office: eStore Factory's sign-out (called with its cookies) and its sign-in page
  // (no ?service=, so an admin lands on their own pages). 404 when shared login is off: the back office keeps its own form.
  r.get('/links', ((_req, res) => {
    const esf = d.esf;
    if (!esf?.platform.sharedLogin) return fail(res, 404, 'ESF_DISABLED', 'Signing in with eStore Factory is not enabled.');
    const signIn = new URL(esf.platform.signInUrl);
    signIn.search = '';
    res.json({ signInUrl: signIn.toString(), logoutUrl: esf.platform.logoutUrl });
  }) as RequestHandler);

  return r;
}
