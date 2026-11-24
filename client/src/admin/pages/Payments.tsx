import { DataGrid, type Column } from '../../components/DataGrid';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PageHeader } from '../../ui/PageHeader';
import { TopProgress } from '../../ui/TopProgress';
import { useServerGrid } from '../../lib/useServerGrid';
import { str } from '../../lib/format';
import { get } from '../api';
import { useAdminNav } from '../AdminLayout';
import type { AdminPersonCreditCardGridViewModel } from '../types/wire';

const cell = { cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' };
const white = (v: string | null) => <span style={{ color: 'white' }}>{str(v)}</span>;

/** Payments.razor ("/payments"): the cards every client has stored (read-only). */
export default function Payments() {
  useAdminNav('payments');
  // the server searches, filters, sorts and pages (a real-time table: read live)
  const grid = useServerGrid<AdminPersonCreditCardGridViewModel>({ path: 'Person/credit/cards', get, what: 'Loading the payment methods' });

  const columns: Column<AdminPersonCreditCardGridViewModel>[] = [
    { key: 'clientName', caption: 'Client', width: '5%', ...cell, render: (r) => str(r.clientName) },
    { key: 'last4Digits', caption: 'Last 4 Digits', width: '15%', ...cell, render: (r) => <span style={{ color: 'white' }}>XXXX-XXXX-XXXX-{str(r.last4Digits)}</span> },
    { key: 'expiryDate', caption: 'Expiry Date', width: '15%', ...cell, render: (r) => white(r.expiryDate) },
    { key: 'cardBrand', caption: 'Brand', width: '15%', ...cell, render: (r) => white(r.cardBrand) },
    { key: 'cardCountry', caption: 'Country', width: '15%', ...cell, render: (r) => white(r.cardCountry) },
  ];

  return (
    <>
      <PageHeader title="Customer Payment Methods" subtitle="The cards clients have on file." />
      <ErrorBanner message={grid.error} onClose={() => grid.setError('')} />
      <TopProgress active={grid.loading} />
      <DataGrid columns={columns} data={grid.rows} rowKey={(r) => r.id ?? `${r.personId}${r.last4Digits}`}
        loading={grid.loading && grid.data === null} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }} />
    </>
  );
}
