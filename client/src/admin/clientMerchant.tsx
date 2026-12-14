import { useCallback, useEffect, useMemo, useState } from 'react';
import { errorText } from '../lib/errors';
import { get } from './api';
import { ZERO_GUID, useAdminSession } from './state/session';
import { SearchableSelect } from '../ui/SearchableSelect';
import type { AdminListOfClientsViewModel, AdminListOfMerchantsViewModel } from './types/wire';

export const guidEq = (a: string | null | undefined, b: string | null | undefined): boolean => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/**
 * The client / merchant pick lists shared by the dashboard and the reconciliation pages (the same logic was pasted into each Blazor page).
 *  - IsAdmin gets "All Clients" on top; everybody gets "All Merchants" on top of the merchants of the chosen client (none when "All Clients").
 *  - Choosing a client resets the merchant to "All Merchants". Both choices are kept in the session while moving between pages.
 *  - A client the user may not pick (not in the list) falls back to "All Clients" for IsAdmin, and to the first allowed client otherwise (the Blazor page
 *    showed everybody's rows to a user with no grant).
 * Nothing is requested until `enabled` (the page's gate) is true.
 */
export function useClientMerchant(enabled = true) {
  const session = useAdminSession();
  const [allClients, setAllClients] = useState<AdminListOfClientsViewModel[]>([]);
  const [allMerchants, setAllMerchants] = useState<AdminListOfMerchantsViewModel[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      try {
        const [c, m] = await Promise.all([get<AdminListOfClientsViewModel[]>('Person/clients'), get<AdminListOfMerchantsViewModel[]>('Person/merchants')]);
        if (cancelled) return;
        // a body that is not a list (it should never be) is treated as an empty list instead of crashing the page
        setAllClients(Array.isArray(c) ? c : []);
        setAllMerchants(Array.isArray(m) ? m : []);
      } catch (e) {
        console.error(e);
        if (!cancelled) setError(errorText(e, 'Loading the clients'));
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [enabled]);

  const clients = useMemo<AdminListOfClientsViewModel[]>(
    () => (session.isAdmin ? [{ personId: ZERO_GUID, clientName: 'All Clients', isClient: 1 }, ...allClients] : allClients),
    [allClients, session.isAdmin],
  );

  const clientId = useMemo(() => {
    if (!loaded) return ZERO_GUID;
    if (clients.some((c) => guidEq(c.personId, session.selectedClientId))) return session.selectedClientId;
    return clients[0]?.personId ?? ZERO_GUID;
  }, [loaded, clients, session.selectedClientId]);

  const merchants = useMemo<AdminListOfMerchantsViewModel[]>(() => {
    const own = guidEq(clientId, ZERO_GUID) ? [] : allMerchants.filter((m) => guidEq(m.personId, clientId));
    return [{ personId: ZERO_GUID, personTokenId: ZERO_GUID, merchantName: 'All Merchants', region: '' }, ...own];
  }, [allMerchants, clientId]);

  const merchantId = useMemo(
    () => (merchants.some((m) => guidEq(m.personTokenId, session.selectedMerchantId)) ? session.selectedMerchantId : ZERO_GUID),
    [merchants, session.selectedMerchantId],
  );

  const setClientId = useCallback((id: string) => session.set({ selectedClientId: id, selectedMerchantId: ZERO_GUID }), [session]);
  const setMerchantId = useCallback((id: string) => session.set({ selectedMerchantId: id }), [session]);
  /**
   * clientId / merchantId are final: the lists have loaded, OR the answer is already known without them - an IsAdmin user on "All Clients" (always in their list)
   * stays on "All Clients" + "All Merchants" (no merchant belongs to "All Clients"). Pages ask for their data once this is true, so that common case does not wait
   * for the pick lists first, and no page asks twice (once before and once after the lists arrive).
   */
  const ready = loaded || (enabled && session.isAdmin && guidEq(session.selectedClientId, ZERO_GUID));
  return { clients, merchants, clientId, merchantId, setClientId, setMerchantId, loaded, ready, error };
}

/**
 * The two pick lists as searchable dropdowns (client, merchant), laid out as labelled fields; pass them to the page's DataGrid as `toolbar`, or put them in a `.ui-toolbar` card (the dashboard, with its dates).
 * With no client assigned (a user without IsAdmin and without any grant) the server sends no data at all: say why.
 */
export function ClientMerchantSelects({ pick }: { pick: ReturnType<typeof useClientMerchant> }) {
  if (pick.loaded && pick.clients.length === 0 && pick.error === '') {
    return <p role="status" style={{ margin: 0, color: 'var(--muted)' }}>No clients are assigned to you yet. Ask an administrator to grant access.</p>;
  }
  return (
    <>
      <div className="ui-field">
        <span className="ui-label">Client</span>
        <SearchableSelect ariaLabel="Client" value={pick.clientId} onChange={pick.setClientId} searchPlaceholder="Search clients…"
          options={pick.clients.map((c) => ({ value: c.personId, label: c.clientName ?? '' }))} />
      </div>
      <div className="ui-field">
        <span className="ui-label">Merchant</span>
        <SearchableSelect ariaLabel="Merchant" value={pick.merchantId} onChange={pick.setMerchantId} searchPlaceholder="Search merchants…"
          options={pick.merchants.map((m) => ({ value: m.personTokenId, label: m.merchantName ?? '' }))} />
      </div>
    </>
  );
}
