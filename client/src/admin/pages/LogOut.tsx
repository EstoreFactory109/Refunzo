import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { send } from '../api';
import { useAdminSession } from '../state/session';

/**
 * LogOut.razor ("/logout"): ends the SERVER session (POST Authentication/logout; the Blazor page only forgot its own state), then clears the client state and goes to
 * the sign-in page. A failed logout call still signs the client out.
 */
export default function LogOut() {
  const session = useAdminSession();
  const navigate = useNavigate();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    send('POST', 'Authentication/logout')
      .catch((e: unknown) => console.error(e))
      .finally(() => { session.reset(); navigate('/', { replace: true }); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <span className="ui-sr-only" role="status">Signing out…</span>; // the page behind is already gone: nothing to draw while the request runs
}
