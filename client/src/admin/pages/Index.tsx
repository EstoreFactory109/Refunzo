import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { BusyButton } from '../../ui/BusyButton';
import { errorMessage as apiErrorMessage } from '../../lib/apiErrors';
import { V_OK, ValidationError, isNullOrWhiteSpace, vClass, vError, validateAll, type Rule, type VResult } from '../../pages/authHelpers';
import { request, send } from '../api';
import { navigateExternal } from '../../lib/externalNav';
import { wantsDirect } from '../../lib/esfLogin';
import { ZERO_GUID, useAdminSession } from '../state/session';
import type { AdminLoginResultViewModel } from '../types/wire';
import { AuthCard } from '../../ui/AuthCard';
import { BootFallback } from '../../ui/BootFallback';

/** Index.razor ("/"): the "Back office" sign-in. A wrong password now says so (the Blazor page showed nothing). */
export default function Index() {
  const navigate = useNavigate();
  const session = useAdminSession();
  const [vm, setVm] = useState({ email: '', password: '', rememberMe: false });
  const [v, setV] = useState<Record<string, VResult>>({});
  const [errorMessage, setErrorMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => { document.title = 'Refund Backend - eStore Factory'; }, []);
  // somebody who is already signed in (a refresh restored the session) does not need the form
  useEffect(() => { if (session.ready && session.isUserLoggedIn) navigate('/dashboard', { replace: true }); }, [session.ready, session.isUserLoggedIn, navigate]);

  // eStore Factory's admin arrives with ?esf=1: their eStore Factory sign-in opens this back office (server: src/esf/adminSessionRoutes.ts)
  const { search } = useLocation();
  // Everyone signs in on eStore Factory: the page asks it first, with or without ?esf=1. ?direct=1 keeps the password form.
  const direct = wantsDirect(search);
  const [esfOff, setEsfOff] = useState(false);
  const fromEsf = !direct && !esfOff;
  const [esfBusy, setEsfBusy] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const tried = useRef(false);
  const signInWithEsf = async () => {
    setErrorMessage('');
    setEsfBusy(true);
    try {
      const r = await send('POST', 'esf/session');
      if (r.ok) {
        const me = r.json<{ personId: string; name: string | null; email: string | null }>();
        if (!me?.personId) { setErrorMessage('Signing in with eStore Factory failed.'); return; }
        session.set({ isUserLoggedIn: true, userId: me.personId, userName: me.name ?? '', userEmail: me.email ?? '', isAdmin: true });
        navigate('/dashboard', { replace: true });
        return;
      }
      let body: { code?: string; message?: string; signInUrl?: string } = {};
      try { body = r.json<typeof body>() ?? {}; } catch { /* not JSON */ }
      if (body.code === 'ESF_NO_SESSION' && body.signInUrl) { setRedirecting(true); navigateExternal(body.signInUrl); return; }
      if (body.code === 'ESF_DISABLED' || r.status === 404) { setEsfOff(true); return; } // shared login off (or not on this server): the password form, no message
      setErrorMessage(body.message ?? 'Signing in with eStore Factory failed. Please use your Refunzo admin password.');
    } catch (e) {
      console.error(e);
      setErrorMessage(apiErrorMessage(e));
    } finally {
      setEsfBusy(false);
    }
  };
  useEffect(() => {
    if (!fromEsf || !session.ready || session.isUserLoggedIn || tried.current) return;
    tried.current = true;
    void signInWithEsf();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromEsf, session.ready, session.isUserLoggedIn]);

  const performLogin = async () => {
    setErrorMessage('');
    const rules: Rule[] = [
      ['email', () => (isNullOrWhiteSpace(vm.email) ? vError('Email is required!') : V_OK)],
      ['password', () => (isNullOrWhiteSpace(vm.password) ? vError('Password is required!') : V_OK)],
    ];
    setIsLoading(true);
    try {
      if (!(await validateAll(rules, (p) => setV((prev) => ({ ...prev, ...p }))))) return;
      const result = await request<AdminLoginResultViewModel>('POST', 'Authentication/perform/login', vm);
      if (result && result.personId !== null && result.personId !== ZERO_GUID) {
        session.set({ isUserLoggedIn: true, userId: result.personId, userName: result.name ?? '', userEmail: result.email ?? '', isAdmin: result.isAdmin });
        navigate('/dashboard');
      } else {
        setErrorMessage('Invalid e-mail or password.');
      }
    } catch (e) {
      console.error(e);
      setErrorMessage(apiErrorMessage(e));
    } finally {
      setIsLoading(false);
    }
  };

  // Opened from eStore Factory (?esf=1), or already signed in: show the loading splash while the page signs in or moves on,
  // never a flash of the password form. The form appears only if eStore Factory sign-in fails (with the reason).
  const leaving = (session.ready && session.isUserLoggedIn) || redirecting || (fromEsf && !errorMessage && (!tried.current || esfBusy));
  if (leaving) return <BootFallback side="admin" />;

  return (
    <AuthCard title="Back office" subtitle="Sign in to manage clients, cases and reconciliations.">
      <form onSubmit={(e) => { e.preventDefault(); void performLogin(); }} noValidate>
        {errorMessage !== '' && <div className="ui-alert" role="alert"><i className="fa fa-exclamation-circle" aria-hidden="true" /><span className="ui-alert-text">{errorMessage}</span></div>}
        <div className="mb-3">
          <label htmlFor="admin-email">Email</label>
          <div className="ui-input-icon">
            <i className="fa fa-envelope ui-lead" aria-hidden="true" />
            <input id="admin-email" type="email" placeholder="Email" autoComplete="username" className={`form-control${vClass(v.email)}`} value={vm.email}
              onChange={(e) => setVm((p) => ({ ...p, email: e.target.value }))} />
          </div>
          <ValidationError result={v.email} />
        </div>
        <div className="mb-3">
          <label htmlFor="admin-password">Password</label>
          <div className="ui-input-icon">
            <i className="fa fa-lock ui-lead" aria-hidden="true" />
            <input id="admin-password" type={showPassword ? 'text' : 'password'} placeholder="Password" autoComplete="current-password" className={`form-control${vClass(v.password)}`} value={vm.password}
              onChange={(e) => setVm((p) => ({ ...p, password: e.target.value }))} />
            <button type="button" className="btn peek" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((x) => !x)}>
              <i className={`fa ${showPassword ? 'fa-eye-slash' : 'fa-eye'}`} aria-hidden="true" />
            </button>
          </div>
          <ValidationError result={v.password} />
        </div>
        <BusyButton type="submit" className="btn btn-primary w-100" busy={isLoading} busyText="Signing in…">Sign in</BusyButton>
        <div className="text-center mt-3">
          <a className="btn btn-link" href="#" onClick={(e) => { e.preventDefault(); navigate('/forgot-password'); }}>Forgot password?</a>
        </div>
      </form>
      {fromEsf && (
        <div className="text-center mt-2">
          <p className="ui-auth-sub">or</p>
          <BusyButton type="button" className="btn btn-outline-primary w-100" busy={esfBusy} busyText="Signing in…" onClick={() => { void signInWithEsf(); }}>Continue with eStore Factory</BusyButton>
        </div>
      )}
    </AuthCard>
  );
}
