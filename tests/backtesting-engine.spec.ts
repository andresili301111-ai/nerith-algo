import { expect, test } from "@playwright/test";
import { parseCandleRows, runSmaCrossoverBacktest, type Candle } from "../src/features/backtesting/engine";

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
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, feePct: 100 })).toThrow(/Fees must be finite and between 0% and 100%/);
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, feePct: 101 })).toThrow(/Fees must be finite and between 0% and 100%/);
});

test("backtest rejects malformed and out-of-order candles", () => {
  const malformed = makeCandles();
  malformed[10] = { ...malformed[10], high: malformed[10].low - 1 };
  expect(() => runSmaCrossoverBacktest(malformed, baseOptions)).toThrow(/Invalid OHLC/);

  const outOfOrder = makeCandles();
  [outOfOrder[10], outOfOrder[11]] = [outOfOrder[11], outOfOrder[10]];
  expect(() => runSmaCrossoverBacktest(outOfOrder, baseOptions)).toThrow(/strictly increasing/);
});


test("CSV parser recognizes YYYYMMDD, Unix seconds and Unix milliseconds", () => {
  const rows = [
    { time: "20240101", open: "10", high: "11", low: "9", close: "10", volume: "100" },
    { time: "1704153600", open: "10", high: "11", low: "9", close: "10", volume: "100" },
    { time: "1704240000000", open: "10", high: "11", low: "9", close: "10", volume: "100" },
  ];
  const parsed = parseCandleRows(rows);
  expect(parsed[0].time).toBe(Date.UTC(2024, 0, 1));
  expect(parsed[1].time).toBe(1704153600 * 1000);
  expect(parsed[2].time).toBe(1704240000000);
});

test("CSV parser rejects unsorted, duplicate and invalid-volume rows", () => {
  const row = (time: string, volume = "100") => ({
    time, open: "10", high: "11", low: "9", close: "10", volume,
  });
  expect(() => parseCandleRows([row("2024-01-02"), row("2024-01-01"), row("2024-01-03")])).toThrow(/increasing time order/);
  expect(() => parseCandleRows([row("2024-01-01"), row("2024-01-01"), row("2024-01-03")])).toThrow(/duplicate/);
  expect(() => parseCandleRows([row("2024-01-01"), row("2024-01-02", "-1"), row("2024-01-03")])).toThrow(/volume/);
});

test("backtest rejects invalid volume in direct candle input", () => {
  const candles = makeCandles();
  candles[5] = { ...candles[5], volume: Number.NaN };
  expect(() => runSmaCrossoverBacktest(candles, baseOptions)).toThrow(/volume/);
});


test("SMA signals fill on the next candle open, not the signal candle close", () => {
  const closes = [10, 9, 8, 7, 9, 11, 12, 8, 7, 6];
  const candles = closes.map((close, i) => {
    const open = i === 6 ? 100 : i === 8 ? 90 : close;
    return {
      time: Date.UTC(2024, 0, 1, i),
      open,
      high: Math.max(open, close) + 1,
      low: Math.min(open, close) - 1,
      close,
      volume: 100,
    };
  });
  const result = runSmaCrossoverBacktest(candles, {
    startingCapital: 1_000, fastPeriod: 2, slowPeriod: 3, feePct: 0, slippagePct: 0,
  });
  expect(result.trades).toHaveLength(1);
  expect(result.trades[0].entryTime).toBe(candles[6].time);
  expect(result.trades[0].exitTime).toBe(candles[8].time);
  expect(result.trades[0].entryPrice).toBe(100);
  expect(result.trades[0].exitPrice).toBe(90);
  expect(result.trades[0].pnl).toBeCloseTo(-95, 8);
  expect(result.finalCapital).toBeCloseTo(905, 8);
});

test("equity curve marks open positions net of estimated exit fees and slippage", () => {
  const closes = [10, 9, 8, 7, 9, 11, 12, 8, 7, 6];
  const candles = closes.map((close, i) => {
    const open = i === 6 ? 100 : i === 8 ? 90 : close;
    return { time: Date.UTC(2024, 0, 1, i), open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 100 };
  });
  const options = { startingCapital: 1_000, fastPeriod: 2, slowPeriod: 3, feePct: 1, slippagePct: 1 };
  const result = runSmaCrossoverBacktest(candles, options);
  const trade = result.trades[0];
  const cashAfterEntry = options.startingCapital - trade.quantity * trade.entryPrice * (1 + options.feePct / 100);
  const expectedNetLiquidation = cashAfterEntry + trade.quantity * candles[6].close * (1 - options.slippagePct / 100) * (1 - options.feePct / 100);
  expect(result.equity[6].equity).toBeCloseTo(expectedNetLiquidation, 8);
});


test("backtest returns unchanged capital and zero metrics when no crossover occurs", () => {
  const candles = Array.from({ length: 12 }, (_, i) => ({
    time: Date.UTC(2024, 0, 1, i),
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 500,
  }));
  const result = runSmaCrossoverBacktest(candles, {
    startingCapital: 2_500, fastPeriod: 2, slowPeriod: 4, feePct: 0.2, slippagePct: 0.1,
  });

  expect(result.trades).toHaveLength(0);
  expect(result.finalCapital).toBe(2_500);
  expect(result.netPnl).toBe(0);
  expect(result.netReturnPct).toBe(0);
  expect(result.winRatePct).toBe(0);
  expect(result.maxDrawdownPct).toBe(0);
  expect(result.equity).toHaveLength(candles.length);
});

test("backtest closes an open position on the final candle and reconciles all PnL", () => {
  const closes = [10, 9, 8, 7, 9, 11, 12];
  const candles = closes.map((close, i) => ({
    time: Date.UTC(2024, 0, 1, i),
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 100,
  }));
  const result = runSmaCrossoverBacktest(candles, {
    startingCapital: 1_000, fastPeriod: 2, slowPeriod: 3, feePct: 0.25, slippagePct: 0.1,
  });

  expect(result.trades).toHaveLength(1);
  expect(result.trades[0].entryTime).toBe(candles[6].time);
  expect(result.trades[0].exitTime).toBe(candles[6].time);
  expect(result.trades[0].exitPrice).toBeCloseTo(candles[6].close * 0.999, 8);
  expect(result.finalCapital).toBeCloseTo(1_000 + result.trades[0].pnl, 8);
  expect(result.equity.at(-1)?.equity).toBeCloseTo(result.finalCapital, 8);
});

test("backtest rejects invalid capital, periods and insufficient candle history", () => {
  const candles = makeCandles();
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, startingCapital: 0 })).toThrow(/greater than zero/);
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, startingCapital: Number.POSITIVE_INFINITY })).toThrow(/greater than zero/);
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, fastPeriod: 5, slowPeriod: 5 })).toThrow(/Slow period/);
  expect(() => runSmaCrossoverBacktest(candles, { ...baseOptions, fastPeriod: 1.5 })).toThrow(/Slow period/);
  expect(() => runSmaCrossoverBacktest(candles.slice(0, 6), { ...baseOptions, slowPeriod: 5 })).toThrow(/At least 7 candles/);
});

test("CSV parser rejects impossible calendar dates and missing required columns", () => {
  const validRow = { time: "2024-01-01", open: "10", high: "11", low: "9", close: "10", volume: "100" };
  expect(() => parseCandleRows([
    { ...validRow, time: "20240230" },
    { ...validRow, time: "2024-03-01" },
    { ...validRow, time: "2024-03-02" },
  ])).toThrow(/Invalid OHLC row/);
  expect(() => parseCandleRows([
    { date: "2024-01-01", open: "10", high: "11", low: "9" },
    { date: "2024-01-02", open: "10", high: "11", low: "9" },
    { date: "2024-01-03", open: "10", high: "11", low: "9" },
  ])).toThrow(/CSV needs/);
});
