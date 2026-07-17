import assert from 'node:assert/strict';
import {
  isValidTradingViewSymbol, marketToTradingViewExchange, normalizeTradingViewSymbol,
  quoteConfiguration, suggestTradingViewSymbol, suggestTradingViewSymbols, tradingViewSymbolUrl
} from '../app/js/quotes.js';

assert.equal(normalizeTradingViewSymbol(' mil : 3ois '), 'MIL:3OIS');
assert.equal(normalizeTradingViewSymbol(' xtr : qutm '), 'XETR:QUTM');
assert.equal(normalizeTradingViewSymbol(' qutm '), 'QUTM');
assert.equal(isValidTradingViewSymbol('MIL:3OIS'), true);
assert.equal(isValidTradingViewSymbol('QUTM'), true);
assert.equal(isValidTradingViewSymbol('XTR:QUTM'), true);
assert.equal(isValidTradingViewSymbol('NO/VALIDO'), false);
assert.equal(marketToTradingViewExchange('CONT. ITALIANO'), 'MIL');
assert.equal(marketToTradingViewExchange('XETRA'), 'XETR');
assert.deepEqual(suggestTradingViewSymbols({ ticker: '3OIS IM', market: 'CONTINUO ITALIA' }), ['MIL:3OIS', '3OIS']);
assert.deepEqual(suggestTradingViewSymbols({ ticker: 'QUTM GR', market: 'XETRA' }), ['XETR:QUTM', 'QUTM']);
assert.equal(suggestTradingViewSymbol({ ticker: 'OKLO US', market: 'NYSE' }), 'NYSE:OKLO');
assert.equal(suggestTradingViewSymbol({ ticker: 'VDFN GR', market: 'XETRA' }), 'XETR:VDFN');
assert.equal(suggestTradingViewSymbol({ ticker: '', market: 'XETRA' }), '');
assert.equal(
  quoteConfiguration({ XS2819844387: { provider: 'TRADINGVIEW', symbol: 'xtr:qutm', assetName: 'QUTM', updatedAt: '2026-07-13T10:00:00Z' } }, 'XS2819844387')?.symbol,
  'XETR:QUTM'
);
assert.equal(
  quoteConfiguration({ XS2819844387: { provider: 'TRADINGVIEW', symbol: 'qutm', assetName: 'QUTM', updatedAt: '2026-07-13T10:00:00Z' } }, 'XS2819844387')?.symbol,
  'QUTM'
);
assert.equal(tradingViewSymbolUrl('MIL:3OIS'), 'https://www.tradingview.com/symbols/MIL-3OIS/');
assert.equal(tradingViewSymbolUrl('QUTM'), 'https://www.tradingview.com/chart/?symbol=QUTM');

console.log('OK: símbolos y configuración de cotizaciones');
