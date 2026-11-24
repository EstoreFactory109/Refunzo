import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BusyButton } from '../../ui/BusyButton';
import { errorMessage as apiErrorMessage } from '../../lib/apiErrors';
import { V_OK, ValidationError, isNullOrWhiteSpace, vClass, vError, validateAll, type Rule, type VResult } from '../../pages/authHelpers';
import { request } from '../api';
import { ZERO_GUID, useAdminSession } from '../state/session';
import type { AdminLoginResultViewModel } from '../types/wire';
import { AuthCard } from '../../ui/AuthCard';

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

  return (
    <AuthCard title="Back office" subtitle="Sign in to manage clients, cases and reconciliations.">
      <form onSubmit={(e) => { e.preventDefault(); void performLogin(); }} noValidate>
        {errorMessage !== '' && <div className="ui-alert" role="alert"><i className="fa fa-exclamation-circle" aria-hidden="true" /><span className="ui-alert-text">{errorMessage}</span></div>}
        <div className="form-group">
          <label htmlFor="admin-email">Email</label>
          <div className="ui-input-icon">
            <i className="fa fa-envelope ui-lead" aria-hidden="true" />
            <input id="admin-email" type="email" placeholder="Email" autoComplete="username" className={`form-control${vClass(v.email)}`} value={vm.email}
              onChange={(e) => setVm((p) => ({ ...p, email: e.target.value }))} />
          </div>
          <ValidationError result={v.email} />
        </div>
        <div className="form-group">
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
        <BusyButton type="submit" className="btn btn-primary btn-block" busy={isLoading} busyText="Signing in…">Sign in</BusyButton>
        <div className="text-center mt-3">
          <a className="btn btn-link" href="#" onClick={(e) => { e.preventDefault(); navigate('/forgot-password'); }}>Forgot password?</a>
        </div>
      </form>
    </AuthCard>
  );
}
