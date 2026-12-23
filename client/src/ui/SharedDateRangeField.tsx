import { DateRangeField } from './DateRangeField';
import { addMonths, tomorrow, ymd } from '../lib/dates';
import { useDateRange } from '../state/dateRange';

/**
 * The app's shared period (state/dateRange.tsx) as a list toolbar field: All time until the user picks a period, and the period they pick stays when
 * they move to another page. `undated` says that the list keeps its rows without a date whatever the period (cases never updated, shipments
 * without a date in their name), so the field says so while a period is chosen.
 */
export function SharedDateRangeField({ undated = false }: { undated?: boolean }) {
  const { range, setRange } = useDateRange();
  const start = range?.start ?? '', end = range?.end ?? '';
  return (
    <DateRangeField
      start={start} end={end} onAllTime={() => setRange(null)} onRange={(a, b) => setRange({ start: a, end: b })}
      // one end typed while on All time: the other end is the dashboards' old default (9 months back / tomorrow); a cleared input is ignored
      onStart={(v) => { if (v) setRange({ start: v, end: end || ymd(tomorrow()) }); }}
      onEnd={(v) => { if (v) setRange({ start: start || ymd(addMonths(tomorrow(), -9)), end: v }); }}
      note={range && undated ? 'Rows without a date are always shown.' : undefined}
    />
  );
}
