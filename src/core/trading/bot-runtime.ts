import { evaluateStrategy } from "./strategy-runtime";
import { normalizeMarketSymbol, validateCandles } from "./market-data";
import { PaperExchange } from "./paper-exchange";
import type { Candle, PaperOrder, StrategyDefinition } from "./types";
export type BotState="stopped"|"running"|"paused"|"error";
export type BotLog={time:number;level:"info"|"warning"|"error";message:string};
export type LocalBotConfig={id:string;name:string;strategy:StrategyDefinition;market:string;startingQuoteBalance:number;feePct?:number;slippagePct?:number};
export type LocalBotSnapshot={id:string;name:string;state:BotState;lastCandleTime:number|null;orders:number;logs:BotLog[];balances:ReturnType<PaperExchange["getBalances"]>;positions:ReturnType<PaperExchange["getPositions"]>;error?:string};
type Runtime={config:LocalBotConfig;state:BotState;exchange:PaperExchange;history:Candle[];lastCandleTime:number|null;lastSignalTime:number|null;logs:BotLog[];error?:string};
export class LocalBotRuntime{
 private bots=new Map<string,Runtime>();
 create(config:LocalBotConfig):LocalBotSnapshot{
  if(!config.id.trim()||!config.name.trim()||!config.market.trim())throw new Error("Bot id, name and market are required.");
  if(this.bots.has(config.id))throw new Error("A bot with this id already exists.");
  if(!Number.isFinite(config.startingQuoteBalance)||config.startingQuoteBalance<=0)throw new Error("Starting quote balance must be positive.");
  if(normalizeMarketSymbol(config.strategy.market)!==normalizeMarketSymbol(config.market))throw new Error("Bot market must match the strategy market.");
  const quote=config.market.toUpperCase().split(/[/-]/).at(-1);if(!quote||!/^[A-Z0-9]{2,12}$/.test(quote))throw new Error("Bot market must contain a valid quote asset.");
  const runtime:Runtime={config:{...config},state:"stopped",exchange:new PaperExchange({startingBalances:{[quote]:config.startingQuoteBalance},feePct:config.feePct,slippagePct:config.slippagePct}),history:[],lastCandleTime:null,lastSignalTime:null,logs:[]};
  this.bots.set(config.id,runtime);this.log(runtime,"info","Bot created in local paper mode.");return this.snapshot(config.id);
 }
 start(id:string):LocalBotSnapshot{const bot=this.get(id);if(bot.state==="error")throw new Error("Reset the bot after resolving its error before restarting.");if(bot.state==="running")return this.snapshot(id);bot.state="running";this.log(bot,"info","Paper bot started.");return this.snapshot(id);}
 pause(id:string):LocalBotSnapshot{const bot=this.get(id);if(bot.state==="running"){bot.state="paused";this.log(bot,"info","Paper bot paused.");}return this.snapshot(id);}
 stop(id:string):LocalBotSnapshot{const bot=this.get(id);if(bot.state!=="stopped"){bot.state="stopped";this.log(bot,"info","Paper bot stopped.");}return this.snapshot(id);}
 remove(id:string):void{const bot=this.get(id);if(bot.state==="running")throw new Error("Stop the bot before removing it.");this.bots.delete(id);}
 processCandle(id:string,candle:Candle):PaperOrder[]{
  const bot=this.get(id);if(bot.state!=="running")return [];
  try{
   if(bot.lastCandleTime!==null&&candle.time<=bot.lastCandleTime)throw new Error("Bot received a duplicate or out-of-order candle.");
   const data=validateCandles([...bot.history,candle]);bot.history=data.slice(-5000);
   const filled=bot.exchange.processCandle(bot.config.market,candle);
   const signals=evaluateStrategy(bot.config.strategy,bot.history),signal=signals.at(-1);
   if(signal&&signal.time===candle.time&&signal.time!==bot.lastSignalTime){
    const [base,quote]=normalizeMarketSymbol(bot.config.market).split("/");
    const balances=bot.exchange.getBalances();
    const available=balances.find(balance=>balance.asset===(signal.side==="buy"?quote:base))?.free??0;
    const feePct=bot.config.feePct??0.1,slippagePct=bot.config.slippagePct??0.02;
    const estimatedPrice=candle.close*(signal.side==="buy"?1+slippagePct/100:1-slippagePct/100);
    const quantity=signal.side==="buy"
     ? available*0.05/(estimatedPrice*(1+feePct/100))
     : available*0.05;
    try{
     if(!Number.isFinite(quantity)||quantity<=0)throw new Error(`Insufficient available ${signal.side==="buy"?quote:base} balance for this signal.`);
     bot.exchange.submit({market:bot.config.market,side:signal.side,type:"market",quantity},candle.time);
     bot.lastSignalTime=signal.time;
     this.log(bot,"info",`${signal.side.toUpperCase()} signal accepted by paper exchange.`);
    }
    catch(error){this.log(bot,"warning",error instanceof Error?error.message:"Signal rejected.");}
   }
   bot.lastCandleTime=candle.time;return filled;
  }catch(error){bot.state="error";bot.error=error instanceof Error?error.message:"Unknown bot runtime error.";this.log(bot,"error",bot.error);return [];}
 }
 list():LocalBotSnapshot[]{return [...this.bots.keys()].map(id=>this.snapshot(id));}
 snapshot(id:string):LocalBotSnapshot{const bot=this.get(id);return {id,name:bot.config.name,state:bot.state,lastCandleTime:bot.lastCandleTime,orders:bot.exchange.getOrders().length,logs:bot.logs.map(l=>({...l})),balances:bot.exchange.getBalances(),positions:bot.exchange.getPositions(),error:bot.error};}
 private get(id:string):Runtime{const bot=this.bots.get(id);if(!bot)throw new Error("Bot not found.");return bot;}
 private log(bot:Runtime,level:BotLog["level"],message:string){bot.logs.push({time:Date.now(),level,message});if(bot.logs.length>500)bot.logs.shift();}
}
