import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Bot, CheckCircle2, CircleAlert, LoaderCircle, Play, RefreshCw, ShieldCheck } from "lucide-react";

type AgentCheck = { check: string; success: boolean; exitCode: number | null; output: string };
type AgentResult = { model: string; finalText: string; changedFiles: string[]; checks: AgentCheck[] };
type ChatLine = { role: "user" | "assistant" | "system"; text: string };

export default function AgentPage() {
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const [allowEdits, setAllowEdits] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [running, setRunning] = useState(false);
  const [providerStatus, setProviderStatus] = useState("Checking local Ollama…");
  const [error, setError] = useState("");
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [result, setResult] = useState<AgentResult | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);

  const loadModels = useCallback(async () => {
    setLoadingModels(true);
    setError("");
    try {
      const available = await invoke<string[]>("agent_list_models");
      setModels(available);
      setModel((current) => current && available.includes(current) ? current : available[0] ?? "");
      setProviderStatus(available.length + " local model" + (available.length === 1 ? "" : "s") + " available");
    } catch (cause) {
      setModels([]);
      setProviderStatus("Ollama is not reachable");
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingModels(false);
    }
  }, []);

  useEffect(() => { void loadModels(); }, [loadModels]);
  useEffect(() => {
    transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight, behavior: "smooth" });
  }, [lines]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (running || !prompt.trim() || !model) return;
    const task = prompt.trim();
    setPrompt("");
    setError("");
    setResult(null);
    setLines([{ role: "user", text: task }]);
    setRunning(true);

    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ text: string }>("nerith-agent-message", (event) => {
        setLines((current) => {
          const last = current[current.length - 1];
          if (last?.role === "assistant") {
            return [...current.slice(0, -1), { ...last, text: last.text + event.payload.text }];
          }
          return [...current, { role: "assistant", text: event.payload.text }];
        });
      });
      const response = await invoke<AgentResult>("agent_run_task", {
        request: { prompt: task, model, allowEdits },
      });
      setResult(response);
      if (!response.finalText.trim()) {
        setLines((current) => [...current, { role: "system", text: "The agent finished without a final text response." }]);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      setLines((current) => [...current, { role: "system", text: "Agent stopped: " + message }]);
    } finally {
      unlisten?.();
      setRunning(false);
    }
  };

  return (
    <div className="agent-workspace">
      <div className="page-heading"><div><div className="eyebrow">ENGINEERING WORKSPACE</div><h1>AI Agent</h1><p className="page-description">A local coding agent that can inspect a project, make controlled edits, and run checks.</p></div></div>

      <section className="agent-provider panel">
        <div className="agent-provider-copy"><div className="agent-provider-icon"><Bot size={19} /></div><div><strong>Ollama · local inference</strong><span>{providerStatus}</span></div></div>
        <button className="agent-refresh" type="button" onClick={() => void loadModels()} disabled={loadingModels || running}>
          {loadingModels ? <LoaderCircle size={15} className="agent-spin" /> : <RefreshCw size={15} />} Refresh models
        </button>
      </section>

      <section className="agent-setup panel">
        <label className="agent-field"><span>Installed model</span>
          <select value={model} onChange={(event) => setModel(event.target.value)} disabled={running || models.length === 0}>
            {models.length === 0 && <option value="">No local models found</option>}
            {models.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className={"agent-edit-permission " + (allowEdits ? "enabled" : "")}>
          <input type="checkbox" checked={allowEdits} onChange={(event) => setAllowEdits(event.target.checked)} disabled={running} />
          <span className="agent-permission-icon"><ShieldCheck size={18} /></span>
          <span><strong>Allow file edits</strong><small>Off by default. When enabled, the agent can create or replace workspace files after checking their current SHA-256. It cannot delete files or run arbitrary shell commands. Validation commands execute with your desktop user permissions; use only trusted workspaces.</small></span>
        </label>
      </section>

      <section className="agent-conversation panel">
        <div className="agent-conversation-head"><div><strong>Task session</strong><span>Up to 12 model turns per task</span></div>
          {running && <span className="agent-running"><LoaderCircle size={14} className="agent-spin" /> Working</span>}
        </div>
        <div className="agent-transcript" ref={transcriptRef}>
          {lines.length === 0 ? <div className="agent-empty"><Bot size={28} /><strong>Give the agent a concrete engineering task</strong><p>Each task starts with a fresh model context. It inspects the workspace, plans a small change, uses restricted tools, and runs relevant checks.</p></div> :
            lines.map((line, index) => <div className={"agent-message " + line.role} key={String(index) + "-" + line.role}><span>{line.role === "user" ? "YOU" : line.role === "assistant" ? "NERITH AGENT" : "SYSTEM"}</span><p>{line.text}</p></div>)}
        </div>
        <form className="agent-composer" onSubmit={submit}>
          <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe the change, expected behavior, and how to verify it…" rows={4} maxLength={12000} disabled={running || !model} />
          <div className="agent-composer-footer"><span>{allowEdits ? "File edits enabled for this task" : "Read-only mode"} · {prompt.length.toLocaleString()} / 12,000</span>
            <button type="submit" disabled={running || !model || !prompt.trim()}>{running ? <LoaderCircle size={16} className="agent-spin" /> : <Play size={15} />}{running ? "Working…" : "Run task"}</button>
          </div>
        </form>
      </section>

      {error && <div className="agent-error"><CircleAlert size={16} /><span>{error}</span></div>}

      {result && <section className="agent-result panel">
        <div className="agent-result-heading"><CheckCircle2 size={18} /><strong>Task report</strong><span>{result.model}</span></div>
        <div className="agent-result-group"><h3>Agent summary</h3><p>{result.finalText}</p></div>
        {result.changedFiles.length > 0 && <div className="agent-result-group"><h3>Changed files</h3><ul>{result.changedFiles.map((path) => <li key={path}><code>{path}</code></li>)}</ul></div>}
        <div className="agent-result-group"><h3>Validation runs</h3>
          {result.checks.length === 0 ? <p>No validation command was run.</p> : result.checks.map((check, index) =>
            <details className="agent-check" key={check.check + "-" + index}><summary><span className={check.success ? "success" : "failure"}>{check.success ? <CheckCircle2 size={15} /> : <CircleAlert size={15} />}</span><strong>{check.check}</strong><small>{check.success ? "Passed" : "Failed · exit " + (check.exitCode ?? "unknown")}</small></summary><pre>{check.output || "No output"}</pre></details>
          )}
        </div>
      </section>}
    </div>
  );
}
