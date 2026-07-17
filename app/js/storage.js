async function request(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) throw new Error(payload.error || `Error HTTP ${response.status}`);
  return payload;
}

const portfolioPath = (path, portfolioId) => {
  const separator = path.includes('?') ? '&' : '?';
  return portfolioId ? `${path}${separator}portfolioId=${encodeURIComponent(portfolioId)}` : path;
};

export const storage = {
  loadPortfolios: () => request('/api/portfolios'),
  createPortfolio: (name) => request('/api/portfolios/create', { method: 'POST', body: JSON.stringify({ name }) }),
  selectPortfolio: (portfolioId) => request('/api/portfolios/select', { method: 'POST', body: JSON.stringify({ portfolioId }) }),
  deletePortfolio: (portfolioId, confirmationName) => request('/api/portfolios/delete', {
    method: 'POST', body: JSON.stringify({ portfolioId, confirmationName })
  }),
  loadData: (portfolioId) => request(portfolioPath('/api/data', portfolioId)),
  saveData: (data, portfolioId) => request(portfolioPath('/api/data', portfolioId), { method: 'POST', body: JSON.stringify(data) }),
  loadConfig: () => request('/api/config'),
  saveConfig: (config) => request('/api/config', { method: 'POST', body: JSON.stringify(config) }),
  listBackups: (portfolioId) => request(portfolioPath('/api/backups', portfolioId)),
  restoreBackup: (filename, portfolioId) => request(portfolioPath('/api/restore', portfolioId), {
    method: 'POST', body: JSON.stringify({ filename })
  })
};
