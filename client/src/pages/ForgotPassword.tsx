import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { errorMessage as apiErrorMessage, request } from '../lib/apiErrors';
import { BusyButton } from '../ui/BusyButton';
import { AuthCard } from '../ui/AuthCard';
import { Notice } from '../ui/Notice';
import { EMAIL_REGEX } from './authHelpers';
import { wantsDirect } from '../lib/esfLogin';
import { navigateExternal } from '../lib/externalNav';
import { useSession } from '../state/session';

/** ForgotPassword.razor ("/forgot-password"): asks the server to e-mail a PIN, then goes to the reset page. */
export default function ForgotPassword() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const session = useSession();
  // With eStore Factory's sign-in on, passwords are reset there (?direct=1 keeps this page)
  const forgotUrl = session.esfLogin?.forgotUrl ?? null;
  useEffect(() => {
    if (forgotUrl && !wantsDirect(search)) navigateExternal(forgotUrl);
  }, [forgotUrl, search]);
  const [email, setEmail] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showMsg, setShowMsg] = useState(false);

  const sendPin = () => {
    setShowMsg(false);
    setErrorMessage('');
    if (email === '') {
      setErrorMessage('Please enter a valid email.');
      setShowMsg(true);
    } else if (EMAIL_REGEX.test(email)) {
      setIsLoading(true);
      request<boolean>('POST', 'Authentication/Send/ForgotPassword/Email', { email })
        .then((value) => {
          if (value) navigate(`/reset-password/${encodeURIComponent(email)}`);
          else {
            setErrorMessage('Email address not found.');
            setShowMsg(true);
          }
        })
        .catch((e: unknown) => {
          console.error(e);
          setErrorMessage(apiErrorMessage(e));
          setShowMsg(true);
        })
        .finally(() => setIsLoading(false));
    } else {
      setErrorMessage('Please enter email in valid format.');
      setShowMsg(true);
    }
  };

  return (
    <AuthCard title="Forgot password" subtitle="Enter your e-mail and we will send you a one-time code to reset it.">
      <form onSubmit={(e) => e.preventDefault()} noValidate>
        <div className="ui-fieldrow">
          <label className="ui-label" htmlFor="forgot-email">Email</label>
          <div className="ui-input-icon">
            <i className="fa fa-envelope ui-lead" aria-hidden="true" />
            <input id="forgot-email" value={email} onChange={(e) => setEmail(e.target.value)} type="email" className="form-control" placeholder="Email" autoComplete="username" autoFocus />
          </div>
        </div>
        {showMsg && errorMessage !== '' && <Notice tone="error">{errorMessage}</Notice>}
        <BusyButton type="submit" className="btn btn-primary w-100" onClick={sendPin} busy={isLoading}>Send OTP</BusyButton>
        <button type="button" className="btn btn-secondary w-100 mt-2" onClick={() => { setShowMsg(false); navigate('/'); }}>Back</button>
      </form>
    </AuthCard>
  );
}
