#!/usr/bin/env node
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

async function loadModule(relativePath) {
  const entry = fileURLToPath(new URL(relativePath, import.meta.url));
  const result = await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", target: "node22", write: false });
  const source = Buffer.from(result.outputFiles[0].contents).toString("base64");
  return import(`data:text/javascript;base64,${source}`);
}

const [indicators, exchangeModule, strategyModule, backtest, botRuntimeModule] = await Promise.all([
  loadModule("../src/core/trading/indicators.ts"),
  loadModule("../src/core/trading/paper-exchange.ts"),
  loadModule("../src/core/trading/strategy-runtime.ts"),
  loadModule("../src/features/backtesting/engine.ts"),
  loadModule("../src/core/trading/bot-runtime.ts"),
]);

const tests = [
  ["flat RSI is neutral", () => {
    const values = indicators.rsi([100, 100, 100, 100, 100], 3);
    assert.equal(values[3], 50);
    assert.equal(values[4], 50);
  }],
  ["ATR rejects malformed candle data", () => {
    assert.throws(() => indicators.atr([{ time: 1, open: 10, high: 9, low: 8, close: 9, volume: 1 }], 1), /Invalid OHLC/);
  }],
  ["pending buy orders reserve quote balance", () => {
    const exchange = new exchangeModule.PaperExchange({ startingBalances: { USDT: 1000 } });
    exchange.processCandle("BTC/USDT", { time: 1, open: 100, high: 101, low: 99, close: 100, volume: 10 });
    exchange.submit({ market: "BTC/USDT", side: "buy", type: "limit", quantity: 6, limitPrice: 100 }, 2);
    assert.throws(() => exchange.submit({ market: "BTC/USDT", side: "buy", type: "limit", quantity: 4, limitPrice: 100 }, 3), /unreserved quote balance/);
  }],
  ["rejected orders do not pollute portfolio history", () => {
    const exchange = new exchangeModule.PaperExchange({ startingBalances: { USDT: 1000 } });
    exchange.processCandle("BTC/USDT", { time: 1, open: 100, high: 101, low: 99, close: 100, volume: 10 });
    const before = exchange.getHistory().length;
    assert.throws(() => exchange.submit({ market: "BTC/USDT", side: "buy", type: "limit", quantity: 60, limitPrice: 100 }, 2), /maximum order notional/);
    assert.equal(exchange.getHistory().length, before);
  }],
  ["pending sell orders reserve base balance", () => {
    const exchange = new exchangeModule.PaperExchange({ startingBalances: { BTC: 10, USDT: 1000 } });
    exchange.processCandle("BTC/USDT", { time: 1, open: 100, high: 101, low: 99, close: 100, volume: 10 });
    exchange.submit({ market: "BTC/USDT", side: "sell", type: "limit", quantity: 7, limitPrice: 100 }, 2);
    assert.throws(() => exchange.submit({ market: "BTC/USDT", side: "sell", type: "limit", quantity: 4, limitPrice: 100 }, 3), /unreserved base asset/);
  }],
  ["short selling is rejected until ledger accounting supports it", () => {
    assert.throws(() => new exchangeModule.PaperExchange({ startingBalances: { USDT: 1000 }, limits: { maxOrderNotional: 5000, maxPositionNotional: 10000, maxPortfolioDrawdownPct: 20, maxOpenOrders: 20, allowShort: true } }), /Short selling is not supported/);
  }],
  ["paper exchange rejects out-of-order candles", () => {
    const exchange = new exchangeModule.PaperExchange({ startingBalances: { USDT: 1000 } });
    exchange.processCandle("BTC/USDT", { time: 2, open: 100, high: 101, low: 99, close: 100, volume: 10 });
    assert.throws(() => exchange.processCandle("BTC/USDT", { time: 2, open: 100, high: 101, low: 99, close: 100, volume: 10 }), /strictly increasing timestamps/);
  }],
  ["bot sizes new orders from the current available balance", () => {
    const runtime = new botRuntimeModule.LocalBotRuntime();
    const strategy = { id: "s", name: "cross", market: "BTC/USDT", timeframe: "1m", enabled: true, rules: [{ kind: "sma_cross", fast: 1, slow: 2, direction: "above" }] };
    runtime.create({ id: "bot", name: "test", strategy, market: "BTC/USDT", startingQuoteBalance: 1000 });
    runtime.start("bot");
    runtime.processCandle("bot", { time: 1, open: 10, high: 10, low: 10, close: 10, volume: 1 });
    runtime.processCandle("bot", { time: 2, open: 9, high: 9, low: 9, close: 9, volume: 1 });
    runtime.processCandle("bot", { time: 3, open: 11, high: 11, low: 11, close: 11, volume: 1 });
    const order = runtime.bots.get("bot").exchange.getOrders()[0];
    const expected = 1000 * 0.05 / (11 * (1 + 0.02 / 100) * (1 + 0.1 / 100));
    assert.ok(order);
    assert.ok(Math.abs(order.quantity - expected) < 1e-12);
  }],
  ["bot rejects a strategy for a different market", () => {
    const runtime = new botRuntimeModule.LocalBotRuntime();
    const strategy = { id: "s", name: "wrong market", market: "ETH/USDT", timeframe: "1m", enabled: true, rules: [{ kind: "sma_cross", fast: 1, slow: 2, direction: "above" }] };
    assert.throws(() => runtime.create({ id: "bot", name: "test", strategy, market: "BTC/USDT", startingQuoteBalance: 1000 }), /must match the strategy market/);
  }],
  ["bearish EMA strategy produces a sell signal", () => {
    const candles = [
      { time: 1, open: 10, high: 10, low: 10, close: 10, volume: 1 },
      { time: 2, open: 10, high: 10, low: 9, close: 9, volume: 1 },
      { time: 3, open: 9, high: 9, low: 8, close: 8, volume: 1 },
    ];
    const strategy = { id: "s", name: "bearish", market: "BTC/USDT", timeframe: "1m", enabled: true, rules: [{ kind: "price_vs_ema", period: 2, direction: "below" }] };
    const signals = strategyModule.evaluateStrategy(strategy, candles);
    assert.equal(signals.at(-1)?.side, "sell");
  }],
  ["contradictory strategy directions are rejected", () => {
    const strategy = { id: "s", name: "conflict", market: "BTC/USDT", timeframe: "1m", enabled: true, rules: [{ kind: "sma_cross", fast: 2, slow: 4, direction: "above" }, { kind: "price_vs_ema", period: 3, direction: "below" }] };
    assert.throws(() => strategyModule.validateStrategy(strategy), /conflicting bullish and bearish/);
  }],
  ["backtest uses strict candle timestamp validation", () => {
    const candles = [
      { time: -1, open: 10, high: 10, low: 10, close: 10, volume: 1 },
      { time: 2, open: 10, high: 10, low: 10, close: 10, volume: 1 },
      { time: 3, open: 10, high: 10, low: 10, close: 10, volume: 1 },
      { time: 4, open: 10, high: 10, low: 10, close: 10, volume: 1 },
    ];
    assert.throws(() => backtest.runSmaCrossoverBacktest(candles, { startingCapital: 1000, fastPeriod: 1, slowPeriod: 2, feePct: 0.1, slippagePct: 0.1 }), /Invalid timestamp/);
  }],
];

let failures = 0;
for (const [name, run] of tests) {
  try {
    run();
    process.stdout.write(`PASS ${name}\n`);
  } catch (error) {
    failures += 1;
    process.stderr.write(`FAIL ${name}: ${error instanceof Error ? error.stack : String(error)}\n`);
  }
}
process.stdout.write(`\n${tests.length - failures}/${tests.length} trading regression checks passed.\n`);
if (failures) process.exitCode = 1;
