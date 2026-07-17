import { D, normalizeText, nowIso, toIsoDate, toIsoDateTime, uid } from './utils.js';

function directCells(row) {
  return Array.from(row.children)
    .filter((node) => node.tagName === 'TD' || node.tagName === 'TH')
    .map((cell) => normalizeText(cell.textContent));
}

function findRowValues(document, headers) {
  const rows = Array.from(document.querySelectorAll('tr'));
  for (let i = 0; i < rows.length; i += 1) {
    const cells = directCells(rows[i]);
    const indexes = headers.map((header) => cells.findIndex((cell) => cell === header || cell.startsWith(`${header} `)));
    if (indexes.some((index) => index < 0)) continue;
    for (let j = i + 1; j < Math.min(rows.length, i + 8); j += 1) {
      const candidate = directCells(rows[j]);
      if (!candidate.length) continue;
      const values = indexes.map((index) => candidate[index] || '');
      if (values.every(Boolean) && !headers.some((header) => values.join(' ').includes(header))) return values;
    }
  }
  throw new Error(`No se encontraron los campos: ${headers.join(', ')}`);
}

function parseNumeric(raw) {
  let value = normalizeText(raw).replace(/[^0-9,.-]/g, '');
  if (!value) throw new Error(`Importe vacío: ${raw}`);
  const comma = value.lastIndexOf(',');
  const dot = value.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    value = comma > dot ? value.replace(/\./g, '').replace(',', '.') : value.replace(/,/g, '');
  } else if (comma >= 0) {
    value = value.replace(',', '.');
  }
  return D(value).toString();
}

function parseAmounts(raw) {
  const values = [];
  const regex = /(-?[0-9][0-9.,]*)\s*([A-Z]{3})/g;
  let match;
  while ((match = regex.exec(normalizeText(raw))) !== null) {
    values.push({ amount: parseNumeric(match[1]), currency: match[2] });
  }
  return values;
}

function currencyFromText(raw, fallback = '') {
  const text = normalizeText(raw).toUpperCase();
  const code = text.match(/\b(EUR|USD|GBP|CHF|JPY|CAD|AUD|SEK|NOK|DKK)\b/);
  if (code) return code[1];
  if (text.includes('€')) return 'EUR';
  if (text.includes('£')) return 'GBP';
  if (text.includes('$')) return fallback || 'USD';
  return fallback;
}

function amountFromText(raw, fallbackCurrency) {
  return { amount: parseNumeric(raw), currency: currencyFromText(raw, fallbackCurrency) || fallbackCurrency };
}

function classifyAsset(name, market) {
  const upper = normalizeText(name).toUpperCase();
  if (/DAILY SHORT|DAILY LONG|\b[235]X\b|CRUDE|LEVERAGED|INVERSE|ETC|ETN/.test(upper)) return 'OTRO_ETP';
  if (/\bETF\b|UCITS/.test(upper)) return 'ETF';
  if (/NYSE|NASDAQ|BME|XETRA|LONDON|MILAN|ITALIA|PARIS|EURONEXT|CONT\. ITALIANO/i.test(market)) return 'ACCION';
  return 'PENDIENTE';
}

function parseAsset(valueText, market) {
  const isinMatch = valueText.match(/C[oó]digo ISIN:\s*([A-Z0-9]{10,14})/i);
  if (!isinMatch) throw new Error('No se encontró el ISIN');
  const isin = isinMatch[1].toUpperCase();
  const withoutIsin = normalizeText(valueText.replace(isinMatch[0], ''));
  const separator = withoutIsin.lastIndexOf(' - ');
  const name = separator >= 0 ? withoutIsin.slice(0, separator).trim() : withoutIsin;
  const ticker = separator >= 0 ? withoutIsin.slice(separator + 3).trim() : '';
  return { name, isin, ticker, market, assetType: classifyAsset(name, market) };
}

function calculateFiscal(operation, netAmounts) {
  const originalCurrency = operation.currencyOriginal;
  const netOriginal = D(operation.netOriginal);
  const euro = netAmounts.find((entry) => entry.currency === 'EUR');
  if (originalCurrency === 'EUR') {
    return {
      currency: 'EUR',
      gross: operation.grossOriginal,
      commission: operation.expenses.commission,
      otherExpenses: operation.expenses.otherExpenses,
      taxes: operation.expenses.taxes,
      net: operation.netOriginal,
      unitPrice: D(operation.grossOriginal).div(operation.quantity).toDecimalPlaces(8).toString()
    };
  }
  if (!euro) return null;
  const netFiscal = D(euro.amount);
  const rate = netFiscal.div(netOriginal);
  const commission = D(operation.expenses.commission).mul(rate).toDecimalPlaces(2);
  const otherExpenses = D(operation.expenses.otherExpenses).mul(rate).toDecimalPlaces(2);
  const taxes = D(operation.expenses.taxes).mul(rate).toDecimalPlaces(2);
  const totalExpenses = commission.plus(otherExpenses).plus(taxes);
  const gross = operation.type === 'COMPRA' ? netFiscal.minus(totalExpenses) : netFiscal.plus(totalExpenses);
  return {
    currency: 'EUR',
    gross: gross.toFixed(2),
    commission: commission.toFixed(2),
    otherExpenses: otherExpenses.toFixed(2),
    taxes: taxes.toFixed(2),
    net: netFiscal.toFixed(2),
    unitPrice: gross.div(operation.quantity).toDecimalPlaces(8).toString()
  };
}

function validateOperation(operation) {
  const errors = [];
  const grossExpected = D(operation.quantity).mul(operation.priceOriginal).toDecimalPlaces(2);
  if (grossExpected.minus(operation.grossOriginal).abs().gt('0.02')) {
    errors.push(`Cantidad × precio (${grossExpected}) no coincide con el bruto (${operation.grossOriginal})`);
  }
  const expenses = D(operation.expenses.commission)
    .plus(operation.expenses.otherExpenses)
    .plus(operation.expenses.taxes);
  const netExpected = operation.type === 'COMPRA'
    ? D(operation.grossOriginal).plus(expenses)
    : D(operation.grossOriginal).minus(expenses);
  if (netExpected.minus(operation.netOriginal).abs().gt('0.02')) {
    errors.push(`El neto esperado (${netExpected}) no coincide con el informado (${operation.netOriginal})`);
  }
  if (D(operation.quantity).lte(0)) errors.push('La cantidad debe ser mayor que cero');
  return errors;
}

export function parseMyInvestorHtml(html, metadata = {}) {
  const document = new DOMParser().parseFromString(html, 'text/html');
  const [market, valueText] = findRowValues(document, ['Mercado', 'Valor']);
  const [typeRaw, reference] = findRowValues(document, ['Operación', 'Referencia Operación']);
  const [dateOperation, dateValue, dateExecution] = findRowValues(document, ['Fecha Operación', 'Fecha Valor', 'Fecha y Hora Ejecución']);
  const [quantityRaw, priceRaw, grossRaw] = findRowValues(document, ['Número de títulos/Participaciones', 'Precio Bruto', 'Importe Bruto']);
  const [commissionRaw, expensesRaw, taxesRaw] = findRowValues(document, ['Comisiones', 'Gastos', 'Tasas e Impuestos']);
  const [, , netRaw] = findRowValues(document, ['Retención Origen', 'Retención Destino', 'Importe Efectivo Neto']);

  const type = normalizeText(typeRaw).toUpperCase();
  if (!['COMPRA', 'VENTA'].includes(type)) throw new Error(`Tipo de operación no soportado: ${type}`);
  const price = parseAmounts(priceRaw)[0];
  const gross = parseAmounts(grossRaw)[0];
  const commission = parseAmounts(commissionRaw)[0];
  const otherExpenses = parseAmounts(expensesRaw)[0];
  const taxes = parseAmounts(taxesRaw)[0];
  const netAmounts = parseAmounts(netRaw);
  if (!price || !gross || !commission || !otherExpenses || !taxes || !netAmounts.length) throw new Error('Faltan importes obligatorios');
  const currency = gross.currency;
  const components = [price, commission, otherExpenses, taxes, netAmounts[0]];
  if (components.some((item) => item.currency !== currency)) throw new Error('Las divisas principales del correo no coinciden');

  const operation = {
    id: uid('op'),
    type,
    status: 'CONFIRMADA',
    source: 'GMAIL',
    sourceReference: normalizeText(reference),
    sourceReferences: [normalizeText(reference)],
    dateOperation: toIsoDate(dateOperation),
    dateValue: toIsoDate(dateValue),
    dateExecution: toIsoDateTime(dateExecution),
    asset: parseAsset(valueText, market),
    quantity: parseNumeric(quantityRaw),
    priceOriginal: price.amount,
    currencyOriginal: currency,
    grossOriginal: gross.amount,
    expenses: {
      commission: commission.amount,
      otherExpenses: otherExpenses.amount,
      taxes: taxes.amount,
      currency
    },
    netOriginal: netAmounts[0].amount,
    fiscal: null,
    exchangeRate: null,
    notes: '',
    manuallyModified: false,
    createdAt: nowIso(),
    updatedAt: nowIso()
  };
  operation.fiscal = calculateFiscal(operation, netAmounts);
  if (currency !== 'EUR' && operation.fiscal) {
    operation.exchangeRate = {
      source: 'MYINVESTOR_CONTRAVALOR',
      direction: 'EUR_PER_CURRENCY_UNIT',
      value: D(operation.fiscal.net).div(operation.netOriginal).toDecimalPlaces(12).toString()
    };
  }
  const validationErrors = validateOperation(operation);
  if (currency !== 'EUR' && !operation.fiscal) validationErrors.push('No se encontró contravalor en EUR');
  return { operation, validationErrors, metadata, valid: validationErrors.length === 0 };
}

function textLines(raw) {
  return String(raw || '').replace(/\r/g, '').split('\n').map((line) => line.trim()).filter(Boolean);
}

function key(value) {
  return normalizeText(value).toLocaleUpperCase('es-ES');
}

function sliceAfter(lines, marker, stopMarkers = []) {
  const index = lines.findIndex((line) => key(line) === key(marker));
  if (index < 0) throw new Error(`No se encontró la sección «${marker}»`);
  let end = lines.length;
  for (let i = index + 1; i < lines.length; i += 1) {
    if (stopMarkers.some((stop) => key(lines[i]) === key(stop))) { end = i; break; }
  }
  return lines.slice(index + 1, end);
}

function valueAfter(lines, label, { startsWith = false, required = true } = {}) {
  const target = key(label);
  const index = lines.findIndex((line) => startsWith ? key(line).startsWith(target) : key(line) === target);
  if (index >= 0 && index + 1 < lines.length) return lines[index + 1];
  if (required) throw new Error(`No se encontró el campo «${label}»`);
  return '';
}

function valueAfterAny(lines, labels, { required = true } = {}) {
  for (const label of labels) {
    const value = valueAfter(lines, label, { required: false });
    if (value) return value;
  }
  if (required) throw new Error(`No se encontró ninguno de los campos: ${labels.map((label) => `«${label}»`).join(', ')}`);
  return '';
}

function datePart(raw) {
  const match = normalizeText(raw).match(/\d{2}\/\d{2}\/\d{4}/);
  if (!match) throw new Error(`Fecha no reconocida: ${raw}`);
  return match[0];
}

export function parseMyInvestorText(raw, metadata = {}) {
  const lines = textLines(raw);
  if (!lines.length) throw new Error('Pega el texto del detalle de una orden de MyInvestor');
  const detail = sliceAfter(lines, 'Detalle de la orden', ['Reutilizar esta orden', 'Evolución', 'Productos']);
  const operationData = sliceAfter(detail, 'Datos de la operación');

  const type = key(valueAfter(detail, 'Orden'));
  if (!['COMPRA', 'VENTA'].includes(type)) throw new Error(`Tipo de operación no soportado: ${type}`);
  const stateRaw = valueAfter(detail, 'Estado');
  const name = normalizeText(valueAfter(detail, 'Nombre del valor'));
  const isin = key(valueAfter(detail, 'ISIN'));
  if (!/^[A-Z0-9]{10,14}$/.test(isin)) throw new Error(`ISIN no válido: ${isin}`);
  const market = normalizeText(valueAfter(detail, 'Mercado'));
  const reference = normalizeText(valueAfter(detail, 'Referencia de la orden'));
  const currency = key(valueAfter(detail, 'Divisa de cotización'));
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`Divisa no reconocida: ${currency}`);

  const quantity = parseNumeric(valueAfter(operationData, 'Títulos'));
  const displayedPrice = amountFromText(valueAfterAny(operationData, ['Precio', 'Precio límite', 'Precio medio']), currency);
  const gross = amountFromText(valueAfter(operationData, 'Importe bruto en divisa'), currency);
  const commission = amountFromText(valueAfter(operationData, 'Comisión por compra venta', { startsWith: true }), currency);
  const otherExpenses = amountFromText(valueAfter(operationData, 'Cánones y otros costes'), currency);
  const taxesRaw = valueAfter(operationData, 'Tasas e impuestos', { required: false });
  const taxes = taxesRaw ? amountFromText(taxesRaw, currency) : { amount: '0', currency };
  const netOriginal = amountFromText(valueAfter(operationData, 'Importe neto en divisa'), currency);
  const fiscalNetRaw = valueAfter(operationData, 'Importe neto', { required: false });
  const fiscalNet = fiscalNetRaw ? amountFromText(fiscalNetRaw, currency === 'EUR' ? 'EUR' : 'EUR') : null;

  const effectivePrice = D(gross.amount).div(quantity).toDecimalPlaces(8);
  const displayedGross = D(displayedPrice.amount).mul(quantity).toDecimalPlaces(2);
  const priceWasRounded = displayedGross.minus(gross.amount).abs().gt('0.02');
  const timestamp = nowIso();
  const operation = {
    id: uid('op'),
    type,
    status: key(stateRaw).includes('FINALIZADA') ? 'CONFIRMADA' : 'BORRADOR',
    source: 'TEXTO_MYINVESTOR',
    sourceReference: reference,
    sourceReferences: [reference],
    dateOperation: toIsoDate(datePart(valueAfter(detail, 'Fecha de la orden'))),
    dateValue: null,
    dateExecution: toIsoDateTime(normalizeText(valueAfter(operationData, 'Fecha de ejecución')).replace(',', '')),
    asset: { name, isin, ticker: '', market, assetType: classifyAsset(name, market) },
    quantity,
    priceOriginal: (priceWasRounded ? effectivePrice : D(displayedPrice.amount)).toString(),
    currencyOriginal: currency,
    grossOriginal: gross.amount,
    expenses: {
      commission: commission.amount,
      otherExpenses: otherExpenses.amount,
      taxes: taxes.amount,
      currency
    },
    netOriginal: netOriginal.amount,
    fiscal: null,
    exchangeRate: null,
    notes: priceWasRounded
      ? `Importado desde texto de MyInvestor. Precio mostrado: ${displayedPrice.amount} ${currency}; se usa el precio efectivo ${effectivePrice} calculado a partir del importe bruto.`
      : 'Importado desde texto de MyInvestor.',
    manuallyModified: false,
    createdAt: timestamp,
    updatedAt: timestamp
  };

  const netAmounts = [{ amount: netOriginal.amount, currency }];
  if (fiscalNet && fiscalNet.currency === 'EUR' && !netAmounts.some((item) => item.currency === 'EUR')) netAmounts.push(fiscalNet);
  operation.fiscal = calculateFiscal(operation, netAmounts);
  if (currency !== 'EUR' && operation.fiscal) {
    operation.exchangeRate = {
      source: 'MYINVESTOR_CONTRAVALOR',
      direction: 'EUR_PER_CURRENCY_UNIT',
      value: D(operation.fiscal.net).div(operation.netOriginal).toDecimalPlaces(12).toString()
    };
  }

  const validationErrors = validateOperation(operation);
  if (operation.status !== 'CONFIRMADA') validationErrors.push(`La orden figura como «${stateRaw}», no como finalizada`);
  if (!reference) validationErrors.push('Falta la referencia de la orden');
  if (currency !== 'EUR' && !operation.fiscal) validationErrors.push('No se encontró el contravalor neto en EUR');
  return {
    operation,
    validationErrors,
    metadata: { ...metadata, source: 'TEXT', priceWasRounded, displayedPrice: displayedPrice.amount },
    valid: validationErrors.length === 0
  };
}

export function decodeBase64Url(value, charset = 'utf-8') {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padding = '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(normalized + padding);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  try { return new TextDecoder(charset).decode(bytes); }
  catch { return new TextDecoder('utf-8').decode(bytes); }
}

function partCharset(part) {
  const headers = Object.fromEntries((part?.headers || []).map((header) => [header.name.toLowerCase(), header.value]));
  const match = String(headers['content-type'] || '').match(/charset=["']?([^;"']+)/i);
  return match ? match[1].trim() : 'utf-8';
}

export function gmailHeaders(payload) {
  return Object.fromEntries((payload?.headers || []).map((header) => [header.name.toLowerCase(), header.value]));
}

export function extractHtmlFromGmailPayload(payload) {
  let fallback = '';
  function visit(part) {
    if (!part) return null;
    if (part.mimeType === 'text/html' && part.body?.data) return decodeBase64Url(part.body.data, partCharset(part));
    if (part.mimeType === 'text/plain' && part.body?.data && !fallback) fallback = decodeBase64Url(part.body.data, partCharset(part));
    for (const child of part.parts || []) {
      const result = visit(child);
      if (result) return result;
    }
    return null;
  }
  const html = visit(payload);
  if (html) return html;
  if (fallback) return `<pre>${fallback.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char]))}</pre>`;
  throw new Error('El mensaje no contiene cuerpo HTML ni texto');
}

export function verifyGmailMessage(payload) {
  const headers = gmailHeaders(payload);
  const from = normalizeText(headers.from || '').toLowerCase();
  if (!from.includes('notificaciones@myinvestor.es')) return { valid: false, reason: 'Remitente inesperado' };
  const auth = `${headers['authentication-results'] || ''} ${headers['arc-authentication-results'] || ''}`.toLowerCase();
  if (!auth) return { valid: true, warning: 'Gmail no devolvió cabeceras de autenticación' };
  const checks = ['dkim=pass', 'spf=pass', 'dmarc=pass'];
  const missing = checks.filter((check) => !auth.includes(check));
  if (missing.length) return { valid: false, reason: `Autenticación incompleta: ${missing.join(', ')}` };
  return { valid: true };
}

function decodeQuotedPrintable(text, charset = 'utf-8') {
  const unfolded = String(text || '').replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < unfolded.length; i += 1) {
    if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16)); i += 2;
    } else bytes.push(unfolded.charCodeAt(i) & 0xff);
  }
  try { return new TextDecoder(charset).decode(Uint8Array.from(bytes)); }
  catch { return new TextDecoder('utf-8').decode(Uint8Array.from(bytes)); }
}

function splitHeaderBody(raw) {
  const match = String(raw || '').match(/\r?\n\r?\n/);
  if (!match || match.index === undefined) return { headerText: String(raw || ''), body: '' };
  return { headerText: raw.slice(0, match.index), body: raw.slice(match.index + match[0].length) };
}

function parseHeaders(headerText) {
  const unfolded = String(headerText || '').replace(/\r?\n[ \t]+/g, ' ');
  const headers = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const pos = line.indexOf(':');
    if (pos < 1) continue;
    headers[line.slice(0, pos).toLowerCase()] = line.slice(pos + 1).trim();
  }
  return headers;
}

function decodeTransfer(body, encoding, charset) {
  const normalizedEncoding = String(encoding || '').toLowerCase();
  if (normalizedEncoding.includes('quoted-printable')) return decodeQuotedPrintable(body, charset);
  if (normalizedEncoding.includes('base64')) {
    const binary = atob(String(body || '').replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    try { return new TextDecoder(charset).decode(bytes); }
    catch { return new TextDecoder('utf-8').decode(bytes); }
  }
  return body;
}

function extractMimeContent(rawPart) {
  const { headerText, body } = splitHeaderBody(rawPart);
  const headers = parseHeaders(headerText);
  const contentType = headers['content-type'] || 'text/plain; charset=utf-8';
  const charsetMatch = contentType.match(/charset=["']?([^;"']+)/i);
  const charset = charsetMatch ? charsetMatch[1].trim() : 'utf-8';
  const boundaryMatch = contentType.match(/boundary=["']?([^;"']+)/i);

  if (/multipart\//i.test(contentType) && boundaryMatch) {
    const marker = `--${boundaryMatch[1]}`;
    const pieces = body.split(marker).slice(1);
    let plain = '';
    for (let piece of pieces) {
      piece = piece.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      if (!piece || piece.startsWith('--')) continue;
      const child = extractMimeContent(piece);
      if (child.html) return child;
      if (!plain && child.plain) plain = child.plain;
    }
    return { html: '', plain };
  }

  const decoded = decodeTransfer(body, headers['content-transfer-encoding'], charset);
  if (/text\/html/i.test(contentType)) return { html: decoded, plain: '' };
  if (/text\/plain/i.test(contentType)) return { html: '', plain: decoded };
  return { html: '', plain: '' };
}

export function parseMyInvestorEml(raw, filename = '') {
  const { headerText } = splitHeaderBody(raw);
  const headers = parseHeaders(headerText);
  const from = normalizeText(headers.from || '').toLowerCase();
  if (!from.includes('notificaciones@myinvestor.es')) throw new Error('El remitente no es notificaciones@myinvestor.es');
  const content = extractMimeContent(raw);
  if (!content.html && !content.plain) throw new Error('El correo no contiene una parte HTML o de texto utilizable');
  const html = content.html || `<pre>${content.plain.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char]))}</pre>`;
  const parsed = parseMyInvestorHtml(html, { filename, source: 'EML' });
  parsed.operation.source = 'EML';
  return parsed;
}
