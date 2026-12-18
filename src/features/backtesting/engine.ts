export type Candle = { time:number; open:number; high:number; low:number; close:number; volume:number };
export type BacktestTrade = { entryTime:number; exitTime:number; entryPrice:number; exitPrice:number; quantity:number; pnl:number; pnlPercent:number };
export type BacktestPoint = { time:string; equity:number };
export type BacktestResult = { startingCapital:number; finalCapital:number; netPnl:number; netReturnPct:number; maxDrawdownPct:number; winRatePct:number; trades:BacktestTrade[]; equity:BacktestPoint[] };

function sma(values:number[],end:number,period:number){
 let sum=0;
 for(let i=end-period+1;i<=end;i++)sum+=values[i];
 return sum/period;
}

export function runSmaCrossoverBacktest(candles:Candle[],o:{startingCapital:number;fastPeriod:number;slowPeriod:number;feePct:number;slippagePct:number}):BacktestResult{
 const {startingCapital,fastPeriod,slowPeriod,feePct,slippagePct}=o;
 if(!Number.isFinite(startingCapital)||startingCapital<=0)throw new Error("Starting capital must be greater than zero.");
 if(!Number.isInteger(fastPeriod)||!Number.isInteger(slowPeriod)||fastPeriod<1||slowPeriod<=fastPeriod)throw new Error("Slow period must be greater than fast period.");
 if(!Number.isFinite(feePct)||!Number.isFinite(slippagePct)||feePct<0||feePct>=100||slippagePct<0||slippagePct>=100)throw new Error("Fees must be finite and between 0% and 100%; slippage must be finite and between 0% and 100%.");
 if(!Array.isArray(candles)||candles.length<=slowPeriod+1)throw new Error(`At least ${slowPeriod+2} candles are required.`);

 for(let i=0;i<candles.length;i++){
  const c=candles[i];
  if(!c||!Number.isFinite(c.time)||!Number.isFinite(new Date(c.time).getTime()))throw new Error(`Invalid candle timestamp at index ${i}.`);
  if(![c.open,c.high,c.low,c.close].every(v=>Number.isFinite(v)&&v>0)||c.high<Math.max(c.open,c.close)||c.low>Math.min(c.open,c.close)||c.high<c.low)throw new Error(`Invalid OHLC values at candle index ${i}.`);
  if(!Number.isFinite(c.volume)||c.volume<0)throw new Error(`Invalid volume at candle index ${i}.`);
  if(i>0&&c.time<=candles[i-1].time)throw new Error("Candles must be ordered by strictly increasing timestamps.");
 }

 const closes=candles.map(c=>c.close),trades:BacktestTrade[]=[],equity:BacktestPoint[]=[];
 let cash=startingCapital,qty=0,cost=0,entryPrice=0,entryTime=0,peak=startingCapital,maxDD=0;
 equity.push({time:new Date(candles[0].time).toISOString(),equity:startingCapital});

 for(let i=1;i<candles.length;i++){
  const s=i-1;
  if(s>=slowPeriod){
   const previousFast=sma(closes,s-1,fastPeriod),previousSlow=sma(closes,s-1,slowPeriod);
   const currentFast=sma(closes,s,fastPeriod),currentSlow=sma(closes,s,slowPeriod);
   const crossedUp=previousFast<=previousSlow&&currentFast>currentSlow;
   const crossedDown=previousFast>=previousSlow&&currentFast<currentSlow;
   const nextOpen=candles[i].open;

   if(crossedUp&&qty===0){
    const fill=nextOpen*(1+slippagePct/100),budget=cash*.95;
    qty=budget/(fill*(1+feePct/100));
    const gross=qty*fill,entryFee=gross*feePct/100;
    cost=gross+entryFee;
    cash-=cost;
    entryPrice=fill;
    entryTime=candles[i].time;
   }else if(crossedDown&&qty>0){
    const fill=nextOpen*(1-slippagePct/100),gross=qty*fill,exitFee=gross*feePct/100;
    const proceeds=gross-exitFee,pnl=proceeds-cost;
    trades.push({entryTime,exitTime:candles[i].time,entryPrice,exitPrice:fill,quantity:qty,pnl,pnlPercent:cost?pnl/cost*100:0});
    cash+=proceeds;
    qty=0;
    cost=0;
   }
  }

  const liquidationPrice=candles[i].close*(1-slippagePct/100);\n  const markedEquity=cash+qty*liquidationPrice*(1-feePct/100);
  peak=Math.max(peak,markedEquity);
  if(peak>0)maxDD=Math.max(maxDD,(peak-markedEquity)/peak*100);
  equity.push({time:new Date(candles[i].time).toISOString(),equity:markedEquity});
 }

 if(qty>0){
  const last=candles[candles.length-1],fill=last.close*(1-slippagePct/100);
  const gross=qty*fill,exitFee=gross*feePct/100,proceeds=gross-exitFee,pnl=proceeds-cost;
  trades.push({entryTime,exitTime:last.time,entryPrice,exitPrice:fill,quantity:qty,pnl,pnlPercent:cost?pnl/cost*100:0});
  cash+=proceeds;
  qty=0;
  equity[equity.length-1]={time:new Date(last.time).toISOString(),equity:cash};
  peak=Math.max(peak,cash);
  if(peak>0)maxDD=Math.max(maxDD,(peak-cash)/peak*100);
 }

 const wins=trades.filter(t=>t.pnl>0).length;
 return {startingCapital,finalCapital:cash,netPnl:cash-startingCapital,netReturnPct:(cash/startingCapital-1)*100,maxDrawdownPct:maxDD,winRatePct:trades.length?wins/trades.length*100:0,trades,equity};
}

function parseTimestamp(rawValue:unknown):number{
 const raw=String(rawValue??"").trim();
 if(!raw) return Number.NaN;
 if(/^\d{8}$/.test(raw)){
  const year=Number(raw.slice(0,4)),month=Number(raw.slice(4,6)),day=Number(raw.slice(6,8));
  const timestamp=Date.UTC(year,month-1,day),date=new Date(timestamp);
  return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day?timestamp:Number.NaN;
 }
 if(/^\d+(?:\.\d+)?$/.test(raw)){
  const numeric=Number(raw);
  if(!Number.isFinite(numeric)||numeric<=0)return Number.NaN;
  if(numeric>=1e12)return numeric;
  if(numeric>=1e9)return numeric*1000;
  return Number.NaN;
 }
 return Date.parse(raw);
}

export function parseCandleRows(rows:Record<string,string>[]):Candle[]{
 const keys=Object.keys(rows[0]??{}),find=(...names:string[])=>keys.find(k=>names.includes(k.toLowerCase().replace(/[ _-]/g,"")));
 const tk=find("time","date","datetime","timestamp","closetime","opentime"),ok=find("open"),hk=find("high"),lk=find("low"),ck=find("close"),vk=find("volume");
 if(!tk||!ok||!hk||!lk||!ck)throw new Error("CSV needs time/date, open, high, low and close columns.");
 if(!rows.length)throw new Error("CSV must contain at least three valid candles.");
 let previousTime=-Infinity;
 const data=rows.map((r,i)=>{
  const time=parseTimestamp(r[tk]);
  const c={time,open:Number(r[ok]),high:Number(r[hk]),low:Number(r[lk]),close:Number(r[ck]),volume:vk?Number(r[vk]||0):0};
  if(!Number.isFinite(c.time)||!Number.isFinite(new Date(c.time).getTime())||![c.open,c.high,c.low,c.close].every(v=>Number.isFinite(v)&&v>0)||c.high<Math.max(c.open,c.close)||c.low>Math.min(c.open,c.close)||c.high<c.low)throw new Error(`Invalid OHLC row at CSV data line ${i+2}.`);
  if(!Number.isFinite(c.volume)||c.volume<0)throw new Error(`Invalid volume at CSV data line ${i+2}.`);
  if(i>0&&c.time<=previousTime)throw new Error(c.time===previousTime?"CSV contains duplicate candle timestamps.":"CSV candles must be in strictly increasing time order.");
  previousTime=c.time;
  return c;
 });
 if(data.length<3)throw new Error("CSV must contain at least three valid candles.");
 return data;
}
