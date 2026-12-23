import { useId, useState, type ReactNode } from 'react';
import { DatePicker } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';

const { RangePicker } = DatePicker;
const ISO = 'YYYY-MM-DD';

/** Bid-Bison's range presets (component/range-picker): no "Today". */
function presets(): { label: string; value: [Dayjs, Dayjs] }[] {
  const t = dayjs().startOf('day');
  return [
    { label: 'Yesterday', value: [t.subtract(1, 'day'), t.subtract(1, 'day')] },
    { label: 'Last 7 days', value: [t.subtract(7, 'day'), t.subtract(1, 'day')] },
    { label: 'This week', value: [t.startOf('week'), t] },
    { label: 'Last week', value: [t.subtract(1, 'week').startOf('week'), t.subtract(1, 'week').endOf('week').startOf('day')] },
    { label: 'Last 30 days', value: [t.subtract(30, 'day'), t.subtract(1, 'day')] },
    { label: 'This month', value: [t.startOf('month'), t] },
    { label: 'Last month', value: [t.subtract(1, 'month').startOf('month'), t.subtract(1, 'month').endOf('month').startOf('day')] },
    { label: 'Year to date', value: [t.startOf('year'), t] },
  ];
}

export interface DateRangeFieldProps {
  /** YYYY-MM-DD; both '' = All time */
  start: string;
  end: string;
  onStart: (v: string) => void;
  onEnd: (v: string) => void;
  /** both ends at once (the picker / a preset); default: onStart then onEnd */
  onRange?: (start: string, end: string) => void;
  /** offers "All time" (a button under the calendar, and the clear button); called when it is chosen */
  onAllTime?: () => void;
  label?: string;
  /** a line under the field, e.g. what the period leaves out */
  note?: ReactNode;
}

/**
 * The dashboards' period in Bid-Bison's way: one antd RangePicker (`size="large"`, 250px, `MMM DD, YYYY`, presets) under a bold label.
 * With `onAllTime` it also offers "All time" (no period), which it shows as "All time → Today" while chosen.
 * The two plain date inputs named "Start" / "End" stay in the page for assistive technology and scripts (same values, same change handlers),
 * visually hidden and out of the Tab order: the picker is the control people see and use.
 */
export function DateRangeField({ start, end, onStart, onEnd, onRange, onAllTime, label = 'Date Range', note }: DateRangeFieldProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const value: [Dayjs | null, Dayjs | null] = [start ? dayjs(start, ISO) : null, end ? dayjs(end, ISO) : null];
  const allTime = () => { setOpen(false); onAllTime?.(); };
  return (
    <div className="ui-field rf-range">
      <span className="ui-label" id={`${id}-label`}>{label}</span>
      <RangePicker
        size="large" format="MMM DD, YYYY" allowClear={onAllTime !== undefined} presets={presets()} value={value} aria-labelledby={`${id}-label`}
        placeholder={['All time', 'Today']} open={open} onOpenChange={setOpen}
        style={{ width: 250, padding: '10px 10px' }} popupClassName="rf-range-pop"
        renderExtraFooter={onAllTime ? () => <button type="button" className="rf-range-all" onClick={allTime}>All time</button> : undefined}
        onChange={(v) => {
          if (!v) { if (onAllTime) allTime(); return; }
          const s = v[0]?.format(ISO) ?? '', e = v[1]?.format(ISO) ?? '';
          if (!s || !e) return;
          if (onRange) onRange(s, e); else { onStart(s); onEnd(e); }
        }}
      />
      {note && <span className="rf-range-note">{note}</span>}
      <div className="visually-hidden">
        <label htmlFor={`${id}-start`}>Start</label>
        <input id={`${id}-start`} type="date" tabIndex={-1} value={start} onChange={(e) => onStart(e.target.value)} />
        <label htmlFor={`${id}-end`}>End</label>
        <input id={`${id}-end`} type="date" tabIndex={-1} value={end} onChange={(e) => onEnd(e.target.value)} />
      </div>
    </div>
  );
}
