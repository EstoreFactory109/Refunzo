import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { send } from '../api';
import { navigateExternal } from '../../lib/externalNav';
import { signOutOfEsf } from '../../lib/esfLogin';
import { useAdminSession } from '../state/session';

/**
 * LogOut.razor ("/logout"): ends the SERVER session (POST Authentication/logout; the Blazor page only forgot its own state) and clears the client state.
 * With eStore Factory's shared login on, it also signs out there and goes to eStore Factory's sign-in page; otherwise to this back office's start page.
 * A failed logout call still signs the client out.
 */
export default function LogOut() {
  const session = useAdminSession();
  const navigate = useNavigate();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try { await send('POST', 'Authentication/logout'); } catch (e) { console.error(e); }
      // eStore Factory signs everyone in: sign out there too and go to its sign-in page, never this back office's password form.
      // The client state is left alone until then: clearing it first would open the start page, which could sign the admin back in
      // with the eStore Factory cookie that is still there. Shared login off (404) or unreachable: this back office's start page.
      try {
        const r = await send('GET', 'esf/links');
        const links = r.ok ? r.json<{ signInUrl?: string; logoutUrl?: string }>() : null;
        if (links?.signInUrl) {
          await signOutOfEsf(links.logoutUrl);
          navigateExternal(links.signInUrl);
          return;
        }
      } catch (e) { console.error(e); }
      session.reset();
      navigate('/', { replace: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <span className="ui-sr-only" role="status">Signing out…</span>; // the page behind is already gone: nothing to draw while the request runs
}
