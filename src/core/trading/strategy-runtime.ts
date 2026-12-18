import { bollinger, ema, rsi, sma } from "./indicators";
import type { Candle, Side, StrategyDefinition, StrategyRule, StrategySignal } from "./types";
import { validateCandles } from "./market-data";
function evaluateRule(rule:StrategyRule,candles:Candle[],index:number):boolean{
 const closes=candles.map(c=>c.close);
 if(rule.kind==="sma_cross"){
  if(index<rule.slow)return false;
  const fast=sma(closes,rule.fast),slow=sma(closes,rule.slow),a=fast[index-1],b=slow[index-1],c=fast[index],d=slow[index];
  if(a===null||b===null||c===null||d===null)return false;
  return rule.direction==="above"?(a<=b&&c>d):(a>=b&&c<d);
 }
 if(rule.kind==="rsi_threshold"){
  const values=rsi(closes,rule.period),value=values[index];if(value===null)return false;
  return rule.operator==="lt"?value<rule.value:value>rule.value;
 }
 if(rule.kind==="price_vs_ema"){
  const values=ema(closes,rule.period),value=values[index];if(value===null)return false;
  return rule.direction==="above"?candles[index].close>value:candles[index].close<value;
 }
 if(rule.kind==="volume_spike"){
  if(index<rule.lookback)return false;
  const average=candles.slice(index-rule.lookback,index).reduce((sum,c)=>sum+c.volume,0)/rule.lookback;
  return average>0&&candles[index].volume>=average*rule.multiplier;
 }
 return false;
}
export function validateStrategy(strategy:StrategyDefinition):void{
 if(!strategy.id.trim()||!strategy.name.trim()||!strategy.market.trim())throw new Error("Strategy id, name and market are required.");
 if(!strategy.rules.length)throw new Error("Strategy must contain at least one rule.");
 for(const rule of strategy.rules){
  if(rule.kind==="sma_cross"&&(!Number.isInteger(rule.fast)||!Number.isInteger(rule.slow)||rule.fast<1||rule.slow<=rule.fast))throw new Error("SMA cross requires valid fast and slow periods.");
  if(rule.kind==="rsi_threshold"&&(!Number.isInteger(rule.period)||rule.period<1||!Number.isFinite(rule.value)||rule.value<0||rule.value>100))throw new Error("Invalid RSI rule.");
  if(rule.kind==="price_vs_ema"&&(!Number.isInteger(rule.period)||rule.period<1))throw new Error("Invalid EMA rule.");
  if(rule.kind==="volume_spike"&&(!Number.isInteger(rule.lookback)||rule.lookback<1||!Number.isFinite(rule.multiplier)||rule.multiplier<=0))throw new Error("Invalid volume rule.");
 }
}
export function evaluateStrategy(strategy:StrategyDefinition,candles:Candle[]):StrategySignal[]{
 validateStrategy(strategy);if(!strategy.enabled)return [];
 const data=validateCandles(candles),signals:StrategySignal[]=[];
 for(let i=1;i<data.length;i++){
  const results=strategy.rules.map(rule=>evaluateRule(rule,data,i));
  if(results.every(Boolean)){
   const side:Side=strategy.rules.some(r=>r.kind==="sma_cross"&&r.direction==="below")?"sell":"buy";
   signals.push({time:data[i].time,market:strategy.market,side,strength:1,reason:strategy.rules.map(r=>r.kind).join(" + ")});
  }
 }
 return signals;
}
export function createBollingerRule(period:number,deviations:number,direction:"above"|"below"):boolean{
 if(!Number.isInteger(period)||period<2||!Number.isFinite(deviations)||deviations<=0)throw new Error("Invalid Bollinger rule settings.");
 return bollinger([1,2,3,4,5].slice(-period),period,deviations)[direction==="above"?"upper":"lower"].at(-1)!==null;
}
