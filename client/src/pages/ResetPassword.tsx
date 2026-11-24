import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { BusyButton } from '../ui/BusyButton';
import type { CommonBooleanResult } from '../types/wire';
import { errorMessage as apiErrorMessage, messageForStatus } from '../lib/apiErrors';
import { PASSWORD_RULE_MESSAGE, isSixDigitOtp, isStrongPassword } from '../lib/passwordRules';
import { V_OK, ValidationError, isNullOrWhiteSpace, vClass, vError, validateAll, type Rule, type VResult } from './authHelpers';
import { AuthCard } from '../ui/AuthCard';
import { Notice } from '../ui/Notice';
import { PasswordInput } from '../ui/PasswordInput';

/** ResetPassword.razor ("/reset-password/:email"): e-mail (read-only), OTP, new password -> POST Settings/reset/password. */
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
      const response = await api.send('POST', 'Settings/reset/password', model);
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
    <AuthCard title="Reset password" subtitle="Enter the code we e-mailed you and choose a new password.">
      <form onSubmit={(e) => e.preventDefault()} noValidate>
        <div className="ui-fieldrow">
          <label className="ui-label" htmlFor="reset-email">Email</label>
          <div className="ui-input-icon">
            <i className="fa fa-envelope ui-lead" aria-hidden="true" />
            <input id="reset-email" type="email" placeholder="Email" className="form-control" value={vm.email} disabled readOnly />
          </div>
        </div>
        <div className="ui-fieldrow">
          <label className="ui-label" htmlFor="reset-otp">One-time code</label>
          <div className="ui-input-icon">
            <i className="fa fa-key ui-lead" aria-hidden="true" />
            <input id="reset-otp" type="tel" placeholder="OTP" className={`form-control${vClass(v.otp)}`} inputMode="numeric" autoComplete="one-time-code" value={otpText} onChange={(e) => setOtpText(e.target.value)} />
          </div>
          <ValidationError result={v.otp} />
        </div>
        <div className="ui-fieldrow">
          <label className="ui-label" htmlFor="reset-password">New password</label>
          <PasswordInput id="reset-password" placeholder="Password" autoComplete="new-password" className={vClass(v.password)} value={vm.newPassword} onChange={(e) => setVm((p) => ({ ...p, newPassword: e.target.value }))} />
          <ValidationError result={v.password} />
          {v.password?.status !== 'error' && <div className="ui-hint">{PASSWORD_RULE_MESSAGE}</div>}
        </div>
        <div className="ui-fieldrow">
          <label className="ui-label" htmlFor="reset-confirm">Confirm password</label>
          <PasswordInput id="reset-confirm" placeholder="Confirm Password" autoComplete="new-password" className={vClass(v.confirm)} value={vm.confirmPassword} onChange={(e) => setVm((p) => ({ ...p, confirmPassword: e.target.value }))} />
          <ValidationError result={v.confirm} />
        </div>
        {showMsg && successMessage !== '' && <Notice tone="success">{successMessage}</Notice>}
        {showMsg && errorMessage !== '' && <Notice tone="error">{errorMessage}</Notice>}
        <BusyButton type="submit" className="btn btn-primary btn-block" onClick={onClickResetPassword} busy={isLoading}>Reset Password</BusyButton>
        <div className="text-center mt-3">
          <a className="btn btn-link" href="#" onClick={(e) => { e.preventDefault(); navigate('/forgot-password'); }}>Resend?</a>
        </div>
      </form>
    </AuthCard>
  );
}
