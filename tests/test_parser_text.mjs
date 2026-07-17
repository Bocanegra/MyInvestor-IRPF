import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
globalThis.Decimal = require('../app/vendor/decimal.js');
const { parseMyInvestorText } = await import('../app/js/parser.js');

const here = path.dirname(fileURLToPath(import.meta.url));

function parseFixture(name) {
  const raw = fs.readFileSync(path.join(here, 'fixtures', name), 'utf8');
  return parseMyInvestorText(raw, { test: true, fixture: name });
}

{
  const parsed = parseFixture('text_order.txt');
  const operation = parsed.operation;

  assert.equal(parsed.valid, true);
  assert.equal(operation.type, 'VENTA');
  assert.equal(operation.sourceReference, '202606050073661');
  assert.equal(operation.dateOperation, '2026-06-05');
  assert.equal(operation.dateExecution, '2026-06-05T09:38:09');
  assert.equal(operation.asset.isin, 'XS2819844387');
  assert.equal(operation.asset.assetType, 'OTRO_ETP');
  assert.equal(operation.quantity, '800');
  assert.equal(operation.grossOriginal, '1172.8');
  assert.equal(operation.expenses.commission, '1.41');
  assert.equal(operation.netOriginal, '1171.39');
  assert.equal(operation.priceOriginal, '1.466');
  assert.equal(parsed.metadata.priceWasRounded, true);
}

{
  const parsed = parseFixture('text_order_limited_etc.txt');
  const operation = parsed.operation;

  assert.equal(parsed.valid, true);
  assert.equal(operation.type, 'COMPRA');
  assert.equal(operation.sourceReference, '202603260064014');
  assert.equal(operation.dateOperation, '2026-03-26');
  assert.equal(operation.dateExecution, '2026-03-26T10:08:25');
  assert.equal(operation.asset.name, 'ISHARES PHYSICAL GOLD ETC');
  assert.equal(operation.asset.isin, 'IE00B4ND3602');
  assert.equal(operation.asset.assetType, 'OTRO_ETP');
  assert.equal(operation.quantity, '50');
  assert.equal(operation.grossOriginal, '3719.25');
  assert.equal(operation.expenses.commission, '4.46');
  assert.equal(operation.netOriginal, '3723.71');
  assert.equal(operation.priceOriginal, '74.385');
  assert.equal(operation.fiscal.net, '3723.71');
  assert.equal(parsed.metadata.priceWasRounded, true);
}

console.log('OK: importación de texto de MyInvestor, incluyendo órdenes limitadas');
