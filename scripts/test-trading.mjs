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

const [indicators, exchangeModule, strategyModule, backtest, botRuntimeModule, bybitModule] = await Promise.all([
  loadModule("../src/core/trading/indicators.ts"),
  loadModule("../src/core/trading/paper-exchange.ts"),
  loadModule("../src/core/trading/strategy-runtime.ts"),
  loadModule("../src/features/backtesting/engine.ts"),
  loadModule("../src/core/trading/bot-runtime.ts"),
  loadModule("../src/core/trading/providers/bybit.ts"),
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

  ["Bybit public history paginates backwards and returns chronological candles", async () => {
    const interval = 60_000;
    const base = Math.floor(1_700_000_000_000 / interval) * interval;
    const now = base + 1002 * interval;
    const firstPage = Array.from({ length: 1000 }, (_, index) => [
      String(base + (1000 - index) * interval), "100", "102", "99", "101", "12", "1212",
    ]);
    let calls = 0;
    const fetcher = async (url) => {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get("category"), "spot");
      assert.equal(parsed.searchParams.get("symbol"), "BTCUSDT");
      assert.equal(parsed.searchParams.get("interval"), "1");
      if (calls === 0) {
        assert.equal(parsed.searchParams.get("limit"), "1000");
        assert.equal(Number(parsed.searchParams.get("end")), base + 1001 * interval - 1);
        calls += 1;
        return new Response(JSON.stringify({ retCode: 0, result: { list: firstPage } }), { status: 200 });
      }
      assert.equal(parsed.searchParams.get("limit"), "1");
      // Bybit end is inclusive: the candle opening at `base` is covered through the end of that interval.
      assert.equal(Number(parsed.searchParams.get("end")), base + interval - 1);
      calls += 1;
      return new Response(JSON.stringify({ retCode: 0, result: { list: [[String(base), "100", "102", "99", "101", "12", "1212"]] } }), { status: 200 });
    };
    const provider = new bybitModule.BybitPublicMarketData("spot", fetcher, "https://api.bybit.com", () => now);
    const candles = await provider.fetchCandles("BTC/USDT", "1m", base, 1001);
    assert.equal(calls, 2);
    assert.equal(candles.length, 1001);
    assert.equal(candles[0].time, base);
    assert.equal(candles.at(-1).time, base + 1000 * interval);
  }],
  ["Bybit public history excludes a still-forming candle", async () => {
    const interval = 60_000;
    const base = Math.floor(1_700_000_000_000 / interval) * interval;
    const fetcher = async () => new Response(JSON.stringify({
      retCode: 0,
      result: { list: [
        [String(base + interval), "100", "102", "99", "101", "12", "1212"],
        [String(base), "100", "102", "99", "101", "12", "1212"],
      ] },
    }), { status: 200 });
    const provider = new bybitModule.BybitPublicMarketData("spot", fetcher, "https://api.bybit.com", () => base + interval + 30_000);
    const candles = await provider.fetchCandles("BTC/USDT", "1m", base, 2);
    assert.equal(candles.length, 1);
    assert.equal(candles[0].time, base);
  }],
  ["Bybit public history reports rate limits without retry storms", async () => {
    const base = 1_700_000_000_000;
    const fetcher = async () => new Response(JSON.stringify({ retCode: 10006, retMsg: "rate limit" }), { status: 200 });
    const provider = new bybitModule.BybitPublicMarketData("linear", fetcher, "https://api.bybit.com", () => base + 10_000_000);
    await assert.rejects(
      () => provider.fetchCandles("ETH/USDT", "5m", base, 50),
      /rate-limited or temporarily unavailable/,
    );
  }],
];

let failures = 0;
for (const [name, run] of tests) {
  try {
    await run();
    process.stdout.write(`PASS ${name}\n`);
  } catch (error) {
    failures += 1;
    process.stderr.write(`FAIL ${name}: ${error instanceof Error ? error.stack : String(error)}\n`);
  }
}
process.stdout.write(`\n${tests.length - failures}/${tests.length} trading regression checks passed.\n`);
if (failures) process.exitCode = 1;
