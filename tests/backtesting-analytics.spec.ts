import { expect, test } from "@playwright/test";
import { calculateBacktestAnalytics } from "../src/features/backtesting/analytics";
import type { BacktestResult } from "../src/features/backtesting/engine";

function result(overrides: Partial<BacktestResult> = {}): BacktestResult {
  return {
    startingCapital: 1_000,
    finalCapital: 1_100,
    netPnl: 100,
    netReturnPct: 10,
    maxDrawdownPct: 10,
    winRatePct: 50,
    trades: [
      { entryTime: Date.UTC(2024, 0, 1), exitTime: Date.UTC(2024, 0, 2), entryPrice: 10, exitPrice: 12, quantity: 10, pnl: 20, pnlPercent: 20 },
      { entryTime: Date.UTC(2024, 0, 3), exitTime: Date.UTC(2024, 0, 5), entryPrice: 12, exitPrice: 10, quantity: 10, pnl: -10, pnlPercent: -10 },
    ],
    equity: [
      { time: "2024-01-01T00:00:00.000Z", equity: 1_000 },
      { time: "2024-01-02T00:00:00.000Z", equity: 1_100 },
      { time: "2024-01-03T00:00:00.000Z", equity: 1_050 },
      { time: "2024-02-01T00:00:00.000Z", equity: 1_100 },
    ],
    ...overrides,
  };
}

test("calculates trade quality metrics and holding time", () => {
  const metrics = calculateBacktestAnalytics(result());
  expect(metrics.grossProfit).toBe(20);
  expect(metrics.grossLoss).toBe(10);
  expect(metrics.profitFactor).toBe(2);
  expect(metrics.expectancy).toBe(5);
  expect(metrics.averageWin).toBe(20);
  expect(metrics.averageLoss).toBe(10);
  expect(metrics.payoffRatio).toBe(2);
  expect(metrics.averageHoldingHours).toBe(36);
  expect(metrics.bestTrade).toBe(20);
  expect(metrics.worstTrade).toBe(-10);
});

test("calculates monthly returns from UTC month closes", () => {
  const metrics = calculateBacktestAnalytics(result());
  expect(metrics.monthlyReturns).toHaveLength(2);
  expect(metrics.monthlyReturns[0]).toMatchObject({ year: 2024, month: 1 });
  expect(metrics.monthlyReturns[0].returnPct).toBeCloseTo(5, 10);
  expect(metrics.monthlyReturns[1]).toMatchObject({ year: 2024, month: 2 });
  expect(metrics.monthlyReturns[1].returnPct).toBeCloseTo((1100 / 1050 - 1) * 100, 10);
});

test("handles no trades and zero-variance equity without NaN metrics", () => {
  const metrics = calculateBacktestAnalytics(result({
    trades: [],
    equity: [
      { time: "2024-01-01T00:00:00.000Z", equity: 1_000 },
      { time: "2024-01-02T00:00:00.000Z", equity: 1_000 },
    ],
  }));
  expect(metrics.profitFactor).toBeNull();
  expect(metrics.expectancy).toBeNull();
  expect(metrics.averageWin).toBeNull();
  expect(metrics.averageLoss).toBeNull();
  expect(metrics.sharpePerCandle).toBeNull();
  expect(metrics.sortinoPerCandle).toBeNull();
  expect(metrics.maxDrawdownAmount).toBe(0);
});

test("reports open underwater periods through the last candle", () => {
  const metrics = calculateBacktestAnalytics(result({
    equity: [
      { time: "2024-01-01T00:00:00.000Z", equity: 1_000 },
      { time: "2024-01-02T00:00:00.000Z", equity: 900 },
      { time: "2024-01-05T00:00:00.000Z", equity: 950 },
    ],
  }));
  expect(metrics.maxDrawdownAmount).toBe(100);
  expect(metrics.maxUnderwaterDays).toBe(4);
});
