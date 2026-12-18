import { expect, test } from "@playwright/test";
import { atr, bollinger, ema, macd, rsi, sma } from "../src/core/trading/indicators";
import { CandleCache, normalizeMarketSymbol, resampleCandles, validateCandles } from "../src/core/trading/market-data";
import { PaperExchange } from "../src/core/trading/paper-exchange";
import { calculatePositionSize } from "../src/core/trading/risk";
import { evaluateStrategy, validateStrategy } from "../src/core/trading/strategy-runtime";
import type { Candle, StrategyDefinition } from "../src/core/trading/types";

const candles=(closes:number[]):Candle[]=>closes.map((close,i)=>({time:Date.UTC(2024,0,1,0,i),open:i?closes[i-1]:close,high:Math.max(close,i?closes[i-1]:close)+1,low:Math.min(close,i?closes[i-1]:close)-1,close,volume:100+i}));
test("SMA and EMA return null warmup and deterministic values",()=>{
 expect(sma([1,2,3,4],2)).toEqual([null,1.5,2.5,3.5]);
 expect(ema([1,2,3,4],2)).toEqual([null,1.5,2.5,3.5]);
});
test("RSI, ATR, Bollinger and MACD return aligned series",()=>{
 const data=candles([1,2,3,2,4,5,4,6,7,8,7,9,10,11,10,12]);
 expect(rsi(data.map(c=>c.close),5)).toHaveLength(data.length);
 expect(atr(data,5)).toHaveLength(data.length);
 const bands=bollinger(data.map(c=>c.close),5,2);expect(bands.upper[4]).not.toBeNull();expect(bands.lower[4]).not.toBeNull();
 const result=macd(data.map(c=>c.close),3,6,2);expect(result.histogram).toHaveLength(data.length);
});
test("market data rejects malformed candles and normalizes symbols",()=>{
 expect(normalizeMarketSymbol(" btc-usdt ")).toBe("BTC/USDT");
 expect(()=>validateCandles([{time:1,open:2,high:1,low:1,close:2,volume:1}])).toThrow(/OHLC/);
});
test("resampling aggregates OHLCV and cache returns defensive copies",()=>{
 const source=candles([10,11,12,13,14]);
 const aggregated=resampleCandles(source,"5m");
 expect(aggregated).toHaveLength(1);expect(aggregated[0].open).toBe(10);expect(aggregated[0].close).toBe(14);expect(aggregated[0].volume).toBe(510);
 const cache=new CandleCache(2,10,1000);cache.set("BTC/USDT","1m",source,100);const copy=cache.get("BTC/USDT","1m",200)!;copy[0].close=999;
 expect(cache.get("BTC/USDT","1m",200)?.[0].close).toBe(10);
});
test("strategy runtime evaluates SMA crossover and validates definitions",()=>{
 const strategy:StrategyDefinition={id:"s1",name:"Cross",market:"BTC/USDT",timeframe:"1m",enabled:true,rules:[{kind:"sma_cross",fast:2,slow:4,direction:"above"}]};
 expect(()=>validateStrategy(strategy)).not.toThrow();
 const signals=evaluateStrategy(strategy,candles([10,9,8,7,8,10,12,13,14,15]));
 expect(signals.every(s=>s.side==="buy")).toBe(true);
 expect(()=>validateStrategy({...strategy,rules:[{kind:"sma_cross",fast:5,slow:2,direction:"above"}]})).toThrow(/SMA/);
});
test("paper exchange fills market orders, applies fees and records balances",()=>{
 const exchange=new PaperExchange({startingBalances:{USDT:1000},feePct:0.1,slippagePct:0});
 exchange.processCandle("BTC/USDT",{time:1000,open:100,high:105,low:95,close:102,volume:100});
 const order=exchange.submit({market:"BTC/USDT",side:"buy",type:"market",quantity:2},1001);
 const fills=exchange.processCandle("BTC/USDT",{time:2000,open:101,high:105,low:99,close:103,volume:100});
 expect(fills[0].status).toBe("filled");expect(fills[0].averageFillPrice).toBe(101);
 expect(exchange.getBalances().find(b=>b.asset==="BTC")?.free).toBe(2);
 expect(exchange.getOrder(order.id)?.fills).toHaveLength(1);
 expect(exchange.getBalances().find(b=>b.asset==="USDT")?.free).toBeCloseTo(797.798);
});
test("paper exchange handles limit triggers and cancellation",()=>{
 const exchange=new PaperExchange({startingBalances:{USDT:1000},feePct:0,slippagePct:0});
 exchange.processCandle("ETH/USDT",{time:1000,open:100,high:110,low:90,close:105,volume:50});
 const limit=exchange.submit({market:"ETH/USDT",side:"buy",type:"limit",quantity:1,limitPrice:95},1100);
 expect(exchange.processCandle("ETH/USDT",{time:2000,open:98,high:100,low:94,close:96,volume:50})[0].status).toBe("filled");
 expect(()=>exchange.cancel(limit.id)).toThrow(/Only open orders/);
 const pending=exchange.submit({market:"ETH/USDT",side:"buy",type:"limit",quantity:1,limitPrice:80},2100);
 expect(exchange.cancel(pending.id).status).toBe("cancelled");
});
test("risk-based sizing validates inputs and returns bounded quantity",()=>{
 expect(calculatePositionSize({equity:10000,entryPrice:100,stopPrice:95,riskPct:1})).toBeCloseTo(20);
 expect(()=>calculatePositionSize({equity:10000,entryPrice:100,stopPrice:100,riskPct:1})).toThrow(/Stop price/);
});
