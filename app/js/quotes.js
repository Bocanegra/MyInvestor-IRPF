const MARKET_EXCHANGES = [
  [/(CONTINUO\s+ITALIA|CONT\.?\s*ITALIANO|BORSA\s+ITALIANA|MILAN|MILANO)/, 'MIL'],
  [/(XETRA|DEUTSCHE\s+BORSE)/, 'XETR'],
  [/(NYSE\s+ARCA|ARCA)/, 'AMEX'],
  [/(NASDAQ)/, 'NASDAQ'],
  [/(NYSE)/, 'NYSE'],
  [/(BOLSA\s+DE\s+MADRID|BOLSA\s+MADRID|MERCADO\s+CONTINUO|MADRID|BME)/, 'BME'],
  [/(LONDON|LONDRES|LSE)/, 'LSE'],
  [/(EURONEXT\s+PARIS|PARIS|PARIS\s+STOCK)/, 'EURONEXT'],
  [/(EURONEXT\s+AMSTERDAM|AMSTERDAM)/, 'EURONEXT'],
  [/(SIX|SWISS)/, 'SIX'],
  [/(FRANKFURT|FRANCFORT|FWB)/, 'FWB'],
  [/(TORONTO|TSX)/, 'TSX']
];

const SUFFIX_EXCHANGES = {
  IM: 'MIL',
  GR: 'XETR',
  GY: 'XETR',
  LN: 'LSE',
  SM: 'BME',
  SQ: 'BME',
  FP: 'EURONEXT',
  NA: 'EURONEXT',
  SW: 'SIX'
};

const EXCHANGE_ALIASES = {
  XTR: 'XETR',
  XETRA: 'XETR',
  MILAN: 'MIL',
  MILANO: 'MIL',
  BIT: 'MIL',
  MADRID: 'BME'
};

const BLOOMBERG_SUFFIXES = new Set([...Object.keys(SUFFIX_EXCHANGES), 'US']);

function comparable(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeTradingViewSymbol(value) {
  const compact = String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s*:\s*/g, ':')
    .replace(/\s+/g, '');
  if (!compact.includes(':')) return compact;
  const parts = compact.split(':');
  if (parts.length !== 2) return compact;
  const exchange = EXCHANGE_ALIASES[parts[0]] || parts[0];
  return `${exchange}:${parts[1]}`;
}

export function isValidTradingViewSymbol(value) {
  const normalized = normalizeTradingViewSymbol(value);
  return /^[A-Z0-9._-]+$/.test(normalized)
    || /^[A-Z0-9_]+:[A-Z0-9._-]+$/.test(normalized);
}

export function marketToTradingViewExchange(market) {
  const normalized = comparable(market);
  return MARKET_EXCHANGES.find(([pattern]) => pattern.test(normalized))?.[1] || '';
}

function tickerFromAsset(asset = {}) {
  const rawTicker = String(asset.ticker || '').trim();
  if (!rawTicker) return '';
  if (rawTicker.includes(':')) {
    const normalized = normalizeTradingViewSymbol(rawTicker);
    return isValidTradingViewSymbol(normalized) ? normalized.split(':').at(-1) : '';
  }
  const parts = rawTicker.toUpperCase().split(/\s+/).filter(Boolean);
  const suffix = parts.length > 1 ? parts.at(-1) : '';
  const stripSuffix = parts.length > 1 && BLOOMBERG_SUFFIXES.has(suffix);
  return (stripSuffix ? parts.slice(0, -1) : parts).join('');
}

export function suggestTradingViewSymbols(asset = {}) {
  const rawTicker = String(asset.ticker || '').trim();
  if (!rawTicker) return [];
  if (rawTicker.includes(':')) {
    const normalized = normalizeTradingViewSymbol(rawTicker);
    if (!isValidTradingViewSymbol(normalized)) return [];
    const ticker = normalized.split(':').at(-1);
    return [...new Set([normalized, ticker])];
  }

  const parts = rawTicker.toUpperCase().split(/\s+/).filter(Boolean);
  const suffix = parts.length > 1 ? parts.at(-1) : '';
  const exchange = marketToTradingViewExchange(asset.market) || SUFFIX_EXCHANGES[suffix] || '';
  const ticker = tickerFromAsset(asset);
  if (!ticker || !isValidTradingViewSymbol(ticker)) return [];
  const candidates = [];
  if (exchange) candidates.push(`${exchange}:${ticker}`);
  candidates.push(ticker);
  return [...new Set(candidates.map(normalizeTradingViewSymbol).filter(isValidTradingViewSymbol))];
}

export function suggestTradingViewSymbol(asset = {}) {
  return suggestTradingViewSymbols(asset)[0] || '';
}

export function quoteConfiguration(assetPrices, isin) {
  const value = assetPrices?.[String(isin || '').toUpperCase()];
  if (!value || value.provider !== 'TRADINGVIEW' || !isValidTradingViewSymbol(value.symbol)) return null;
  return { ...value, symbol: normalizeTradingViewSymbol(value.symbol) };
}

export function tradingViewSymbolUrl(symbol) {
  const normalized = normalizeTradingViewSymbol(symbol);
  if (!isValidTradingViewSymbol(normalized)) return 'https://www.tradingview.com/markets/';
  if (!normalized.includes(':')) {
    return `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(normalized)}`;
  }
  const [exchange, ticker] = normalized.split(':');
  return `https://www.tradingview.com/symbols/${encodeURIComponent(exchange)}-${encodeURIComponent(ticker)}/`;
}
