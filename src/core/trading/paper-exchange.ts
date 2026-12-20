import type { Balance, Candle, OrderFill, OrderRequest, PaperOrder, PortfolioSnapshot, Position, RiskLimits } from "./types";
import { DEFAULT_RISK_LIMITS, checkOrderRisk, validateRiskLimits } from "./risk";
import { normalizeMarketSymbol, validateCandles } from "./market-data";
const id=()=>`paper-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`;
export type PaperExchangeOptions={startingBalances:Record<string,number>;feePct?:number;slippagePct?:number;limits?:RiskLimits};
export class PaperExchange {
 private balances=new Map<string,Balance>();private positions=new Map<string,Position>();private orders=new Map<string,PaperOrder>();
 private history:PortfolioSnapshot[]=[];private readonly feePct:number;private readonly slippagePct:number;private readonly limits:RiskLimits;
 private lastPrices=new Map<string,number>();private lastCandleTimes=new Map<string,number>();private peakEquity=0;
 constructor(options:PaperExchangeOptions){
  this.feePct=options.feePct??0.1;this.slippagePct=options.slippagePct??0.02;this.limits=validateRiskLimits(options.limits??DEFAULT_RISK_LIMITS);
  if(this.limits.allowShort)throw new Error("Short selling is not supported by paper exchange accounting yet. Disable allowShort to protect portfolio balances.");
  if(!Number.isFinite(this.feePct)||this.feePct<0||this.feePct>=100||!Number.isFinite(this.slippagePct)||this.slippagePct<0||this.slippagePct>=100)throw new Error("Invalid paper trading fee or slippage.");
  for(const [asset,amount] of Object.entries(options.startingBalances)){if(!/^[A-Z0-9]{2,12}$/.test(asset.toUpperCase())||!Number.isFinite(amount)||amount<0)throw new Error("Invalid starting balance.");this.balances.set(asset.toUpperCase(),{asset:asset.toUpperCase(),free:amount,locked:0});}
  this.peakEquity=this.totalCash();
 }
 private getBalance(asset:string):Balance{const key=asset.toUpperCase();let value=this.balances.get(key);if(!value){value={asset:key,free:0,locked:0};this.balances.set(key,value);}return value;}
 private splitMarket(market:string){const [base,quote]=normalizeMarketSymbol(market).split("/");return {base,quote};}
 private totalCash(){return [...this.balances.values()].reduce((sum,b)=>sum+b.free+b.locked,0);}
 getBalances():Balance[]{return [...this.balances.values()].map(b=>({...b}));}
 getPositions():Position[]{return [...this.positions.values()].map(p=>({...p}));}
 getOrders():PaperOrder[]{return [...this.orders.values()].map(o=>({...o,fills:o.fills.map(f=>({...f}))}));}
 getHistory():PortfolioSnapshot[]{return this.history.map(s=>({...s,positions:{...s.positions}}));}
 getOrder(orderId:string):PaperOrder|undefined{const o=this.orders.get(orderId);return o?{...o,fills:o.fills.map(f=>({...f}))}:undefined;}
 submit(request:OrderRequest,now=Date.now()):PaperOrder{
  const market=normalizeMarketSymbol(request.market),{base,quote}=this.splitMarket(market);
  if(!["buy","sell"].includes(request.side)||!["market","limit","stop"].includes(request.type))throw new Error("Unsupported order side or type.");
  if(!Number.isFinite(request.quantity)||request.quantity<=0)throw new Error("Order quantity must be greater than zero.");
  if(request.type==="limit"&&(!Number.isFinite(request.limitPrice)||request.limitPrice!<=0))throw new Error("Limit orders require a positive limit price.");
  if(request.type==="stop"&&(!Number.isFinite(request.stopPrice)||request.stopPrice!<=0))throw new Error("Stop orders require a positive stop price.");
  if(request.side==="sell"&&!this.limits.allowShort&&(this.getBalance(base).free-this.reservedBalance(base,"sell")+1e-12<request.quantity))throw new Error("Insufficient unreserved base asset for sell order.");
  const reference=request.type==="limit"?request.limitPrice!:request.type==="stop"?request.stopPrice!:this.lastPrices.get(market);
  if(reference===undefined)throw new Error("A market price is not available yet. Feed a candle before submitting a market order.");
  const portfolio=this.snapshot(now,false);
  const projectedPositions={...portfolio.positions};
  for(const pending of this.orders.values()){
   if(pending.market!==market||!["open","partially_filled"].includes(pending.status))continue;
   const remaining=pending.quantity-pending.filledQuantity;
   projectedPositions[market]=(projectedPositions[market]??0)+(pending.side==="buy"?remaining:-remaining);
  }
  const reason=checkOrderRisk({quantity:request.quantity,market,side:request.side},reference,this.openOrders(),{...portfolio,positions:projectedPositions},this.limits);
  if(reason)throw new Error(reason);
  if(request.side==="buy"){
   const required=request.quantity*reference*(1+this.feePct/100)*(1+this.slippagePct/100);
   if(this.getBalance(quote).free-this.reservedBalance(quote,"buy")+1e-10<required)throw new Error("Insufficient unreserved quote balance.");
  }
  const order:PaperOrder={...request,market,id:request.clientOrderId?.trim()||id(),status:"open",createdAt:now,updatedAt:now,filledQuantity:0,averageFillPrice:0,fills:[]};
  if(this.orders.has(order.id))throw new Error("Duplicate order id.");
  this.orders.set(order.id,order);return {...order,fills:[]};
 }
 cancel(orderId:string,now=Date.now()):PaperOrder{
  const order=this.orders.get(orderId);if(!order)throw new Error("Order not found.");
  if(!["open","partially_filled","pending"].includes(order.status))throw new Error("Only open orders can be cancelled.");
  order.status="cancelled";order.updatedAt=now;return {...order,fills:order.fills.map(f=>({...f}))};
 }
 processCandle(market:string,candle:Candle):PaperOrder[]{
  const symbol=normalizeMarketSymbol(market);
  validateCandles([candle]);
  const previousTime=this.lastCandleTimes.get(symbol);
  if(previousTime!==undefined&&candle.time<=previousTime)throw new Error("Paper exchange candles must have strictly increasing timestamps per market.");
  this.lastCandleTimes.set(symbol,candle.time);
  this.lastPrices.set(symbol,candle.close);const changed:PaperOrder[]=[];
  for(const order of this.orders.values()){
   if(order.market!==symbol||!["open","partially_filled"].includes(order.status))continue;
   const trigger=order.type==="market"||(order.type==="limit"&&(order.side==="buy"?candle.low<=order.limitPrice!:candle.high>=order.limitPrice!))||(order.type==="stop"&&(order.side==="buy"?candle.high>=order.stopPrice!:candle.low<=order.stopPrice!));
   if(!trigger)continue;
   let price=order.type==="market"?candle.open:order.type==="limit"?(order.side==="buy"?Math.min(order.limitPrice!,candle.open):Math.max(order.limitPrice!,candle.open)):(order.side==="buy"?Math.max(order.stopPrice!,candle.open):Math.min(order.stopPrice!,candle.open));
   if(order.type!=="limit")price*=order.side==="buy"?1+this.slippagePct/100:1-this.slippagePct/100;
   this.fill(order,price,order.quantity-order.filledQuantity,candle.time);changed.push({...order,fills:order.fills.map(f=>({...f}))});
  }
  this.snapshot(candle.time);return changed;
 }
 private fill(order:PaperOrder,price:number,quantity:number,time:number):void{
  const {base,quote}=this.splitMarket(order.market),gross=price*quantity,fee=gross*this.feePct/100;
  const baseBalance=this.getBalance(base),quoteBalance=this.getBalance(quote);
  if(order.side==="buy"){
   const cost=gross+fee;if(quoteBalance.free+1e-10<cost){order.status=order.filledQuantity?"partially_filled":"rejected";order.reason="Insufficient quote balance at fill.";return;}
   quoteBalance.free-=cost;baseBalance.free+=quantity;
  }else{
   if(!this.limits.allowShort&&baseBalance.free+1e-10<quantity){order.status=order.filledQuantity?"partially_filled":"rejected";order.reason="Insufficient base balance at fill.";return;}
   baseBalance.free-=quantity;quoteBalance.free+=gross-fee;
  }
  const old=order.filledQuantity;order.filledQuantity+=quantity;order.averageFillPrice=(order.averageFillPrice*old+price*quantity)/order.filledQuantity;
  order.fills.push({time,price,quantity,fee} satisfies OrderFill);order.updatedAt=time;order.status=order.filledQuantity>=order.quantity-1e-10?"filled":"partially_filled";
  const position=this.positions.get(order.market)??{market:order.market,quantity:0,averageEntry:0,realizedPnl:0,fees:0};
  if(order.side==="buy"){position.averageEntry=(position.averageEntry*position.quantity+price*quantity)/(position.quantity+quantity);position.quantity+=quantity;}
  else{const closed=Math.min(position.quantity,quantity);position.realizedPnl+=(price-position.averageEntry)*closed-fee;position.quantity=Math.max(0,position.quantity-quantity);if(position.quantity===0)position.averageEntry=0;}
  position.fees+=fee;this.positions.set(order.market,position);
 }
 private reservedBalance(asset:string,side:"buy"|"sell"):number{
  let reserved=0;
  for(const order of this.orders.values()){
   if(order.side!==side||!["open","partially_filled"].includes(order.status))continue;
   const {base,quote}=this.splitMarket(order.market);
   if((side==="buy"?quote:base)!==asset.toUpperCase())continue;
   const remaining=Math.max(0,order.quantity-order.filledQuantity);
   if(side==="sell"){reserved+=remaining;continue;}
   const reference=order.type==="limit"?order.limitPrice!:order.type==="stop"?order.stopPrice!:this.lastPrices.get(order.market);
   if(reference!==undefined)reserved+=remaining*reference*(1+this.feePct/100)*(1+this.slippagePct/100);
  }
  return reserved;
 }
 private openOrders(){return [...this.orders.values()].filter(o=>["open","partially_filled"].includes(o.status)).length;}
 snapshot(time=Date.now(),record=true):PortfolioSnapshot{
  const positions:Record<string,number>={};let equity=this.totalCash();
  for(const [market,p] of this.positions){positions[market]=p.quantity;const price=this.lastPrices.get(market);if(price!==undefined)equity+=p.quantity*(price-1);}
  this.peakEquity=Math.max(this.peakEquity,equity);const drawdownPct=this.peakEquity>0?(this.peakEquity-equity)/this.peakEquity*100:0;
  const result={time,equity,cash:this.totalCash(),positions,drawdownPct};record&&this.history.push(result);if(record&&this.history.length>10_000)this.history.shift();return {...result,positions:{...positions}};
 }
}
