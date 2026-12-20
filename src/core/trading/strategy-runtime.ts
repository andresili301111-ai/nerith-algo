import { ema, rsi, sma } from "./indicators";
import type { Candle, StrategyDefinition, StrategyRule, StrategySignal } from "./types";
import { normalizeMarketSymbol, validateCandles } from "./market-data";
type RuleEvaluator=(index:number)=>boolean;
function compileRule(rule:StrategyRule,candles:Candle[]):RuleEvaluator{
 const closes=candles.map(c=>c.close);
 switch(rule.kind){
  case "sma_cross":{
   if(rule.slow>closes.length)return ()=>false;
   const fast=sma(closes,rule.fast),slow=sma(closes,rule.slow);
   return index=>{if(index<1)return false;const a=fast[index-1],b=slow[index-1],c=fast[index],d=slow[index];if(a===null||b===null||c===null||d===null)return false;return rule.direction==="above"?(a<=b&&c>d):(a>=b&&c<d);};
  }
  case "rsi_threshold":{
   if(rule.period>=closes.length)return ()=>false;
   const values=rsi(closes,rule.period);
   return index=>{const value=values[index];if(value===null)return false;return rule.operator==="lt"?value<rule.value:value>rule.value;};
  }
  case "price_vs_ema":{
   if(rule.period>closes.length)return ()=>false;
   const values=ema(closes,rule.period);
   return index=>{const value=values[index];if(value===null)return false;return rule.direction==="above"?candles[index].close>value:candles[index].close<value;};
  }
  case "volume_spike":{
   if(rule.lookback>=candles.length)return ()=>false;
   const prefix=[0];for(const candle of candles)prefix.push(prefix[prefix.length-1]+candle.volume);
   return index=>{if(index<rule.lookback)return false;const average=(prefix[index]-prefix[index-rule.lookback])/rule.lookback;return average>0&&candles[index].volume>=average*rule.multiplier;};
  }
 }
}
export function validateStrategy(strategy:StrategyDefinition):void{
 if(!strategy.id.trim()||!strategy.name.trim()||!strategy.market.trim())throw new Error("Strategy id, name and market are required.");
 normalizeMarketSymbol(strategy.market);
 if(!strategy.rules.length)throw new Error("Strategy must contain at least one rule.");
 const directions=strategy.rules.flatMap(rule=>{
  if(rule.kind==="sma_cross"||rule.kind==="price_vs_ema")return [rule.direction==="above"?"buy":"sell"];
  if(rule.kind==="rsi_threshold")return [rule.operator==="lt"?"buy":"sell"];
  return [];
 });
 if(new Set(directions).size>1)throw new Error("Strategy contains conflicting bullish and bearish rules.");
 for(const rule of strategy.rules){
  if(rule.kind==="sma_cross"&&(!Number.isInteger(rule.fast)||!Number.isInteger(rule.slow)||rule.fast<1||rule.slow<=rule.fast))throw new Error("SMA cross requires valid fast and slow periods.");
  if(rule.kind==="rsi_threshold"&&(!Number.isInteger(rule.period)||rule.period<1||!Number.isFinite(rule.value)||rule.value<0||rule.value>100))throw new Error("Invalid RSI rule.");
  if(rule.kind==="price_vs_ema"&&(!Number.isInteger(rule.period)||rule.period<1))throw new Error("Invalid EMA rule.");
  if(rule.kind==="volume_spike"&&(!Number.isInteger(rule.lookback)||rule.lookback<1||!Number.isFinite(rule.multiplier)||rule.multiplier<=0))throw new Error("Invalid volume rule.");
 }
}
export function evaluateStrategy(strategy:StrategyDefinition,candles:Candle[]):StrategySignal[]{
 validateStrategy(strategy);if(!strategy.enabled)return [];
 const data=validateCandles(candles),evaluators=strategy.rules.map(rule=>compileRule(rule,data)),signals:StrategySignal[]=[];
 for(let i=1;i<data.length;i++){
  if(evaluators.every(evaluate=>evaluate(i))){
   const side=strategy.rules.some(r=>(r.kind==="sma_cross"||r.kind==="price_vs_ema")&&r.direction==="below"||(r.kind==="rsi_threshold"&&r.operator==="gt"))?"sell":"buy";
   signals.push({time:data[i].time,market:strategy.market,side,strength:1,reason:strategy.rules.map(r=>r.kind).join(" + ")});
  }
 }
 return signals;
}
