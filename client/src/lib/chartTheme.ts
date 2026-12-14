import type { Options } from 'highcharts';

/**
 * Highcharts settings of the earnings chart (both dashboards), copied from Bid-Bison's "Daily Performance Trend"
 * (dashboard/lib/adv-sales-overview-chart.tsx; docs/BIDBISON_UI_SPEC.md section 6.3): 480px, card-coloured background,
 * muted labels, #2E3542 grid, shared HTML tooltip in the raised surface colour, Bid-Bison's first series colour.
 */
export const CHART_COLOURS = ['#8992d4', '#ca8787', '#98cabb', '#d8b349'];

export function earningsSeries(data: number[]) {
  return [{ type: 'line' as const, name: 'Reimbursements', data, color: CHART_COLOURS[0], lineWidth: 3, marker: { radius: 4 } }];
}

export function chartOptions(labels: string[], points: number[]): Options {
  const label = { style: { color: '#9AA4B2' } };
  return {
    chart: { height: 480, backgroundColor: '#151922', style: { fontFamily: 'Inter, Helvetica, sans-serif' } },
    title: { text: '' },
    credits: { enabled: false },
    accessibility: { enabled: false },
    xAxis: { title: { text: 'Month', style: { color: '#9AA4B2' } }, categories: labels, labels: label, lineColor: '#2E3542', gridLineColor: '#2E3542' },
    yAxis: { title: { text: '' }, min: 0, labels: { ...label, formatter() { return Number(this.value).toLocaleString(); } }, gridLineColor: '#2E3542' },
    legend: { itemStyle: { color: '#9AA4B2' }, itemHoverStyle: { color: '#9AA4B2' } },
    tooltip: {
      useHTML: true, shared: true, backgroundColor: '#1B202A', borderColor: '#2E3542',
      style: { color: '#9AA4B2', fontSize: '14px' },
      pointFormatter() { return `<span style="color:${this.color}">●</span> <span>${this.series.name}</span>: <b>${(this.y ?? 0).toLocaleString()}</b><br/>`; },
    },
    series: earningsSeries(points),
  };
}
