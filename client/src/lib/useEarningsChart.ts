import { useEffect, useRef, useState } from 'react';
import type { Chart } from 'chart.js';
import { chartOptions, earningsDataset } from './chartTheme';

let registered: Promise<typeof import('chart.js')> | null = null;
/** Chart.js is fetched the first time a dashboard needs it (not with the app), and registered once. */
function loadChartJs() {
  registered ??= import('chart.js').then((m) => { m.Chart.register(...m.registerables); return m; });
  return registered;
}

/**
 * The earnings line chart of both dashboards. The chart code loads in the background, so the cards and the toolbar paint first; `ready` turns true once the chart exists
 * (the page shows a placeholder over the empty canvas until then). The chart is cleared and refilled whenever `labels` / `points` change, and destroyed on unmount.
 */
export function useEarningsChart(enabled: boolean, labels: string[], points: number[]) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const latest = useRef({ labels, points });
  latest.current = { labels, points };
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void loadChartJs().then(({ Chart: Ctor }) => {
      const canvas = canvasRef.current;
      if (cancelled || !canvas) return;
      const chart = new Ctor(canvas, { type: 'line', data: { labels: latest.current.labels, datasets: [earningsDataset(latest.current.points)] }, options: chartOptions() });
      chartRef.current = chart;
      setReady(true);
    });
    return () => { cancelled = true; chartRef.current?.destroy(); chartRef.current = null; setReady(false); };
  }, [enabled]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.data.labels = labels;
    chart.data.datasets = [earningsDataset(points)];
    chart.update();
  }, [labels, points, enabled]);

  return { canvasRef, ready };
}
