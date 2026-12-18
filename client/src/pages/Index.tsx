import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { BusyButton } from '../ui/BusyButton';
import { Logo } from '../ui/Logo';
import { Notice } from '../ui/Notice';
import { PasswordInput } from '../ui/PasswordInput';
import { SearchableSelect } from '../ui/SearchableSelect';
import { SegmentedTabs, TabPanel } from '../ui/SegmentedTabs';
import { Steps } from '../ui/Steps';
import { useSession } from '../state/session';
import { exchangeEsfSession, wantsDirect } from '../lib/esfLogin';
import { BootFallback } from '../ui/BootFallback';
import { navigateExternal } from '../lib/externalNav';
import type { AmazonRegionViewModel, CommonBooleanResult, ConsentUrlViewModel, LoginResultViewModel } from '../types/wire';
import { GENERIC_ERROR, RequestFailed, errorMessage, messageForStatus, request } from '../lib/apiErrors';
import { PASSWORD_RULE_MESSAGE, isSixDigitOtp, isStrongPassword } from '../lib/passwordRules';
import {
  APP_STORE_GUID, EMAIL_REGEX, V_OK, ValidationError, ZERO_GUID, followReturnUrl, hardNavigate, isNullOrWhiteSpace, parseQuery,
  queryString, readGuid, safe, sameGuid, usePageTitle, vClass, vError, vStatus, validateAll, type Rule, type VResult,
} from './authHelpers';

/** "/" route (Index.razor): sign up (e-mail OTP, details, Amazon consent) and sign in. */

const COUNTRY_CODES: [string, string][] = [
  ['+1', '+1 (USA/Canada)'], ['+7', '+7 (Russia)'], ['+27', '+27 (South Africa)'], ['+31', '+31 (Netherlands)'], ['+33', '+33 (France)'],
  ['+34', '+34 (Spain)'], ['+39', '+39 (Italy)'], ['+41', '+41 (Switzerland)'], ['+44', '+44 (UK)'], ['+46', '+46 (Sweden)'],
  ['+48', '+48 (Poland)'], ['+49', '+49 (Germany)'], ['+52', '+52 (Mexico)'], ['+54', '+54 (Argentina)'], ['+55', '+55 (Brazil)'],
  ['+56', '+56 (Chile)'], ['+58', '+58 (Venezuela)'], ['+60', '+60 (Malaysia)'], ['+61', '+61 (Australia)'], ['+62', '+62 (Indonesia)'],
  ['+63', '+63 (Philippines)'], ['+81', '+81 (Japan)'], ['+82', '+82 (South Korea)'], ['+86', '+86 (China)'], ['+91', '+91 (India)'],
  ['+234', '+234 (Nigeria)'], ['+225', '+225 (Ivory Coast)'], ['+353', '+353 (Ireland)'], ['+380', '+380 (Ukraine)'], ['+971', '+971 (UAE)'],
  ['+972', '+972 (Israel)'],
];

type RegionOption = Pick<AmazonRegionViewModel, 'region' | 'visibleName'>;


/** The `url` of a `{ code, url }` answer with this code (an absolute http(s) address), else null. */
function codeUrl(text: string, code: string): string | null {
  try {
    const body = JSON.parse(text) as { code?: unknown; url?: unknown };
    return body.code === code && typeof body.url === 'string' && /^https?:\/\//.test(body.url) ? body.url : null;
  } catch {
    return null;
  }
}

export default function Index() {
  usePageTitle();
  const navigate = useNavigate();
  const { search } = useLocation();
  const session = useSession();

  // AuthenticationViewModel / LoginViewModel (every string defaults to "")
  const [vm, setVm] = useState({ name: '', email: '', password: '', confirmPassword: '', region: '', countryCode: '', mobileNumber: '' });
  const [login, setLogin] = useState({ email: '', password: '' });
  const [otp, setOtp] = useState(''); // the code as typed: a string, so a leading 0 survives

  const [emailPage, setEmailPage] = useState(true);
  const [otpPage, setOtpPage] = useState(false);
  const [firstPage, setFirstPage] = useState(false);
  const [secondPage, setSecondPage] = useState(false);
  const [loginErrorMessage, setLoginErrorMessage] = useState('');
  const [subscribeErrorMessage, setSubscribeErrorMessage] = useState('');
  const [subscribeInfoMessage, setSubscribeInfoMessage] = useState('');
  const [otpSuccessShown, setOtpSuccessShown] = useState(false); // OtpSucessfullHide == "display:block;"
  const [signUpTab, setSignUpTab] = useState(false); // SwitchTab(1) in OnInitializedAsync: "Sign In" is the active tab
  const [regions, setRegions] = useState<RegionOption[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [v, setV] = useState<Record<string, VResult>>({});
  const storeV = (patch: Record<string, VResult>) => setV((p) => ({ ...p, ...patch }));

  const returnUrl = useRef<string | null>(null);
  const started = useRef(false);
  const infoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    returnUrl.current = queryString(parseQuery(search), 'returnUrl');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // the regions are only needed by the last sign-up step (the Connect Amazon form): they are fetched when it opens, once
  const regionsStarted = useRef(false);
  useEffect(() => {
    if (!secondPage || regionsStarted.current) return;
    regionsStarted.current = true;
    safe(async () => {
      const res = await api.get<RegionOption[]>('Authentication/regions/all');
      if (res !== null) setRegions([{ region: '', visibleName: 'Please select a region...' }, ...res]);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondPage]);
  useEffect(() => () => { if (infoTimer.current) clearTimeout(infoTimer.current); }, []);

  const clearInfo = () => {
    if (infoTimer.current) clearTimeout(infoTimer.current);
    infoTimer.current = null;
    setSubscribeInfoMessage('');
    setOtpSuccessShown(false);
  };

  // ---- validators (one per Validation) ----
  const validateName = (): VResult => {
    const name = vm.name;
    if (isNullOrWhiteSpace(name)) return vError('Name is required.');
    return name.trim().includes(' ') ? V_OK : vError('Please enter full name.');
  };

  const validateEmail = async (): Promise<VResult> => {
    const email = vm.email;
    if (isNullOrWhiteSpace(email)) return vError('Email is required.');
    if (EMAIL_REGEX.test(email)) {
      const exists = (await request<CommonBooleanResult>('GET', `Authentication/account/duplicate/check?email=${encodeURIComponent(email)}`)) ?? { result: false };
      return exists.result === true ? vError('Account already exists, please use Login.') : V_OK;
    }
    return vError('Please enter email in valid format.');
  };

  const validatePass = (): VResult => {
    const pass = vm.password;
    if (isNullOrWhiteSpace(pass)) return vError('Password is required.');
    return isStrongPassword(pass) ? V_OK : vError(PASSWORD_RULE_MESSAGE);
  };

  const validateConfPass = (): VResult => {
    const conf = vm.confirmPassword;
    if (isNullOrWhiteSpace(conf)) return vError('Confirm Password is required.');
    return conf === vm.password ? V_OK : vError('Passwords do not match!');
  };

  const validateMobileNumber = (): VResult => {
    const mobile = vm.mobileNumber;
    if (isNullOrWhiteSpace(vm.countryCode)) return vError('Please select a country code.');
    if (isNullOrWhiteSpace(mobile)) return vError('Mobile number is required.');
    if (!/^\p{Nd}+$/u.test(mobile)) return vError('Please enter a valid mobile number (numeric only).');
    if (mobile.length < 10 || mobile.length > 15) return vError('Mobile number must be between 10 and 15 digits.');
    return V_OK;
  };

  const validateRegion = (): VResult => {
    const reg = vm.region;
    return isNullOrWhiteSpace(reg) || reg.startsWith('Please') ? vError('Please select a region!') : V_OK;
  };

  const validateEmailLogin = (): VResult => (isNullOrWhiteSpace(login.email) ? vError('Email is required!') : V_OK);
  const validatePassLogin = (): VResult => (isNullOrWhiteSpace(login.password) ? vError('Password is required!') : V_OK);

  // ---- actions ----
  const switchTab = (page: number) => {
    if (page === 0) setSignUpTab(true);
    else if (page === 1) setSignUpTab(false);
  };

  /** Runs a sign-up handler: spinner on while it runs, any failure becomes a readable message instead of a stuck page. */
  const signUpAction = (fn: () => Promise<void>) => () => {
    setIsLoading(true);
    fn()
      .catch((e: unknown) => { console.error(e); clearInfo(); setSubscribeErrorMessage(errorMessage(e)); })
      .finally(() => setIsLoading(false));
  };

  const sendOtp = signUpAction(async () => {
    setSubscribeErrorMessage('');
    clearInfo();
    if (await validateAll([['email', validateEmail]], storeV)) {
      const response = await api.send('POST', 'Authentication/Send/VerifyEmail', { email: vm.email });
      // sign-up has moved to eStore Factory (server ESF_SELF_SERVE_CLOSED): no code is mailed, go there instead
      const closed = response.status === 403 ? codeUrl(response.text, 'SELF_SERVE_CLOSED') : null;
      if (closed) {
        navigateExternal(closed);
        return;
      }
      if (!response.ok) throw new RequestFailed(response.status, response.text);
      const result = response.json<boolean>();
      if (result) {
        // ShowInfoMessage("OTP sent successfully! Please check your email.", 100)
        setSubscribeInfoMessage('OTP sent successfully! Please check your email.');
        infoTimer.current = setTimeout(() => setSubscribeInfoMessage(''), 100 * 1000);
        setOtpSuccessShown(true);
        setEmailPage(false);
        setOtpPage(true);
      } else {
        setSubscribeErrorMessage('Somthing went wrong.');
      }
    }
  });

  const backToEmailPage = () => {
    clearInfo();
    setSubscribeErrorMessage('');
    setOtpPage(false);
    setEmailPage(true);
  };

  const verifyOtp = signUpAction(async () => {
    setSubscribeErrorMessage('');
    if (isSixDigitOtp(otp)) {
      const result = await request<boolean>('POST', 'Authentication/Person/VerifyEmailOTP', { email: vm.email, otp: Number(otp.trim()) });
      if (result) {
        clearInfo();
        setOtpPage(false);
        setFirstPage(true);
      } else {
        clearInfo();
        setSubscribeErrorMessage('OTP is required or entered OTP is invalid.');
      }
    } else {
      clearInfo();
      setSubscribeErrorMessage('OTP is required or entered OTP is invalid.');
    }
  });

  const loadSubscribeSecondPage = signUpAction(async () => {
    setSubscribeErrorMessage('');
    const rules: Rule[] = [['name', validateName], ['password', validatePass], ['confirm', validateConfPass], ['mobile', validateMobileNumber]];
    if (await validateAll(rules, storeV)) {
      const response = await api.send('POST', 'Authentication/account/create', vm);
      // sign-up has moved to eStore Factory (server ESF_SELF_SERVE_CLOSED): go there instead
      const closed = response.status === 403 ? codeUrl(response.text, 'SELF_SERVE_CLOSED') : null;
      if (closed) {
        navigateExternal(closed);
        return;
      }
      if (!response.ok) {
        setSubscribeErrorMessage(messageForStatus(response.status, response.text));
        return;
      }
      const personId = readGuid(response);
      if (personId === ZERO_GUID) {
        setSubscribeErrorMessage('Email id is already in use, please login.');
      } else if (sameGuid(personId, APP_STORE_GUID)) {
        navigate('/confirmation');
      } else {
        // the server session now belongs to the new person: the client is logged in too (no Amazon account yet)
        session.set({ isUserLoggedIn: true, isUserAmazonConnected: false, userName: vm.name, userId: personId });
        setFirstPage(false);
        setSecondPage(true);
        clearInfo();
      }
    }
  });

  const connectAmazon = signUpAction(async () => {
    setSubscribeErrorMessage('');
    if (await validateAll([['region', validateRegion]], storeV)) {
      const urlResponse = await request<ConsentUrlViewModel>('GET', 'Authentication/consent/url?region=' + encodeURIComponent(vm.region));
      if (urlResponse !== null) hardNavigate(urlResponse.url);
    }
  });

  const goToHome = () => navigate('/home');

  const loginFailed = () => {
    session.set({ isUserLoggedIn: false, isUserAmazonConnected: false });
    setLoginErrorMessage('Username and/or Password are not correct.');
  };

  const performLogin = () => {
    setIsLoading(true);
    setLoginErrorMessage('');
    (async () => {
      if (!(await validateAll([['loginEmail', validateEmailLogin], ['loginPass', validatePassLogin]], storeV))) return;
      const response = await api.send('POST', 'Authentication/perform/login', { email: login.email, password: login.password, rememberMe: false });
      // this account is now signed in on eStore Factory
      const esfSignIn = response.status === 409 ? codeUrl(response.text, 'USE_ESF_SIGN_IN') : null;
      if (esfSignIn) {
        navigateExternal(esfSignIn);
        return;
      }
      if (!response.ok) {
        setLoginErrorMessage(messageForStatus(response.status, response.text));
        return;
      }
      let parsed: Partial<LoginResultViewModel> | null;
      try {
        parsed = response.json<Partial<LoginResultViewModel>>();
      } catch {
        parsed = null;
      }
      if (parsed === null || typeof parsed !== 'object' || typeof parsed.personId !== 'string' || typeof parsed.tokenCount !== 'number') {
        setLoginErrorMessage(GENERIC_ERROR); // not a login answer: never treat it as a logged-in user
        return;
      }
      const result = { personId: parsed.personId, tokenCount: parsed.tokenCount, name: parsed.name ?? null };
      if (sameGuid(result.personId, APP_STORE_GUID)) {
        navigate('/confirmation');
      } else if (result.tokenCount < 0 || result.personId === ZERO_GUID) {
        loginFailed();
      } else {
        const connected = result.tokenCount > 0;
        session.set({ isUserLoggedIn: true, isUserAmazonConnected: connected, userName: result.name ?? '', userId: result.personId });
        if (!followReturnUrl(returnUrl.current, navigate)) navigate(connected ? '/dashboard' : '/home');
      }
    })()
      .catch((e: unknown) => { console.error(e); setLoginErrorMessage(errorMessage(e)); })
      .finally(() => setIsLoading(false));
  };

  // Everyone signs in on eStore Factory now: not signed in there = go to its sign-in page (?direct=1 keeps this form, for people not moved yet)
  const esfSignInUrl = session.esfLogin?.code === 'ESF_NO_SESSION' ? session.esfLogin.signInUrl : null;
  useEffect(() => {
    if (session.ready && !session.isUserLoggedIn && esfSignInUrl && !wantsDirect(search)) navigateExternal(esfSignInUrl);
  }, [session.ready, session.isUserLoggedIn, esfSignInUrl, search]);

  // Already signed in when the page has loaded (opened from eStore Factory's services page, which signs in on the way, or a
  // bookmark): straight into the app, never the sign-in form. Decided once, at load: signing up also marks the person
  // signed in, and they stay here for the next step.
  const signedInAtLoad = useRef<boolean | null>(null);
  useEffect(() => {
    if (!session.ready || signedInAtLoad.current !== null) return;
    signedInAtLoad.current = session.isUserLoggedIn;
    if (session.isUserLoggedIn && !followReturnUrl(returnUrl.current, navigate)) {
      navigate(session.isUserAmazonConnected ? '/dashboard' : '/home', { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.ready]);

  /** Common login: the eStore Factory session becomes the Refunzo session; without one, eStore Factory's sign-in page comes first. */
  const [esfBusy, setEsfBusy] = useState(false);
  const signInWithEsf = () => {
    setEsfBusy(true);
    setLoginErrorMessage('');
    (async () => {
      const x = await exchangeEsfSession(true);
      if (x.ok) {
        if (!(await session.load())) { setLoginErrorMessage(GENERIC_ERROR); return; }
        if (!followReturnUrl(returnUrl.current, navigate)) navigate('/dashboard');
        return;
      }
      const signInUrl = x.signInUrl ?? session.esfLogin?.signInUrl ?? null;
      if ((x.code === 'ESF_NO_SESSION' || x.code === 'ESF_SIGNED_OUT') && signInUrl) { navigateExternal(signInUrl); return; }
      setLoginErrorMessage(x.message);
    })()
      .catch((e: unknown) => { console.error(e); setLoginErrorMessage(errorMessage(e)); })
      .finally(() => setEsfBusy(false));
  };

  // Signed out of Refunzo earlier (ESF_SIGNED_OUT): coming back here is a choice to sign in again, so ask eStore Factory straight away.
  // Still signed in there = into the app; not = its sign-in page. Never Refunzo's old form (?direct=1 keeps it).
  const signedOutRetried = useRef(false);
  useEffect(() => {
    if (!session.ready || session.isUserLoggedIn || signedOutRetried.current || wantsDirect(search)) return;
    if (session.esfLogin?.code !== 'ESF_SIGNED_OUT') return;
    signedOutRetried.current = true;
    signInWithEsf();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.ready, session.isUserLoggedIn, session.esfLogin?.code, search]);

  const performResetPassword = () => {
    setIsLoading(false);
    navigate('/forgot-password');
  };

  const setVmField = (k: keyof typeof vm) => (e: { target: { value: string } }) => setVm((p) => ({ ...p, [k]: e.target.value }));

  const step = emailPage ? 0 : otpPage ? 1 : firstPage ? 2 : 3;
  const tab = signUpTab ? 'signup' : 'signin';
  const inputIcon = (icon: string, input: ReactNode) => <div className="ui-input-icon"><i className={`fa ${icon} ui-lead`} aria-hidden="true" />{input}</div>;

  // While the page is on its way somewhere else (into the app, to eStore Factory's sign-in, or asking eStore Factory again after a
  // sign-out), show the loading splash, never a flash of the old form. ?direct=1 always shows the form.
  const leaving = !wantsDirect(search) && (
    (session.isUserLoggedIn && signedInAtLoad.current !== false)
    || Boolean(esfSignInUrl)
    || (session.esfLogin?.code === 'ESF_SIGNED_OUT' && !loginErrorMessage)
    || esfBusy
  );
  if (leaving) return <BootFallback side="app" />;

  return (
    <div className="ui-auth">
      <div className="ui-auth-card is-wide">
        <Logo width="150px" className="ui-auth-logo" />
        <SegmentedTabs fill idPrefix="auth" ariaLabel="Sign in or create an account" value={tab} onChange={(k) => switchTab(k === 'signup' ? 0 : 1)}
          tabs={[{ key: 'signin', label: 'Sign In' }, { key: 'signup', label: 'Create Account' }]} />

        <TabPanel idPrefix="auth" tab="signin" value={tab}>
          <h1 className="ui-auth-title">Welcome back</h1>
          <p className="ui-auth-sub">Sign in to see your refunds and cases.</p>
          <form onSubmit={(e) => { e.preventDefault(); performLogin(); }} noValidate>
            {loginErrorMessage !== '' && <Notice tone="error">{loginErrorMessage}</Notice>}
            <div className="ui-fieldrow">
              <label className="ui-label" htmlFor="login-email">Email</label>
              {inputIcon('fa-envelope', <input id="login-email" type="email" placeholder="Email Address" autoComplete="username" className={`form-control${vClass(v.loginEmail)}`} value={login.email}
                onChange={(e) => setLogin((p) => ({ ...p, email: e.target.value }))} />)}
              <ValidationError result={v.loginEmail} />
            </div>
            <div className="ui-fieldrow">
              <label className="ui-label" htmlFor="login-password">Password</label>
              <PasswordInput id="login-password" placeholder="Password" autoComplete="current-password" className={vClass(v.loginPass)} value={login.password}
                onChange={(e) => setLogin((p) => ({ ...p, password: e.target.value }))} />
              <ValidationError result={v.loginPass} />
            </div>
            <BusyButton type="submit" className="btn btn-primary w-100" busy={isLoading}>Sign In</BusyButton>
            <div className="text-center mt-3">
              <a href="#" onClick={(e) => { e.preventDefault(); performResetPassword(); }} className="btn btn-link">Forgot Password?</a>
            </div>
          </form>
          {session.esfLogin && (
            <div className="text-center mt-2">
              <p className="ui-auth-sub">or</p>
              <BusyButton type="button" className="btn btn-outline-primary w-100" busy={esfBusy} onClick={signInWithEsf}>Continue with eStore Factory</BusyButton>
            </div>
          )}
        </TabPanel>

        <TabPanel idPrefix="auth" tab="signup" value={tab}>
          <h1 className="ui-auth-title">Create your account</h1>
          <p className="ui-auth-sub">Four quick steps and your refunds are on their way.</p>
          <Steps steps={['Email', 'Verify', 'Details', 'Connect']} current={step} />
          {subscribeInfoMessage !== '' && otpSuccessShown && <Notice tone="success">{subscribeInfoMessage}</Notice>}
          {subscribeErrorMessage !== '' && <Notice tone="error">{subscribeErrorMessage}</Notice>}

          {emailPage && (
            <form onSubmit={(e) => { e.preventDefault(); sendOtp(); }} noValidate>
              <div className="ui-fieldrow">
                <label className="ui-label" htmlFor="signup-email">Email</label>
                {inputIcon('fa-envelope', <input id="signup-email" type="email" placeholder="Email Address" autoComplete="email" autoFocus className={`form-control${vClass(v.email)}`} value={vm.email} onChange={setVmField('email')} />)}
                <ValidationError result={v.email} />
              </div>
              <BusyButton type="submit" className="btn btn-primary w-100" busy={isLoading}>Send OTP</BusyButton>
              <div className="text-center mt-3">
                <a className="btn btn-link" href="#" onClick={(e) => { e.preventDefault(); switchTab(1); }}>Already have an account?</a>
              </div>
            </form>
          )}

          {otpPage && (
            <form onSubmit={(e) => { e.preventDefault(); verifyOtp(); }} noValidate>
              <div className="ui-fieldrow">
                <label className="ui-label" htmlFor="signup-otp">One-time code</label>
                {inputIcon('fa-key', <input id="signup-otp" type="text" inputMode="numeric" maxLength={6} autoComplete="one-time-code" autoFocus className="form-control text-center" placeholder="Enter OTP" value={otp} onChange={(e) => setOtp(e.target.value)} />)}
              </div>
              <div className="ui-btn-row">
                <button type="button" onClick={backToEmailPage} className="btn btn-secondary" disabled={isLoading}>Back</button>
                <BusyButton type="submit" className="btn btn-primary" busy={isLoading}>Verify OTP</BusyButton>
              </div>
            </form>
          )}

          {firstPage && (
            <form onSubmit={(e) => { e.preventDefault(); loadSubscribeSecondPage(); }} noValidate>
              <div className="ui-fieldrow">
                <label className="ui-label" htmlFor="signup-name">Full name</label>
                {inputIcon('fa-user', <input id="signup-name" type="text" placeholder="Full Name" autoComplete="name" autoFocus className={`form-control${vClass(v.name)}`} value={vm.name} onChange={setVmField('name')} />)}
                <ValidationError result={v.name} />
              </div>
              <div className="ui-fieldrow">
                <label className="ui-label" htmlFor="signup-password">Password</label>
                <PasswordInput id="signup-password" placeholder="Password" autoComplete="new-password" className={vClass(v.password)} value={vm.password} onChange={setVmField('password')} />
                <ValidationError result={v.password} />
                {v.password?.status !== 'error' && <div className="ui-hint">{PASSWORD_RULE_MESSAGE}</div>}
              </div>
              <div className="ui-fieldrow">
                <label className="ui-label" htmlFor="signup-confirm">Confirm password</label>
                <PasswordInput id="signup-confirm" placeholder="Confirm Password" autoComplete="new-password" className={vClass(v.confirm)} value={vm.confirmPassword} onChange={setVmField('confirmPassword')} />
                <ValidationError result={v.confirm} />
              </div>
              <div className="ui-fieldrow">
                <label className="ui-label" htmlFor="signup-mobile">Mobile number</label>
                <div className="ui-phone">
                  <SearchableSelect ariaLabel="Country code" placeholder="Code" searchPlaceholder="Search countries…" value={vm.countryCode} onChange={(c) => setVm((p) => ({ ...p, countryCode: c }))}
                    options={COUNTRY_CODES.map(([code, label]) => ({ value: code, label }))} />
                  <input id="signup-mobile" type="text" inputMode="tel" placeholder="MobileNumber" autoComplete="tel-national" className={`form-control${vClass(v.mobile)}`} value={vm.mobileNumber} onChange={setVmField('mobileNumber')} />
                </div>
                <ValidationError result={v.mobile} />
              </div>
              <BusyButton type="submit" className="btn btn-primary w-100" busy={isLoading}>Sign Up</BusyButton>
            </form>
          )}

          {secondPage && (
            <form onSubmit={(e) => { e.preventDefault(); connectAmazon(); }} noValidate>
              <p className="ui-auth-sub" style={{ textAlign: 'left' }}>Your account is ready. Connect your Amazon seller account so we can find your refunds, or do it later from the home page.</p>
              <div className="ui-fieldrow">
                <label className="ui-label" htmlFor="signup-region">Marketplace</label>
                <SearchableSelect ariaLabel="Region" disabled={regions.length === 0} status={vStatus(v.region)} placeholder="Please select a region..." searchPlaceholder="Search regions…" value={vm.region} onChange={(r) => setVm((p) => ({ ...p, region: r }))}
                  options={regions.filter((r) => (r.region ?? '') !== '').map((r) => ({ value: r.region ?? '', label: r.visibleName ?? '' }))} />
                <ValidationError result={v.region} />
              </div>
              <BusyButton type="submit" className="btn btn-primary w-100" busy={isLoading}>Connect Amazon</BusyButton>
              <button type="button" className="btn btn-secondary w-100 mt-2" onClick={goToHome}>Go to Home</button>
            </form>
          )}
        </TabPanel>
      </div>
    </div>
  );
}
