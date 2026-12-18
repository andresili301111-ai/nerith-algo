import { useMemo, useState } from "react";
import Papa from "papaparse";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertCircle, ArrowDownToLine, FileUp, Play, RotateCcw, TrendingUp } from "lucide-react";
import { parseCandleRows, runSmaCrossoverBacktest, type BacktestResult, type Candle } from "./engine";

export default function BacktestingPage() {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [fileName, setFileName] = useState("");
  const [capital, setCapital] = useState("10000");
  const [fast, setFast] = useState("20");
  const [slow, setSlow] = useState("50");
  const [fee, setFee] = useState("0.1");
  const [slippage, setSlippage] = useState("0.05");
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const handleFile = (file?: File) => {
    if (!file) return;
    setError(""); setResult(null); setBusy(true);
    Papa.parse<Record<string, string>>(file, {
      header: true, skipEmptyLines: "greedy", transformHeader: (header) => header.trim().toLowerCase(),
      complete: (parsed) => {
        try {
          if (parsed.errors.length) throw new Error(parsed.errors[0].message);
          const data = parseCandleRows(parsed.data);
          setCandles(data); setFileName(file.name);
        } catch (e) { setCandles([]); setFileName(""); setError(e instanceof Error ? e.message : "Could not read this CSV file."); }
        finally { setBusy(false); }
      },
      error: (e) => { setError(e.message); setBusy(false); },
    });
  };

  const run = () => {
    try {
      setError("");
      setResult(runSmaCrossoverBacktest(candles, { startingCapital: Number(capital), fastPeriod: Number(fast), slowPeriod: Number(slow), feePct: Number(fee), slippagePct: Number(slippage) }));
    } catch (e) { setResult(null); setError(e instanceof Error ? e.message : "Backtest failed."); }
  };
  const exportTrades = () => {
    if (!result) return;
    const csv = Papa.unparse(result.trades.map((t) => ({ entry_time: new Date(t.entryTime).toISOString(), exit_time: new Date(t.exitTime).toISOString(), entry_price: t.entryPrice, exit_price: t.exitPrice, quantity: t.quantity, net_pnl: t.pnl, return_pct: t.pnlPercent })));
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "nerith-backtest-trades.csv"; anchor.click(); URL.revokeObjectURL(url);
  };
  const chartData = useMemo(() => result?.equity.map((p) => ({ ...p, label: new Date(p.time).toLocaleDateString() + " " + new Date(p.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })) ?? [], [result]);

  return <div className="backtest-page">
    <div className="page-heading"><div><div className="eyebrow">NERITH LAB / HISTORICAL SIMULATION</div><h1>Backtesting<span className="heading-period">.</span></h1><p className="page-description">Run a reproducible SMA crossover simulation on your own candle data.</p></div><div className="backtest-mode">LOCAL · NO LIVE ORDERS</div></div>
    <div className="backtest-grid">
      <section className="panel backtest-config">
        <div className="panel-kicker">01 / MARKET DATA</div><h2>Historical candles</h2>
        <label className="csv-drop"><FileUp size={21}/><strong>{busy ? "Reading CSV…" : fileName || "Choose OHLCV CSV"}</strong><span>Columns: time/date, open, high, low, close, optional volume</span><input type="file" accept=".csv,text/csv" onChange={(e) => handleFile(e.target.files?.[0])}/></label>
        {candles.length > 0 && <div className="csv-success"><span className="status-dot"/> {candles.length.toLocaleString()} candles loaded · {new Date(candles[0].time).toLocaleDateString()} – {new Date(candles[candles.length-1].time).toLocaleDateString()}</div>}
        <div className="panel-kicker config-kicker">02 / STRATEGY PARAMETERS</div><h2>SMA crossover</h2>
        <div className="backtest-fields">
          <label>Starting capital<input type="number" min="1" value={capital} onChange={(e)=>setCapital(e.target.value)}/></label>
          <label>Fast SMA<input type="number" min="1" value={fast} onChange={(e)=>setFast(e.target.value)}/></label>
          <label>Slow SMA<input type="number" min="2" value={slow} onChange={(e)=>setSlow(e.target.value)}/></label>
          <label>Fee (%) per side<input type="number" min="0" step="0.01" value={fee} onChange={(e)=>setFee(e.target.value)}/></label>
          <label>Slippage (%) per side<input type="number" min="0" step="0.01" value={slippage} onChange={(e)=>setSlippage(e.target.value)}/></label>
        </div>
        <button className="primary-button backtest-run" disabled={!candles.length || busy} onClick={run}><Play size={15}/> Run backtest</button>
        <p className="backtest-disclaimer"><AlertCircle size={13}/> Simulation only. Orders execute on the next candle open to avoid look-ahead bias. Results exclude taxes and exchange-specific funding.</p>
      </section>
      <section className="backtest-results">
        {!result ? <div className="panel backtest-empty"><div className="module-empty-icon"><TrendingUp size={23}/></div><div className="eyebrow">RESULTS WORKSPACE</div><h2>Waiting for a backtest</h2><p>Import historical candles, configure the SMA periods and run the simulation. Nothing is sent to an exchange.</p></div> : <>
          <div className="backtest-metrics">
            <div className="panel"><span>FINAL EQUITY</span><strong>{result.finalCapital.toLocaleString(undefined,{style:"currency",currency:"USD"})}</strong><small className={result.netPnl>=0?"positive-text":"negative-text"}>{result.netPnl>=0?"+":""}{result.netPnl.toFixed(2)} USD · {result.netReturnPct.toFixed(2)}%</small></div>
            <div className="panel"><span>MAX DRAWDOWN</span><strong>{result.maxDrawdownPct.toFixed(2)}%</strong><small>Peak-to-trough</small></div>
            <div className="panel"><span>WIN RATE</span><strong>{result.winRatePct.toFixed(1)}%</strong><small>{result.trades.length} closed trades</small></div>
          </div>
          <div className="panel backtest-chart"><div className="panel-header"><div><div className="panel-kicker">EQUITY CURVE</div><h2>Strategy performance</h2></div><button className="secondary-button" onClick={exportTrades}><ArrowDownToLine size={14}/> Export trades</button></div><div className="backtest-chart-area"><ResponsiveContainer width="100%" height="100%"><AreaChart data={chartData}><defs><linearGradient id="btFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#b8b8b8" stopOpacity={0.2}/><stop offset="100%" stopColor="#b8b8b8" stopOpacity={0}/></linearGradient></defs><CartesianGrid stroke="#242424" vertical={false}/><XAxis dataKey="label" minTickGap={45} tick={{fill:"#777",fontSize:10}} axisLine={false} tickLine={false}/><YAxis tick={{fill:"#777",fontSize:10}} axisLine={false} tickLine={false} width={72}/><Tooltip contentStyle={{background:"#151515",border:"1px solid #303030",borderRadius:8,color:"#fff"}} formatter={(v)=>[Number(v).toFixed(2),"Equity"]}/><Area type="monotone" dataKey="equity" stroke="#d4d4d4" strokeWidth={2} fill="url(#btFill)"/></AreaChart></ResponsiveContainer></div></div>
          <div className="panel backtest-trades"><div className="panel-header"><div><div className="panel-kicker">EXECUTION LOG</div><h2>Closed trades</h2></div><span className="muted-text">{result.trades.length} trades</span></div>{result.trades.length ? <div className="trade-table"><div className="trade-row trade-head"><span>ENTRY</span><span>EXIT</span><span>ENTRY PRICE</span><span>EXIT PRICE</span><span>NET P&L</span></div>{result.trades.slice().reverse().map((t,i)=><div className="trade-row" key={t.entryTime+"-"+i}><span>{new Date(t.entryTime).toLocaleString()}</span><span>{new Date(t.exitTime).toLocaleString()}</span><span>{t.entryPrice.toFixed(4)}</span><span>{t.exitPrice.toFixed(4)}</span><strong className={t.pnl>=0?"positive-text":"negative-text"}>{t.pnl.toFixed(2)}</strong></div>)}</div> : <p className="no-trades">No completed crossover trades in this data range.</p>}</div>
        </>}
      </section>
    </div>
  </div>;
}
