export type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };
export type BacktestTrade = { entryTime: number; exitTime: number; entryPrice: number; exitPrice: number; quantity: number; pnl: number; pnlPercent: number };
export type BacktestPoint = { time: string; equity: number };
export type BacktestResult = { startingCapital: number; finalCapital: number; netPnl: number; netReturnPct: number; maxDrawdownPct: number; winRatePct: number; trades: BacktestTrade[]; equity: BacktestPoint[] };

function sma(values: number[], end: number, period: number): number {
  let total = 0;
  for (let i = end - period + 1; i <= end; i += 1) total += values[i];
  return total / period;
}

export function runSmaCrossoverBacktest(
  candles: Candle[],
  options: { startingCapital: number; fastPeriod: number; slowPeriod: number; feePct: number; slippagePct: number },
): BacktestResult {
  const { startingCapital, fastPeriod, slowPeriod, feePct, slippagePct } = options;
  if (!Number.isFinite(startingCapital) || startingCapital <= 0) throw new Error("Starting capital must be greater than zero.");
  if (!Number.isInteger(fastPeriod) || !Number.isInteger(slowPeriod) || fastPeriod < 1 || slowPeriod <= fastPeriod) throw new Error("Slow period must be greater than fast period.");
  if (candles.length <= slowPeriod + 1) throw new Error(`At least ${slowPeriod + 2} candles are required.`);
  if (feePct < 0 || slippagePct < 0) throw new Error("Fees and slippage cannot be negative.");

  const closes = candles.map((c) => c.close);
  const trades: BacktestTrade[] = [];
  const equity: BacktestPoint[] = [];
  let cash = startingCapital;
  let quantity = 0;
  let entryCost = 0;
  let entryPrice = 0;
  let entryTime = 0;
  let peak = startingCapital;
  let maxDrawdownPct = 0;

  equity.push({ time: new Date(candles[0].time).toISOString(), equity: startingCapital });
  for (let i = 1; i < candles.length; i += 1) {
    const signalIndex = i - 1;
    if (signalIndex >= slowPeriod) {
      const prevFast = sma(closes, signalIndex - 1, fastPeriod);
      const prevSlow = sma(closes, signalIndex - 1, slowPeriod);
      const currentFast = sma(closes, signalIndex, fastPeriod);
      const currentSlow = sma(closes, signalIndex, slowPeriod);
      const crossUp = prevFast <= prevSlow && currentFast > currentSlow;
      const crossDown = prevFast >= prevSlow && currentFast < currentSlow;
      const fillOpen = candles[i].open;

      if (crossUp && quantity === 0) {
        const fill = fillOpen * (1 + slippagePct / 100);
        const budget = cash * 0.95;
        quantity = budget / (fill * (1 + feePct / 100));
        const gross = quantity * fill;
        const fee = gross * feePct / 100;
        entryCost = gross + fee;
        cash -= entryCost;
        entryPrice = fill;
        entryTime = candles[i].time;
      } else if (crossDown && quantity > 0) {
        const fill = fillOpen * (1 - slippagePct / 100);
        const gross = quantity * fill;
        const fee = gross * feePct / 100;
        const proceeds = gross - fee;
        const pnl = proceeds - entryCost;
        trades.push({ entryTime, exitTime: candles[i].time, entryPrice, exitPrice: fill, quantity, pnl, pnlPercent: entryCost ? pnl / entryCost * 100 : 0 });
        cash += proceeds;
        quantity = 0;
        entryCost = 0;
      }
    }

    const markedEquity = cash + quantity * candles[i].close;
    peak = Math.max(peak, markedEquity);
    if (peak > 0) maxDrawdownPct = Math.max(maxDrawdownPct, (peak - markedEquity) / peak * 100);
    equity.push({ time: new Date(candles[i].time).toISOString(), equity: markedEquity });
  }

  if (quantity > 0) {
    const last = candles[candles.length - 1];
    const fill = last.close * (1 - slippagePct / 100);
    const gross = quantity * fill;
    const proceeds = gross - gross * feePct / 100;
    const pnl = proceeds - entryCost;
    trades.push({ entryTime, exitTime: last.time, entryPrice, exitPrice: fill, quantity, pnl, pnlPercent: entryCost ? pnl / entryCost * 100 : 0 });
    cash += proceeds;
    quantity = 0;
    equity[equity.length - 1] = { time: new Date(last.time).toISOString(), equity: cash };
  }

  const wins = trades.filter((trade) => trade.pnl > 0).length;
  return {
    startingCapital,
    finalCapital: cash,
    netPnl: cash - startingCapital,
    netReturnPct: (cash / startingCapital - 1) * 100,
    maxDrawdownPct,
    winRatePct: trades.length ? wins / trades.length * 100 : 0,
    trades,
    equity,
  };
}

export function parseCandleRows(rows: Record<string, string>[]): Candle[] {
  const first = rows[0] ?? {};
  const keys = Object.keys(first);
  const findKey = (...aliases: string[]) => keys.find((key) => aliases.includes(key.toLowerCase().replace(/[ _-]/g, "")));
  const timeKey = findKey("time", "date", "datetime", "timestamp", "closetime", "opentime");
  const openKey = findKey("open");
  const highKey = findKey("high");
  const lowKey = findKey("low");
  const closeKey = findKey("close");
  const volumeKey = findKey("volume");
  if (!timeKey || !openKey || !highKey || !lowKey || !closeKey) throw new Error("CSV needs time/date, open, high, low and close columns.");
  const candles = rows.map((row, index) => {
    const rawTime = String(row[timeKey] ?? "").trim();
    const numericTime = Number(rawTime);
    const time = rawTime && Number.isFinite(numericTime) && numericTime > 0
      ? numericTime * (numericTime < 100000000000 ? 1000 : 1)
      : Date.parse(rawTime);
    const candle = {
      time,
      open: Number(row[openKey]),
      high: Number(row[highKey]),
      low: Number(row[lowKey]),
      close: Number(row[closeKey]),
      volume: volumeKey ? Number(row[volumeKey] || 0) : 0,
    };
    if (!Number.isFinite(candle.time) || ![candle.open,candle.high,candle.low,candle.close].every((v) => Number.isFinite(v) && v > 0) || candle.high < candle.low || candle.high < Math.max(candle.open,candle.close) || candle.low > Math.min(candle.open,candle.close)) {
      throw new Error(`Invalid OHLC row at CSV data line ${index + 2}.`);
    }
    return candle;
  }).sort((a,b) => a.time-b.time);
  if (candles.length < 3) throw new Error("CSV must contain at least three valid candles.");
  for (let i = 1; i < candles.length; i += 1) if (candles[i].time === candles[i-1].time) throw new Error("CSV contains duplicate candle timestamps.");
  return candles;
}
