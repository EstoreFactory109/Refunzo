import { StatusCard } from '../ui/StatusCard';
import { usePageTitle } from './authHelpers';

/** Confirmation.razor ("/confirmation"): "Amazon account connected" page. The button is a plain anchor (a full page load of /app), as in the original. */
export default function Confirmation() {
  usePageTitle();
  return (
    <StatusCard tone="success" title="Amazon account connected" actions={<a className="btn btn-primary" href="/app">Go to sign in</a>}>
      <p>Thank you! You have successfully connected your Amazon account to Refunzo.</p>
      <p>Please note that it may take up to 48 Hours before we can pull and show all your data.</p>
      <p>You may sign in again to continue to use Refunzo.</p>
    </StatusCard>
  );
}
