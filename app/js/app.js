import { storage } from './storage.js';
import { gmail } from './gmail.js';
import { parseMyInvestorEml, parseMyInvestorText } from './parser.js';
import { computePortfolio, operationTotals } from './fiscal.js';
import {
  consolidateOperations, findOperationMatch, mergeImportedOperations, operationReferences, prepareNewImportedOperation
} from './dedup.js';
import { renderCharts } from './charts.js';
import {
  isValidTradingViewSymbol, normalizeTradingViewSymbol, quoteConfiguration,
  suggestTradingViewSymbols, tradingViewSymbolUrl
} from './quotes.js';
import {
  D, csvEscape, deepClone, downloadText, formatDate, formatDateTime, formatMoney,
  formatNumber, nowIso, parseDecimalInput, uid
} from './utils.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));
const h = (value) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));

const viewInfo = {
  summary: ['Resumen', 'Situación de la cartera y resultados realizados.'],
  operations: ['Operaciones', 'Compras, ventas y entradas manuales.'],
  fiscal: ['Fiscalidad', 'Asignación FIFO y ganancias o pérdidas patrimoniales.'],
  gmail: ['Importación de datos', 'Elige una única vía para incorporar operaciones de MyInvestor.'],
  data: ['Datos', 'Exportaciones, importaciones y copias de seguridad.']
};

let data;
let config;
let portfolioCatalog;
let activePortfolioId;
let portfolio;
let previewResult = null;
let toastTimer;
let currentQuotePosition = null;

function toast(message, isError = false) {
  const element = $('#toast');
  element.textContent = message;
  element.style.background = isError ? 'rgba(150,25,48,.94)' : 'rgba(27,40,58,.92)';
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 3500);
}

function activePortfolioRecord() {
  return portfolioCatalog?.portfolios?.find((item) => item.id === activePortfolioId) || null;
}

function activePortfolioName() {
  return activePortfolioRecord()?.name || 'Cartera';
}

function portfolioFilenamePart() {
  return activePortfolioName().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cartera';
}

function gmailPortfolioLabel() {
  const safeName = activePortfolioName().replace(/["\\]/g, '').trim() || activePortfolioId;
  return `${config.gmailLabel}/${safeName}`;
}

function resetImportPreview() {
  previewResult = null;
  ['#operation-dialog', '#quote-dialog', '#trash-dialog', '#portfolio-dialog'].forEach((selector) => {
    const dialog = $(selector);
    if (dialog?.open) dialog.close();
  });
  $('#gmail-preview-card')?.classList.add('hidden');
  const progress = $('#sync-progress');
  if (progress) progress.textContent = 'Selecciona un método de importación.';
}

function renderPortfolioControls() {
  const select = $('#portfolio-select');
  if (!select || !portfolioCatalog) return;
  select.innerHTML = portfolioCatalog.portfolios.map((item) =>
    `<option value="${h(item.id)}" ${item.id === activePortfolioId ? 'selected' : ''}>${h(item.name)}</option>`
  ).join('');
  $('#delete-portfolio').disabled = portfolioCatalog.portfolios.length <= 1;
  $('#import-portfolio-name').textContent = activePortfolioName();
  $('#backup-portfolio-name').textContent = activePortfolioName();
  document.title = `IRPF Inversiones 0.5.0 · ${activePortfolioName()}`;
}

async function loadActivePortfolio({ notify = false } = {}) {
  data = await storage.loadData(activePortfolioId);
  data.assetPrices ||= {};
  const mergedDuplicates = await consolidateStoredDuplicates({ notify: false });
  resetImportPreview();
  renderAll();
  if ($('#view-data').classList.contains('active')) await renderBackups();
  if (notify) {
    const suffix = mergedDuplicates ? `; ${mergedDuplicates} duplicados consolidados` : '';
    toast(`Cartera «${activePortfolioName()}» cargada${suffix}`);
  }
}

async function switchPortfolio(portfolioId) {
  if (!portfolioId || portfolioId === activePortfolioId) return;
  const select = $('#portfolio-select');
  const previousId = activePortfolioId;
  const previousData = data;
  select.disabled = true;
  try {
    const result = await storage.selectPortfolio(portfolioId);
    portfolioCatalog = result.catalog;
    activePortfolioId = portfolioCatalog.activePortfolioId;
    await loadActivePortfolio({ notify: true });
  } catch (error) {
    try {
      const reverted = await storage.selectPortfolio(previousId);
      portfolioCatalog = reverted.catalog;
      activePortfolioId = previousId;
      data = previousData;
      renderAll();
    } catch { renderPortfolioControls(); }
    toast(error.message, true);
  } finally { select.disabled = false; }
}

function openCreatePortfolioDialog() {
  $('#portfolio-dialog-mode').value = 'create';
  $('#portfolio-dialog-title').textContent = 'Nueva cartera';
  $('#portfolio-dialog-description').textContent = 'Introduce un nombre para identificarla. Sus operaciones y cálculos fiscales serán independientes.';
  $('#portfolio-name-label').textContent = 'Nombre de la cartera';
  $('#portfolio-name-input').value = '';
  $('#portfolio-dialog-submit').textContent = 'Crear cartera';
  $('#portfolio-dialog-submit').className = 'primary';
  $('#portfolio-dialog').showModal();
  $('#portfolio-name-input').focus();
}

function openDeletePortfolioDialog() {
  if (portfolioCatalog.portfolios.length <= 1) {
    toast('No se puede eliminar la única cartera', true);
    return;
  }
  const name = activePortfolioName();
  $('#portfolio-dialog-mode').value = 'delete';
  $('#portfolio-dialog-title').textContent = `Eliminar «${name}»`;
  $('#portfolio-dialog-description').textContent = 'Se eliminarán definitivamente sus operaciones, cotizaciones, papelera, auditoría y copias de seguridad.';
  $('#portfolio-name-label').textContent = `Escribe exactamente «${name}» para confirmar`;
  $('#portfolio-name-input').value = '';
  $('#portfolio-dialog-submit').textContent = 'Eliminar definitivamente';
  $('#portfolio-dialog-submit').className = 'danger';
  $('#portfolio-dialog').showModal();
  $('#portfolio-name-input').focus();
}

async function submitPortfolioForm(event) {
  event.preventDefault();
  const mode = $('#portfolio-dialog-mode').value;
  const input = $('#portfolio-name-input').value;
  const submit = $('#portfolio-dialog-submit');
  submit.disabled = true;
  try {
    if (mode === 'create') {
      const result = await storage.createPortfolio(input);
      portfolioCatalog = result.catalog;
      activePortfolioId = portfolioCatalog.activePortfolioId;
      $('#portfolio-dialog').close();
      await loadActivePortfolio();
      toast(`Cartera «${activePortfolioName()}» creada`);
      return;
    }
    const deletedName = activePortfolioName();
    const result = await storage.deletePortfolio(activePortfolioId, input);
    portfolioCatalog = result.catalog;
    activePortfolioId = portfolioCatalog.activePortfolioId;
    $('#portfolio-dialog').close();
    await loadActivePortfolio();
    toast(`Cartera «${deletedName}» eliminada`);
  } catch (error) { toast(error.message, true); }
  finally { submit.disabled = false; }
}

async function saveData(message = 'Cambios guardados') {
  $('#save-status').textContent = 'Guardando…';
  await storage.saveData(data, activePortfolioId);
  $('#save-status').textContent = `Guardado ${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
  renderAll();
  if (message) toast(message);
}

function showView(name) {
  $$('.view').forEach((view) => view.classList.toggle('active', view.id === `view-${name}`));
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === name));
  $('#view-title').textContent = viewInfo[name][0];
  $('#view-subtitle').textContent = viewInfo[name][1];
  $('#new-operation').style.display = name === 'operations' || name === 'summary' ? '' : 'none';
  if (name === 'data') renderBackups();
}

function renderAll() {
  renderPortfolioControls();
  portfolio = computePortfolio(data);
  renderSummary();
  renderOperations();
  renderFiscal();
  renderCharts(portfolio, data.operations);
}

function metric(label, value, note = '', className = '') {
  return `<div class="metric"><span>${h(label)}</span><strong class="${className}">${h(value)}</strong>${note ? `<small>${h(note)}</small>` : ''}</div>`;
}

function renderSummary() {
  const years = Object.keys(portfolio.annual).sort();
  const currentYear = String(new Date().getFullYear());
  const selectedYear = portfolio.annual[currentYear] ? currentYear : years.at(-1);
  const annual = portfolio.annual[selectedYear] || { net: '0', gains: '0', losses: '0', possibleRepurchases: 0 };
  const totals = operationTotals(data.operations);
  $('#summary-cards').innerHTML = [
    metric(`Resultado ${selectedYear || 'actual'}`, formatMoney(annual.net), 'Ganancias y pérdidas realizadas', D(annual.net).gte(0) ? 'positive' : 'negative'),
    metric('Compras acumuladas', formatMoney(totals.purchases), 'Importe neto, gastos incluidos'),
    metric('Ventas acumuladas', formatMoney(totals.sales), 'Importe neto de transmisión'),
    metric('Gastos acumulados', formatMoney(totals.expenses), `${annual.possibleRepurchases || 0} alertas de posible recompra`)
  ].join('');
  $('#positions-summary').innerHTML = positionsTable(portfolio.positions);
}

function positionsTable(positions) {
  if (!positions.length) return '<div class="empty">No hay posiciones abiertas.</div>';
  return `<table><thead><tr><th>Activo</th><th>ISIN</th><th>Cantidad</th><th>Coste fiscal</th><th>Coste medio</th><th>Cotización</th></tr></thead><tbody>${positions.map((position) => {
    const quote = quoteConfiguration(data.assetPrices, position.isin);
    return `<tr><td><strong>${h(position.asset.name)}</strong><br><span class="info">${h(position.asset.assetType)}</span></td><td>${h(position.isin)}</td><td>${h(formatNumber(position.quantity))}</td><td>${h(formatMoney(position.fiscalCost))}</td><td>${h(formatMoney(position.averageCost))}</td><td><button class="mini ${quote ? 'primary' : 'secondary'}" data-open-quote="${h(position.isin)}">${quote ? 'Ver cotización' : 'Configurar'}</button>${quote ? `<br><span class="quote-symbol-label">${h(quote.symbol)}</span>` : '<br><span class="info">Sin asociar</span>'}</td></tr>`;
  }).join('')}</tbody></table>`;
}

function showQuoteEmpty(message = 'Configura un símbolo para consultar la cotización.') {
  $('#quote-status').textContent = message;
  $('#tradingview-widget').innerHTML = '<div class="quote-widget-empty">La cotización se cargará aquí.</div>';
}

function renderTradingViewWidget(position, symbol) {
  const normalized = normalizeTradingViewSymbol(symbol);
  const host = $('#tradingview-widget');
  host.innerHTML = '<div class="tradingview-widget-container"><div class="tradingview-widget-container__widget"></div></div>';
  $('#quote-status').textContent = `Cargando ${normalized}…`;
  const script = document.createElement('script');
  script.type = 'text/javascript';
  script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-symbol-overview.js';
  script.async = true;
  script.textContent = JSON.stringify({
    symbols: [[position.asset.name, `${normalized}|1D`]],
    chartOnly: false,
    width: '100%',
    height: '100%',
    autosize: true,
    locale: 'es',
    colorTheme: 'light',
    isTransparent: true,
    changeMode: 'price-and-percent',
    dateRanges: ['1d|1', '1m|30', '3m|60', '12m|1D', '60m|1W', 'all|1M']
  });
  script.addEventListener('load', () => { $('#quote-status').textContent = `Cotización ${normalized}. Datos externos de TradingView.`; });
  script.addEventListener('error', () => { showQuoteEmpty('No se pudo cargar TradingView. Comprueba la conexión y el símbolo configurado.'); });
  host.querySelector('.tradingview-widget-container').appendChild(script);
}

function updateQuoteDialog(position, { renderWidget = true } = {}) {
  currentQuotePosition = position;
  const saved = quoteConfiguration(data.assetPrices, position.isin);
  const suggestions = suggestTradingViewSymbols(position.asset);
  const suggestion = suggestions[0] || '';
  const simpleSuggestion = suggestions.find((candidate) => !candidate.includes(':')) || '';
  $('#quote-isin').value = position.isin;
  $('#quote-dialog-title').textContent = position.asset.name;
  $('#quote-dialog-subtitle').textContent = `${position.isin} · ${position.asset.market || 'Mercado no indicado'}${position.asset.ticker ? ` · ${position.asset.ticker}` : ''}`;
  $('#quote-symbol').value = saved?.symbol || suggestion || '';
  const suggestionButton = $('#use-quote-suggestion');
  suggestionButton.dataset.symbol = suggestion;
  suggestionButton.textContent = suggestion ? `Usar ${suggestion}` : '';
  suggestionButton.classList.toggle('hidden', !suggestion || suggestion === saved?.symbol);
  const simpleButton = $('#use-simple-quote-suggestion');
  simpleButton.dataset.symbol = simpleSuggestion;
  simpleButton.textContent = simpleSuggestion ? `Probar solo ${simpleSuggestion}` : '';
  simpleButton.classList.toggle('hidden', !simpleSuggestion || simpleSuggestion === suggestion || simpleSuggestion === saved?.symbol);
  $('#remove-quote').classList.toggle('hidden', !saved);
  $('#refresh-quote').classList.toggle('hidden', !saved);
  $('#open-tradingview').classList.toggle('hidden', !saved);
  if (saved) {
    $('#open-tradingview').href = tradingViewSymbolUrl(saved.symbol);
    if (renderWidget) renderTradingViewWidget(position, saved.symbol);
  } else {
    $('#open-tradingview').href = 'https://www.tradingview.com/markets/';
    showQuoteEmpty(suggestion
      ? `Se propone ${suggestion}. Confírmalo con «Guardar y mostrar».`
      : 'Introduce el ticker o el símbolo de TradingView, por ejemplo QUTM o XETR:QUTM.');
  }
}

function openQuoteDialog(isin) {
  const position = portfolio.positions.find((item) => item.isin === isin);
  if (!position) return;
  $('#quote-dialog').showModal();
  updateQuoteDialog(position);
}

async function saveQuoteConfiguration(event) {
  event.preventDefault();
  if (!currentQuotePosition) return;
  const symbol = normalizeTradingViewSymbol($('#quote-symbol').value);
  if (!isValidTradingViewSymbol(symbol)) {
    toast('Introduce un ticker o un símbolo válido, por ejemplo QUTM o XETR:QUTM', true);
    return;
  }
  const isin = currentQuotePosition.isin.toUpperCase();
  const before = quoteConfiguration(data.assetPrices, isin);
  data.assetPrices ||= {};
  data.assetPrices[isin] = {
    provider: 'TRADINGVIEW',
    symbol,
    assetName: currentQuotePosition.asset.name,
    updatedAt: nowIso()
  };
  data.auditLog.push({
    id: uid('audit'), action: 'SET_QUOTE_SYMBOL', isin, before, after: deepClone(data.assetPrices[isin]), at: nowIso()
  });
  await saveData('Cotización configurada');
  updateQuoteDialog(currentQuotePosition);
}

async function removeQuoteConfiguration() {
  if (!currentQuotePosition) return;
  const isin = currentQuotePosition.isin.toUpperCase();
  const before = quoteConfiguration(data.assetPrices, isin);
  if (!before || !confirm(`¿Eliminar la asociación ${before.symbol} para ${currentQuotePosition.asset.name}?`)) return;
  delete data.assetPrices[isin];
  data.auditLog.push({ id: uid('audit'), action: 'REMOVE_QUOTE_SYMBOL', isin, before, at: nowIso() });
  await saveData('Asociación de cotización eliminada');
  updateQuoteDialog(currentQuotePosition, { renderWidget: false });
}

function operationYears() {
  return [...new Set(data.operations.map((op) => op.dateOperation?.slice(0, 4)).filter(Boolean))].sort().reverse();
}

function renderOperations() {
  const currentYearValue = $('#operation-year-filter').value;
  $('#operation-year-filter').innerHTML = '<option value="">Todos los años</option>' + operationYears().map((year) => `<option value="${year}">${year}</option>`).join('');
  $('#operation-year-filter').value = currentYearValue;
  const search = $('#operation-search').value.trim().toLowerCase();
  const type = $('#operation-type-filter').value;
  const year = $('#operation-year-filter').value;
  const operations = data.operations
    .filter((op) => !type || op.type === type)
    .filter((op) => !year || op.dateOperation?.startsWith(year))
    .filter((op) => !search || [op.asset?.name, op.asset?.isin, op.asset?.ticker, ...operationReferences(op)].some((value) => String(value || '').toLowerCase().includes(search)))
    .slice().sort((a, b) => String(b.dateExecution || b.dateOperation).localeCompare(String(a.dateExecution || a.dateOperation)));
  if (!operations.length) {
    $('#operations-table').innerHTML = '<div class="empty">No hay operaciones que coincidan con los filtros.</div>';
    return;
  }
  $('#operations-table').innerHTML = `<table><thead><tr><th>Fecha</th><th>Operación</th><th>Activo</th><th>Cantidad</th><th>Precio</th><th>Neto fiscal</th><th>Origen</th><th></th></tr></thead><tbody>${operations.map((op) => `<tr>
    <td>${h(formatDate(op.dateOperation))}<br><span class="info">${h(op.sourceReference || '')}</span></td>
    <td><span class="badge ${op.type === 'COMPRA' ? 'buy' : 'sell'}">${h(op.type)}</span>${op.status === 'BORRADOR' ? '<br><span class="badge warn">BORRADOR</span>' : ''}</td>
    <td><strong>${h(op.asset?.name)}</strong><br><span class="info">${h(op.asset?.isin)} · ${h(op.asset?.assetType)}</span></td>
    <td>${h(formatNumber(op.quantity))}</td><td>${h(formatMoney(op.priceOriginal, op.currencyOriginal))}</td>
    <td>${op.fiscal?.net ? h(formatMoney(op.fiscal.net)) : '<span class="badge warn">Pendiente</span>'}</td>
    <td>${h(op.source)}${op.manuallyModified ? '<br><span class="info">Modificada</span>' : ''}</td>
    <td><div class="table-actions"><button class="mini secondary" data-edit-op="${h(op.id)}">Editar</button><button class="mini danger" data-delete-op="${h(op.id)}">Eliminar</button></div></td>
  </tr>`).join('')}</tbody></table>`;
}

function fiscalYears() {
  return [...new Set([
    ...Object.keys(portfolio.annual),
    ...data.operations.map((op) => op.dateOperation?.slice(0, 4)).filter(Boolean)
  ])].sort().reverse();
}

function renderFiscal() {
  const select = $('#fiscal-year');
  const previous = select.value;
  const years = fiscalYears();
  select.innerHTML = years.length ? years.map((year) => `<option>${year}</option>`).join('') : `<option>${new Date().getFullYear()}</option>`;
  select.value = years.includes(previous) ? previous : (years[0] || String(new Date().getFullYear()));
  const year = select.value;
  const annual = portfolio.annual[year] || { gains: '0', losses: '0', net: '0', proceeds: '0', acquisition: '0', possibleRepurchases: 0 };
  $('#tax-guidance').innerHTML = `<div class="card-head"><h2>Información oficial para Renta ${h(year)}</h2></div><a class="official-link" href="https://sede.agenciatributaria.gob.es/Sede/irpf.html" target="_blank" rel="noopener noreferrer">Consultar IRPF en la web de la AEAT</a>`;
  $('#fiscal-cards').innerHTML = [
    metric('Valor de transmisión', formatMoney(annual.proceeds)),
    metric('Valor de adquisición', formatMoney(annual.acquisition)),
    metric('Ganancia / pérdida', formatMoney(annual.net), '', D(annual.net).gte(0) ? 'positive' : 'negative'),
    metric('Posibles recompras', String(annual.possibleRepurchases), 'Requieren revisión fiscal')
  ].join('');
  const sales = portfolio.sales.filter((sale) => sale.operation.dateOperation.startsWith(year));
  if (!sales.length) {
    $('#fiscal-table').innerHTML = '<div class="empty">No hay ventas en este ejercicio.</div>';
    return;
  }
  $('#fiscal-table').innerHTML = `<table><thead><tr><th>Venta</th><th>Activo</th><th>Transmisión</th><th>Adquisición FIFO</th><th>Resultado</th><th>Lotes consumidos</th><th>Recompra</th></tr></thead><tbody>${sales.map((sale) => {
    if (!sale.valid) return `<tr><td>${h(formatDate(sale.operation.dateOperation))}</td><td>${h(sale.operation.asset.name)}</td><td colspan="5"><span class="badge error">${h(sale.error)}</span></td></tr>`;
    return `<tr><td>${h(formatDate(sale.operation.dateOperation))}<br><span class="info">${h(sale.operation.sourceReference || '')}</span></td><td><strong>${h(sale.operation.asset.name)}</strong><br><span class="info">${h(sale.operation.asset.isin)}</span></td><td>${h(formatMoney(sale.saleProceeds))}</td><td>${h(formatMoney(sale.acquisitionCost))}</td><td class="${D(sale.gainLoss).gte(0) ? 'positive' : 'negative'}"><strong>${h(formatMoney(sale.gainLoss))}</strong></td><td>${sale.allocations.map((allocation) => `${h(formatDate(allocation.purchaseDate))}: ${h(formatNumber(allocation.quantity))} uds.`).join('<br>')}</td><td>${sale.possibleRepurchase ? '<span class="badge warn">Revisar</span>' : '—'}</td></tr>`;
  }).join('')}</tbody></table>`;
}

function openOperationDialog(operation = null) {
  $('#operation-form').reset();
  $('#operation-form-title').textContent = operation ? 'Editar operación' : 'Nueva operación';
  $('#op-id').value = operation?.id || '';
  $('#op-type').value = operation?.type || 'COMPRA';
  $('#op-status').value = operation?.status || 'CONFIRMADA';
  $('#op-date').value = operation?.dateOperation || new Date().toISOString().slice(0, 10);
  $('#op-value-date').value = operation?.dateValue || '';
  $('#op-name').value = operation?.asset?.name || '';
  $('#op-isin').value = operation?.asset?.isin || '';
  $('#op-ticker').value = operation?.asset?.ticker || '';
  $('#op-asset-type').value = operation?.asset?.assetType || 'ACCION';
  $('#op-market').value = operation?.asset?.market || '';
  $('#op-quantity').value = operation?.quantity || '';
  $('#op-price').value = operation?.priceOriginal || '';
  $('#op-currency').value = operation?.currencyOriginal || 'EUR';
  $('#op-gross').value = operation?.grossOriginal || '';
  $('#op-commission').value = operation?.expenses?.commission || '0';
  $('#op-expenses').value = operation?.expenses?.otherExpenses || '0';
  $('#op-taxes').value = operation?.expenses?.taxes || '0';
  $('#op-net').value = operation?.netOriginal || '';
  $('#op-fiscal-net').value = operation?.fiscal?.net || '';
  $('#op-notes').value = operation?.notes || '';
  $('#operation-dialog').showModal();
}

function buildOperationFromForm(existing) {
  const type = $('#op-type').value;
  const quantity = D(parseDecimalInput($('#op-quantity').value));
  const price = D(parseDecimalInput($('#op-price').value));
  const currency = $('#op-currency').value;
  const commission = D(parseDecimalInput($('#op-commission').value || '0'));
  const otherExpenses = D(parseDecimalInput($('#op-expenses').value || '0'));
  const taxes = D(parseDecimalInput($('#op-taxes').value || '0'));
  const gross = $('#op-gross').value.trim() ? D(parseDecimalInput($('#op-gross').value)) : quantity.mul(price).toDecimalPlaces(2);
  const expenses = commission.plus(otherExpenses).plus(taxes);
  const net = $('#op-net').value.trim() ? D(parseDecimalInput($('#op-net').value)) : (type === 'COMPRA' ? gross.plus(expenses) : gross.minus(expenses));
  if (quantity.lte(0) || price.lt(0)) throw new Error('Cantidad y precio deben ser válidos');
  if ($('#op-status').value === 'CONFIRMADA' && $('#op-asset-type').value === 'PENDIENTE') throw new Error('Selecciona el tipo de activo o guarda la operación como borrador');
  let fiscal;
  let exchangeRate = null;
  if (currency === 'EUR') {
    fiscal = { currency: 'EUR', gross: gross.toFixed(2), commission: commission.toFixed(2), otherExpenses: otherExpenses.toFixed(2), taxes: taxes.toFixed(2), net: net.toFixed(2), unitPrice: gross.div(quantity).toDecimalPlaces(8).toString() };
  } else {
    if (!$('#op-fiscal-net').value.trim()) throw new Error('Indica el contravalor neto en EUR');
    const fiscalNet = D(parseDecimalInput($('#op-fiscal-net').value));
    const rate = fiscalNet.div(net);
    const fiscalCommission = commission.mul(rate).toDecimalPlaces(2);
    const fiscalExpenses = otherExpenses.mul(rate).toDecimalPlaces(2);
    const fiscalTaxes = taxes.mul(rate).toDecimalPlaces(2);
    const fiscalExpenseTotal = fiscalCommission.plus(fiscalExpenses).plus(fiscalTaxes);
    const fiscalGross = type === 'COMPRA' ? fiscalNet.minus(fiscalExpenseTotal) : fiscalNet.plus(fiscalExpenseTotal);
    fiscal = { currency: 'EUR', gross: fiscalGross.toFixed(2), commission: fiscalCommission.toFixed(2), otherExpenses: fiscalExpenses.toFixed(2), taxes: fiscalTaxes.toFixed(2), net: fiscalNet.toFixed(2), unitPrice: fiscalGross.div(quantity).toDecimalPlaces(8).toString() };
    exchangeRate = { source: existing?.exchangeRate?.source || 'MANUAL', direction: 'EUR_PER_CURRENCY_UNIT', value: rate.toDecimalPlaces(12).toString() };
  }
  const timestamp = nowIso();
  return {
    id: existing?.id || uid('op'), type, status: $('#op-status').value,
    source: existing?.source || 'MANUAL', sourceReference: existing?.sourceReference || '',
    sourceReferences: existing?.sourceReferences || (existing?.sourceReference ? [existing.sourceReference] : []),
    dateOperation: $('#op-date').value, dateValue: $('#op-value-date').value || null,
    dateExecution: existing?.dateExecution || null,
    asset: { name: $('#op-name').value.trim(), isin: $('#op-isin').value.trim().toUpperCase(), ticker: $('#op-ticker').value.trim(), assetType: $('#op-asset-type').value, market: $('#op-market').value.trim() },
    quantity: quantity.toString(), priceOriginal: price.toString(), currencyOriginal: currency,
    grossOriginal: gross.toFixed(2), expenses: { commission: commission.toFixed(2), otherExpenses: otherExpenses.toFixed(2), taxes: taxes.toFixed(2), currency },
    netOriginal: net.toFixed(2), fiscal, exchangeRate, notes: $('#op-notes').value.trim(),
    manuallyModified: Boolean(existing), createdAt: existing?.createdAt || timestamp, updatedAt: timestamp
  };
}

async function submitOperation(event) {
  event.preventDefault();
  try {
    const id = $('#op-id').value;
    const index = data.operations.findIndex((op) => op.id === id);
    const before = index >= 0 ? deepClone(data.operations[index]) : null;
    const operation = buildOperationFromForm(before);
    if (index >= 0) data.operations[index] = operation;
    else data.operations.push(operation);
    data.auditLog.push({ id: uid('audit'), action: index >= 0 ? 'UPDATE_OPERATION' : 'CREATE_OPERATION', operationId: operation.id, at: nowIso(), before, after: deepClone(operation) });
    $('#operation-dialog').close();
    await saveData(index >= 0 ? 'Operación actualizada' : 'Operación creada');
  } catch (error) { toast(error.message, true); }
}

async function deleteOperation(id) {
  const index = data.operations.findIndex((op) => op.id === id);
  if (index < 0 || !confirm('¿Mover esta operación a la papelera?')) return;
  const [operation] = data.operations.splice(index, 1);
  data.trash.push({ ...operation, deletedAt: nowIso() });
  data.auditLog.push({ id: uid('audit'), action: 'TRASH_OPERATION', operationId: id, at: nowIso() });
  await saveData('Operación movida a la papelera');
}

function renderTrash() {
  $('#trash-list').innerHTML = data.trash.length ? data.trash.map((op) => `<div class="trash-row"><div><strong>${h(op.asset?.name)}</strong><small>${h(formatDate(op.dateOperation))} · ${h(op.type)} · ${h(op.asset?.isin)}</small></div><button class="mini secondary" data-restore-op="${h(op.id)}">Restaurar</button></div>`).join('') : '<div class="empty">La papelera está vacía.</div>';
}

async function restoreTrash(id) {
  const index = data.trash.findIndex((op) => op.id === id);
  if (index < 0) return;
  const [operation] = data.trash.splice(index, 1);
  delete operation.deletedAt;
  operation.updatedAt = nowIso();
  data.operations.push(operation);
  data.auditLog.push({ id: uid('audit'), action: 'RESTORE_OPERATION', operationId: id, at: nowIso() });
  renderTrash();
  await saveData('Operación restaurada');
}

async function emptyTrash() {
  if (!data.trash.length || !confirm('¿Eliminar definitivamente todas las operaciones de la papelera?')) return;
  const ids = data.trash.map((op) => op.id);
  data.trash = [];
  data.auditLog.push({ id: uid('audit'), action: 'EMPTY_TRASH', operationIds: ids, at: nowIso() });
  renderTrash();
  await saveData('Papelera vaciada');
}


function annotatePreviewMatches(items) {
  const known = data.operations.map((operation) => deepClone(operation));
  for (const item of items) {
    if (!item.operation) continue;
    const match = findOperationMatch(known, item.operation);
    item.existing = match.index >= 0;
    item.matchReason = match.reason;
    if (match.index >= 0) known[match.index] = mergeImportedOperations(known[match.index], item.operation);
    else known.push(prepareNewImportedOperation(item.operation));
  }
  return items;
}

function duplicateState(item) {
  if (!item.existing) return '';
  return item.matchReason === 'EXECUTION_FINGERPRINT'
    ? '<span class="badge warn">Misma ejecución ya importada</span><br><span class="info">Coinciden ISIN, fecha/hora, tipo, títulos e importes</span><br>'
    : '<span class="badge warn">Actualizará existente</span><br><span class="info">Coincide la referencia de origen</span><br>';
}

function selectImportMethod(method) {
  const labels = {
    eml: 'Selecciona uno o varios archivos .eml.',
    text: 'Pega el texto de una orden finalizada de MyInvestor.',
    google: 'Configura el Client ID y conecta con Gmail.'
  };
  $$('[data-import-method]').forEach((button) => {
    const active = button.dataset.importMethod === method;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  $$('.import-panel').forEach((panel) => panel.classList.toggle('hidden', panel.id !== `import-panel-${method}`));
  previewResult = null;
  $('#gmail-preview-card').classList.add('hidden');
  $('#sync-progress').textContent = labels[method] || 'Selecciona un método de importación.';
}


async function previewEmlFiles(files) {
  const targetPortfolioId = activePortfolioId;
  const items = [];
  let current = 0;
  for (const file of files) {
    if (targetPortfolioId !== activePortfolioId) return;
    current += 1;
    $('#sync-progress').textContent = `Analizando ${current} de ${files.length}: ${file.name}`;
    try {
      const parsed = parseMyInvestorEml(await file.text(), file.name);
      items.push({ ...parsed, existing: false, selected: parsed.valid, filename: file.name, importMode: 'EML' });
    } catch (error) { items.push({ operation: null, valid: false, selected: false, existing: false, error: error.message, filename: file.name, importMode: 'EML' }); }
  }
  if (targetPortfolioId !== activePortfolioId) return;
  annotatePreviewMatches(items);
  previewResult = { items, total: files.length, mode: 'EML', portfolioId: targetPortfolioId };
  $('#sync-progress').textContent = `${files.length} correo${files.length === 1 ? '' : 's'} analizado${files.length === 1 ? '' : 's'}.`;
  renderGmailPreview();
}

function handleEmlFiles(fileList) {
  const files = Array.from(fileList || []).filter((file) => file.name.toLowerCase().endsWith('.eml'));
  if (!files.length) { toast('Selecciona al menos un archivo .eml', true); return; }
  previewEmlFiles(files).catch((error) => toast(error.message, true));
}


function analyzeMyInvestorText() {
  try {
    const raw = $('#myinvestor-text').value;
    const parsed = parseMyInvestorText(raw, { source: 'TEXT' });
    const items = annotatePreviewMatches([{ ...parsed, existing: false, selected: parsed.valid, importMode: 'TEXT' }]);
    const existing = items[0].existing;
    previewResult = {
      items,
      total: 1,
      mode: 'TEXT',
      portfolioId: activePortfolioId
    };
    $('#sync-progress').textContent = existing
      ? 'Texto analizado. La operación ya existe y se consolidará sin duplicarla.'
      : 'Texto analizado. Revisa la operación antes de importarla.';
    renderGmailPreview();
  } catch (error) {
    previewResult = null;
    $('#gmail-preview-card').classList.add('hidden');
    $('#sync-progress').textContent = `No se pudo analizar el texto: ${error.message}`;
    toast(error.message, true);
  }
}

async function connectGmail() {
  try {
    $('#gmail-state').textContent = 'Conectando…';
    const enteredClientId = $('#google-client-id').value.trim();
    if (enteredClientId !== config.googleClientId) config = (await storage.saveConfig({ googleClientId: enteredClientId })).config;
    await gmail.connect(config.googleClientId);
    $('#gmail-state').textContent = 'Conectado. Ya puedes sincronizar.';
    $('#connect-gmail').textContent = 'Reconectar';
    $('#sync-gmail').disabled = false;
    toast('Gmail conectado');
  } catch (error) {
    $('#gmail-state').textContent = 'No conectado';
    toast(error.message, true);
  }
}

async function syncGmail() {
  const targetPortfolioId = activePortfolioId;
  const button = $('#sync-gmail');
  button.disabled = true;
  $('#sync-progress').textContent = 'Buscando mensajes…';
  try {
    const labelName = gmailPortfolioLabel();
    const baseQuery = String(config.gmailQuery || '').replace(/\s+-label:(?:"[^"]+"|\S+)/g, '').trim();
    const query = `${baseQuery} -label:"${labelName.replace(/"/g, '')}"`;
    previewResult = await gmail.preview({
      query, labelName,
      onProgress: (current, total) => { if (targetPortfolioId === activePortfolioId) $('#sync-progress').textContent = `Analizando ${current} de ${total}…`; }
    });
    if (targetPortfolioId !== activePortfolioId) return;
    annotatePreviewMatches(previewResult.items);
    previewResult.mode = 'GMAIL';
    previewResult.portfolioId = targetPortfolioId;
    $('#sync-progress').textContent = `${previewResult.total} mensajes encontrados.`;
    renderGmailPreview();
  } catch (error) {
    toast(error.message, true);
    $('#sync-progress').textContent = 'No se pudo completar la sincronización.';
  } finally { button.disabled = !gmail.connected; }
}

function renderGmailPreview() {
  const card = $('#gmail-preview-card');
  card.classList.remove('hidden');
  if (!previewResult?.items.length) {
    $('#gmail-preview').innerHTML = '<div class="empty">No hay mensajes pendientes.</div>';
    $('#import-preview').disabled = true;
    return;
  }
  $('#import-preview').disabled = false;
  $('#gmail-preview').innerHTML = `<table><thead><tr><th></th><th>Fecha</th><th>Operación</th><th>Activo</th><th>Tipo de activo</th><th>Neto fiscal</th><th>Estado</th></tr></thead><tbody>${previewResult.items.map((item, index) => {
    if (!item.operation) return `<tr><td></td><td colspan="5">Mensaje no importable</td><td><span class="badge error">${h(item.error)}</span></td></tr>`;
    const op = item.operation;
    const validated = item.metadata?.priceWasRounded
      ? '<span class="badge buy">Validada</span><br><span class="info">Precio efectivo calculado desde el bruto</span>'
      : '<span class="badge buy">Validada</span>';
    const state = item.valid
      ? `${duplicateState(item)}${validated}`
      : `<span class="badge error">${h(item.validationErrors?.join('; '))}</span>`;
    return `<tr><td><input class="preview-select" type="checkbox" data-preview-select="${index}" ${item.selected ? 'checked' : ''} ${!item.valid ? 'disabled' : ''}></td><td>${h(formatDate(op.dateOperation))}</td><td><span class="badge ${op.type === 'COMPRA' ? 'buy' : 'sell'}">${h(op.type)}</span></td><td><strong>${h(op.asset.name)}</strong><br><span class="info">${h(op.asset.isin)}</span><br><span class="info">Ref. ${h(op.sourceReference)}</span></td><td><select class="preview-type" data-preview-type="${index}">${['ACCION','ETF','ETC','ETN','OTRO_ETP','PENDIENTE'].map((type) => `<option ${op.asset.assetType === type ? 'selected' : ''}>${type}</option>`).join('')}</select></td><td>${op.fiscal ? h(formatMoney(op.fiscal.net)) : '—'}</td><td>${state}</td></tr>`;
  }).join('')}</tbody></table>`;
}

async function importPreview() {
  if (!previewResult) return;
  if (previewResult.portfolioId && previewResult.portfolioId !== activePortfolioId) {
    resetImportPreview();
    toast('La cartera cambió. Vuelve a preparar la importación.', true);
    return;
  }
  const button = $('#import-preview');
  button.disabled = true;
  try {
    const selectedItems = previewResult.items.filter((item) => item.selected && item.valid);
    if (selectedItems.some((item) => item.operation.asset.assetType === 'PENDIENTE')) throw new Error('Selecciona el tipo de activo de todas las operaciones');

    // Primero consolidamos el propio lote. Así, un EML y un texto de la misma
    // ejecución seleccionados a la vez solo generan una operación lógica.
    const batch = [];
    let consolidatedInBatch = 0;
    for (const item of selectedItems) {
      const incoming = prepareNewImportedOperation(item.operation);
      if (!operationReferences(incoming).length) throw new Error('Todas las operaciones importadas deben tener referencia');
      const match = findOperationMatch(batch, incoming);
      if (match.index >= 0) {
        batch[match.index] = mergeImportedOperations(batch[match.index], incoming);
        consolidatedInBatch += 1;
      } else batch.push(incoming);
    }

    const mode = previewResult.mode;
    let created = 0;
    let updated = 0;
    const matchDetails = [];

    if (batch.length) {
      const candidate = deepClone(data);
      const operationIds = [];
      const references = [];
      for (const incoming of batch) {
        const match = findOperationMatch(candidate.operations, incoming);
        if (match.index >= 0) {
          candidate.operations[match.index] = mergeImportedOperations(candidate.operations[match.index], incoming);
          operationIds.push(candidate.operations[match.index].id);
          references.push(...operationReferences(candidate.operations[match.index]));
          matchDetails.push({ operationId: candidate.operations[match.index].id, reason: match.reason });
          updated += 1;
        } else {
          const prepared = prepareNewImportedOperation(incoming);
          candidate.operations.push(prepared);
          operationIds.push(prepared.id);
          references.push(...operationReferences(prepared));
          created += 1;
        }
      }
      const actions = { EML: 'UPSERT_EML', GMAIL: 'UPSERT_GMAIL', TEXT: 'UPSERT_TEXT_MYINVESTOR' };
      candidate.auditLog.push({
        id: uid('audit'), action: actions[mode] || 'UPSERT_OPERATIONS', operationIds,
        references: [...new Set(references)], created, updated, consolidatedInBatch, matchDetails, at: nowIso()
      });
      await storage.saveData(candidate, activePortfolioId);
      data = candidate;
    }

    let labelFailures = 0;
    if (mode === 'GMAIL') {
      for (const item of selectedItems) {
        try { await gmail.applyLabel(item.messageId, previewResult.labelId); }
        catch { labelFailures += 1; }
      }
    }
    previewResult = null;
    $('#gmail-preview-card').classList.add('hidden');
    const consolidatedText = consolidatedInBatch ? ` y ${consolidatedInBatch} duplicada${consolidatedInBatch === 1 ? '' : 's'} consolidadas en el lote` : '';
    const result = `${created} creadas y ${updated} actualizadas${consolidatedText}`;
    $('#sync-progress').textContent = `${result}${labelFailures ? `; ${labelFailures} mensajes no pudieron etiquetarse` : ''}.`;
    renderAll();
    toast(`${result}${labelFailures ? ' con avisos' : ''}`);
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}

function operationCsv() {
  const headers = ['fecha','tipo','nombre','isin','ticker','tipo_activo','mercado','cantidad','precio_original','divisa','bruto_original','comision','otros_gastos','impuestos','neto_original','neto_eur','origen','referencia','estado'];
  const rows = data.operations.map((op) => [op.dateOperation,op.type,op.asset?.name,op.asset?.isin,op.asset?.ticker,op.asset?.assetType,op.asset?.market,op.quantity,op.priceOriginal,op.currencyOriginal,op.grossOriginal,op.expenses?.commission,op.expenses?.otherExpenses,op.expenses?.taxes,op.netOriginal,op.fiscal?.net,op.source,op.sourceReference,op.status]);
  return [headers, ...rows].map((row) => row.map(csvEscape).join(';')).join('\n');
}

function fifoCsv() {
  const headers = ['fecha_venta','referencia_venta','isin','activo','fecha_compra','referencia_compra','cantidad','valor_transmision_eur','valor_adquisicion_eur','ganancia_perdida_eur','posible_recompra'];
  const rows = [];
  for (const sale of portfolio.sales.filter((item) => item.valid)) {
    for (const allocation of sale.allocations) rows.push([sale.operation.dateOperation,sale.operation.sourceReference,sale.operation.asset.isin,sale.operation.asset.name,allocation.purchaseDate,allocation.purchaseReference,allocation.quantity,allocation.saleProceeds,allocation.acquisitionCost,allocation.gainLoss,sale.possibleRepurchase ? 'SI' : 'NO']);
  }
  return [headers, ...rows].map((row) => row.map(csvEscape).join(';')).join('\n');
}

async function renderBackups() {
  try {
    const result = await storage.listBackups(activePortfolioId);
    $('#backup-list').innerHTML = result.backups.length ? result.backups.map((backup) => `<div class="backup-row"><div><strong>${h(backup.filename)}</strong><small>${h(formatDateTime(backup.modifiedAt))} · ${h(Math.ceil(backup.size / 1024))} KB</small></div><button class="mini secondary" data-restore-backup="${h(backup.filename)}">Restaurar</button></div>`).join('') : '<div class="empty">Todavía no hay copias.</div>';
  } catch (error) { $('#backup-list').innerHTML = `<div class="empty">${h(error.message)}</div>`; }
}

async function restoreBackup(filename) {
  if (!confirm(`¿Restaurar ${filename}? El estado actual se guardará antes como copia.`)) return;
  try {
    const result = await storage.restoreBackup(filename, activePortfolioId);
    data = result.data;
    await consolidateStoredDuplicates({ notify: false });
    renderAll();
    renderBackups();
    toast('Copia restaurada');
  } catch (error) { toast(error.message, true); }
}

async function consolidateStoredDuplicates({ notify = true } = {}) {
  const result = consolidateOperations(data.operations);
  if (!result.merges.length) return 0;
  const candidate = deepClone(data);
  candidate.operations = result.operations;
  candidate.auditLog.push({
    id: uid('audit'), action: 'CONSOLIDATE_DUPLICATE_OPERATIONS',
    merges: result.merges, mergedCount: result.merges.length, at: nowIso()
  });
  await storage.saveData(candidate, activePortfolioId);
  data = candidate;
  if (notify) toast(`${result.merges.length} operación${result.merges.length === 1 ? '' : 'es'} duplicada${result.merges.length === 1 ? '' : 's'} consolidada${result.merges.length === 1 ? '' : 's'}`);
  return result.merges.length;
}

function bindEvents() {
  $('#main-nav').addEventListener('click', (event) => { const button = event.target.closest('[data-view]'); if (button) showView(button.dataset.view); });
  $('#portfolio-select').addEventListener('change', (event) => switchPortfolio(event.target.value));
  $('#new-portfolio').addEventListener('click', openCreatePortfolioDialog);
  $('#delete-portfolio').addEventListener('click', openDeletePortfolioDialog);
  $('#portfolio-form').addEventListener('submit', submitPortfolioForm);
  $$('[data-close-portfolio]').forEach((button) => button.addEventListener('click', () => $('#portfolio-dialog').close()));
  $('#new-operation').addEventListener('click', () => openOperationDialog());
  $('#operation-form').addEventListener('submit', submitOperation);
  $$('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => $('#operation-dialog').close()));
  $('#operation-search').addEventListener('input', renderOperations);
  $('#operation-type-filter').addEventListener('change', renderOperations);
  $('#operation-year-filter').addEventListener('change', renderOperations);
  $('#fiscal-year').addEventListener('change', renderFiscal);
  $('#print-fiscal').addEventListener('click', () => window.print());
  $('#positions-summary').addEventListener('click', (event) => {
    const button = event.target.closest('[data-open-quote]');
    if (button) openQuoteDialog(button.dataset.openQuote);
  });
  $('#quote-form').addEventListener('submit', saveQuoteConfiguration);
  $('[data-close-quote]').addEventListener('click', () => $('#quote-dialog').close());
  const applyQuoteSuggestion = (event) => {
    $('#quote-symbol').value = event.currentTarget.dataset.symbol || '';
    $('#quote-symbol').focus();
  };
  $('#use-quote-suggestion').addEventListener('click', applyQuoteSuggestion);
  $('#use-simple-quote-suggestion').addEventListener('click', applyQuoteSuggestion);
  $('#refresh-quote').addEventListener('click', () => {
    const saved = currentQuotePosition && quoteConfiguration(data.assetPrices, currentQuotePosition.isin);
    if (saved) renderTradingViewWidget(currentQuotePosition, saved.symbol);
  });
  $('#remove-quote').addEventListener('click', removeQuoteConfiguration);
  $('#operations-table').addEventListener('click', (event) => {
    const edit = event.target.closest('[data-edit-op]');
    const remove = event.target.closest('[data-delete-op]');
    if (edit) openOperationDialog(data.operations.find((op) => op.id === edit.dataset.editOp));
    if (remove) deleteOperation(remove.dataset.deleteOp);
  });
  $('#show-trash').addEventListener('click', () => { renderTrash(); $('#trash-dialog').showModal(); });
  $$('[data-close-trash]').forEach((button) => button.addEventListener('click', () => $('#trash-dialog').close()));
  $('#trash-list').addEventListener('click', (event) => { const button = event.target.closest('[data-restore-op]'); if (button) restoreTrash(button.dataset.restoreOp); });
  $('#empty-trash').addEventListener('click', emptyTrash);
  $('.import-methods').addEventListener('click', (event) => {
    const button = event.target.closest('[data-import-method]');
    if (button) selectImportMethod(button.dataset.importMethod);
  });
  $('#analyze-import-text').addEventListener('click', analyzeMyInvestorText);
  $('#clear-import-text').addEventListener('click', () => {
    $('#myinvestor-text').value = '';
    previewResult = null;
    $('#gmail-preview-card').classList.add('hidden');
    $('#sync-progress').textContent = 'Pega el texto de una orden finalizada de MyInvestor.';
  });
  $('#import-text-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      $('#myinvestor-text').value = await file.text();
      $('#sync-progress').textContent = `${file.name} cargado. Pulsa «Analizar texto».`;
    } catch (error) { toast(error.message, true); }
    finally { event.target.value = ''; }
  });
  $('#save-google-config').addEventListener('click', async () => {
    try { config = (await storage.saveConfig({ googleClientId: $('#google-client-id').value.trim() })).config; toast('Configuración guardada'); }
    catch (error) { toast(error.message, true); }
  });
  $('#import-eml').addEventListener('change', (event) => { handleEmlFiles(event.target.files); event.target.value = ''; });
  const dropzone = $('#eml-dropzone');
  ['dragenter','dragover'].forEach((name) => dropzone.addEventListener(name, (event) => { event.preventDefault(); dropzone.classList.add('dragging'); }));
  ['dragleave','drop'].forEach((name) => dropzone.addEventListener(name, (event) => { event.preventDefault(); dropzone.classList.remove('dragging'); }));
  dropzone.addEventListener('drop', (event) => handleEmlFiles(event.dataTransfer.files));
  $('#connect-gmail').addEventListener('click', connectGmail);
  $('#sync-gmail').addEventListener('click', syncGmail);
  $('#gmail-preview').addEventListener('change', (event) => {
    if (event.target.matches('[data-preview-select]')) previewResult.items[Number(event.target.dataset.previewSelect)].selected = event.target.checked;
    if (event.target.matches('[data-preview-type]')) previewResult.items[Number(event.target.dataset.previewType)].operation.asset.assetType = event.target.value;
  });
  $('#import-preview').addEventListener('click', importPreview);
  $('#export-json').addEventListener('click', () => downloadText(`operaciones-irpf-${portfolioFilenamePart()}-${new Date().toISOString().slice(0,10)}.json`, JSON.stringify(data, null, 2), 'application/json'));
  $('#export-operations-csv').addEventListener('click', () => downloadText(`operaciones-${portfolioFilenamePart()}.csv`, `\ufeff${operationCsv()}`, 'text/csv;charset=utf-8'));
  $('#export-fifo-csv').addEventListener('click', () => downloadText(`detalle-fifo-${portfolioFilenamePart()}.csv`, `\ufeff${fifoCsv()}`, 'text/csv;charset=utf-8'));
  $('#import-json').addEventListener('change', async (event) => {
    const file = event.target.files[0]; if (!file) return;
    try {
      const imported = JSON.parse(await file.text());
      if (!confirm(`¿Sustituir los datos de «${activePortfolioName()}» por el fichero importado? Se creará una copia previa.`)) return;
      await storage.saveData(imported, activePortfolioId); data = await storage.loadData(activePortfolioId); await consolidateStoredDuplicates({ notify: false }); renderAll(); toast('JSON importado');
    } catch (error) { toast(`No se pudo importar: ${error.message}`, true); }
    finally { event.target.value = ''; }
  });
  $('#refresh-backups').addEventListener('click', renderBackups);
  $('#backup-list').addEventListener('click', (event) => { const button = event.target.closest('[data-restore-backup]'); if (button) restoreBackup(button.dataset.restoreBackup); });
}

async function init() {
  try {
    [portfolioCatalog, config] = await Promise.all([storage.loadPortfolios(), storage.loadConfig()]);
    activePortfolioId = portfolioCatalog.activePortfolioId;
    data = await storage.loadData(activePortfolioId);
    data.assetPrices ||= {};
    $('#google-client-id').value = config.googleClientId || '';
    const mergedDuplicates = await consolidateStoredDuplicates({ notify: false });
    bindEvents();
    selectImportMethod('eml');
    renderAll();
    if (mergedDuplicates) toast(`${mergedDuplicates} operación${mergedDuplicates === 1 ? '' : 'es'} duplicada${mergedDuplicates === 1 ? '' : 's'} consolidada${mergedDuplicates === 1 ? '' : 's'} al iniciar`);
  } catch (error) {
    document.body.innerHTML = `<main style="padding:40px;font-family:-apple-system"><h1>No se pudo iniciar</h1><p>${h(error.message)}</p><p>Ejecuta la aplicación mediante <code>iniciar.command</code>.</p></main>`;
  }
}

init();
