import { lazy, Suspense, useState, type ReactNode } from "react";
import { Activity, Bot, Code2, Info, Database, LayoutDashboard, LineChart, Settings2, SlidersHorizontal, X } from "lucide-react";
import StrategiesPage from "./features/strategies/StrategiesPage";
import StrategyBuilder from "./features/strategies/StrategyBuilder";
import AgentPage from "./features/agent/AgentPage";
import BacktestingPage from "./features/backtesting/BacktestingPage";

const CodeEditorPage = lazy(() => import("./features/code-editor/CodeEditorPage"));

type Page = "Overview" | "Strategies" | "Builder" | "AI Agent" | "Bots" | "Markets" | "Backtesting" | "Integrations" | "Settings";
type StrategyTab = "library" | "code";
type NavigationSection = "WORKSPACE" | "SYSTEM";

const navigation: { label: Page; icon: typeof LayoutDashboard; section: NavigationSection }[] = [
  { label: "Overview", icon: LayoutDashboard, section: "WORKSPACE" },
  { label: "Strategies", icon: LineChart, section: "WORKSPACE" },
  { label: "Builder", icon: SlidersHorizontal, section: "WORKSPACE" },
  { label: "AI Agent", icon: Bot, section: "WORKSPACE" },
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
          <NavigationGroup section="WORKSPACE" page={page} onSelect={choosePage} />
          <NavigationGroup section="SYSTEM" page={page} onSelect={choosePage} />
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
          {renderPage(page, strategyTab, setStrategyTab)}
          <footer className="page-footer"><span>NERITH ALGO <span className="footer-separator">/</span> VERSION 0.2.0</span><span>Local workspace</span></footer>
        </div>
      </main>
    </div>
  );
}

function NavigationGroup({ section, page, onSelect }: { section: NavigationSection; page: Page; onSelect: (next: Page) => void }) {
  const items = navigation.filter(item => item.section === section);
  return <>
    <div className={section === "SYSTEM" ? "nav-section system-label" : "nav-section"}>{section}</div>
    {items.map(item => {
      const Icon = item.icon;
      return <button key={item.label} className={`nav-item ${page === item.label ? "active" : ""}`} onClick={() => onSelect(item.label)}><Icon size={19} /><span>{item.label}</span></button>;
    })}
  </>;
}

function renderPage(page: Page, strategyTab: StrategyTab, setStrategyTab: (tab: StrategyTab) => void): ReactNode {
  const pages: Record<Page, ReactNode> = {
    Overview: <Overview />,
    Strategies: <StrategyWorkspace activeTab={strategyTab} onTabChange={setStrategyTab} />,
    Builder: <StrategyBuilder />,
    "AI Agent": <AgentPage />,
    Bots: <ModulePage page="Bots" />,
    Markets: <ModulePage page="Markets" />,
    Backtesting: <BacktestingPage />,
    Integrations: <ModulePage page="Integrations" />,
    Settings: <ModulePage page="Settings" />,
  };
  return pages[page];
}

function Overview() {
  return <div className="restored-overview">
    <div className="page-heading"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Overview</h1><p className="page-description">Strategies and historical tests in this workspace.</p></div></div>
    <div className="notice-strip"><Info size={17} /><span>Local workspace. Exchange accounts, live balances and order execution are not connected.</span></div>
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
