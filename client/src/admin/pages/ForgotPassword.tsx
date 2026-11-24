import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorMessage as apiErrorMessage } from '../../lib/apiErrors';
import { request } from '../api';
import { BusyButton } from '../../ui/BusyButton';
import { AuthCard } from '../../ui/AuthCard';
import { EMAIL_REGEX } from '../../pages/authHelpers';

/** ForgotPassword.razor ("/forgot-password") of the back office: asks the server to e-mail a PIN to the admin account, then goes to the reset page. */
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
      <form onSubmit={(e) => { e.preventDefault(); sendPin(); }} noValidate>
        <div className="form-group">
          <label htmlFor="forgotEmail">Email</label>
          <div className="ui-input-icon">
            <i className="fa fa-envelope ui-lead" aria-hidden="true" />
            <input id="forgotEmail" value={email} onChange={(e) => setEmail(e.target.value)} type="email" className="form-control" placeholder="Email" autoComplete="username" />
          </div>
        </div>
        {showMsg && errorMessage !== '' && <div className="ui-alert" role="alert"><i className="fa fa-exclamation-circle" aria-hidden="true" /><span className="ui-alert-text">{errorMessage}</span></div>}
        <BusyButton type="submit" className="btn btn-primary btn-block" busy={isLoading} busyText="Sending…">Send OTP</BusyButton>
        <button type="button" className="btn btn-secondary btn-block mt-2" onClick={() => { setShowMsg(false); navigate('/'); }}>Back</button>
      </form>
    </AuthCard>
  );
}
