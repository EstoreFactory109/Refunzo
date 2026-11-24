/** Chart.js settings for the dark UI, shared by the admin and the customer dashboard: flat translucent fill (no gradient), quiet grid, tooltip in the panel colours. */
export function chartOptions() {
  const tick = { color: '#9b9ba4', font: { family: 'Nunito, sans-serif', size: 12 } };
  return {
    responsive: true, maintainAspectRatio: false,
    interaction: { mode: 'index' as const, intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: { backgroundColor: '#1b1b1e', borderColor: '#3b3b42', borderWidth: 1, titleColor: '#f2f2f3', bodyColor: '#c9c9d0', padding: 10, displayColors: false },
    },
    scales: {
      x: { grid: { display: false }, border: { color: '#2a2a2f' }, ticks: tick },
      y: { beginAtZero: true, grid: { color: '#2a2a2f' }, border: { display: false }, ticks: tick },
    },
  };
}

/** The one line of the earnings chart: red, smooth, with a flat translucent area under it. */
export function earningsDataset(data: number[]) {
  return {
    label: 'Reimbursements', data, fill: true, tension: 0.35, borderWidth: 2,
    backgroundColor: 'rgba(229, 72, 77, 0.12)', borderColor: '#e5484d', pointRadius: 3, pointHoverRadius: 6, pointBackgroundColor: '#e5484d',
  };
}
