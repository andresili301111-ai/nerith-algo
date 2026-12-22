import type { Candle, MarketDataProvider, Timeframe } from "./types";
const FRAME_MS:Record<Timeframe,number>={"1m":60_000,"5m":300_000,"15m":900_000,"30m":1_800_000,"1h":3_600_000,"4h":14_400_000,"1d":86_400_000};
export function timeframeMilliseconds(frame:Timeframe):number{return FRAME_MS[frame];}
export function validateCandles(candles:Candle[]):Candle[]{
 if(!Array.isArray(candles)||candles.length===0)throw new Error("Market data is empty.");
 let previous=-Infinity;
 return candles.map((c,i)=>{
  if(!c||!Number.isSafeInteger(c.time)||c.time<=0||!Number.isFinite(new Date(c.time).getTime()))throw new Error(`Invalid timestamp at candle ${i}.`);
  if(![c.open,c.high,c.low,c.close].every(v=>Number.isFinite(v)&&v>0)||c.high<Math.max(c.open,c.close)||c.low>Math.min(c.open,c.close)||c.high<c.low)throw new Error(`Invalid OHLC at candle ${i}.`);
  if(!Number.isFinite(c.volume)||c.volume<0)throw new Error(`Invalid volume at candle ${i}.`);
  if(c.time<=previous)throw new Error("Candles must have strictly increasing timestamps.");
  previous=c.time;return {...c};
 });
}
export function normalizeMarketSymbol(symbol:string):string{
 const raw=symbol.trim().toUpperCase();
 const separator=raw.indexOf(":");
 const pairPart=separator>=0?raw.slice(0,separator):raw;
 const settlePart=separator>=0?raw.slice(separator+1):undefined;
 const pair=pairPart.replace(/[\s_-]+/g,"/");
 const normalized=settlePart===undefined?pair:pair+":"+settlePart.replace(/[\s_]+/g,"");
 if(!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,20}(?::[A-Z0-9][A-Z0-9-]{0,31})?$/.test(normalized))throw new Error("Market symbol must use BASE/QUOTE or BASE/QUOTE:SETTLE format.");
 return normalized;
}
export function resampleCandles(candles:Candle[],target:Timeframe):Candle[]{
 const valid=validateCandles(candles),duration=FRAME_MS[target],buckets=new Map<number,Candle>();
 for(const c of valid){const bucket=Math.floor(c.time/duration)*duration;const current=buckets.get(bucket);
  if(!current)buckets.set(bucket,{time:bucket,open:c.open,high:c.high,low:c.low,close:c.close,volume:c.volume});
  else{current.high=Math.max(current.high,c.high);current.low=Math.min(current.low,c.low);current.close=c.close;current.volume+=c.volume;}
 }
 return [...buckets.values()].sort((a,b)=>a.time-b.time);
}
export class CandleCache {
 private readonly entries=new Map<string,{data:Candle[];updatedAt:number}>();
 constructor(private readonly maxMarkets=24,private readonly maxCandles=5000,private readonly ttlMs=60_000){}
 private key(market:string,frame:Timeframe){return `${normalizeMarketSymbol(market)}:${frame}`;}
 get(market:string,frame:Timeframe,now=Date.now()):Candle[]|null{
  const entry=this.entries.get(this.key(market,frame));if(!entry||now-entry.updatedAt>this.ttlMs)return null;
  return entry.data.map(c=>({...c}));
 }
 set(market:string,frame:Timeframe,candles:Candle[],now=Date.now()):void{
  const key=this.key(market,frame),valid=validateCandles(candles).slice(-this.maxCandles);
  if(this.entries.has(key))this.entries.delete(key);
  this.entries.set(key,{data:valid,updatedAt:now});
  while(this.entries.size>this.maxMarkets){const oldest=this.entries.keys().next().value as string|undefined;if(!oldest)break;this.entries.delete(oldest);}
 }
 merge(market:string,frame:Timeframe,incoming:Candle[],now=Date.now()):Candle[]{
  const existing=this.get(market,frame,now)??[],combined=new Map<number,Candle>();
  for(const c of [...existing,...validateCandles(incoming)])combined.set(c.time,c);
  const merged=[...combined.values()].sort((a,b)=>a.time-b.time).slice(-this.maxCandles);
  this.set(market,frame,merged,now);return merged;
 }
 clear():void{this.entries.clear();}
}
export async function loadCandles(provider:MarketDataProvider,market:string,frame:Timeframe,since:number,limit=1000):Promise<Candle[]>{
 if(!Number.isSafeInteger(since)||since<0)throw new Error("Since must be a non-negative timestamp.");
 if(!Number.isInteger(limit)||limit<1||limit>5000)throw new Error("Candle limit must be between 1 and 5000.");
 return validateCandles(await provider.fetchCandles(normalizeMarketSymbol(market),frame,since,limit));
}
