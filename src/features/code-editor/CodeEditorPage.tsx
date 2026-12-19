import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import TypeScriptWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import "monaco-editor/esm/vs/language/typescript/monaco.contribution";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { AlertCircle, Bug, Code2, Command, FileCode2, FilePlus2, FolderOpen, FolderPlus, GitBranch, PanelBottom, RefreshCw, Search, Save, Upload, Download, X } from "lucide-react";

const TerminalPanel = lazy(() => import("./TerminalPanel"));

monaco.languages.register({
  id: "json",
  extensions: [".json"],
  aliases: ["JSON", "json"],
  mimetypes: ["application/json"],
});
monaco.languages.setMonarchTokensProvider("json", {
  brackets: [
    { open: "{", close: "}", token: "delimiter.curly" },
    { open: "[", close: "]", token: "delimiter.square" },
  ],
  tokenizer: {
    root: [
      [/"([^"\\]|\\.)*"(?=\s*:)/, "key"],
      [/"([^"\\]|\\.)*"/, "string"],
      [/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "keyword"],
      [/[{}\[\]]/, "@brackets"],
      [/[,:]/, "delimiter"],
      [/\s+/, "white"],
    ],
  },
});

type Entry = { path: string; name: string; kind: "file" | "directory"; size: number };
type Doc = { path: string; name: string; content: string; dirty: boolean };
type Match = { path: string; lineNumber: number; line: string };
type GitChange = { path: string; status: string; staged: boolean };
type GitStatus = { isRepo: boolean; branch: string | null; changes: GitChange[] };
type IdeProblem = { path: string; marker: monaco.editor.IMarker };
const KEY = "nerith.ide.documents.v3";
const LEGACY_KEY = "nerith.code-editor.files.v1";
const starter: Doc = { path: "momentum_strategy.py", name: "momentum_strategy.py", content: ["# NERITH strategy workspace", "", "def signal(fast_sma: float, slow_sma: float) -> str:", "    if fast_sma > slow_sma:", "        return 'bullish_condition'", "    if fast_sma < slow_sma:", "        return 'bearish_condition'", "    return 'neutral'", ""].join(String.fromCharCode(10)), dirty: false };
type MonacoEnvironment = { getWorker: (_id: string, _label: string) => Worker };
(self as typeof self & { MonacoEnvironment?: MonacoEnvironment }).MonacoEnvironment = { getWorker: (_id, label) => label === "typescript" || label === "javascript" ? new TypeScriptWorker() : new EditorWorker() };

monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
monaco.languages.typescript.typescriptDefaults.setCompilerOptions({ target: monaco.languages.typescript.ScriptTarget.ES2020, module: monaco.languages.typescript.ModuleKind.ESNext, moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs, allowNonTsExtensions: true, strict: true, jsx: monaco.languages.typescript.JsxEmit.ReactJSX });
monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
monaco.languages.typescript.javascriptDefaults.setCompilerOptions({ target: monaco.languages.typescript.ScriptTarget.ES2020, allowNonTsExtensions: true, checkJs: true });

function loadLocal(): Doc[] {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY);
    if (!raw) return [starter];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [starter];
    const migrated = value.flatMap((item): Doc[] => {
      if (!item || typeof item !== "object" || typeof item.name !== "string" || typeof item.content !== "string") return [];
      if (typeof item.path === "string") return [{ path: item.path, name: item.name, content: item.content, dirty: false }];
      if (typeof item.id === "string") return [{ path: item.name, name: item.name, content: item.content, dirty: false }];
      return [];
    });
    return migrated.length ? migrated : [starter];
  } catch { return [starter]; }
}
function language(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase();
  const map: Record<string, string> = { py: "python", js: "javascript", ts: "typescript", tsx: "typescript", jsx: "javascript", json: "json", html: "html", css: "css", md: "markdown", rs: "rust", sql: "sql", yaml: "yaml", yml: "yaml" };
  return map[ext ?? ""] ?? "plaintext";
}

export default function CodeEditorPage() {
  const native = useMemo(() => isTauri(), []);
  const [local, setLocal] = useState<Doc[]>(loadLocal);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [tree, setTree] = useState<Entry[]>([]);
  const [root, setRoot] = useState("");
  const [active, setActive] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showExplorer, setShowExplorer] = useState(true);
  const [showPanel, setShowPanel] = useState(true);
  const [panelTab, setPanelTab] = useState("OUTPUT");
  const [terminalInitialized, setTerminalInitialized] = useState(false);
  const [palette, setPalette] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matches, setMatches] = useState<Match[]>([]);
  const [problems, setProblems] = useState<IdeProblem[]>([]);
  const [git, setGit] = useState<GitStatus>({ isRepo: false, branch: null, changes: [] });
  const [gitLoading, setGitLoading] = useState(false);
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState("");
  const [logs, setLogs] = useState<string[]>(["NERITH IDE ready"]);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const models = useRef(new Map<string, monaco.editor.ITextModel>());
  const activeRef = useRef(active);
  const fileInput = useRef<HTMLInputElement>(null);
  const opened = native ? docs : local;
  const current = opened.find((file) => file.path === active) ?? null;
  const dirty = opened.filter((file) => file.dirty).length;
  const gitByPath = useMemo(() => new Map(git.changes.map((change) => [change.path.replace(/\\/g, "/"), change])), [git]);

  const refreshGitStatus = useCallback(async () => {
    if (!native) { setGit({ isRepo: false, branch: null, changes: [] }); return; }
    setGitLoading(true);
    try { setGit(await invoke<GitStatus>("git_status")); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setGitLoading(false); }
  }, [native]);

  useEffect(() => { if (native && root) void refreshGitStatus(); else setGit({ isRepo: false, branch: null, changes: [] }); }, [native, root, refreshGitStatus]);

  const refresh = useCallback(async () => {
    if (!native) return;
    try { setTree(await invoke<Entry[]>("list_workspace_files")); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [native]);

  useEffect(() => {
    if (!native) return;
    let cancelled = false;
    invoke<string | null>("workspace_root_path").then(async (path) => {
      if (!path || cancelled) return;
      setRoot(path);
      const files = await invoke<Entry[]>("list_workspace_files");
      if (!cancelled) setTree(files);
    }).catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [native]);

  useEffect(() => {
    if (native) return;
    try { localStorage.setItem(KEY, JSON.stringify(local.map(({ dirty: _dirty, ...file }) => file))); }
    catch { setError("Browser storage is full. Export important files before closing this page."); }
  }, [native, local]);

  useEffect(() => {
    if (!host.current) return;
    const instance = monaco.editor.create(host.current, {
      theme: "vs-dark", automaticLayout: true, fontSize: 13,
      fontFamily: "'SFMono-Regular', Consolas, monospace", lineHeight: 21,
      minimap: { enabled: true }, lineNumbers: "on", tabSize: 4,
      insertSpaces: true, wordWrap: "off", scrollBeyondLastLine: false,
      bracketPairColorization: { enabled: true }, folding: true,
      stickyScroll: { enabled: true }, smoothScrolling: true,
      padding: { top: 14, bottom: 18 }
    });
    editor.current = instance;
    const markersSubscription = monaco.editor.onDidChangeMarkers((uris) => {
      const next = uris.flatMap((uri) => {
        const path = [...models.current.entries()].find(([, model]) => model.uri.toString() === uri.toString())?.[0];
        if (!path) return [];
        return monaco.editor.getModelMarkers({ resource: uri }).filter((marker) => marker.severity === monaco.MarkerSeverity.Error || marker.severity === monaco.MarkerSeverity.Warning).map((marker) => ({ path, marker }));
      });
      setProblems((current) => {
        const updated = new Map(current.map((item) => [item.path + ":" + item.marker.startLineNumber + ":" + item.marker.message, item]));
        for (const item of next) updated.set(item.path + ":" + item.marker.startLineNumber + ":" + item.marker.message, item);
        const changedPaths = new Set(uris.map((uri) => [...models.current.entries()].find(([, model]) => model.uri.toString() === uri.toString())?.[0]).filter(Boolean));
        return [...updated.values()].filter((item) => !changedPaths.has(item.path) || next.some((candidate) => candidate.path === item.path && candidate.marker.startLineNumber === item.marker.startLineNumber && candidate.marker.message === item.marker.message));
      });
    });
    const subscription = instance.onDidChangeModelContent(() => {
      const path = activeRef.current;
      const model = instance.getModel();
      if (!path || !model) return;
      const update = (items: Doc[]) => items.map((file) => file.path === path ? { ...file, content: model.getValue(), dirty: true } : file);
      if (native) setDocs(update); else setLocal(update);
    });
    return () => {
      subscription.dispose(); markersSubscription.dispose(); instance.dispose();
      models.current.forEach((model) => model.dispose()); models.current.clear();
      editor.current = null;
    };
  }, [native]);

  useEffect(() => {
    if (!current || !editor.current) return;
    activeRef.current = current.path;
    let model = models.current.get(current.path);
    if (!model || model.isDisposed()) {
      model = monaco.editor.createModel(current.content, language(current.name), monaco.Uri.parse("inmemory://nerith/" + encodeURIComponent(current.path)));
      models.current.set(current.path, model);
    }
    editor.current.setModel(model);
    editor.current.focus();
  }, [current?.path]);

  const openFolder = useCallback(async () => {
    if (!native) { setStatus("Open a folder in the native desktop application for filesystem access."); return; }
    if (dirty > 0 && !window.confirm(`Discard ${dirty} unsaved file(s) and open another workspace?`)) return;
    try {
      const path = await invoke<string | null>("open_workspace");
      if (!path) return;
      models.current.forEach((model) => model.dispose()); models.current.clear();
      setRoot(path); setDocs([]); setActive(""); setExpanded(new Set());
      setTree(await invoke<Entry[]>("list_workspace_files"));
      setStatus("Workspace opened"); setError("");
      setLogs((items) => [...items, "Opened workspace: " + path].slice(-100));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [native, dirty]);

  const openFile = useCallback(async (path: string) => {
    if (opened.some((file) => file.path === path)) { setActive(path); setQuickOpen(false); return; }
    try {
      const content = native ? await invoke<string>("read_workspace_file", { path }) : local.find((file) => file.path === path)?.content ?? "";
      const name = tree.find((file) => file.path === path)?.name ?? path.split("/").pop() ?? path;
      const doc = { path, name, content, dirty: false };
      if (native) setDocs((items) => [...items, doc]); else setLocal((items) => items.some((x) => x.path === path) ? items : [...items, doc]);
      setActive(path); setQuickOpen(false); setStatus("Opened " + name); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [native, local, opened, tree]);

  const save = useCallback(async (path = active) => {
    const doc = opened.find((file) => file.path === path);
    if (!doc) return;
    try {
      const content = models.current.get(path)?.getValue() ?? doc.content;
      if (native) await invoke("write_workspace_file", { path, content });
      const update = (items: Doc[]) => items.map((file) => file.path === path ? { ...file, content, dirty: false } : file);
      if (native) setDocs(update); else setLocal(update);
      setStatus("Saved " + doc.name); setError("");
      setLogs((items) => [...items, "Saved " + path].slice(-100));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [active, opened, native]);

  const createFile = useCallback(async () => {
    const existing = new Set((native ? tree : local).map((file) => file.path.toLowerCase()));
    let suggested = "strategy.py";
    let suffix = 2;
    while (existing.has(suggested.toLowerCase())) suggested = "strategy_" + suffix++ + ".py";
    const path = window.prompt("New file path relative to the workspace", suggested);
    if (!path?.trim()) return;
    try {
      if (native) { await invoke("create_workspace_file", { path: path.trim() }); await refresh(); }
      const doc = { path: path.trim(), name: path.trim().split("/").pop() ?? path.trim(), content: "", dirty: false };
      if (native) setDocs((items) => [...items, doc]); else setLocal((items) => [...items, doc]);
      setActive(doc.path); setStatus("Created " + doc.path); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [native, refresh, tree, local]);

  const createFolder = useCallback(async () => {
    if (!native) { setStatus("Folder management requires the desktop application."); return; }
    const path = window.prompt("New folder path relative to the workspace", "src");
    if (!path?.trim()) return;
    try { await invoke("create_workspace_directory", { path: path.trim() }); await refresh(); setStatus("Folder created"); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [native, refresh]);

  const renameFile = useCallback(async () => {
    if (!native || !current) return;
    const path = window.prompt("Rename to (workspace-relative path)", current.path);
    if (!path?.trim() || path.trim() === current.path) return;
    try {
      await invoke("rename_workspace_entry", { path: current.path, newPath: path.trim() });
      const nextName = path.trim().split("/").pop() ?? path.trim();
      setDocs((items) => items.map((file) => file.path === current.path ? { ...file, path: path.trim(), name: nextName } : file));
      const model = models.current.get(current.path);
      if (model) { models.current.delete(current.path); models.current.set(path.trim(), model); }
      setActive(path.trim()); await refresh(); setStatus("Renamed " + nextName); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [native, current, refresh]);

  const deleteFile = useCallback(async () => {
    if (!native || !current) return;
    const warning = current.dirty
      ? "Permanently delete " + current.path + "? Unsaved changes will be lost."
      : "Permanently delete " + current.path + "?";
    if (!window.confirm(warning)) return;
    try {
      await invoke("delete_workspace_entry", { path: current.path });
      models.current.get(current.path)?.dispose(); models.current.delete(current.path);
      const remaining = docs.filter((file) => file.path !== current.path);
      setDocs(remaining);
      setActive(remaining[remaining.length - 1]?.path ?? ""); await refresh(); setStatus("File deleted"); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [native, current, refresh, docs]);

  const search = useCallback(async () => {
    if (!query.trim()) return;
    try {
      let result: Match[];
      if (native) result = await invoke<Match[]>("search_workspace", { query, caseSensitive });
      else result = local.flatMap((file) => file.content.split(String.fromCharCode(10)).flatMap((line, index) => {
        const a = caseSensitive ? line : line.toLowerCase();
        const b = caseSensitive ? query : query.toLowerCase();
        return a.includes(b) ? [{ path: file.path, lineNumber: index + 1, line }] : [];
      })).slice(0, 500);
      setMatches(result); setPanelTab("SEARCH"); setShowPanel(true); setSearchOpen(false); setStatus("Search completed"); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [native, query, caseSensitive, local]);

  const exportFile = useCallback(() => {
    if (!current) return;
    const url = URL.createObjectURL(new Blob([current.content], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = current.name; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [current]);

  const importFile = useCallback(async (file?: File) => {
    if (!file) return;
    try {
      const exists = native
        ? tree.some((entry) => entry.path === file.name)
        : local.some((entry) => entry.path === file.name);
      if (exists && !window.confirm(`Replace the existing ${file.name} in this workspace?`)) return;
      const doc = { path: file.name, name: file.name, content: await file.text(), dirty: true };
      if (native) setDocs((items) => [...items.filter((item) => item.path !== doc.path), doc]);
      else setLocal((items) => [...items.filter((item) => item.path !== doc.path), doc]);
      setActive(doc.path);
      setStatus("Imported as unsaved draft");
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not import this file.");
    }
  }, [native, tree, local]);

  const commands = [
    { label: "Open Folder", run: openFolder },
    { label: "New File", run: createFile },
    { label: "New Folder", run: createFolder },
    { label: "Save File", run: () => save() },
    { label: "Save All", run: async () => { for (const file of opened) if (file.dirty) await save(file.path); } },
    { label: "Search in Workspace", run: () => setSearchOpen(true) },
    { label: "Open Terminal", run: () => { setShowPanel(true); setPanelTab("TERMINAL"); setTerminalInitialized(true); } },
    { label: "Rename Active File", run: renameFile },
    { label: "Delete Active File", run: deleteFile },
    { label: "Toggle Explorer", run: () => setShowExplorer((v) => !v) },
    { label: "Toggle Bottom Panel", run: () => setShowPanel((v) => !v) }
  ];

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "s") { event.preventDefault(); void save(); }
      else if (mod && event.shiftKey && event.key.toLowerCase() === "p") { event.preventDefault(); setPalette(true); }
      else if (mod && event.key.toLowerCase() === "p") { event.preventDefault(); setQuickOpen(true); }
      else if (mod && event.shiftKey && event.key.toLowerCase() === "f") { event.preventDefault(); setSearchOpen(true); }
      else if (mod && event.key.toLowerCase() === "b") { event.preventDefault(); setShowExplorer((v) => !v); }
      else if (event.ctrlKey && event.code === "Backquote") {
        event.preventDefault();
        setShowPanel((visible) => {
          if (!visible) {
            setPanelTab("TERMINAL");
            setTerminalInitialized(true);
          }
          return !visible;
        });
      }
      else if (event.key === "Escape") { setPalette(false); setQuickOpen(false); setSearchOpen(false); }
      else if (event.key === "F2") { event.preventDefault(); void renameFile(); }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [save, renameFile]);

  const visible = tree.filter((entry) => entry.path.split("/").slice(0, -1).every((_, index, parents) => expanded.has(parents.slice(0, index + 1).join("/"))));

  return <section className="code-editor-page nerith-ide" aria-label="Code editor workspace">
    <div className="code-editor-heading">
      <div><div className="eyebrow"><Code2 size={13} /> CODE WORKSPACE</div><h1>Code Editor</h1><p className="page-description">A project workspace for building and validating NERITH strategies.</p></div>
      <div className="code-editor-actions">
        <button className="secondary-button" onClick={openFolder}><FolderOpen size={14} /> Open Folder</button>
        <button className="secondary-button" onClick={() => fileInput.current?.click()}><Upload size={14} /> Import</button>
        <input ref={fileInput} hidden type="file" onChange={(event) => { void importFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />
        <button className="secondary-button" onClick={exportFile} disabled={!current}><Download size={14} /> Export</button>
        <button className="primary-button" onClick={() => void save()} disabled={!current}><Save size={14} /> Save</button>
      </div>
    </div>
    <div className="ide-notice"><span className={native ? "ide-runtime-dot native" : "ide-runtime-dot"} /><strong>{native ? "NATIVE DESKTOP WORKSPACE" : "BROWSER PREVIEW · LOCAL DRAFT · NOT EXECUTED"}</strong><span className="ide-root-label">{root || (native ? "No folder opened" : "Browser storage")}</span><span>{dirty ? dirty + " unsaved" : "All saved"}</span></div>
    <div className={"ide-workbench" + (showExplorer ? "" : " explorer-hidden")}>
      {showExplorer && <aside className="ide-sidebar">
        <div className="ide-activity-bar">
          <button className="active" title="Explorer"><FolderOpen size={17} /></button>
          <button title="Search" onClick={() => setSearchOpen(true)}><Search size={17} /></button>
          <button title="Source control" onClick={() => { setPanelTab("SOURCE CONTROL"); setShowPanel(true); void refreshGitStatus(); }}><GitBranch size={17} /></button>
          <button title="Run and debug" onClick={() => setStatus("Debugger integration is a later IDE milestone.")}><Bug size={17} /></button>
        </div>
        <div className="ide-explorer">
          <div className="ide-sidebar-title"><span>EXPLORER</span><div><button title="New file" onClick={() => void createFile()}><FilePlus2 size={14} /></button><button title="New folder" onClick={() => void createFolder()}><FolderPlus size={14} /></button><button title="Refresh" onClick={() => void refresh()}><RefreshCw size={13} /></button></div></div>
          <div className="ide-tree-root">{root ? root.split("/").pop() : "NERITH WORKSPACE"}</div>
          {native && !root && <div className="ide-empty-explorer"><FolderOpen size={21} /><span>Open a folder to work with project files.</span><button onClick={openFolder}>Open Folder</button></div>}
          {!native && <div className="ide-local-hint">Browser drafts are local. Native project folders are available in the desktop app.</div>}
          <div className="ide-tree">{visible.map((entry) => { const change = gitByPath.get(entry.path.replace(/\\/g, "/")); return <button key={entry.path} className={"ide-tree-row " + entry.kind + (entry.path === active ? " active" : "") + (change ? " git-" + change.status : "")} style={{ paddingLeft: 9 + (entry.path.split("/").length - 1) * 13 }} onClick={() => {
            if (entry.kind === "directory") setExpanded((items) => { const next = new Set(items); if (next.has(entry.path)) next.delete(entry.path); else next.add(entry.path); return next; });
            else void openFile(entry.path);
          }}>{entry.kind === "directory" ? <span>{expanded.has(entry.path) ? "⌄" : "›"}</span> : <FileCode2 size={13} />}<span>{entry.name}</span>{change && <i className="ide-git-badge" title={change.status}>{change.status === "modified" ? "M" : change.status === "added" ? "A" : change.status === "deleted" ? "D" : change.status === "renamed" ? "R" : change.status === "conflict" ? "!" : "U"}</i>}</button>; })}</div>
          <div className="ide-sidebar-footer">{tree.length} items · {opened.length} open tabs</div>
        </div>
      </aside>}
      <main className="ide-main">
        <div className="ide-tabbar"><div className="ide-tabs">{opened.map((file) => <button key={file.path} role="tab" aria-selected={file.path === active} className={"ide-tab" + (file.path === active ? " active" : "")} onClick={() => setActive(file.path)}><FileCode2 size={13} /><span>{file.name}</span>{file.dirty && <i className="ide-dirty-dot" />}<span className="ide-close-tab" onClick={(event) => {
          event.stopPropagation();
          if (file.dirty && !window.confirm("Discard unsaved changes in " + file.name + "?")) return;
          models.current.get(file.path)?.dispose(); models.current.delete(file.path);
          const next = opened.filter((item) => item.path !== file.path);
          if (native) setDocs(next); else setLocal(next);
          if (active === file.path) setActive(next[next.length - 1]?.path ?? "");
        }}><X size={12} /></span></button>)}</div><div className="ide-tab-tools"><button title="Command palette" onClick={() => setPalette(true)}><Command size={15} /></button><button title="Toggle panel" onClick={() => setShowPanel((v) => !v)}><PanelBottom size={15} /></button></div></div>
        <div className="ide-editor-host" ref={host} style={{ display: current ? "block" : "none" }} aria-label="Source code editor" />{!current && <div className="ide-welcome"><div className="ide-welcome-mark">N</div><h2>NERITH <span>DEVELOPMENT ENVIRONMENT</span></h2><p>Open a project folder or create a source file to begin.</p><div className="ide-welcome-actions"><button onClick={openFolder}><FolderOpen size={15} /> Open Folder</button><button onClick={() => void createFile()}><FilePlus2 size={15} /> New File</button></div><div className="ide-shortcuts"><span>⌘ P Quick Open</span><span>⇧ ⌘ P Command Palette</span><span>⌘ S Save</span></div></div>}
        <section className={"ide-bottom-panel" + (showPanel ? "" : " is-hidden")}><div className="ide-panel-tabs">{["PROBLEMS", "OUTPUT", "TERMINAL", "SEARCH", "SOURCE CONTROL"].map((tab) => <button key={tab} className={panelTab === tab ? "active" : ""} onClick={() => { setPanelTab(tab); if (tab === "TERMINAL") setTerminalInitialized(true); }}>{tab}{tab === "PROBLEMS" && <small>{problems.length}</small>}</button>)}<span /><button title="Close panel" onClick={() => setShowPanel(false)}><X size={13} /></button></div><div className={"ide-panel-content" + (panelTab === "TERMINAL" ? " terminal-active" : "")}>
          {panelTab === "PROBLEMS" && (problems.length ? problems.map((problem, index) => <button key={problem.path + ":" + problem.marker.startLineNumber + ":" + index} className="ide-problem-row" onClick={() => { void openFile(problem.path).then(() => { window.setTimeout(() => { editor.current?.revealLineInCenter(problem.marker.startLineNumber); editor.current?.setPosition({ lineNumber: problem.marker.startLineNumber, column: problem.marker.startColumn }); editor.current?.focus(); }, 40); }); }}><span className={problem.marker.severity === monaco.MarkerSeverity.Error ? "problem-error" : "problem-warning"}>{problem.marker.severity === monaco.MarkerSeverity.Error ? "ERROR" : "WARNING"}</span><b>{problem.path}:{problem.marker.startLineNumber}</b><span>{problem.marker.message}</span></button>) : <div className="ide-panel-empty"><AlertCircle size={15} /> No diagnostics in open files. JavaScript and TypeScript syntax/type diagnostics are active; other languages need a configured language server.</div>)}
          {panelTab === "OUTPUT" && logs.slice(-8).map((line, index) => <div key={index} className="ide-output-line">{line}</div>)}
          <div className="ide-terminal-container" style={{ display: panelTab === "TERMINAL" ? "block" : "none" }}>{terminalInitialized && <Suspense fallback={<div className="ide-panel-empty">Loading terminal…</div>}><TerminalPanel native={native} root={root} visible={showPanel && panelTab === "TERMINAL"} /></Suspense>}</div>
          {panelTab === "SEARCH" && (matches.length ? matches.map((match, index) => <button key={index} className="ide-match" onClick={() => void openFile(match.path)}><b>{match.path}:{match.lineNumber}</b><span>{match.line.trim()}</span></button>) : <div className="ide-panel-empty"><Search size={15} /> Run a workspace search to see matches.</div>)}
          {panelTab === "SOURCE CONTROL" && <div className="ide-source-control"><div className="ide-source-head"><span><GitBranch size={13}/>{git.branch ?? (git.isRepo ? "detached HEAD" : "No repository")}</span><button onClick={() => void refreshGitStatus()} disabled={gitLoading}><RefreshCw size={13}/>{gitLoading ? "Refreshing…" : "Refresh"}</button></div>{!native ? <div className="ide-panel-empty">Git status is available in the native desktop workspace.</div> : !git.isRepo ? <div className="ide-panel-empty">This workspace is not inside a Git repository.</div> : git.changes.length ? git.changes.map(change => <button key={change.path} className={"ide-git-change git-" + change.status} onClick={() => void openFile(change.path)}><span className="ide-git-status-letter">{change.status === "modified" ? "M" : change.status === "added" ? "A" : change.status === "deleted" ? "D" : change.status === "renamed" ? "R" : change.status === "conflict" ? "!" : "U"}</span><span>{change.path}</span>{change.staged && <small>STAGED</small>}</button>) : <div className="ide-panel-empty">Working tree clean.</div>}</div>}
        </div></section>
        <div className="ide-statusbar"><span><GitBranch size={12} /> {root ? "workspace" : "no folder"}</span><span>{current ? language(current.name).toUpperCase() : "NO FILE"}</span><span>UTF-8</span><span>SPACES: 4</span><span className="ide-status-spacer" /><span>{status}</span><span>{current ? current.content.split(String.fromCharCode(10)).length + " lines" : "NERITH ALGO"}</span></div>
      </main>
    </div>
    {error && <div className="ide-error" role="alert"><AlertCircle size={14} />{error}<button onClick={() => setError("")}><X size={13} /></button></div>}
    {(palette || quickOpen || searchOpen) && <div className="ide-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) { setPalette(false); setQuickOpen(false); setSearchOpen(false); } }}>
      <div className="ide-dialog"><div className="ide-dialog-input"><Search size={16} /><input autoFocus placeholder={searchOpen ? "Search in workspace..." : palette ? "Type a command..." : "Go to file..."} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
        if (event.key === "Escape") { setPalette(false); setQuickOpen(false); setSearchOpen(false); }
        if (event.key === "Enter") {
          if (searchOpen) void search();
          else if (palette) { const command = commands.find((item) => item.label.toLowerCase().includes(query.toLowerCase())); if (command) { void command.run(); setPalette(false); setQuery(""); } }
          else { const file = tree.find((item) => item.kind === "file" && item.path.toLowerCase().includes(query.toLowerCase())); if (file) void openFile(file.path); }
        }
      }} /><kbd>ESC</kbd></div><div className="ide-dialog-list">
        {searchOpen ? <div className="ide-search-options"><label><input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} /> Match case</label><button onClick={() => void search()}>Search workspace ↵</button></div>
          : palette ? commands.filter((item) => item.label.toLowerCase().includes(query.toLowerCase())).map((item) => <button key={item.label} onClick={() => { void item.run(); setPalette(false); setQuery(""); }}>{item.label}</button>)
          : tree.filter((item) => item.kind === "file" && item.path.toLowerCase().includes(query.toLowerCase())).slice(0, 30).map((item) => <button key={item.path} onClick={() => void openFile(item.path)}><FileCode2 size={14} />{item.path}</button>)}
      </div></div>
    </div>}
  </section>;
}
