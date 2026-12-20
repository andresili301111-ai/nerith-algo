import type { Candle } from "./types";
import { validateCandles } from "./market-data";

export type IndicatorValue = number | null;
function validPeriod(period:number, length:number):void {
 if(!Number.isInteger(period)||period<1||period>length) throw new Error("Indicator period must be an integer within the data range.");
}
function finite(values:number[]):void {
 if(!values.length||values.some(v=>!Number.isFinite(v))) throw new Error("Indicator input must contain finite values.");
}
export function sma(values:number[],period:number):IndicatorValue[] {
 validPeriod(period,values.length); finite(values);
 const out:IndicatorValue[]=Array(values.length).fill(null); let sum=0;
 for(let i=0;i<values.length;i++){sum+=values[i];if(i>=period)sum-=values[i-period];if(i>=period-1)out[i]=sum/period;}
 return out;
}
export function ema(values:number[],period:number):IndicatorValue[] {
 validPeriod(period,values.length); finite(values);
 const out:IndicatorValue[]=Array(values.length).fill(null),alpha=2/(period+1);
 let previous=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
 out[period-1]=previous;
 for(let i=period;i<values.length;i++){previous=values[i]*alpha+previous*(1-alpha);out[i]=previous;}
 return out;
}
export function rsi(values:number[],period=14):IndicatorValue[] {
 validPeriod(period,values.length-1); finite(values);
 const out:IndicatorValue[]=Array(values.length).fill(null);
 let gains=0,losses=0;
 for(let i=1;i<=period;i++){const d=values[i]-values[i-1];gains+=Math.max(0,d);losses+=Math.max(0,-d);}
 let avgGain=gains/period,avgLoss=losses/period;
 const value=()=>avgGain===0&&avgLoss===0?50:avgLoss===0?100:avgGain===0?0:100-(100/(1+avgGain/avgLoss));
 out[period]=value();
 for(let i=period+1;i<values.length;i++){const d=values[i]-values[i-1];avgGain=(avgGain*(period-1)+Math.max(0,d))/period;avgLoss=(avgLoss*(period-1)+Math.max(0,-d))/period;out[i]=value();}
 return out;
}
export function bollinger(values:number[],period=20,deviations=2):{middle:IndicatorValue[];upper:IndicatorValue[];lower:IndicatorValue[]} {
 validPeriod(period,values.length);finite(values);
 if(!Number.isFinite(deviations)||deviations<=0||deviations>10)throw new Error("Bollinger deviation must be between 0 and 10.");
 const middle=sma(values,period),upper:IndicatorValue[]=Array(values.length).fill(null),lower:IndicatorValue[]=Array(values.length).fill(null);
 for(let i=period-1;i<values.length;i++){const mean=middle[i] as number;let variance=0;for(let j=i-period+1;j<=i;j++)variance+=(values[j]-mean)**2;const sd=Math.sqrt(variance/period);upper[i]=mean+deviations*sd;lower[i]=mean-deviations*sd;}
 return {middle,upper,lower};
}
export function atr(candles:Candle[],period=14):IndicatorValue[] {
 const data=validateCandles(candles);validPeriod(period,data.length);const tr=data.map((c,i)=>i===0?c.high-c.low:Math.max(c.high-c.low,Math.abs(c.high-data[i-1].close),Math.abs(c.low-data[i-1].close)));
 const out:IndicatorValue[]=Array(candles.length).fill(null);let sum=0;
 for(let i=0;i<tr.length;i++){sum+=tr[i];if(i===period-1){out[i]=sum/period;break;}}
 if(period-1<tr.length){let previous=out[period-1] as number;for(let i=period;i<tr.length;i++){previous=(previous*(period-1)+tr[i])/period;out[i]=previous;}}
 return out;
}
export function macd(values:number[],fast=12,slow=26,signal=9):{macd:IndicatorValue[];signal:IndicatorValue[];histogram:IndicatorValue[]} {
 if(fast>=slow)throw new Error("MACD fast period must be lower than slow period.");
 const f=ema(values,fast),s=ema(values,slow),line:IndicatorValue[]=values.map((_,i)=>f[i]===null||s[i]===null?null:(f[i] as number)-(s[i] as number));
 const first=line.findIndex(v=>v!==null),compact=line.slice(first).map(v=>v as number),sig=ema(compact,signal);
 const signalLine:IndicatorValue[]=Array(values.length).fill(null);
 sig.forEach((v,i)=>{signalLine[first+i]=v;});
 return {macd:line,signal:signalLine,histogram:line.map((v,i)=>v===null||signalLine[i]===null?null:(v as number)-(signalLine[i] as number))};
}
export function calculateIndicators(candles:Candle[],periods={sma:20,ema:20,rsi:14,atr:14}){
 const close=candles.map(c=>c.close);
 return {sma:sma(close,periods.sma),ema:ema(close,periods.ema),rsi:rsi(close,periods.rsi),atr:atr(candles,periods.atr),bollinger:bollinger(close,periods.sma)};
}
