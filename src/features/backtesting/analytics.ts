import type { BacktestResult } from "./engine";

export type MonthlyReturn = {
  year: number;
  month: number;
  returnPct: number;
};

export type BacktestAnalytics = {
  grossProfit: number;
  grossLoss: number;
  profitFactor: number | null;
  expectancy: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  payoffRatio: number | null;
  sharpePerCandle: number | null;
  sortinoPerCandle: number | null;
  recoveryFactor: number | null;
  maxDrawdownAmount: number;
  maxUnderwaterDays: number;
  averageHoldingHours: number | null;
  bestTrade: number | null;
  worstTrade: number | null;
  monthlyReturns: MonthlyReturn[];
};

function mean(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function sampleDeviation(values: number[]): number | null {
  if (values.length < 2) return null;
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator === 0) return numerator > 0 ? Number.POSITIVE_INFINITY : null;
  return numerator / denominator;
}

export function calculateBacktestAnalytics(result: BacktestResult): BacktestAnalytics {
  const wins = result.trades.filter(trade => trade.pnl > 0);
  const losses = result.trades.filter(trade => trade.pnl < 0);
  const grossProfit = wins.reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.pnl, 0));
  const averageWin = mean(wins.map(trade => trade.pnl));
  const averageLoss = mean(losses.map(trade => Math.abs(trade.pnl)));
  const returns: number[] = [];

  for (let index = 1; index < result.equity.length; index += 1) {
    const previous = result.equity[index - 1].equity;
    const current = result.equity[index].equity;
    if (previous > 0 && Number.isFinite(current)) returns.push(current / previous - 1);
  }

  const averageReturn = mean(returns);
  const deviation = sampleDeviation(returns);
  const downsideDeviation = returns.length
    ? Math.sqrt(returns.reduce((sum, value) => sum + Math.min(value, 0) ** 2, 0) / returns.length)
    : 0;

  let peak = result.equity[0]?.equity ?? result.startingCapital;
  let peakTime = result.equity[0]?.time ? Date.parse(result.equity[0].time) : 0;
  let maxDrawdownAmount = 0;
  let maxUnderwaterMs = 0;
  let underwaterStart: number | null = null;

  for (const point of result.equity) {
    const timestamp = Date.parse(point.time);
    if (point.equity >= peak) {
      if (underwaterStart !== null && Number.isFinite(timestamp)) {
        maxUnderwaterMs = Math.max(maxUnderwaterMs, timestamp - underwaterStart);
      }
      peak = point.equity;
      peakTime = timestamp;
      underwaterStart = null;
    } else {
      maxDrawdownAmount = Math.max(maxDrawdownAmount, peak - point.equity);
      if (underwaterStart === null) underwaterStart = peakTime;
    }
  }

  if (underwaterStart !== null && result.equity.length) {
    const lastTime = Date.parse(result.equity[result.equity.length - 1].time);
    if (Number.isFinite(lastTime)) maxUnderwaterMs = Math.max(maxUnderwaterMs, lastTime - underwaterStart);
  }

  const monthlyCloses = new Map<string, { year: number; month: number; equity: number }>();
  for (const point of result.equity.slice(1)) {
    const timestamp = Date.parse(point.time);
    if (!Number.isFinite(timestamp)) continue;
    const date = new Date(timestamp);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    monthlyCloses.set(`${year}-${month}`, { year, month, equity: point.equity });
  }

  const monthlyReturns: MonthlyReturn[] = [];
  let previousMonthClose = result.startingCapital;
  for (const close of monthlyCloses.values()) {
    monthlyReturns.push({
      year: close.year,
      month: close.month,
      returnPct: previousMonthClose > 0 ? (close.equity / previousMonthClose - 1) * 100 : 0,
    });
    previousMonthClose = close.equity;
  }

  const holdingHours = result.trades
    .map(trade => (trade.exitTime - trade.entryTime) / 3_600_000)
    .filter(hours => Number.isFinite(hours) && hours >= 0);

  return {
    grossProfit,
    grossLoss,
    profitFactor: result.trades.length ? ratio(grossProfit, grossLoss) : null,
    expectancy: mean(result.trades.map(trade => trade.pnl)),
    averageWin,
    averageLoss,
    payoffRatio: averageWin !== null && averageLoss !== null ? ratio(averageWin, averageLoss) : null,
    sharpePerCandle: averageReturn !== null && deviation !== null && deviation > 0 ? averageReturn / deviation : null,
    sortinoPerCandle: averageReturn !== null && downsideDeviation > 0 ? averageReturn / downsideDeviation : null,
    recoveryFactor: maxDrawdownAmount > 0 ? result.netPnl / maxDrawdownAmount : null,
    maxDrawdownAmount,
    maxUnderwaterDays: maxUnderwaterMs / 86_400_000,
    averageHoldingHours: mean(holdingHours),
    bestTrade: result.trades.length ? Math.max(...result.trades.map(trade => trade.pnl)) : null,
    worstTrade: result.trades.length ? Math.min(...result.trades.map(trade => trade.pnl)) : null,
    monthlyReturns,
  };
}
