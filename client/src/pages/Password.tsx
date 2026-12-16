import { ProfileSection } from '../ui/ProfileSection';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { useSession } from '../state/session';
import { navigateExternal } from '../lib/externalNav';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { BusyButton } from '../ui/BusyButton';
import { Notice } from '../ui/Notice';
import { PageHeader } from '../ui/PageHeader';
import { reportUnhandled } from '../lib/pageErrors';
import { errorMessage as apiErrorMessage, messageForStatus } from '../lib/apiErrors';
import { PASSWORD_RULE_MESSAGE, isStrongPassword } from '../lib/passwordRules';
import type { CommonBooleanResult, PasswordChangeViewModel, ProfilePersonViewModel } from '../types/wire';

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
  const exists = (await api.post<CommonBooleanResult>('Settings/password/correct', { password: pass })) ?? { result: false };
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

/** Password.razor (/profile): profile data form and the change-password form. Both forms validate only on submit (ValidationMode.Manual). */
export default function Password() {
  const session = useSession();
  const ok = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  const [passwordMessage, setPasswordMessage] = useState<{ ok: boolean; text: string }>({ ok: false, text: '' });
  const [profileMessage, setProfileMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  /** the profile is on its way (the name is already known from the session and shown at once) */
  const [loadingProfile, setLoadingProfile] = useState(ok);
  const [profile, setProfile] = useState<ProfilePersonViewModel>({ id: '00000000-0000-0000-0000-000000000000', name: session.userName ?? '', email: '' });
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
    // The original requested the profile also when logged out (the page was replaced by LogOff right away); nothing is requested then.
    if (!ok) return;
    api.get<ProfilePersonViewModel>('Authentication/get/profile')
      .then((p) => setProfile(p ?? { id: '00000000-0000-0000-0000-000000000000', name: '', email: '' }))
      .catch(reportUnhandled)
      .finally(() => setLoadingProfile(false));
  }, [ok]);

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
        const response = await api.send('POST', 'Settings/change/password', vm);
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

  if (!ok) return <LogOff />;

  const passwordField = (label: string, placeholder: string, key: keyof PasswordChangeViewModel, show: boolean, toggle: () => void, r: Result, id: string): ReactNode => (
    <div className="ui-fieldrow">
      <label className="ui-label" htmlFor={id}>{label}</label>
      <div className="ui-input-icon">
        <i className="fa fa-lock ui-lead" aria-hidden="true" />
        <input id={id} type={show ? 'text' : 'password'} placeholder={placeholder} autoComplete={key === 'existingPassword' ? 'current-password' : 'new-password'} className={cls('form-control', r)} disabled={isLoading}
          value={vm[key] ?? ''} onChange={(e) => { const v = e.target.value; setVm((m) => ({ ...m, [key]: v })); }} />
        <button type="button" className="btn peek" disabled={isLoading} onClick={toggle} aria-label={show ? 'Hide password' : 'Show password'}>
          <i className={`fa ${show ? 'fa-eye-slash' : 'fa-eye'}`} aria-hidden="true" />
        </button>
      </div>
      {feedback(r)}
    </div>
  );

  // an eStore Factory customer has one profile and one password, on eStore Factory
  const esf = session.esf;
  if (esf) {
    return (
      <>
        <PageHeader title="Profile" subtitle="Your name, e-mail and password." />
        <section className="ui-card ui-card-pad" style={{ maxWidth: 560 }}>
          <h3 className="ui-card-title">Your profile is on eStore Factory</h3>
          <p>You sign in to Refunzo with your eStore Factory account. Change your name, e-mail or password there; Refunzo uses the same ones.</p>
          <button type="button" className="btn btn-primary" onClick={() => navigateExternal(`${esf.accountUrl}#account`)}>Open my eStore Factory account</button>
        </section>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Profile" subtitle="Your name, e-mail and password." />
      <TopProgress active={isLoading || loadingProfile} />
      <div className="rf-profile">
        <ProfileSection title="Profile Info" subtitle="Your name and e-mail address." icon="ki-profile-circle">
          <form onSubmit={(e) => { e.preventDefault(); updateProfile().catch(reportUnhandled); }} noValidate>
            <div className="ui-fieldrow">
              <label className="ui-label" htmlFor="name">Name</label>
              <input id="name" placeholder="Name" autoComplete="name" className={cls('form-control', nameR)} disabled={isLoading || loadingProfile} value={profile.name ?? ''}
                onChange={(e) => { const v = e.target.value; setProfile((p) => ({ ...p, name: v })); }} />
              {feedback(nameR)}
            </div>
            <div className="ui-fieldrow">
              <label className="ui-label" htmlFor="email">Email</label>
              <input id="email" placeholder="Email" autoComplete="email" className={cls('form-control', emailR)} disabled={isLoading || loadingProfile} value={profile.email ?? ''}
                onChange={(e) => { const v = e.target.value; setProfile((p) => ({ ...p, email: v })); }} />
              {feedback(emailR)}
            </div>
            <BusyButton type="submit" className="btn btn-primary" busy={isLoading} disabled={loadingProfile}>Update Profile</BusyButton>
            {profileMessage !== '' && <Notice tone={profileMessage === 'Profile updated successfully.' ? 'success' : 'error'} className="mt-3 mb-0">{profileMessage}</Notice>}
          </form>
        </ProfileSection>

        <ProfileSection title="Change Password" subtitle="Use a strong password you do not use anywhere else." icon="ki-lock-2">
          <form onSubmit={(e) => e.preventDefault()} noValidate>
            {passwordField('Current Password', 'Current Password', 'existingPassword', showCurrent, () => setShowCurrent((s) => !s), existingR, 'pw-current')}
            {passwordField('New Password', 'Password', 'newPassword', showNew, () => setShowNew((s) => !s), newR, 'pw-new')}
            {newR.status !== 'error' && <div className="ui-hint" style={{ marginTop: -8, marginBottom: 14 }}>{PASSWORD_RULE_MESSAGE}</div>}
            {passwordField('Confirm Password', 'Confirm Password', 'confirmPassword', showConfirm, () => setShowConfirm((s) => !s), confR, 'pw-confirm')}
            <button type="submit" className="btn btn-primary" onClick={() => { changePassword().catch(reportUnhandled); }}>Change Password</button>
            {passwordMessage.text !== '' && <Notice tone={passwordMessage.ok ? 'success' : 'error'} className="mt-3 mb-0">{passwordMessage.text}</Notice>}
          </form>
        </ProfileSection>
      </div>
    </>
  );
}
