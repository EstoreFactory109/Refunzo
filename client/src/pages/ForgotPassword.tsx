import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorMessage as apiErrorMessage, request } from '../lib/apiErrors';
import { BusyButton } from '../ui/BusyButton';
import { AuthCard } from '../ui/AuthCard';
import { Notice } from '../ui/Notice';
import { EMAIL_REGEX } from './authHelpers';

/** ForgotPassword.razor ("/forgot-password"): asks the server to e-mail a PIN, then goes to the reset page. */
export default function ForgotPassword() {
  const navigate = useNavigate();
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
        <BusyButton type="submit" className="btn btn-primary btn-block" onClick={sendPin} busy={isLoading}>Send OTP</BusyButton>
        <button type="button" className="btn btn-secondary btn-block mt-2" onClick={() => { setShowMsg(false); navigate('/'); }}>Back</button>
      </form>
    </AuthCard>
  );
}
