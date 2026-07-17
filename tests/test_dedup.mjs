import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
globalThis.Decimal = require('../app/vendor/decimal.js');
const { parseMyInvestorText } = await import('../app/js/parser.js');
const {
  compareOperations, consolidateOperations, findOperationMatch, operationFingerprint
} = await import('../app/js/dedup.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const rawText = fs.readFileSync(path.join(here, 'fixtures', 'text_order_duplicate.txt'), 'utf8');
const textOperation = parseMyInvestorText(rawText, { fixture: 'text_order_duplicate.txt' }).operation;

const emlOperation = {
  ...structuredClone(textOperation),
  id: 'op-eml',
  source: 'EML',
  sourceReference: '148639705/1',
  sourceReferences: ['148639705/1'],
  dateValue: '2026-05-20',
  asset: {
    ...structuredClone(textOperation.asset),
    ticker: '3OIS IM',
    market: 'CONTINUO ITALIA'
  },
  priceOriginal: '1.221',
  createdAt: '2026-07-12T10:00:00Z',
  updatedAt: '2026-07-12T10:00:00Z'
};

assert.equal(textOperation.sourceReference, '202605180045807');
assert.equal(textOperation.dateExecution, '2026-05-18T10:25:25');
assert.equal(textOperation.asset.isin, 'XS2819844387');
assert.equal(textOperation.quantity, '800');
assert.equal(textOperation.grossOriginal, '976.8');
assert.equal(textOperation.netOriginal, '977.97');

const comparison = compareOperations(emlOperation, textOperation);
assert.equal(comparison.matched, true);
assert.equal(comparison.reason, 'EXECUTION_FINGERPRINT');
assert.equal(operationFingerprint(emlOperation), operationFingerprint(textOperation));

const consolidated = consolidateOperations([textOperation, emlOperation]);
assert.equal(consolidated.operations.length, 1);
assert.equal(consolidated.merges.length, 1);
assert.equal(consolidated.merges[0].reason, 'EXECUTION_FINGERPRINT');
assert.deepEqual(new Set(consolidated.operations[0].sourceReferences), new Set(['202605180045807', '148639705/1']));
assert.equal(consolidated.operations[0].source, 'EML');
assert.equal(consolidated.operations[0].dateValue, '2026-05-20');
assert.equal(consolidated.operations[0].asset.ticker, '3OIS IM');

const differentGross = structuredClone(textOperation);
differentGross.id = 'op-other-gross';
differentGross.sourceReference = 'OTHER-1';
differentGross.sourceReferences = ['OTHER-1'];
differentGross.grossOriginal = '976.81';
assert.equal(findOperationMatch([emlOperation], differentGross).matched, false);

const differentTime = structuredClone(textOperation);
differentTime.id = 'op-other-time';
differentTime.sourceReference = 'OTHER-2';
differentTime.sourceReferences = ['OTHER-2'];
differentTime.dateExecution = '2026-05-18T10:25:26';
assert.equal(findOperationMatch([emlOperation], differentTime).matched, false);

const sameReference = structuredClone(differentTime);
sameReference.sourceReference = '148639705/1';
sameReference.sourceReferences = ['148639705/1'];
assert.equal(findOperationMatch([emlOperation], sameReference).reason, 'REFERENCE');

console.log('OK: deduplicación por referencia y huella exacta de ejecución');
