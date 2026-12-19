import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowUpRight, Copy, Pencil, Plus, Search, SlidersHorizontal, Trash2, X, Zap } from "lucide-react";

type StrategyStatus = "Draft" | "Ready";
type Strategy = {
  id: string;
  name: string;
  description: string;
  market: string;
  timeframe: string;
  kind: string;
  status: StrategyStatus;
  fastPeriod: number;
  slowPeriod: number;
  rsiPeriod: number;
  bollingerStdDev: number;
  createdAt: string;
  updatedAt: string;
};

const STORAGE_KEY = "nerith.strategies.v1";
type StrategyTemplate = { name:string; kind:string; description:string; fastPeriod:number; slowPeriod:number; rsiPeriod:number; bollingerStdDev:number };
const templates: StrategyTemplate[] = [
  { name: "Moving Average Crossover", kind: "MA Crossover", description: "Trend-following template using two moving averages.", fastPeriod: 20, slowPeriod: 50, rsiPeriod: 14, bollingerStdDev: 2 },
  { name: "RSI Reversal", kind: "RSI", description: "Mean-reversion template based on RSI thresholds.", fastPeriod: 14, slowPeriod: 50, rsiPeriod: 14, bollingerStdDev: 2 },
  { name: "Bollinger Mean Reversion", kind: "Bollinger Bands", description: "Mean-reversion template using a 20-period band and 2 standard deviations.", fastPeriod: 20, slowPeriod: 50, rsiPeriod: 14, bollingerStdDev: 2 },
];

const emptyStrategy = (): Strategy => ({
  id: crypto.randomUUID(), name: "Untitled strategy", description: "", market: "BTCUSDT",
  timeframe: "1H", kind: "MA Crossover", status: "Draft", fastPeriod: 20, slowPeriod: 50,
  rsiPeriod: 14, bollingerStdDev: 2, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

function isStrategyConfigValid(strategy: Pick<Strategy, "kind" | "fastPeriod" | "slowPeriod" | "rsiPeriod" | "bollingerStdDev" | "name" | "market">): boolean {
  if (!strategy.name.trim() || !strategy.market.trim()) return false;
  if (strategy.kind === "MA Crossover") {
    return Number.isInteger(strategy.fastPeriod) && Number.isInteger(strategy.slowPeriod)
      && strategy.fastPeriod >= 1 && strategy.fastPeriod <= 500
      && strategy.slowPeriod > strategy.fastPeriod && strategy.slowPeriod <= 500;
  }
  if (strategy.kind === "RSI") return Number.isInteger(strategy.rsiPeriod) && strategy.rsiPeriod >= 1 && strategy.rsiPeriod <= 100;
  if (strategy.kind === "Bollinger Bands") {
    return Number.isInteger(strategy.fastPeriod) && strategy.fastPeriod >= 1 && strategy.fastPeriod <= 500
      && Number.isFinite(strategy.bollingerStdDev) && strategy.bollingerStdDev > 0 && strategy.bollingerStdDev <= 10;
  }
  return false;
}

function readStrategies(): Strategy[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((value): Strategy[] => {
      if (!value || typeof value !== "object") return [];
      const item = value as Record<string, unknown>;
      const candidate = {
        id: item.id, name: item.name, description: item.description, market: item.market,
        timeframe: item.timeframe, kind: item.kind, status: item.status,
        fastPeriod: item.fastPeriod, slowPeriod: item.slowPeriod, rsiPeriod: item.rsiPeriod,
        bollingerStdDev: item.bollingerStdDev ?? 2, createdAt: item.createdAt, updatedAt: item.updatedAt,
      };
      if (typeof candidate.id !== "string" || typeof candidate.name !== "string"
        || typeof candidate.description !== "string" || typeof candidate.market !== "string"
        || typeof candidate.timeframe !== "string"
        || !["MA Crossover", "RSI", "Bollinger Bands"].includes(String(candidate.kind))
        || !["Draft", "Ready"].includes(String(candidate.status))
        || ![candidate.fastPeriod, candidate.slowPeriod, candidate.rsiPeriod, candidate.bollingerStdDev].every(v => typeof v === "number" && Number.isFinite(v))
        || typeof candidate.createdAt !== "string" || typeof candidate.updatedAt !== "string") return [];
      const strategy = candidate as Strategy;
      if (strategy.status === "Ready" && !isStrategyConfigValid(strategy)) strategy.status = "Draft";
      return [strategy];
    });
  } catch {
    return [];
  }
}

export default function StrategiesPage() {
  const [items, setItems] = useState<Strategy[]>(readStrategies);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"All" | StrategyStatus>("All");
  const [editing, setEditing] = useState<Strategy | null>(null);
  const [notice, setNotice] = useState("");
  const [showTemplates, setShowTemplates] = useState(false);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(items)); } catch { setNotice("Could not save strategies: browser storage is unavailable or full."); }
  }, [items]);

  const filtered = useMemo(() => items.filter((item) => {
    const matchesQuery = [item.name, item.market, item.kind].join(" ").toLowerCase().includes(query.toLowerCase());
    return matchesQuery && (filter === "All" || item.status === filter);
  }), [items, query, filter]);

  const save = (strategy: Strategy) => {
    if (!isStrategyConfigValid(strategy)) { setNotice("Check the strategy name, market and indicator parameters before saving."); return; }
    const now = new Date().toISOString();
    setItems((current) => {
      const exists = current.some((item) => item.id === strategy.id);
      return exists
        ? current.map((item) => item.id === strategy.id ? { ...strategy, updatedAt: now } : item)
        : [{ ...strategy, createdAt: now, updatedAt: now }, ...current];
    });
    setEditing(null);
    setShowTemplates(false);
    setNotice("Strategy saved locally on this device.");
  };

  const createFromTemplate = (template: typeof templates[number]) => {
    const base = emptyStrategy();
    setEditing({ ...base, name: template.name, description: template.description, kind: template.kind,
      fastPeriod: template.fastPeriod, slowPeriod: template.slowPeriod, rsiPeriod: template.rsiPeriod, bollingerStdDev: template.bollingerStdDev });
    setShowTemplates(false);
  };

  const duplicate = (item: Strategy) => {
    const now = new Date().toISOString();
    setItems((current) => [{ ...item, id: crypto.randomUUID(), name: item.name + " copy", status: "Draft", createdAt: now, updatedAt: now }, ...current]);
    setNotice("Strategy duplicated.");
  };

  const remove = (id: string) => {
    if (!window.confirm("Delete this strategy? This cannot be undone.")) return;
    setItems((current) => current.filter((item) => item.id !== id));
    setNotice("Strategy deleted.");
  };

  if (editing) return <StrategyEditor strategy={editing} onSave={save} onCancel={() => setEditing(null)} />;

  return <div className="strategies-page">
    <div className="page-heading">
      <div><div className="eyebrow">NERITH WORKSPACE / STRATEGIES</div><h1>Strategies</h1><p className="page-description">Create, organize and configure reusable trading logic.</p></div>
      <button className="primary-button" onClick={() => setShowTemplates(true)}><Plus size={16} /> New strategy</button>
    </div>

    <div className="strategy-stats">
      <div className="panel strategy-stat"><span>YOUR STRATEGIES</span><strong>{items.length.toString().padStart(2, "0")}</strong><small>Saved on this device</small></div>
      <div className="panel strategy-stat"><span>CONFIGURED</span><strong>{items.filter((item) => item.status === "Ready").length.toString().padStart(2, "0")}</strong><small>Valid parameters saved</small></div>
      <div className="panel strategy-stat"><span>DRAFTS</span><strong>{items.filter((item) => item.status === "Draft").length.toString().padStart(2, "0")}</strong><small>Still being configured</small></div>
    </div>

    <section className="panel strategy-library">
      <div className="strategy-library-head">
        <div><div className="panel-kicker">STRATEGY LIBRARY</div><h2>All strategies</h2></div>
        <div className="strategy-controls">
          <label className="table-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search strategies" /></label>
          <select value={filter} onChange={(event) => setFilter(event.target.value as "All" | StrategyStatus)} aria-label="Filter by status">
            <option value="All">All</option><option value="Draft">Draft</option><option value="Ready">Configured</option>
          </select>
        </div>
      </div>
      {filtered.length ? <div className="strategy-cards">
        {filtered.map((item) => <article className="strategy-card" key={item.id}>
          <div className="strategy-card-icon"><Zap size={17} /></div>
          <div className="strategy-card-main">
            <div className="strategy-card-title"><h3>{item.name}</h3><span className={`strategy-status ${item.status.toLowerCase()}`}>{item.status === "Ready" ? "Configured" : "Draft"}</span></div>
            <p>{item.description || "No description added."}</p>
            <div className="strategy-meta"><span>{item.market}</span><i /> <span>{item.timeframe}</span><i /> <span>{item.kind}</span></div>
          </div>
          <div className="strategy-card-actions">
            <button title="Edit strategy" aria-label="Edit strategy" onClick={() => setEditing(item)}><Pencil size={15} /></button>
            <button title="Duplicate strategy" aria-label="Duplicate strategy" onClick={() => duplicate(item)}><Copy size={15} /></button>
            <button title="Delete strategy" aria-label="Delete strategy" onClick={() => remove(item.id)}><Trash2 size={15} /></button>
          </div>
        </article>)}
      </div> : <div className="strategy-empty">
        <div className="strategy-empty-icon"><SlidersHorizontal size={22} /></div>
        <h2>{items.length ? "No matching strategies" : "Your strategy library is empty"}</h2>
        <p>{items.length ? "Try another search or status filter." : "Start with a ready-made template or create a strategy from a blank configuration."}</p>
        {!items.length && <button className="secondary-button" onClick={() => setShowTemplates(true)}><Plus size={15} /> Create first strategy</button>}
      </div>}
    </section>

    <div className="strategy-footnote"><span className="status-dot" /> Strategies are stored locally in this browser. Cloud sync and execution are not connected.</div>

    {showTemplates && <div className="strategy-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowTemplates(false); }}>
      <div className="strategy-modal" role="dialog" aria-modal="true" aria-labelledby="template-title">
        <div className="strategy-modal-head"><div><div className="panel-kicker">START BUILDING</div><h2 id="template-title">Create a strategy</h2></div><button className="icon-button" onClick={() => setShowTemplates(false)} aria-label="Close"><X size={17} /></button></div>
        <button className="template-option" onClick={() => { setEditing(emptyStrategy()); setShowTemplates(false); }}><span className="template-symbol"><Plus size={17} /></span><span><strong>Blank strategy</strong><small>Start with an empty configuration</small></span><ArrowUpRight size={16} /></button>
        <div className="template-label">START FROM TEMPLATE</div>
        {templates.map((template) => <button className="template-option" key={template.kind} onClick={() => createFromTemplate(template)}><span className="template-symbol"><Zap size={16} /></span><span><strong>{template.name}</strong><small>{template.description}</small></span><ArrowUpRight size={16} /></button>)}
      </div>
    </div>}
    {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Dismiss"><X size={14} /></button></div>}
  </div>;
}

function StrategyEditor({ strategy, onSave, onCancel }: { strategy: Strategy; onSave: (strategy: Strategy) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(strategy);
  const update = <K extends keyof Strategy>(key: K, value: Strategy[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const valid = isStrategyConfigValid(draft);
  return <div className="strategy-editor">
    <div className="page-heading"><div><button className="back-link" onClick={onCancel}><ArrowLeft size={14} /> Back to strategies</button><div className="eyebrow">STRATEGY CONFIGURATION</div><h1>{strategy.name === "Untitled strategy" ? "New strategy" : strategy.name}</h1><p className="page-description">Define the market, timeframe and indicator parameters.</p></div><div className="editor-actions"><button className="secondary-button" onClick={onCancel}>Cancel</button><button className="primary-button" disabled={!valid} onClick={() => onSave({ ...draft, status: "Ready" })}>Save strategy</button></div></div>
    <div className="strategy-editor-grid">
      <section className="panel editor-panel"><div className="panel-kicker">GENERAL</div><h2>Strategy details</h2>
        <label className="editor-field"><span>Strategy name</span><input value={draft.name} onChange={(event) => update("name", event.target.value)} placeholder="e.g. BTC trend following" /></label>
        <label className="editor-field"><span>Description <small>OPTIONAL</small></span><textarea value={draft.description} onChange={(event) => update("description", event.target.value)} placeholder="What should this strategy do?" rows={3} /></label>
        <div className="editor-field-grid"><label className="editor-field"><span>Market</span><input value={draft.market} onChange={(event) => update("market", event.target.value.toUpperCase())} /></label><label className="editor-field"><span>Timeframe</span><select value={draft.timeframe} onChange={(event) => update("timeframe", event.target.value)}>{["1m","5m","15m","30m","1H","4H","1D","1W"].map((value) => <option key={value}>{value}</option>)}</select></label></div>
        <label className="editor-field"><span>Strategy type</span><select value={draft.kind} onChange={(event) => update("kind", event.target.value)}>{["MA Crossover","RSI","Bollinger Bands"].map((value) => <option key={value}>{value}</option>)}</select></label>
      </section>
      <section className="panel editor-panel"><div className="panel-kicker">INDICATOR PARAMETERS</div><h2>Configuration</h2>
        <p className="editor-hint">These values define the strategy configuration. They are saved locally and are not executed yet.</p>
        {draft.kind === "MA Crossover" && <div className="editor-field-grid"><label className="editor-field"><span>Fast SMA period</span><input type="number" min="1" max="500" value={draft.fastPeriod} onChange={(event) => update("fastPeriod", Math.max(1, Number(event.target.value)))} /></label><label className="editor-field"><span>Slow SMA period</span><input type="number" min="2" max="500" value={draft.slowPeriod} onChange={(event) => update("slowPeriod", Math.max(1, Number(event.target.value)))} /></label></div>}
        {draft.kind === "RSI" && <label className="editor-field"><span>RSI period</span><input type="number" min="1" max="100" value={draft.rsiPeriod} onChange={(event) => update("rsiPeriod", Math.max(1, Number(event.target.value)))} /></label>}
        {draft.kind === "Bollinger Bands" && <div className="editor-field-grid"><label className="editor-field"><span>Band period</span><input type="number" min="1" max="500" value={draft.fastPeriod} onChange={(event) => update("fastPeriod", Math.max(1, Number(event.target.value)))} /></label><label className="editor-field"><span>Standard deviations</span><input type="number" min="0.1" max="10" step="0.1" value={draft.bollingerStdDev} onChange={(event) => update("bollingerStdDev", Number(event.target.value))} /></label></div>}
        {draft.kind === "MA Crossover" && draft.fastPeriod >= draft.slowPeriod && <div className="editor-warning">Slow SMA must be greater than Fast SMA.</div>}
        {!valid && <div className="editor-warning">Enter valid values for the selected strategy type before saving.</div>}
        <div className="editor-state"><span className="status-dot" /> Saving confirms valid parameters only. It does not enable execution or connect this strategy to the backtesting form.</div>
      </section>
    </div>
  </div>;
}
