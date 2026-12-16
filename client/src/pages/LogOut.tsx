import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { LogOff } from '../components/LogOff';
import { signOutOfEsf } from '../lib/esfLogin';
import { StatusCard } from '../ui/StatusCard';
import { useSession } from '../state/session';
import { usePageTitle } from './authHelpers';

/**
 * LogOut.razor ("/logout", inside the auth layout): ends the server session (POST Authentication/logout), then clears the client state and goes to
 * the login page (<LogOff />). A failed logout call still logs the client out.
 */
export default function LogOut() {
  usePageTitle();
  const session = useSession();
  const [done, setDone] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const esfLogout = session.esf?.logoutUrl;
    api.send('POST', 'Authentication/logout')
      .catch((e: unknown) => console.error(e))
      // an eStore Factory customer leaves eStore Factory too, or its cookie would sign them straight back in elsewhere
      .then(() => signOutOfEsf(esfLogout))
      .finally(() => { session.reset(); setDone(true); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <StatusCard tone="loading" title="Signing you out…">You will be taken to the sign-in page.</StatusCard>
      {done && <LogOff />}
    </>
  );
}
