export type Side = "buy" | "sell";
export type Timeframe = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d";
export type Candle = { time:number; open:number; high:number; low:number; close:number; volume:number };
export type Market = { exchange:string; symbol:string; base:string; quote:string };
export type OrderType = "market" | "limit" | "stop";
export type OrderStatus = "pending" | "open" | "partially_filled" | "filled" | "cancelled" | "rejected";
export type OrderRequest = { market:string; side:Side; type:OrderType; quantity:number; limitPrice?:number; stopPrice?:number; clientOrderId?:string };
export type OrderFill = { time:number; price:number; quantity:number; fee:number };
export type PaperOrder = OrderRequest & { id:string; status:OrderStatus; createdAt:number; updatedAt:number; filledQuantity:number; averageFillPrice:number; fills:OrderFill[]; reason?:string };
export type Balance = { asset:string; free:number; locked:number };
export type PortfolioSnapshot = { time:number; equity:number; cash:number; positions:Record<string,number>; drawdownPct:number };
export type Position = { market:string; quantity:number; averageEntry:number; realizedPnl:number; fees:number };
export type RiskLimits = { maxOrderNotional:number; maxPositionNotional:number; maxPortfolioDrawdownPct:number; maxOpenOrders:number; allowShort:boolean };
export type StrategySignal = { time:number; market:string; side:Side; strength:number; reason:string };
export type StrategyDefinition = { id:string; name:string; market:string; timeframe:Timeframe; enabled:boolean; rules:StrategyRule[] };
export type StrategyRule =
 | { kind:"sma_cross"; fast:number; slow:number; direction:"above"|"below"; side?:Side }
 | { kind:"rsi_threshold"; period:number; operator:"lt"|"gt"; value:number; side?:Side }
 | { kind:"price_vs_ema"; period:number; direction:"above"|"below"; side?:Side }
 | { kind:"volume_spike"; lookback:number; multiplier:number; side?:Side };
export type MarketDataProvider = { id:string; name:string; fetchCandles(market:string,timeframe:Timeframe,since:number,limit:number):Promise<Candle[]> };
