import { useEffect, useRef, useState } from 'react';
import type { Chart } from 'highcharts';
import { chartOptions, earningsSeries } from './chartTheme';

let loading: Promise<typeof import('highcharts')> | null = null;
/** Highcharts is fetched the first time a dashboard needs it (not with the app). */
function loadHighcharts() {
  loading ??= import('highcharts');
  return loading;
}

/**
 * The earnings chart of both dashboards (Highcharts, Bid-Bison's look). The chart code loads in the background, so the cards and the toolbar paint first; `ready` turns true once the chart exists
 * (the page shows a placeholder over the empty chart until then). The chart is refilled whenever `labels` / `points` change, and destroyed on unmount.
 */
export function useEarningsChart(enabled: boolean, labels: string[], points: number[]) {
  const chartEl = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const latest = useRef({ labels, points });
  latest.current = { labels, points };
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void loadHighcharts().then((m) => {
      const el = chartEl.current;
      if (cancelled || !el) return;
      const Highcharts = (m as unknown as { default?: typeof m }).default ?? m;
      chartRef.current = Highcharts.chart(el, chartOptions(latest.current.labels, latest.current.points));
      setReady(true);
    });
    return () => { cancelled = true; chartRef.current?.destroy(); chartRef.current = null; setReady(false); };
  }, [enabled]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.update({ xAxis: { categories: labels }, series: earningsSeries(points) }, true, true);
  }, [labels, points, enabled]);

  return { chartEl, ready };
}
