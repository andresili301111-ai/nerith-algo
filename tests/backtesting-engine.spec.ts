import { expect, test } from "@playwright/test";
import { runSmaCrossoverBacktest, type Candle } from "../src/features/backtesting/engine";

function makeCandles(): Candle[] {
  const closes = Array.from({ length: 100 }, (_, i) =>
    100 + 0.22 * i + 2.8 * Math.sin(i / 5.2) + 1.1 * Math.sin(i / 2.1)
  );
  return closes.map((close, i) => {
    const open = i ? closes[i - 1] : close - 0.3;
    return {
      time: Date.UTC(2024, 0, 1, i),
      open,
      high: Math.max(open, close) + 0.7,
      low: Math.min(open, close) - 0.7,
      close,
      volume: 1000 + (i * 37) % 500,
    };
  });
}

const baseOptions = {
  startingCapital: 10_000,
  fastPeriod: 3,
  slowPeriod: 5,
  feePct: 0.1,
  slippagePct: 0.05,
};

test("SMA backtest applies entry and exit fees and reconciles final equity", () => {
  const result = runSmaCrossoverBacktest(makeCandles(), baseOptions);
  expect(result.trades.length).toBeGreaterThan(0);

  for (const trade of result.trades) {
    const entryGross = trade.quantity * trade.entryPrice;
    const exitGross = trade.quantity * trade.exitPrice;
    const expectedPnl =
      exitGross - exitGross * baseOptions.feePct / 100 -
      entryGross - entryGross * baseOptions.feePct / 100;
    expect(trade.pnl).toBeCloseTo(expectedPnl, 8);
  }

  const summedTradePnl = result.trades.reduce((sum, trade) => sum + trade.pnl, 0);
  expect(result.finalCapital).toBeCloseTo(baseOptions.startingCapital + summedTradePnl, 8);
  expect(result.netPnl).toBeCloseTo(result.finalCapital - baseOptions.startingCapital, 8);
  expect(result.equity.at(-1)?.equity).toBeCloseTo(result.finalCapital, 8);
  expect(result.maxDrawdownPct).toBeGreaterThanOrEqual(0);
  expect(result.maxDrawdownPct).toBeLessThan(100);
  expect(result.winRatePct).toBeCloseTo(
    result.trades.filter(trade => trade.pnl > 0).length / result.trades.length * 100,
    8
  );
});

test("backtest rejects non-finite fees and invalid slippage", () => {
  const candles = makeCandles();
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, feePct: Number.NaN })).toThrow(/finite/);
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, slippagePct: Number.POSITIVE_INFINITY })).toThrow(/finite/);
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, slippagePct: 100 })).toThrow(/between 0% and 100%/);
});

test("backtest rejects malformed and out-of-order candles", () => {
  const malformed = makeCandles();
  malformed[10] = { ...malformed[10], high: malformed[10].low - 1 };
  expect(() => runSmaCrossoverBacktest(malformed, baseOptions)).toThrow(/Invalid OHLC/);

  const outOfOrder = makeCandles();
  [outOfOrder[10], outOfOrder[11]] = [outOfOrder[11], outOfOrder[10]];
  expect(() => runSmaCrossoverBacktest(outOfOrder, baseOptions)).toThrow(/strictly increasing/);
});
