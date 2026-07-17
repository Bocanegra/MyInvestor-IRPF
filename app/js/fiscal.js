import { D, compareIso } from './utils.js';

function operationDate(op) {
  return op.dateExecution || op.dateOperation || '';
}

function addMonths(isoDate, months) {
  const [year, month, day] = isoDate.slice(0, 10).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
}

export function computePortfolio(data) {
  const operations = data.operations
    .filter((op) => op.status === 'CONFIRMADA' && op.fiscal?.net && op.asset?.isin)
    .slice()
    .sort((a, b) => compareIso(operationDate(a), operationDate(b)) || compareIso(a.createdAt, b.createdAt));

  const lotsByIsin = new Map();
  const sales = [];
  const errors = [];

  for (const op of operations) {
    const isin = op.asset.isin;
    if (!lotsByIsin.has(isin)) lotsByIsin.set(isin, []);
    const lots = lotsByIsin.get(isin);
    if (op.type === 'COMPRA') {
      lots.push({
        operationId: op.id,
        sourceReference: op.sourceReference || '',
        asset: op.asset,
        dateOperation: op.dateOperation,
        acquiredQuantity: D(op.quantity),
        remainingQuantity: D(op.quantity),
        remainingCost: D(op.fiscal.net),
        originalCost: D(op.fiscal.net)
      });
      continue;
    }

    let quantityToSell = D(op.quantity);
    const saleQuantity = D(op.quantity);
    const saleProceeds = D(op.fiscal.net);
    const available = lots.reduce((sum, lot) => sum.plus(lot.remainingQuantity), D(0));
    if (available.lt(quantityToSell)) {
      errors.push({ operationId: op.id, message: `Venta sin compras suficientes: faltan ${quantityToSell.minus(available)} títulos` });
      sales.push({ operation: op, valid: false, allocations: [], gainLoss: null, error: errors.at(-1).message });
      continue;
    }

    const allocations = [];
    let allocatedProceeds = D(0);
    for (const lot of lots) {
      if (quantityToSell.lte(0)) break;
      if (lot.remainingQuantity.lte(0)) continue;
      const consumed = Decimal.min(quantityToSell, lot.remainingQuantity);
      const isLast = consumed.eq(quantityToSell);
      const proceeds = isLast
        ? saleProceeds.minus(allocatedProceeds)
        : saleProceeds.mul(consumed).div(saleQuantity).toDecimalPlaces(8);
      const cost = lot.remainingCost.mul(consumed).div(lot.remainingQuantity);
      allocations.push({
        purchaseOperationId: lot.operationId,
        purchaseReference: lot.sourceReference,
        purchaseDate: lot.dateOperation,
        quantity: consumed.toString(),
        acquisitionCost: cost.toDecimalPlaces(8).toString(),
        saleProceeds: proceeds.toDecimalPlaces(8).toString(),
        gainLoss: proceeds.minus(cost).toDecimalPlaces(8).toString()
      });
      lot.remainingQuantity = lot.remainingQuantity.minus(consumed);
      lot.remainingCost = lot.remainingCost.minus(cost);
      quantityToSell = quantityToSell.minus(consumed);
      allocatedProceeds = allocatedProceeds.plus(proceeds);
    }
    const acquisitionCost = allocations.reduce((sum, item) => sum.plus(item.acquisitionCost), D(0));
    const gainLoss = saleProceeds.minus(acquisitionCost);
    sales.push({
      operation: op,
      valid: true,
      allocations,
      saleProceeds: saleProceeds.toDecimalPlaces(2).toString(),
      acquisitionCost: acquisitionCost.toDecimalPlaces(2).toString(),
      gainLoss: gainLoss.toDecimalPlaces(2).toString(),
      possibleRepurchase: null
    });
  }

  const buys = operations.filter((op) => op.type === 'COMPRA');
  for (const sale of sales.filter((item) => item.valid && D(item.gainLoss).lt(0))) {
    const soldOp = sale.operation;
    const excludedPurchases = new Set(sale.allocations.map((item) => item.purchaseOperationId));
    const from = addMonths(soldOp.dateOperation, -2);
    const to = addMonths(soldOp.dateOperation, 2);
    const candidates = buys.filter((buy) =>
      buy.asset.isin === soldOp.asset.isin
      && buy.dateOperation >= from
      && buy.dateOperation <= to
      && !excludedPurchases.has(buy.id)
    );
    if (candidates.length) {
      sale.possibleRepurchase = {
        status: 'REVISION_NECESARIA',
        from,
        to,
        purchaseOperationIds: candidates.map((op) => op.id),
        quantity: candidates.reduce((sum, op) => sum.plus(op.quantity), D(0)).toString()
      };
    }
  }

  const positions = [];
  for (const [isin, lots] of lotsByIsin.entries()) {
    const quantity = lots.reduce((sum, lot) => sum.plus(lot.remainingQuantity), D(0));
    if (quantity.lte(0)) continue;
    const cost = lots.reduce((sum, lot) => sum.plus(lot.remainingCost), D(0));
    positions.push({
      isin,
      asset: lots[0].asset,
      quantity: quantity.toString(),
      fiscalCost: cost.toDecimalPlaces(2).toString(),
      averageCost: cost.div(quantity).toDecimalPlaces(8).toString()
    });
  }

  const annual = {};
  for (const sale of sales.filter((item) => item.valid)) {
    const year = sale.operation.dateOperation.slice(0, 4);
    annual[year] ||= { gains: D(0), losses: D(0), net: D(0), proceeds: D(0), acquisition: D(0), possibleRepurchases: 0 };
    const result = D(sale.gainLoss);
    if (result.gte(0)) annual[year].gains = annual[year].gains.plus(result);
    else annual[year].losses = annual[year].losses.plus(result);
    annual[year].net = annual[year].net.plus(result);
    annual[year].proceeds = annual[year].proceeds.plus(sale.saleProceeds);
    annual[year].acquisition = annual[year].acquisition.plus(sale.acquisitionCost);
    if (sale.possibleRepurchase) annual[year].possibleRepurchases += 1;
  }
  const annualPlain = Object.fromEntries(Object.entries(annual).map(([year, item]) => [year, {
    gains: item.gains.toDecimalPlaces(2).toString(),
    losses: item.losses.toDecimalPlaces(2).toString(),
    net: item.net.toDecimalPlaces(2).toString(),
    proceeds: item.proceeds.toDecimalPlaces(2).toString(),
    acquisition: item.acquisition.toDecimalPlaces(2).toString(),
    possibleRepurchases: item.possibleRepurchases
  }]));

  return { operations, sales, positions, annual: annualPlain, errors };
}

export function operationTotals(operations) {
  const confirmed = operations.filter((op) => op.status === 'CONFIRMADA' && op.fiscal?.net);
  return confirmed.reduce((result, op) => {
    const net = D(op.fiscal.net);
    const expenses = D(op.fiscal.commission || 0).plus(op.fiscal.otherExpenses || 0).plus(op.fiscal.taxes || 0);
    if (op.type === 'COMPRA') result.purchases = result.purchases.plus(net);
    else result.sales = result.sales.plus(net);
    result.expenses = result.expenses.plus(expenses);
    return result;
  }, { purchases: D(0), sales: D(0), expenses: D(0) });
}
