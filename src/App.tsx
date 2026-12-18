import { lazy, Suspense, useMemo, useState } from "react";
import StrategiesPage from "./features/strategies/StrategiesPage";
import StrategyBuilder from "./features/strategies/StrategyBuilder";
import BacktestingPage from "./features/backtesting/BacktestingPage";
const CodeEditorPage = lazy(() => import("./features/code-editor/CodeEditorPage"));
import {
  Activity, ArrowUpRight, Bell, Bot, ChevronDown,
  CircleHelp, Code2, Cpu, Database, LayoutDashboard, LineChart,
  Menu, Plus, Search, Settings2, ShieldCheck, SlidersHorizontal,
  Sparkles, X, Zap,
} from "lucide-react";
import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

type Page = "Overview" | "Strategies" | "Builder" | "Code Editor" | "Bots" | "Markets" | "Backtesting" | "Integrations" | "Settings";

const navigation: { label: Page; icon: typeof LayoutDashboard; section: string }[] = [
  { label: "Overview", icon: LayoutDashboard, section: "WORKSPACE" },
  { label: "Strategies", icon: LineChart, section: "WORKSPACE" },
  { label: "Builder", icon: SlidersHorizontal, section: "WORKSPACE" },
  { label: "Code Editor", icon: Code2, section: "WORKSPACE" },
  { label: "Bots", icon: Bot, section: "WORKSPACE" },
  { label: "Markets", icon: Activity, section: "WORKSPACE" },
  { label: "Backtesting", icon: SlidersHorizontal, section: "WORKSPACE" },
  { label: "Integrations", icon: Database, section: "SYSTEM" },
  { label: "Settings", icon: Settings2, section: "SYSTEM" },
];

const equity = [
  { time: "09:00", value: 24120 }, { time: "10:00", value: 24280 },
  { time: "11:00", value: 24190 }, { time: "12:00", value: 24410 },
  { time: "13:00", value: 24330 }, { time: "14:00", value: 24620 },
  { time: "15:00", value: 24580 }, { time: "16:00", value: 24840 },
  { time: "17:00", value: 24790 }, { time: "18:00", value: 25120 },
  { time: "19:00", value: 25040 }, { time: "20:00", value: 25380 },
];

const strategies = [
  { name: "Momentum / BTC", market: "BTCUSDT · 1H", status: "Running", pnl: "+4.82%", tone: "positive" },
  { name: "Mean Reversion", market: "ETHUSDT · 15M", status: "Paused", pnl: "+1.26%", tone: "positive" },
  { name: "Breakout v2", market: "SOLUSDT · 4H", status: "Backtest", pnl: "—", tone: "muted" },
];

function App() {
  const [page, setPage] = useState<Page>("Overview");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [range, setRange] = useState("1D");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const filtered = useMemo(() => strategies.filter((item) =>
    (item.name + item.market).toLowerCase().includes(query.toLowerCase())
  ), [query]);

  const choosePage = (next: Page) => {
    setPage(next);
    setSidebarOpen(false);
  };

  return (
    <div className="app-shell">
      {sidebarOpen && <button className="mobile-scrim" aria-label="Close menu" onClick={() => setSidebarOpen(false)} />}
      <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="brand-lockup">
          <div className="brand-mark">N</div>
          <div><div className="brand-name">NERITH</div><div className="brand-sub">ALGO PLATFORM</div></div>
          <button className="icon-button mobile-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={17} /></button>
        </div>
        <div className="workspace-switch">
          <div className="workspace-avatar">P</div>
          <div className="workspace-copy"><strong>Personal workspace</strong><span>Free environment</span></div>
          <ChevronDown size={15} className="subtle-icon" />
        </div>
        <nav className="side-nav">
          <div className="nav-section">WORKSPACE</div>
          {navigation.filter((item) => item.section === "WORKSPACE").map((item) => {
            const Icon = item.icon;
            return <button key={item.label} className={`nav-item ${page === item.label ? "active" : ""}`} onClick={() => choosePage(item.label)}><Icon size={17} /><span>{item.label}</span>{item.label === "Bots" && <span className="nav-count">2</span>}</button>;
          })}
          <div className="nav-section system-label">SYSTEM</div>
          {navigation.filter((item) => item.section === "SYSTEM").map((item) => {
            const Icon = item.icon;
            return <button key={item.label} className={`nav-item ${page === item.label ? "active" : ""}`} onClick={() => choosePage(item.label)}><Icon size={17} /><span>{item.label}</span></button>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="usage-card"><div className="usage-top"><span>LOCAL ENGINE</span><span className="status-dot" /> </div><strong>Not connected</strong><p>Connect an execution engine to run strategies.</p><button onClick={() => choosePage("Integrations")}>Configure engine <ArrowUpRight size={13} /></button></div>
          <button className="help-link" onClick={() => setNotice("Documentation and support will be added in a later build.")}><CircleHelp size={16} /> Help center <span>↗</span></button>
          <div className="user-row"><div className="user-avatar">A</div><div className="user-copy"><strong>Account</strong><span>Local profile</span></div><Settings2 size={16} className="subtle-icon" /></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left"><button className="icon-button menu-button" onClick={() => setSidebarOpen(true)} aria-label="Open menu"><Menu size={19} /></button><div className="breadcrumb">Workspace <span>/</span> <strong>{page}</strong></div></div>
          <div className="topbar-actions"><div className="environment-pill"><span className="status-dot" /> DEMO ENVIRONMENT</div><button className="icon-button" aria-label="Search" onClick={() => document.getElementById("strategy-search")?.focus()}><Search size={17} /></button><button className="icon-button notification-button" aria-label="Notifications" onClick={() => setNotice("You are all caught up.")}><Bell size={17} /><i /></button><div className="topbar-divider" /><div className="top-avatar">A</div></div>
        </header>

        <div className="page-content">
          {page === "Code Editor" ? <Suspense fallback={<div className="editor-loading-shell">Loading code editor…</div>}><CodeEditorPage /></Suspense> : page === "Strategies" ? <StrategiesPage /> : page === "Builder" ? <StrategyBuilder /> : page === "Backtesting" ? <BacktestingPage /> : page === "Overview" ? <>
            <div className="page-heading"><div><div className="eyebrow"><span className="live-dot" /> SYSTEM OVERVIEW</div><h1>Good evening<span className="heading-period">.</span></h1><p className="page-description">Your trading workspace at a glance.</p></div><button className="primary-button" onClick={() => choosePage("Strategies")}><Plus size={16} /> New strategy</button></div>

            <div className="notice-strip"><Sparkles size={15} /><span>This is a demo workspace. Figures below are sample data, not live balances or trading results.</span><button onClick={() => setNotice("Live exchange data is not connected yet.")}>Learn more <ArrowUpRight size={13} /></button></div>

            <section className="metric-grid">
              <Metric title="PORTFOLIO VALUE" value="$25,380.00" change="+5.24%" positive detail="Sample portfolio · USD" />
              <Metric title="TODAY'S P&L" value="+$482.60" change="+1.94%" positive detail="Sample performance" />
              <Metric title="ACTIVE STRATEGIES" value="02" change="1 paused" detail="Across 2 markets" />
              <Metric title="EXECUTION STATUS" value="Offline" change="Engine not connected" detail="No orders can be placed" />
            </section>

            <section className="dashboard-grid">
              <div className="panel performance-panel">
                <div className="panel-header"><div><div className="panel-kicker">PERFORMANCE</div><h2>Portfolio overview</h2></div><div className="range-switch">{["1D", "1W", "1M", "3M", "ALL"].map((item) => <button key={item} className={range === item ? "selected" : ""} onClick={() => setRange(item)}>{item}</button>)}</div></div>
                <div className="chart-summary"><strong>$25,380.00</strong><span className="positive-text"><ArrowUpRight size={15} /> 5.24%</span><span className="muted-text">past {range === "ALL" ? "all time" : range}</span></div>
                <div className="chart-wrap"><ResponsiveContainer width="100%" height="100%"><AreaChart data={equity} margin={{ top: 12, right: 4, left: -20, bottom: 0 }}><defs><linearGradient id="equityFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#b7b7b7" stopOpacity={0.2} /><stop offset="95%" stopColor="#b7b7b7" stopOpacity={0} /></linearGradient></defs><CartesianGrid stroke="#242424" vertical={false} /><XAxis dataKey="time" tick={{ fill: "#777", fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis tick={{ fill: "#777", fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(value: number) => "$" + (value / 1000).toFixed(0) + "k"} domain={["dataMin - 300", "dataMax + 300"]} /><Tooltip contentStyle={{ background: "#151515", border: "1px solid #303030", borderRadius: 8, color: "#fff" }} formatter={(value) => ["$" + Number(value).toLocaleString(), "Sample value"]} /><Area type="monotone" dataKey="value" stroke="#d4d4d4" strokeWidth={2} fill="url(#equityFill)" activeDot={{ r: 4, fill: "#fff", stroke: "#111", strokeWidth: 2 }} /></AreaChart></ResponsiveContainer></div>
                <div className="chart-footer"><span><i className="legend-dot" /> Sample equity curve</span><span>Illustrative data only</span></div>
              </div>

              <div className="panel allocation-panel">
                <div className="panel-header"><div><div className="panel-kicker">ALLOCATION</div><h2>Asset exposure</h2></div><button className="more-button" onClick={() => choosePage("Markets")}>View markets <ArrowUpRight size={14} /></button></div>
                <div className="allocation-total"><strong>$25,380</strong><span>Sample allocation</span></div>
                <div className="allocation-bar"><span className="btc" /><span className="eth" /><span className="cash" /></div>
                <div className="allocation-list"><Allocation name="Bitcoin" symbol="BTC" amount="$13,198.00" percent="52%" tone="btc" /><Allocation name="Ethereum" symbol="ETH" amount="$7,614.00" percent="30%" tone="eth" /><Allocation name="Cash" symbol="USD" amount="$4,568.00" percent="18%" tone="cash" /></div>
              </div>
            </section>

            <section className="panel strategies-panel">
              <div className="panel-header"><div><div className="panel-kicker">YOUR WORKSPACE</div><h2>Strategies</h2></div><button className="more-button" onClick={() => choosePage("Strategies")}>View all <ArrowUpRight size={14} /></button></div>
              <div className="table-toolbar"><div className="table-caption">Recent strategies <span>· 3 total</span></div><label className="table-search"><Search size={14} /><input id="strategy-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter strategies" /></label></div>
              <div className="strategy-table"><div className="table-row table-head"><span>STRATEGY</span><span>MARKET</span><span>STATUS</span><span>PERFORMANCE</span><span /></div>{filtered.map((item) => <div className="table-row" key={item.name}><div className="strategy-name"><span className="strategy-icon"><Zap size={15} /></span><strong>{item.name}</strong></div><span className="market-cell">{item.market}</span><span><i className={`state-indicator ${item.status.toLowerCase()}`} />{item.status}</span><strong className={item.tone === "positive" ? "positive-text" : "muted-text"}>{item.pnl}</strong><button className="row-action" aria-label={`Open ${item.name}`} onClick={() => choosePage("Strategies")}><ArrowUpRight size={15} /></button></div>)}{filtered.length === 0 && <div className="empty-row">No strategies match your search.</div>}</div>
            </section>
            <div className="bottom-grid"><div className="panel mini-panel"><div className="mini-icon"><ShieldCheck size={17} /></div><div><strong>Security first</strong><p>API credentials will be encrypted and stored locally. Never enable withdrawal permissions.</p></div><button onClick={() => choosePage("Settings")}><ArrowUpRight size={15} /></button></div><div className="panel mini-panel"><div className="mini-icon"><Cpu size={17} /></div><div><strong>Execution engine</strong><p>Connect a local runtime before enabling paper or live execution.</p></div><button onClick={() => choosePage("Integrations")}><ArrowUpRight size={15} /></button></div></div>
          </> : <ModulePage page={page} onBack={() => choosePage("Overview")} onNotice={setNotice} />}
          <footer className="page-footer"><span>NERITH ALGO <span className="footer-separator">/</span> EARLY ACCESS BUILD 0.2.0</span><span>Designed for clarity. Built for control.</span></footer>
        </div>
      </main>
      {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Dismiss"><X size={14} /></button></div>}
    </div>
  );
}

function Metric({ title, value, change, positive, detail }: { title: string; value: string; change: string; positive?: boolean; detail: string }) {
  return <div className="panel metric-card"><div className="metric-top"><span>{title}</span><span className="metric-icon"><Activity size={15} /></span></div><div className="metric-value">{value}</div><div className="metric-bottom">{positive ? <span className="positive-text"><ArrowUpRight size={14} /> {change}</span> : <span className="muted-text">{change}</span>}<span className="metric-detail">{detail}</span></div></div>;
}

function Allocation({ name, symbol, amount, percent, tone }: { name: string; symbol: string; amount: string; percent: string; tone: string }) {
  return <div className="allocation-item"><span className={`asset-dot ${tone}`} /><div className="asset-name"><strong>{name}</strong><span>{symbol}</span></div><strong className="asset-amount">{amount}</strong><span className="asset-percent">{percent}</span></div>;
}

function ModulePage({ page, onBack, onNotice }: { page: Page; onBack: () => void; onNotice: (message: string) => void }) {
  const descriptions: Record<Page, string> = {
    Overview: "", Strategies: "Build, organize and validate your trading logic.", Builder: "Connect strategy blocks into reusable trading logic.", "Code Editor": "Write and organize local strategy source files.",
    Bots: "Manage strategy instances and their execution state.",
    Markets: "Explore market data and keep important instruments close.",
    Backtesting: "Evaluate a strategy against historical market data.",
    Integrations: "Manage exchange connections and local execution services.",
    Settings: "Control your workspace, security and application preferences.",
  };
  const icons: Record<Page, typeof Bot> = { Overview: LayoutDashboard, Strategies: LineChart, Builder: SlidersHorizontal, "Code Editor": Code2, Bots: Bot, Markets: Activity, Backtesting: SlidersHorizontal, Integrations: Database, Settings: Settings2 };
  const Icon = icons[page];
  const actions: Record<Page, string> = { Overview: "Overview", Strategies: "Create strategy", Builder: "Open builder", "Code Editor": "Open editor", Bots: "Add bot", Markets: "Add to watchlist", Backtesting: "New backtest", Integrations: "Add integration", Settings: "Save preferences" };
  return <div className="module-page"><div className="page-heading"><div><div className="eyebrow">NERITH WORKSPACE / {page.toUpperCase()}</div><h1>{page}<span className="heading-period">.</span></h1><p className="page-description">{descriptions[page]}</p></div><button className="primary-button" onClick={() => onNotice(page === "Integrations" ? "No exchange or execution engine is connected yet." : `${page} workflow is part of the next implementation stage.`)}><Plus size={16} /> {actions[page]}</button></div><div className="panel module-empty"><div className="module-empty-icon"><Icon size={24} /></div><div className="eyebrow">FOUNDATION MODULE</div><h2>{page} workspace is ready for implementation</h2><p>The navigation, application shell and module boundary are in place. The next step is to connect this area to tested domain logic — no fake exchange connection or simulated live execution.</p><button className="secondary-button" onClick={onBack}>Return to overview</button></div></div>;
}

export default App;