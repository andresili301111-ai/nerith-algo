import { evaluateStrategy } from "./strategy-runtime";
import { validateCandles } from "./market-data";
import type { Candle, StrategyDefinition } from "./types";
export type StrategyBacktestOptions={startingCapital:number;allocationPct?:number;feePct?:number;slippagePct?:number};
export type StrategyTrade={entryTime:number;exitTime:number;entryPrice:number;exitPrice:number;quantity:number;grossPnl:number;netPnl:number;returnPct:number};
export type StrategyBacktestResult={startingCapital:number;finalCapital:number;netPnl:number;returnPct:number;maxDrawdownPct:number;winRatePct:number;profitFactor:number|null;trades:StrategyTrade[];equity:{time:number;value:number}[]};
export function runStrategyBacktest(strategy:StrategyDefinition,candles:Candle[],options:StrategyBacktestOptions):StrategyBacktestResult{
 const data=validateCandles(candles),capital=options.startingCapital,allocation=(options.allocationPct??95)/100,fee=(options.feePct??0.1)/100,slippage=(options.slippagePct??0.05)/100;
 if(!Number.isFinite(capital)||capital<=0)throw new Error("Starting capital must be greater than zero.");
 if(!Number.isFinite(allocation)||allocation<=0||allocation>1)throw new Error("Allocation must be greater than 0% and at most 100%.");
 if(!Number.isFinite(fee)||fee<0||fee>=1||!Number.isFinite(slippage)||slippage<0||slippage>=1)throw new Error("Fee and slippage must be between 0% and 100%.");
 const signals=evaluateStrategy(strategy,data),byTime=new Map(signals.map(signal=>[signal.time,signal]));
 let cash=capital,quantity=0,entryCost=0,entryPrice=0,entryTime=0,peak=capital,maxDrawdown=0;
 const trades:StrategyTrade[]=[],equity:{time:number;value:number}[]=[];
 for(let i=0;i<data.length;i++){
  const candle=data[i];
  const signal=i>0?byTime.get(data[i-1].time):undefined;
  if(signal?.side==="buy"&&quantity===0){
   const fill=candle.open*(1+slippage),budget=cash*allocation;
   quantity=budget/(fill*(1+fee));entryCost=quantity*fill*(1+fee);cash-=entryCost;entryPrice=fill;entryTime=candle.time;
  }else if(signal?.side==="sell"&&quantity>0){
   const fill=candle.open*(1-slippage),gross=quantity*fill,proceeds=gross*(1-fee),netPnl=proceeds-entryCost;
   trades.push({entryTime,exitTime:candle.time,entryPrice,exitPrice:fill,quantity,grossPnl:quantity*(fill-entryPrice),netPnl,returnPct:entryCost?netPnl/entryCost*100:0});
   cash+=proceeds;quantity=0;entryCost=0;
  }
  const marked=cash+quantity*candle.close*(1-fee);peak=Math.max(peak,marked);if(peak>0)maxDrawdown=Math.max(maxDrawdown,(peak-marked)/peak*100);
  equity.push({time:candle.time,value:marked});
 }
 if(quantity>0){
  const last=data[data.length-1],fill=last.close*(1-slippage),gross=quantity*fill,proceeds=gross*(1-fee),netPnl=proceeds-entryCost;
  trades.push({entryTime,exitTime:last.time,entryPrice,exitPrice:fill,quantity,grossPnl:quantity*(fill-entryPrice),netPnl,returnPct:entryCost?netPnl/entryCost*100:0});
  cash+=proceeds;quantity=0;equity[equity.length-1]={time:last.time,value:cash};peak=Math.max(peak,cash);if(peak>0)maxDrawdown=Math.max(maxDrawdown,(peak-cash)/peak*100);
 }
 const wins=trades.filter(t=>t.netPnl>0),losses=trades.filter(t=>t.netPnl<0),grossProfit=wins.reduce((s,t)=>s+t.netPnl,0),grossLoss=Math.abs(losses.reduce((s,t)=>s+t.netPnl,0));
 return {startingCapital:capital,finalCapital:cash,netPnl:cash-capital,returnPct:(cash/capital-1)*100,maxDrawdownPct:maxDrawdown,winRatePct:trades.length?wins.length/trades.length*100:0,profitFactor:grossLoss?grossProfit/grossLoss:grossProfit?null:0,trades,equity};
}
