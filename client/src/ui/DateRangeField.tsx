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
  /** YYYY-MM-DD */
  start: string;
  end: string;
  onStart: (v: string) => void;
  onEnd: (v: string) => void;
  /** both ends at once (the picker / a preset); default: onStart then onEnd */
  onRange?: (start: string, end: string) => void;
  label?: string;
}

/**
 * The dashboards' period in Bid-Bison's way: one antd RangePicker (`size="large"`, 250px, `MMM DD, YYYY`, no clear button, presets) under a bold label.
 * The two plain date inputs named "Start" / "End" stay in the page for assistive technology and scripts (same values, same change handlers),
 * visually hidden and out of the Tab order: the picker is the control people see and use.
 */
export function DateRangeField({ start, end, onStart, onEnd, onRange, label = 'Date Range' }: DateRangeFieldProps) {
  const value: [Dayjs | null, Dayjs | null] = [start ? dayjs(start, ISO) : null, end ? dayjs(end, ISO) : null];
  return (
    <div className="ui-field rf-range">
      <span className="ui-label" id="rf-range-label">{label}</span>
      <RangePicker
        size="large" format="MMM DD, YYYY" allowClear={false} presets={presets()} value={value} aria-labelledby="rf-range-label"
        style={{ width: 250, padding: '10px 10px' }} popupClassName="rf-range-pop"
        onChange={(v) => {
          const s = v?.[0]?.format(ISO) ?? '', e = v?.[1]?.format(ISO) ?? '';
          if (!s || !e) return;
          if (onRange) onRange(s, e); else { onStart(s); onEnd(e); }
        }}
      />
      <div className="visually-hidden">
        <label htmlFor="dash-start">Start</label>
        <input id="dash-start" type="date" tabIndex={-1} value={start} onChange={(e) => onStart(e.target.value)} />
        <label htmlFor="dash-end">End</label>
        <input id="dash-end" type="date" tabIndex={-1} value={end} onChange={(e) => onEnd(e.target.value)} />
      </div>
    </div>
  );
}
