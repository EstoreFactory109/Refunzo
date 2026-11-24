import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { adminApi as api } from '../api';
import { BusyButton } from '../../ui/BusyButton';
import { AuthCard } from '../../ui/AuthCard';
import type { AdminCommonBooleanResult as CommonBooleanResult } from '../types/wire';
import { errorMessage as apiErrorMessage, messageForStatus } from '../../lib/apiErrors';
import { PASSWORD_RULE_MESSAGE, isSixDigitOtp, isStrongPassword } from '../../lib/passwordRules';
import { V_OK, ValidationError, isNullOrWhiteSpace, vClass, vError, validateAll, type Rule, type VResult } from '../../pages/authHelpers';
import { imp } from '../../lib/important';

/** ResetPassword.razor ("/reset-password/:email") of the back office: e-mail (read-only), OTP, new password -> POST Authentication/reset/password. */
export default function ResetPassword() {
  const navigate = useNavigate();
  const params = useParams();

  // ForgotPassword puts the e-mail into the route with encodeURIComponent; the router hands it back decoded once.
  const email = params.email ?? '';
  const [vm, setVm] = useState(() => ({ email, newPassword: '', confirmPassword: '' }));
  const [otpText, setOtpText] = useState(''); // the code as typed (a string: a leading 0 is fine)
  const [successMessage, setSuccessMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [showMsg, setShowMsg] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [v, setV] = useState<Record<string, VResult>>({});
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (email === '') {
      setShowMsg(true);
      setErrorMessage('Somthing went wrong.');
      setTimeout(() => navigate('/forgot-password'), 5);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onClickResetPassword = () => {
    setIsLoading(true);
    setShowMsg(false);
    setErrorMessage('');
    setSuccessMessage('');
    const rules: Rule[] = [
      ['otp', () => (isSixDigitOtp(otpText) ? V_OK : vError('OTP is required or entered OTP is invalid.'))],
      ['password', () => {
        const pass = vm.newPassword;
        if (isNullOrWhiteSpace(pass)) return vError('New Password is required.');
        return isStrongPassword(pass) ? V_OK : vError(PASSWORD_RULE_MESSAGE);
      }],
      ['confirm', () => {
        const conf = vm.confirmPassword;
        if (isNullOrWhiteSpace(conf)) return vError('Confirm Password is required.');
        return conf === vm.newPassword ? V_OK : vError('Passwords do not match!');
      }],
    ];
    (async () => {
      if (!(await validateAll(rules, (p) => setV((prev) => ({ ...prev, ...p }))))) return;
      const model = { ...vm, otp: Number(otpText.trim()) };
      const response = await api.send('POST', 'Authentication/reset/password', model);
      if (!response.ok) {
        setErrorMessage(messageForStatus(response.status, response.text));
      } else {
        const result = response.json<Partial<CommonBooleanResult>>();
        if (result !== null && (result.result ?? false) === true) {
          setSuccessMessage('Password successfully changed.');
          navigate('/');
        } else {
          setErrorMessage('Something went wrong.');
        }
      }
      setShowMsg(true);
    })()
      .catch((e: unknown) => {
        console.error(e);
        setErrorMessage(apiErrorMessage(e));
        setShowMsg(true);
      })
      .finally(() => setIsLoading(false));
  };

  return (
    <AuthCard title="Reset password" subtitle="If this e-mail has an account, a code was sent to it.">
      {/* the server gives the same answer for every e-mail (server ADMIN_QUIRKS 6), so the page cannot say whether the account exists */}
      <form onSubmit={(e) => e.preventDefault()} noValidate>
        <div className="form-group">
          <label htmlFor="resetEmail">Email</label>
          <div className="ui-input-icon">
            <i className="fa fa-envelope ui-lead" aria-hidden="true" />
            <input id="resetEmail" type="email" placeholder="Email" className="form-control" value={vm.email} disabled readOnly />
          </div>
        </div>
        <div className="form-group">
          <label htmlFor="resetOtp">One-time code</label>
          <div className="ui-input-icon">
            <i className="fa fa-key ui-lead" aria-hidden="true" />
            <input id="resetOtp" type="tel" placeholder="OTP" className={`form-control${vClass(v.otp)}`} inputMode="numeric" autoComplete="one-time-code" value={otpText} onChange={(e) => setOtpText(e.target.value)} />
          </div>
          <ValidationError result={v.otp} />
        </div>
        <div className="form-group">
          <label htmlFor="resetPass">New password</label>
          <div className="ui-input-icon">
            <i className="fa fa-lock ui-lead" aria-hidden="true" />
            <input id="resetPass" type="password" placeholder="Password" autoComplete="new-password" className={`form-control${vClass(v.password)}`} value={vm.newPassword}
              onChange={(e) => setVm((p) => ({ ...p, newPassword: e.target.value }))} />
          </div>
          <ValidationError result={v.password} />
        </div>
        <div className="form-group">
          <label htmlFor="resetConfirm">Confirm password</label>
          <div className="ui-input-icon">
            <i className="fa fa-lock ui-lead" aria-hidden="true" />
            <input id="resetConfirm" type="password" placeholder="Confirm Password" autoComplete="new-password" className={`form-control${vClass(v.confirm)}`} value={vm.confirmPassword}
              onChange={(e) => setVm((p) => ({ ...p, confirmPassword: e.target.value }))} />
          </div>
          <ValidationError result={v.confirm} />
        </div>
        {showMsg && successMessage !== '' && <div className="ui-alert tone-green" role="status"><i className="fa fa-check-circle" aria-hidden="true" /><span className="ui-alert-text">{successMessage}</span></div>}
        {showMsg && errorMessage !== '' && <div className="ui-alert" role="alert"><i className="fa fa-exclamation-circle" aria-hidden="true" /><span className="ui-alert-text">{errorMessage}</span></div>}
        <BusyButton type="submit" className="btn btn-primary btn-block" busy={isLoading} busyText="Resetting…" onClick={onClickResetPassword}>Reset Password</BusyButton>
        <div className="text-center mt-3">
          <a className="btn btn-link" href="#" onClick={(e) => { e.preventDefault(); navigate('/forgot-password'); }}>Resend?</a>
        </div>
      </form>
    </AuthCard>
  );
}
