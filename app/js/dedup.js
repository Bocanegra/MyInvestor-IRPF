import { D, deepClone, normalizeText, nowIso } from './utils.js';

function normalizedReference(value) {
  return normalizeText(value).toUpperCase();
}

function canonicalDecimal(value, decimalPlaces = 8) {
  try { return D(value).toDecimalPlaces(decimalPlaces).toString(); }
  catch { return ''; }
}

export function operationReferences(operation) {
  const values = [operation?.sourceReference, ...(Array.isArray(operation?.sourceReferences) ? operation.sourceReferences : [])];
  const seen = new Set();
  const references = [];
  for (const value of values) {
    const text = normalizeText(value);
    const normalized = normalizedReference(text);
    if (!text || seen.has(normalized)) continue;
    seen.add(normalized);
    references.push(text);
  }
  return references;
}

export function operationFingerprint(operation) {
  const dateExecution = normalizeText(operation?.dateExecution);
  const isin = normalizeText(operation?.asset?.isin).toUpperCase();
  const type = normalizeText(operation?.type).toUpperCase();
  const currency = normalizeText(operation?.currencyOriginal).toUpperCase();
  const quantity = canonicalDecimal(operation?.quantity);
  const gross = canonicalDecimal(operation?.grossOriginal, 2);
  const commission = canonicalDecimal(operation?.expenses?.commission, 2);
  const net = canonicalDecimal(operation?.netOriginal, 2);

  if (!dateExecution || !isin || !type || !currency || !quantity || !gross || !commission || !net) return '';
  return [type, isin, dateExecution, quantity, currency, gross, commission, net].join('|');
}

export function compareOperations(existing, incoming) {
  const existingReferences = new Set(operationReferences(existing).map(normalizedReference));
  const sharedReference = operationReferences(incoming).find((reference) => existingReferences.has(normalizedReference(reference)));
  if (sharedReference) return { matched: true, reason: 'REFERENCE', reference: sharedReference };

  const existingFingerprint = operationFingerprint(existing);
  const incomingFingerprint = operationFingerprint(incoming);
  if (existingFingerprint && existingFingerprint === incomingFingerprint) {
    return { matched: true, reason: 'EXECUTION_FINGERPRINT', fingerprint: incomingFingerprint };
  }
  return { matched: false, reason: null };
}

export function findOperationMatch(operations, incoming) {
  for (let index = 0; index < operations.length; index += 1) {
    const comparison = compareOperations(operations[index], incoming);
    if (comparison.matched) return { index, operation: operations[index], ...comparison };
  }
  return { index: -1, operation: null, matched: false, reason: null };
}

function sourcePriority(source) {
  return ({ GMAIL: 30, EML: 30, TEXTO_MYINVESTOR: 20, MANUAL: 10 })[source] || 0;
}

function fillMissingFields(primary, secondary) {
  const result = deepClone(primary);
  if (!result.dateValue && secondary.dateValue) result.dateValue = secondary.dateValue;
  if (!result.dateExecution && secondary.dateExecution) result.dateExecution = secondary.dateExecution;
  if (!result.notes && secondary.notes) result.notes = secondary.notes;
  result.asset ||= {};
  if (!result.asset.ticker && secondary.asset?.ticker) result.asset.ticker = secondary.asset.ticker;
  if (!result.asset.market && secondary.asset?.market) result.asset.market = secondary.asset.market;
  if (!result.asset.name && secondary.asset?.name) result.asset.name = secondary.asset.name;
  return result;
}

export function mergeImportedOperations(existing, incoming) {
  const preserveExisting = Boolean(existing?.manuallyModified) || sourcePriority(existing?.source) > sourcePriority(incoming?.source);
  const primary = preserveExisting ? existing : incoming;
  const secondary = preserveExisting ? incoming : existing;
  const merged = fillMissingFields(primary, secondary);
  const references = operationReferences(existing);
  for (const reference of operationReferences(incoming)) {
    if (!references.some((value) => normalizedReference(value) === normalizedReference(reference))) references.push(reference);
  }

  merged.id = existing.id;
  merged.createdAt = existing.createdAt || incoming.createdAt;
  merged.updatedAt = nowIso();
  merged.sourceReference = existing.sourceReference || incoming.sourceReference || references[0] || '';
  merged.sourceReferences = references;
  merged.manuallyModified = Boolean(existing.manuallyModified || merged.manuallyModified);
  return merged;
}

export function prepareNewImportedOperation(operation) {
  const prepared = deepClone(operation);
  prepared.sourceReferences = operationReferences(prepared);
  return prepared;
}

export function consolidateOperations(operations) {
  const consolidated = [];
  const merges = [];
  for (const original of operations || []) {
    const incoming = prepareNewImportedOperation(original);
    const match = findOperationMatch(consolidated, incoming);
    if (match.index < 0) {
      consolidated.push(incoming);
      continue;
    }
    const survivorBefore = consolidated[match.index];
    consolidated[match.index] = mergeImportedOperations(survivorBefore, incoming);
    merges.push({
      survivorId: survivorBefore.id,
      mergedId: incoming.id,
      reason: match.reason,
      references: operationReferences(consolidated[match.index])
    });
  }
  return { operations: consolidated, merges };
}
