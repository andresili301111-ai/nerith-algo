export type Candle = { time:number; open:number; high:number; low:number; close:number; volume:number };
export type BacktestTrade = { entryTime:number; exitTime:number; entryPrice:number; exitPrice:number; quantity:number; pnl:number; pnlPercent:number };
export type BacktestPoint = { time:string; equity:number };
export type BacktestResult = { startingCapital:number; finalCapital:number; netPnl:number; netReturnPct:number; maxDrawdownPct:number; winRatePct:number; trades:BacktestTrade[]; equity:BacktestPoint[] };
function sma(values:number[],end:number,period:number){let sum=0;for(let i=end-period+1;i<=end;i++)sum+=values[i];return sum/period}
export function runSmaCrossoverBacktest(candles:Candle[],o:{startingCapital:number;fastPeriod:number;slowPeriod:number;feePct:number;slippagePct:number}):BacktestResult{
 const {startingCapital,fastPeriod,slowPeriod,feePct,slippagePct}=o;
 if(!Number.isFinite(startingCapital)||startingCapital<=0)throw new Error("Starting capital must be greater than zero.");
 if(!Number.isInteger(fastPeriod)||!Number.isInteger(slowPeriod)||fastPeriod<1||slowPeriod<=fastPeriod)throw new Error("Slow period must be greater than fast period.");
 if(candles.length<=slowPeriod+1)throw new Error(`At least ${slowPeriod+2} candles are required.`);
 if(feePct<0||slippagePct<0)throw new Error("Fees and slippage cannot be negative.");
 const closes=candles.map(c=>c.close),trades:BacktestTrade[]=[],equity:BacktestPoint[]=[];
 let cash=startingCapital,qty=0,cost=0,entryPrice=0,entryTime=0,peak=startingCapital,maxDD=0;
 equity.push({time:new Date(candles[0].time).toISOString(),equity:startingCapital});
 for(let i=1;i<candles.length;i++){
  const s=i-1;
  if(s>=slowPeriod){
   const pf=sma(closes,s-1,fastPeriod),ps=sma(closes,s-1,slowPeriod),cf=sma(closes,s,fastPeriod),cs=sma(closes,s,slowPeriod);
   const up=pf<=ps&&cf>cs,down=pf>=ps&&cf<cs,open=candles[i].open;
   if(up&&qty===0){const fill=open*(1+slippagePct/100),budget=cash*.95;qty=budget/(fill*(1+feePct/100));const gross=qty*fill,fee=gross*feePct/100;cost=gross+fee;cash-=cost;entryPrice=fill;entryTime=candles[i].time}
   else if(down&&qty>0){const fill=open*(1-slippagePct/100),gross=qty*fill,proceeds=gross-gross*feePct/100,pnl=proceeds-cost;trades.push({entryTime,exitTime:candles[i].time,entryPrice,exitPrice:fill,quantity:qty,pnl,pnlPercent:cost?pnl/cost*100:0});cash+=proceeds;qty=0;cost=0}
  }
  const value=cash+qty*candles[i].close;peak=Math.max(peak,value);if(peak>0)maxDD=Math.max(maxDD,(peak-value)/peak*100);
  equity.push({time:new Date(candles[i].time).toISOString(),equity:value});
 }
 if(qty>0){const last=candles[candles.length-1],fill=last.close*(1-slippagePct/100),gross=qty*fill,proceeds=gross-gross*feePct/100,pnl=proceeds-cost;trades.push({entryTime,exitTime:last.time,entryPrice,exitPrice:fill,quantity:qty,pnl,pnlPercent:cost?pnl/cost*100:0});cash+=proceeds;qty=0;equity[equity.length-1]={time:new Date(last.time).toISOString(),equity:cash};peak=Math.max(peak,cash);if(peak>0)maxDD=Math.max(maxDD,(peak-cash)/peak*100)}
 const wins=trades.filter(t=>t.pnl>0).length;
 return {startingCapital,finalCapital:cash,netPnl:cash-startingCapital,netReturnPct:(cash/startingCapital-1)*100,maxDrawdownPct:maxDD,winRatePct:trades.length?wins/trades.length*100:0,trades,equity};
}
export function parseCandleRows(rows:Record<string,string>[]):Candle[]{
 const keys=Object.keys(rows[0]??{}),find=(...names:string[])=>keys.find(k=>names.includes(k.toLowerCase().replace(/[ _-]/g,"")));
 const tk=find("time","date","datetime","timestamp","closetime","opentime"),ok=find("open"),hk=find("high"),lk=find("low"),ck=find("close"),vk=find("volume");
 if(!tk||!ok||!hk||!lk||!ck)throw new Error("CSV needs time/date, open, high, low and close columns.");
 const data=rows.map((r,i)=>{const raw=String(r[tk]??"").trim(),n=Number(raw),time=raw&&Number.isFinite(n)&&n>0?n*(n<1e11?1000:1):Date.parse(raw);
  const c={time,open:Number(r[ok]),high:Number(r[hk]),low:Number(r[lk]),close:Number(r[ck]),volume:vk?Number(r[vk]||0):0};
  if(!Number.isFinite(c.time)||![c.open,c.high,c.low,c.close].every(v=>Number.isFinite(v)&&v>0)||c.high<Math.max(c.open,c.close)||c.low>Math.min(c.open,c.close)||c.high<c.low)throw new Error(`Invalid OHLC row at CSV data line ${i+2}.`);
  return c;
 }).sort((a,b)=>a.time-b.time);
 if(data.length<3)throw new Error("CSV must contain at least three valid candles.");
 for(let i=1;i<data.length;i++)if(data[i].time===data[i-1].time)throw new Error("CSV contains duplicate candle timestamps.");
 return data;
}