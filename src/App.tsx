import { lazy, Suspense, useState } from "react";
import { ArrowRight, Activity, Bot, CheckCircle2, Code2, Database, LayoutDashboard, LineChart, Settings2, SlidersHorizontal, X } from "lucide-react";
import StrategiesPage from "./features/strategies/StrategiesPage";
import StrategyBuilder from "./features/strategies/StrategyBuilder";
import BacktestingPage from "./features/backtesting/BacktestingPage";

const CodeEditorPage = lazy(() => import("./features/code-editor/CodeEditorPage"));

type Page = "Overview" | "Strategies" | "Builder" | "Bots" | "Markets" | "Backtesting" | "Integrations" | "Settings";
type StrategyTab = "library" | "code";

const navigation: { label: Page; icon: typeof LayoutDashboard; section: "WORKSPACE" | "SYSTEM" }[] = [
  { label: "Overview", icon: LayoutDashboard, section: "WORKSPACE" },
  { label: "Strategies", icon: LineChart, section: "WORKSPACE" },
  { label: "Builder", icon: SlidersHorizontal, section: "WORKSPACE" },
  { label: "Bots", icon: Bot, section: "WORKSPACE" },
  { label: "Markets", icon: Activity, section: "WORKSPACE" },
  { label: "Backtesting", icon: LineChart, section: "WORKSPACE" },
  { label: "Integrations", icon: Database, section: "SYSTEM" },
  { label: "Settings", icon: Settings2, section: "SYSTEM" },
];

function App() {
  const [page, setPage] = useState<Page>("Overview");
  const [strategyTab, setStrategyTab] = useState<StrategyTab>("library");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notice, setNotice] = useState("");

  const choosePage = (next: Page) => {
    setPage(next);
    setSidebarOpen(false);
  };

  return (
    <div className="app-shell restored-app">
      {sidebarOpen && <button className="mobile-scrim" aria-label="Close menu" onClick={() => setSidebarOpen(false)} />}
      <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="brand-lockup">
          <div className="brand-mark">N</div>
          <div><div className="brand-name">NERITH</div><div className="brand-sub">ALGO PLATFORM</div></div>
          <button className="icon-button mobile-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={19} /></button>
        </div>
        <div className="workspace-switch">
          <div className="workspace-avatar">P</div>
          <div className="workspace-copy"><strong>Personal workspace</strong><span>Local environment</span></div>
        </div>
        <nav className="side-nav" aria-label="Main navigation">
          <div className="nav-section">WORKSPACE</div>
          {navigation.filter(item => item.section === "WORKSPACE").map(item => {
            const Icon = item.icon;
            return <button key={item.label} className={`nav-item ${page === item.label ? "active" : ""}`} onClick={() => choosePage(item.label)}><Icon size={19} /><span>{item.label}</span></button>;
          })}
          <div className="nav-section system-label">SYSTEM</div>
          {navigation.filter(item => item.section === "SYSTEM").map(item => {
            const Icon = item.icon;
            return <button key={item.label} className={`nav-item ${page === item.label ? "active" : ""}`} onClick={() => choosePage(item.label)}><Icon size={19} /><span>{item.label}</span></button>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="engine-status-card"><span className="status-dot" /><div><strong>Execution unavailable</strong><span>No trading runtime is connected</span></div></div>
          <div className="user-row"><div className="user-avatar">A</div><div className="user-copy"><strong>Account</strong><span>Local profile</span></div><Settings2 size={17} className="subtle-icon" /></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left"><button className="icon-button menu-button" onClick={() => setSidebarOpen(true)} aria-label="Open menu"><span className="menu-glyph">☰</span></button><div className="breadcrumb">NERITH <span>/</span> <strong>{page}</strong></div></div>
          <div className="topbar-actions"><div className="environment-pill"><span className="status-dot" /> LOCAL WORKSPACE</div></div>
        </header>

        <div className="page-content">
          {page === "Overview" ? <Overview onCreate={() => choosePage("Strategies")} onTest={() => choosePage("Backtesting")} /> :
            page === "Strategies" ? <StrategyWorkspace activeTab={strategyTab} onTabChange={setStrategyTab} /> :
            page === "Builder" ? <StrategyBuilder /> :
            page === "Backtesting" ? <BacktestingPage /> :
            <ModulePage page={page} />}
          <footer className="page-footer"><span>NERITH ALGO <span className="footer-separator">/</span> VERSION 0.2.0</span><span>Local desktop workspace</span></footer>
        </div>
      </main>
      {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Dismiss"><X size={15} /></button></div>}
    </div>
  );
}

function Overview({ onCreate, onTest }: { onCreate: () => void; onTest: () => void }) {
  return <div className="restored-overview">
    <div className="page-heading"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Overview</h1><p className="page-description">Strategies and historical tests in this workspace.</p></div></div>
    <div className="notice-strip"><CheckCircle2 size={17} /><span>Local workspace. Exchange accounts, live balances and order execution are not connected.</span></div>
    <section className="quick-start-grid" aria-label="Getting started">
      <button className="quick-start-card" onClick={onCreate}><span className="quick-start-icon"><SlidersHorizontal size={22} /></span><span className="quick-start-copy"><strong>Strategy library</strong><small>Create and maintain reusable trading rules.</small></span><ArrowRight size={19} /></button>
      <button className="quick-start-card" onClick={onTest}><span className="quick-start-icon"><LineChart size={22} /></span><span className="quick-start-copy"><strong>Historical tests</strong><small>Import candle data and test a strategy locally.</small></span><ArrowRight size={19} /></button>
      <div className="quick-start-card static"><span className="quick-start-icon"><Bot size={22} /></span><span className="quick-start-copy"><strong>Bot execution</strong><small>Unavailable in this build. No orders can be placed.</small></span><span className="coming-label">LATER</span></div>
    </section>
    <section className="workspace-status-grid" aria-label="Workspace status">
      <article className="panel workspace-status-card"><span className="panel-kicker">STRATEGIES</span><strong>Stored locally</strong><small>Saved in this device's browser storage.</small></article>
      <article className="panel workspace-status-card"><span className="panel-kicker">HISTORICAL DATA</span><strong>CSV import</strong><small>Backtests run locally on imported candles.</small></article>
      <article className="panel workspace-status-card"><span className="panel-kicker">LIVE EXECUTION</span><strong>Not connected</strong><small>No exchange feed, live orders or bot runtime.</small></article>
    </section>
  </div>;
}

function StrategyWorkspace({ activeTab, onTabChange }: { activeTab: StrategyTab; onTabChange: (tab: StrategyTab) => void }) {
  return <div className="create-workspace">
    <div className="page-heading"><div><div className="eyebrow">STRATEGY WORKSPACE</div><h1>Strategies</h1><p className="page-description">Manage saved strategies or edit strategy code.</p></div></div>
    <div className="create-tabs" role="tablist" aria-label="Strategy workspace">
      <button role="tab" aria-selected={activeTab === "library"} className={activeTab === "library" ? "selected" : ""} onClick={() => onTabChange("library")}><LineChart size={17} />My strategies</button>
      <button role="tab" aria-selected={activeTab === "code"} className={activeTab === "code" ? "selected" : ""} onClick={() => onTabChange("code")}><Code2 size={17} />Code editor</button>
    </div>
    <div role="tabpanel">{activeTab === "library" ? <StrategiesPage /> : <Suspense fallback={<div className="editor-loading-shell">Loading code editor…</div>}><CodeEditorPage /></Suspense>}</div>
  </div>;
}

function ModulePage({ page }: { page: "Bots" | "Markets" | "Integrations" | "Settings" }) {
  const content = {
    Bots: { icon: Bot, description: "Manage strategy instances and execution state.", title: "Bot execution is not available yet", body: "You can prepare and test strategies now. Runtime connection and real bot process management are not implemented in this build." },
    Markets: { icon: Activity, description: "Market workspace and instrument overview.", title: "Market data is not connected", body: "This section is reserved for market instruments and data views. No live exchange feed or market-data provider is connected." },
    Integrations: { icon: Database, description: "Exchange connections and local execution services.", title: "No integrations are connected", body: "Exchange APIs and execution services are not configured. No credentials are requested or stored in this build." },
    Settings: { icon: Settings2, description: "Application preferences and local workspace information.", title: "Workspace settings", body: "Preferences are not configurable in this build. Account sync and cloud storage are not available." },
  }[page];
  const Icon = content.icon;
  return <div className="module-page restored-module">
    <div className="page-heading"><div><div className="eyebrow">NERITH WORKSPACE</div><h1>{page}</h1><p className="page-description">{content.description}</p></div></div>
    <section className="panel module-empty"><div className="module-empty-icon"><Icon size={26} /></div><h2>{content.title}</h2><p>{content.body}</p></section>
  </div>;
}

export default App;
