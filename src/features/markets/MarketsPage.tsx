import { useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CcxtMarketDataProvider, type CcxtExchangeId } from "../../core/trading/providers/ccxt";
import { loadCandles, timeframeMilliseconds } from "../../core/trading/market-data";
import type { Candle, Timeframe } from "../../core/trading/types";

const TIMEFRAMES: Timeframe[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"];

function money(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

export default function MarketsPage() {
  const [symbol, setSymbol] = useState("BTC/USDT");
  const [exchangeId, setExchangeId] = useState<CcxtExchangeId>("bybit");
  const [category, setCategory] = useState("spot");
  const [timeframe, setTimeframe] = useState<Timeframe>("1h");
  const [limit, setLimit] = useState("200");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [loadedSymbol, setLoadedSymbol] = useState("");
  const [loadedFrame, setLoadedFrame] = useState<Timeframe>("1h");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const chart = useMemo(
    () => candles.map((candle) => ({
      ...candle,
      label: new Date(candle.time).toLocaleString(),
    })),
    [candles],
  );
  const latest = candles.at(-1);
  const previous = candles.at(-2);
  const changePct = latest && previous && previous.close > 0
    ? (latest.close / previous.close - 1) * 100
    : null;

  const load = async () => {
    const raw = symbol.trim().toUpperCase();
    const separator = raw.indexOf(":");
    const pairPart = separator >= 0 ? raw.slice(0, separator) : raw;
    const settlePart = separator >= 0 ? raw.slice(separator + 1) : undefined;
    const pair = pairPart.replace(/[-_\s]+/g, "/");
    const normalized = settlePart === undefined ? pair : pair + ":" + settlePart.replace(/[\s_]+/g, "");
    const count = Number(limit);
    if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,20}(?::[A-Z0-9][A-Z0-9-]{0,31})?$/.test(normalized)) {
      setError("Enter a symbol in BASE/QUOTE or BASE/QUOTE:SETTLE format, for example BTC/USDT, BTC/USDT:USDT or BTC/USDT:USDT-260626.");
      return;
    }
    if (!Number.isInteger(count) || count < 50 || count > 5000) {
      setError("Choose between 50 and 5000 candles.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const interval = timeframeMilliseconds(timeframe);
      const now = Date.now();
      const latestClosedStart = Math.floor(now / interval) * interval - interval;
      const since = latestClosedStart - (count - 1) * interval;
      const provider = new CcxtMarketDataProvider(exchangeId, category);
      const result = await loadCandles(provider, normalized, timeframe, since, count);
      if (!result.length) throw new Error(`${exchangeId.toUpperCase()} returned no closed candles for this market and period.`);
      setCandles(result);
      setLoadedSymbol(normalized);
      setLoadedFrame(timeframe);
    } catch (reason) {
      setCandles([]);
      setLoadedSymbol("");
      setError(reason instanceof Error ? reason.message : "Could not load public market history.");
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = () => {
    if (!candles.length) return;
    const rows = [
      "time,open,high,low,close,volume",
      ...candles.map((candle) => [
        new Date(candle.time).toISOString(),
        candle.open,
        candle.high,
        candle.low,
        candle.close,
        candle.volume,
      ].join(",")),
    ];
    const url = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `nerith-${loadedSymbol.replace("/", "-")}-${loadedFrame}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="markets-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">NERITH WORKSPACE / PUBLIC DATA</div>
          <h1>Markets</h1>
          <p className="page-description">Unified read-only market data through CCXT. No order placement or account write access.</p>
        </div>
        <div className="backtest-mode">CCXT MARKET API · READ ONLY</div>
      </div>

      <section className="panel markets-controls">
        <div className="panel-kicker">MARKET HISTORY</div>
        <div className="backtest-fields markets-fields">
          <label>Symbol
            <input aria-label="Market symbol" value={symbol} onChange={(event) => setSymbol(event.target.value.toUpperCase())} placeholder="BTC/USDT" />
          </label>
          <label>Exchange
            <select aria-label="Exchange" value={exchangeId} onChange={(event) => { setExchangeId(event.target.value as CcxtExchangeId); setCategory("spot"); setCandles([]); setLoadedSymbol(""); }}>
              <option value="bybit">Bybit</option>
              <option value="binance">Binance</option>
              <option value="okx">OKX</option>
              <option value="kraken">Kraken</option>
            </select>
          </label>
          <label>Market
            <select aria-label="Market category" value={category} onChange={(event) => { setCategory(event.target.value); setCandles([]); setLoadedSymbol(""); }}>
              <option value="spot">Spot</option>
              {exchangeId === "bybit"
                ? <><option value="linear">USDT perpetual</option><option value="inverse">Inverse perpetual</option></>
                : exchangeId === "binance"
                  ? <><option value="margin">Margin</option><option value="swap">Perpetual swap</option><option value="future">Dated futures</option></>
                  : exchangeId === "okx"
                    ? <><option value="swap">Perpetual swap</option><option value="future">Dated futures</option></>
                    : null}
            </select>
          </label>
          <label>Timeframe
            <select aria-label="Timeframe" value={timeframe} onChange={(event) => setTimeframe(event.target.value as Timeframe)}>
              {TIMEFRAMES.map((frame) => <option key={frame} value={frame}>{frame}</option>)}
            </select>
          </label>
          <label>Candles
            <select aria-label="Candle count" value={limit} onChange={(event) => setLimit(event.target.value)}>
              <option value="50">50</option>
              <option value="100">100</option>
              <option value="200">200</option>
              <option value="500">500</option>
              <option value="1000">1,000</option>
              <option value="2000">2,000</option>
              <option value="5000">5,000</option>
            </select>
          </label>
        </div>
        <div className="builder-actions">
          <button className="primary-button" disabled={busy} onClick={() => void load()}>{busy ? "Loading history…" : "Load market history"}</button>
          <button className="secondary-button" disabled={!candles.length || busy} onClick={exportCsv}>Export CSV</button>
        </div>
        {error && <div className="backtest-error" role="alert">{error}</div>}
      </section>

      {!candles.length ? (
        <section className="panel backtest-empty markets-empty">
          <div className="module-empty-icon"><span className="status-dot" /></div>
          <div className="eyebrow">UNIFIED MARKET DATA WORKSPACE</div>
          <h2>Load public candles</h2>
          <p>Choose an exchange, market and timeframe to retrieve up to 5,000 candles. Data is used for research only.</p>
        </section>
      ) : (
        <>
          <div className="backtest-metrics markets-metrics">
            <div className="panel"><span>LAST CLOSE</span><strong>{money(latest!.close)}</strong><small>{loadedSymbol} · {loadedFrame}</small></div>
            <div className="panel"><span>CHANGE</span><strong className={changePct !== null && changePct >= 0 ? "positive-text" : "negative-text"}>{changePct === null ? "—" : `${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%`}</strong><small>Last candle vs previous close</small></div>
            <div className="panel"><span>VOLUME</span><strong>{money(latest!.volume)}</strong><small>Latest candle · base asset</small></div>
            <div className="panel"><span>HISTORY</span><strong>{candles.length.toLocaleString()}</strong><small>{new Date(candles[0].time).toLocaleString()} – {new Date(latest!.time).toLocaleString()}</small></div>
          </div>
          <section className="panel backtest-chart markets-chart">
            <div className="panel-header">
              <div><div className="panel-kicker">CLOSED CANDLES</div><h2>{loadedSymbol} · {loadedFrame}</h2></div>
              <span className="muted-text">CCXT unified API</span>
            </div>
            <div className="backtest-chart-area">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chart}>
                  <defs>
                    <linearGradient id="marketFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#b8b8b8" stopOpacity={0.2} />
                      <stop offset="100%" stopColor="#b8b8b8" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#242424" vertical={false} />
                  <XAxis dataKey="label" minTickGap={45} tick={{ fill: "#777", fontSize: 10 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: "#777", fontSize: 10 }} axisLine={false} tickLine={false} width={82} />
                  <Tooltip contentStyle={{ background: "#151515", border: "1px solid #303030", borderRadius: 8, color: "#fff" }} />
                  <Area type="monotone" dataKey="close" stroke="#d4d4d4" strokeWidth={2} fill="url(#marketFill)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
