import { lazy, Suspense, useState } from "react";
import { ArrowRight, Bot, CheckCircle2, Code2, LayoutDashboard, LineChart, Settings2, SlidersHorizontal, X } from "lucide-react";
import StrategiesPage from "./features/strategies/StrategiesPage";
import StrategyBuilder from "./features/strategies/StrategyBuilder";
import BacktestingPage from "./features/backtesting/BacktestingPage";

const CodeEditorPage = lazy(() => import("./features/code-editor/CodeEditorPage"));

type Page = "Overview" | "Create strategy" | "Backtesting" | "Bots" | "Settings";
type CreateTab = "library" | "visual" | "code";

const navigation: { label: Page; icon: typeof LayoutDashboard }[] = [
  { label: "Overview", icon: LayoutDashboard },
  { label: "Create strategy", icon: SlidersHorizontal },
  { label: "Backtesting", icon: LineChart },
  { label: "Bots", icon: Bot },
  { label: "Settings", icon: Settings2 },
];

function App() {
  const [page, setPage] = useState<Page>("Overview");
  const [createTab, setCreateTab] = useState<CreateTab>("library");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notice, setNotice] = useState("");

  const choosePage = (next: Page) => {
    setPage(next);
    setSidebarOpen(false);
  };

  return (
    <div className="app-shell compact-app">
      {sidebarOpen && <button className="mobile-scrim" aria-label="Close menu" onClick={() => setSidebarOpen(false)} />}
      <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="brand-lockup">
          <div className="brand-mark">N</div>
          <div><div className="brand-name">NERITH</div><div className="brand-sub">ALGO PLATFORM</div></div>
          <button className="icon-button mobile-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={17} /></button>
        </div>
        <div className="workspace-switch">
          <div className="workspace-avatar">P</div>
          <div className="workspace-copy"><strong>Personal workspace</strong><span>Local environment</span></div>
        </div>
        <nav className="side-nav" aria-label="Main navigation">
          <div className="nav-section">WORKSPACE</div>
          {navigation.map((item) => {
            const Icon = item.icon;
            return <button key={item.label} className={`nav-item ${page === item.label ? "active" : ""}`} onClick={() => choosePage(item.label)}><Icon size={17} /><span>{item.label}</span></button>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="engine-status-card">
            <span className="status-dot" />
            <div><strong>Engine offline</strong><span>Execution is not connected</span></div>
          </div>
          <div className="user-row"><div className="user-avatar">A</div><div className="user-copy"><strong>Account</strong><span>Local profile</span></div><Settings2 size={16} className="subtle-icon" /></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left"><button className="icon-button menu-button" onClick={() => setSidebarOpen(true)} aria-label="Open menu"><span className="menu-glyph">☰</span></button><div className="breadcrumb">NERITH <span>/</span> <strong>{page}</strong></div></div>
          <div className="topbar-actions"><div className="environment-pill"><span className="status-dot" /> LOCAL DEMO</div></div>
        </header>

        <div className="page-content">
          {page === "Overview" ? <Overview onCreate={() => choosePage("Create strategy")} onTest={() => choosePage("Backtesting")} /> :
            page === "Create strategy" ? <CreateStrategyWorkspace activeTab={createTab} onTabChange={setCreateTab} /> :
            page === "Backtesting" ? <BacktestingPage /> :
            <ModulePage page={page} onNotice={setNotice} />}
          <footer className="page-footer"><span>NERITH ALGO <span className="footer-separator">/</span> EARLY ACCESS BUILD 0.2.0</span><span>Designed for clarity. Built for control.</span></footer>
        </div>
      </main>
      {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Dismiss"><X size={14} /></button></div>}
    </div>
  );
}

function Overview({ onCreate, onTest }: { onCreate: () => void; onTest: () => void }) {
  return <div className="compact-overview">
    <div className="page-heading"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Overview<span className="heading-period">.</span></h1><p className="page-description">Everything you need to build and test a strategy.</p></div></div>
    <div className="notice-strip"><CheckCircle2 size={15} /><span>Local demo workspace. No exchange accounts, live balances or orders are connected.</span></div>
    <section className="quick-start-grid" aria-label="Getting started">
      <button className="quick-start-card" onClick={onCreate}>
        <span className="quick-start-icon"><SlidersHorizontal size={19} /></span>
        <span className="quick-start-copy"><strong>Create a strategy</strong><small>Start visually, write code, or manage saved strategies.</small></span>
        <ArrowRight size={17} />
      </button>
      <button className="quick-start-card" onClick={onTest}>
        <span className="quick-start-icon"><LineChart size={19} /></span>
        <span className="quick-start-copy"><strong>Test a strategy</strong><small>Run a historical simulation with your candle data.</small></span>
        <ArrowRight size={17} />
      </button>
      <div className="quick-start-card static">
        <span className="quick-start-icon"><Bot size={19} /></span>
        <span className="quick-start-copy"><strong>Manage bots</strong><small>Bot execution will be available after the local engine is implemented.</small></span>
        <span className="coming-label">LATER</span>
      </div>
    </section>
    <section className="compact-guide panel">
      <div className="panel-kicker">SIMPLE WORKFLOW</div>
      <div className="workflow-steps">
        <div><span>01</span><strong>Create</strong><small>Build a strategy visually or in code.</small></div>
        <div><span>02</span><strong>Test</strong><small>Check it against historical CSV data.</small></div>
        <div><span>03</span><strong>Review</strong><small>Inspect results before considering next steps.</small></div>
      </div>
    </section>
  </div>;
}

function CreateStrategyWorkspace({ activeTab, onTabChange }: { activeTab: CreateTab; onTabChange: (tab: CreateTab) => void }) {
  const tabs: { id: CreateTab; label: string; icon: typeof SlidersHorizontal }[] = [
    { id: "library", label: "My strategies", icon: LineChart },
    { id: "visual", label: "Visual builder", icon: SlidersHorizontal },
    { id: "code", label: "Code editor", icon: Code2 },
  ];
  return <div className="create-workspace">
    <div className="create-tabs" role="tablist" aria-label="Strategy workspace">
      {tabs.map(({ id, label, icon: Icon }) => <button key={id} role="tab" aria-selected={activeTab === id} className={activeTab === id ? "selected" : ""} onClick={() => onTabChange(id)}><Icon size={15} />{label}</button>)}
    </div>
    <div role="tabpanel">
      {activeTab === "library" ? <StrategiesPage /> :
        activeTab === "visual" ? <StrategyBuilder /> :
        <Suspense fallback={<div className="editor-loading-shell">Loading code editor…</div>}><CodeEditorPage /></Suspense>}
    </div>
  </div>;
}

function ModulePage({ page, onNotice }: { page: "Bots" | "Settings"; onNotice: (message: string) => void }) {
  const isBots = page === "Bots";
  return <div className="module-page compact-module">
    <div className="page-heading"><div><div className="eyebrow">NERITH WORKSPACE</div><h1>{page}<span className="heading-period">.</span></h1><p className="page-description">{isBots ? "Your bot workspace. Execution is not connected yet." : "Application preferences and local workspace information."}</p></div></div>
    <section className="panel module-empty">
      <div className="module-empty-icon">{isBots ? <Bot size={23} /> : <Settings2 size={23} />}</div>
      <h2>{isBots ? "Bot execution is not available yet" : "Workspace settings"}</h2>
      <p>{isBots ? "You can prepare and test strategies now. Connecting a runtime and managing real bot processes will be added only after the execution engine is ready and security-reviewed." : "This is an early-access local workspace. Account sync, cloud storage and exchange connections are not configured."}</p>
      {!isBots && <button className="secondary-button" onClick={() => onNotice("There are no additional settings to configure in this build.")}>Check settings</button>}
    </section>
  </div>;
}

export default App;
