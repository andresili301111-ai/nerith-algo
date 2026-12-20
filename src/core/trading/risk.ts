import type { PaperOrder, PortfolioSnapshot, RiskLimits } from "./types";
export const DEFAULT_RISK_LIMITS:RiskLimits={maxOrderNotional:5_000,maxPositionNotional:10_000,maxPortfolioDrawdownPct:20,maxOpenOrders:20,allowShort:false};
export function validateRiskLimits(limits:RiskLimits):RiskLimits{
 const numericKeys=["maxOrderNotional","maxPositionNotional","maxPortfolioDrawdownPct","maxOpenOrders"] as const;
 for(const key of numericKeys){const value=limits[key];if(!Number.isFinite(value)||value<=0)throw new Error(`Risk limit ${key} must be greater than zero.`);}
 if(typeof limits.allowShort!=="boolean")throw new Error("allowShort must be a boolean.");
 if(limits.maxPortfolioDrawdownPct>100)throw new Error("Maximum drawdown cannot exceed 100%.");
 if(!Number.isSafeInteger(limits.maxOpenOrders))throw new Error("Maximum open orders must be an integer.");
 return {...limits};
}
export function calculatePositionSize(input:{equity:number;entryPrice:number;stopPrice:number;riskPct:number;feePct?:number}):number{
 const {equity,entryPrice,stopPrice,riskPct,feePct=0}=input;
 if(![equity,entryPrice,stopPrice,riskPct,feePct].every(Number.isFinite)||equity<=0||entryPrice<=0||stopPrice<=0||riskPct<=0||riskPct>100||feePct<0||feePct>=100)throw new Error("Invalid position sizing inputs.");
 const distance=Math.abs(entryPrice-stopPrice);if(distance<=0)throw new Error("Stop price must differ from entry price.");
 const riskBudget=equity*riskPct/100,perUnitRisk=distance+entryPrice*feePct/100+stopPrice*feePct/100;
 return riskBudget/perUnitRisk;
}
export function checkOrderRisk(order:Pick<PaperOrder,"quantity"|"market"|"side">,price:number,openOrders:number,portfolio:PortfolioSnapshot,limits:RiskLimits):string|null{
 if(!Number.isFinite(order.quantity)||order.quantity<=0)return "Order quantity must be greater than zero.";
 if(!Number.isFinite(price)||price<=0)return "A valid reference price is required.";
 const notional=order.quantity*price;
 if(notional>limits.maxOrderNotional)return "Order exceeds the maximum order notional.";
 if(openOrders>=limits.maxOpenOrders)return "Maximum number of open orders reached.";
 if(portfolio.drawdownPct>=limits.maxPortfolioDrawdownPct)return "Portfolio drawdown limit reached.";
 const current=Math.abs(portfolio.positions[order.market]??0)*price;
 const projected=order.side==="buy"?current+notional:Math.max(0,current-notional);
 if(projected>limits.maxPositionNotional)return "Order would exceed the maximum position notional.";
 return null;
}
