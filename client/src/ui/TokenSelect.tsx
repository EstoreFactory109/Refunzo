import { SearchableSelect } from './SearchableSelect';
import type { PersonTokenViewModel } from '../types/wire';

/** The text of one connected seller account: `SellerName (PartnerId)`, or just the name when there is no partner id. */
export const tokenLabel = (t: PersonTokenViewModel): string => (t.sellerName ?? '') + (!t.sellerPartnerId || t.sellerPartnerId.trim() === '' ? '' : ' (' + t.sellerPartnerId + ')');

/** The "which seller account" picker of the customer pages: a labelled, searchable list of the connected accounts (the pages put "ALL" first). Pass it to the page's DataGrid as `toolbar` (it then sits in the table card's top row, as on Bid-Bison). */
export function TokenSelect({ tokens, value, onChange, label = 'Seller account', loading = false }: { tokens: PersonTokenViewModel[]; value: string; onChange: (id: string) => void; label?: string; /** the list is on its way: the box is disabled and says so */ loading?: boolean }) {
  return (
    <div className="ui-field">
      <span className="ui-label">{label}</span>
      <SearchableSelect ariaLabel={label} value={value} onChange={onChange} searchPlaceholder="Search accounts…" disabled={loading} placeholder={loading ? 'Loading…' : undefined} options={tokens.map((t) => ({ value: t.id, label: tokenLabel(t) }))} />
    </div>
  );
}
