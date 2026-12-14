import { ProfileSection } from '../../ui/ProfileSection';
import { useEffect, useState, type ReactNode } from 'react';
import { adminApi as api } from '../api';
import { TopProgress } from '../../ui/TopProgress';
import { PageHeader } from '../../ui/PageHeader';
import { useAdminNav } from '../AdminLayout';
import { useAdminSession } from '../state/session';
import { reportUnhandled } from '../../lib/pageErrors';
import { errorMessage as apiErrorMessage, messageForStatus } from '../../lib/apiErrors';
import { PASSWORD_RULE_MESSAGE, isStrongPassword } from '../../lib/passwordRules';
import type { AdminBackendPersonsViewModel as ProfilePersonViewModel, AdminCommonBooleanResult as CommonBooleanResult, AdminPasswordChangeViewModel as PasswordChangeViewModel } from '../types/wire';

type Status = 'none' | 'success' | 'error';
interface Result { status: Status; text: string }
const NONE: Result = { status: 'none', text: '' };
const success: Result = { status: 'success', text: '' };
const error = (text: string): Result => ({ status: 'error', text });
const isBlank = (s: string | null | undefined) => s === null || s === undefined || s.trim() === '';


function validateName(name: string | null): Result {
  return isBlank(name) ? error('Name is required.') : success;
}

function validateEmail(email: string | null): Result {
  if (isBlank(email)) return error('Email is required.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email as string)) return error('Invalid email format.');
  return success;
}

/** ValidateExisting (AsyncValidator): the current password is checked with a POST (body), not in the URL. */
async function validateExisting(pass: string): Promise<Result> {
  if (isBlank(pass)) return error('Current Password is required.');
  const exists = (await api.post<CommonBooleanResult>('Authentication/password/correct', { password: pass })) ?? { result: false };
  return exists.result === true ? success : error('Incorrect Current Password.');
}

function validatePass(pass: string): Result {
  if (isBlank(pass)) return error('New Password is required.');
  return isStrongPassword(pass) ? success : error(PASSWORD_RULE_MESSAGE);
}

function validateConfPass(conf: string, newPassword: string): Result {
  if (isBlank(conf)) return error('Confirm Password is required.');
  return conf === newPassword ? success : error('Passwords do not match!');
}

const cls = (base: string, r: Result) => base + (r.status === 'success' ? ' is-valid' : r.status === 'error' ? ' is-invalid' : '');
const feedback = (r: Result) => (r.status === 'error' ? <div className="invalid-feedback">{r.text}</div> : null);

/** Profile.razor (/profile) of the back office: name / e-mail form and the change-password form. Both forms validate only on submit (ValidationMode.Manual). */
export default function Password() {
  useAdminNav(null);
  const session = useAdminSession();

  const [passwordMessage, setPasswordMessage] = useState<{ ok: boolean; text: string }>({ ok: false, text: '' });
  const [profileMessage, setProfileMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [profile, setProfile] = useState<ProfilePersonViewModel>({ id: '00000000-0000-0000-0000-000000000000', name: '', email: '', isAdmin: false });
  const [vm, setVm] = useState<PasswordChangeViewModel>({ existingPassword: '', newPassword: '', confirmPassword: '' });
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [nameR, setNameR] = useState<Result>(NONE);
  const [emailR, setEmailR] = useState<Result>(NONE);
  const [existingR, setExistingR] = useState<Result>(NONE);
  const [newR, setNewR] = useState<Result>(NONE);
  const [confR, setConfR] = useState<Result>(NONE);

  useEffect(() => {
    api.get<ProfilePersonViewModel>('Authentication/get/profile')
      .then((p) => setProfile(p ?? { id: '00000000-0000-0000-0000-000000000000', name: '', email: '', isAdmin: false }))
      .catch(reportUnhandled);
  }, []);

  const updateProfile = async () => {
    setIsLoading(true);
    setProfileMessage('');
    try {
      // profileValidations.ValidateAll(): both validators run
      const n = validateName(profile.name);
      const e = validateEmail(profile.email);
      setNameR(n);
      setEmailR(e);
      if (n.status !== 'error' && e.status !== 'error') {
        const response = await api.send('POST', 'Authentication/update/profile', profile);
        setProfileMessage(response.ok ? 'Profile updated successfully.' : messageForStatus(response.status, response.text, 'Failed to update profile.'));
        // the header shows the name: keep it current
        if (response.ok) session.set({ userName: profile.name ?? '', userEmail: profile.email ?? '' });
      }
    } catch (e) {
      reportUnhandled(e);
      setProfileMessage(apiErrorMessage(e, 'Failed to update profile.'));
    } finally {
      setIsLoading(false);
    }
  };

  const changePassword = async () => {
    setIsLoading(true);
    setPasswordMessage({ ok: false, text: '' });
    try {
      // passwordValidations.ValidateAll(): all three validators run (the first one asks the server)
      const ex = await validateExisting(vm.existingPassword ?? '');
      const np = validatePass(vm.newPassword ?? '');
      const cf = validateConfPass(vm.confirmPassword ?? '', vm.newPassword ?? '');
      setExistingR(ex);
      setNewR(np);
      setConfR(cf);
      if (ex.status !== 'error' && np.status !== 'error' && cf.status !== 'error') {
        const response = await api.send('POST', 'Authentication/change/password', vm);
        const result = response.ok ? response.json<CommonBooleanResult>() : null;
        if (result !== null && result.result === true) {
          setPasswordMessage({ ok: true, text: 'Password successfully changed.' });
          setVm({ existingPassword: '', newPassword: '', confirmPassword: '' });
          setExistingR(NONE);
          setNewR(NONE);
          setConfR(NONE);
        } else {
          setPasswordMessage({ ok: false, text: response.ok ? 'Something went wrong.' : messageForStatus(response.status, response.text) });
        }
      }
    } catch (e) {
      reportUnhandled(e);
      setPasswordMessage({ ok: false, text: apiErrorMessage(e) });
    } finally {
      setIsLoading(false);
    }
  };

  const passwordField = (label: string, placeholder: string, key: keyof PasswordChangeViewModel, show: boolean, toggle: () => void, r: Result): ReactNode => (
    <div className="mb-3">
      <label className="form-label">{label}</label>
      <div className="input-group">
        <input type={show ? 'text' : 'password'} placeholder={placeholder} aria-label={label} className={cls('form-control', r)} disabled={isLoading}
          value={vm[key] ?? ''} onChange={(e) => { const v = e.target.value; setVm((m) => ({ ...m, [key]: v })); }} />
        {feedback(r)}
        <button type="button" className="btn" disabled={isLoading} onClick={toggle} aria-label={show ? 'Hide password' : 'Show password'}>
          <i className={`fa ${show ? 'fa-eye-slash' : 'fa-eye'}`} />
        </button>
      </div>
    </div>
  );

  return (
    <>
      <PageHeader title="Profile" subtitle="Your name, e-mail and password for the back office." />
      <TopProgress active={isLoading} />
      <div className="rf-profile">
        <ProfileSection title="Profile Info" subtitle="Your name and e-mail address." icon="ki-profile-circle">
          <form onSubmit={(e) => { e.preventDefault(); updateProfile().catch(reportUnhandled); }}>
            <div className="mb-3">
              <label htmlFor="name" className="form-label">Name</label>
              <input id="name" placeholder="Name" className={cls('form-control', nameR)} disabled={isLoading} value={profile.name ?? ''}
                onChange={(e) => { const v = e.target.value; setProfile((p) => ({ ...p, name: v })); }} />
              {feedback(nameR)}
            </div>
            <div className="mb-3">
              <label htmlFor="email" className="form-label">Email</label>
              <input id="email" placeholder="Email" className={cls('form-control', emailR)} disabled={isLoading} value={profile.email ?? ''}
                onChange={(e) => { const v = e.target.value; setProfile((p) => ({ ...p, email: v })); }} />
              {feedback(emailR)}
            </div>
            <button type="submit" className="btn btn-primary" disabled={isLoading}>Update Profile</button>
            {profileMessage !== '' && <div className="ui-alert tone-green mt-3 mb-0" role="status"><i className="fa fa-check-circle" aria-hidden="true" /><span className="ui-alert-text">{profileMessage}</span></div>}
          </form>
        </ProfileSection>

        <ProfileSection title="Change Password" subtitle="Use a strong password you do not use anywhere else." icon="ki-lock-2">
          <form onSubmit={(e) => e.preventDefault()}>
            {passwordField('Current Password', 'Current Password', 'existingPassword', showCurrent, () => setShowCurrent((s) => !s), existingR)}
            {passwordField('New Password', 'Password', 'newPassword', showNew, () => setShowNew((s) => !s), newR)}
            {passwordField('Confirm Password', 'Confirm Password', 'confirmPassword', showConfirm, () => setShowConfirm((s) => !s), confR)}
            <button type="submit" className="btn btn-primary" disabled={isLoading} onClick={() => { changePassword().catch(reportUnhandled); }}>Change Password</button>
            {passwordMessage.text !== '' && (
              <div className={`ui-alert${passwordMessage.ok ? ' tone-green' : ''} mt-3 mb-0`} role={passwordMessage.ok ? 'status' : 'alert'}>
                <i className={`fa ${passwordMessage.ok ? 'fa-check-circle' : 'fa-exclamation-circle'}`} aria-hidden="true" /><span className="ui-alert-text">{passwordMessage.text}</span>
              </div>
            )}
          </form>
        </ProfileSection>
      </div>
    </>
  );
}
