/** Chart.js settings for the dark UI, shared by the admin and the customer dashboard: flat translucent fill (no gradient), quiet grid, tooltip in the panel colours. */
export function chartOptions() {
  const tick = { color: '#9aa4b2', font: { family: 'Inter, Helvetica, sans-serif', size: 12 } };
  return {
    responsive: true, maintainAspectRatio: false,
    interaction: { mode: 'index' as const, intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: { backgroundColor: '#1b202a', borderColor: '#3a4352', borderWidth: 1, titleColor: '#f8fafc', bodyColor: '#d5dae1', padding: 10, displayColors: false },
    },
    scales: {
      x: { grid: { display: false }, border: { color: '#2e3542' }, ticks: tick },
      y: { beginAtZero: true, grid: { color: '#2e3542' }, border: { display: false }, ticks: tick },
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
