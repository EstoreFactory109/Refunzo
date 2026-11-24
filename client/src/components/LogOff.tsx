import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSession } from '../state/session';

/** LogOff.razor: clears the client session state and goes to the app root (the login page). */
export function LogOff() {
  const session = useSession();
  const navigate = useNavigate();
  useEffect(() => {
    session.set({ isUserLoggedIn: false, isUserAmazonConnected: false });
    navigate('/', { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null; // the redirect is immediate: nothing to draw
}
