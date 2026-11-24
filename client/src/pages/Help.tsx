import { LogOff } from '../components/LogOff';
import { EmptyState } from '../ui/EmptyState';
import { PageHeader } from '../ui/PageHeader';
import { useSession } from '../state/session';
import { usePageTitle } from './authHelpers';

/** Help.razor ("/help", inside the auth layout): a placeholder heading for a logged-in session, otherwise <LogOff />. */
export default function Help() {
  usePageTitle();
  const session = useSession();
  if (session.isUserLoggedIn !== true) return <LogOff />;
  return (
    <>
      <PageHeader title="Self support videos" subtitle="Short guides on how to use Refunzo." />
      <div className="ui-card"><EmptyState icon="fa-video" title="Videos are on their way" hint="Until then, open a ticket from Tickets and we will help you." /></div>
    </>
  );
}
