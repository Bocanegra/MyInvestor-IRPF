let annualChart;
let flowChart;

export function renderCharts(portfolio, operations) {
  const years = Object.keys(portfolio.annual).sort();
  const gains = years.map((year) => Number(portfolio.annual[year].gains));
  const losses = years.map((year) => Number(portfolio.annual[year].losses));
  const annualCanvas = document.getElementById('annual-chart');
  annualChart?.destroy();
  annualChart = new Chart(annualCanvas, {
    type: 'bar',
    data: { labels: years, datasets: [{ label: 'Ganancias', data: gains }, { label: 'Pérdidas', data: losses }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { labels: { color: '#243247' } } },
      scales: { x: { ticks: { color: '#41506a' } }, y: { ticks: { color: '#41506a' } } }
    }
  });

  const byYear = {};
  for (const op of operations.filter((item) => item.status === 'CONFIRMADA' && item.fiscal?.net)) {
    const year = op.dateOperation.slice(0, 4);
    byYear[year] ||= { purchases: 0, sales: 0 };
    byYear[year][op.type === 'COMPRA' ? 'purchases' : 'sales'] += Number(op.fiscal.net);
  }
  const flowYears = Object.keys(byYear).sort();
  const flowCanvas = document.getElementById('flow-chart');
  flowChart?.destroy();
  flowChart = new Chart(flowCanvas, {
    type: 'bar',
    data: {
      labels: flowYears,
      datasets: [
        { label: 'Compras', data: flowYears.map((year) => byYear[year].purchases) },
        { label: 'Ventas', data: flowYears.map((year) => byYear[year].sales) }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { labels: { color: '#243247' } } },
      scales: { x: { ticks: { color: '#41506a' } }, y: { ticks: { color: '#41506a' } } }
    }
  });
}
