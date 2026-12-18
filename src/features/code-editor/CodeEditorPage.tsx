import { useEffect, useMemo, useRef, useState } from "react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution";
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
      [/"([^"\\\\]|\\\\.)*"(?=\\s*:)/, "key"],
      [/"([^"\\\\]|\\\\.)*"/, "string"],
      [/-?(?:0|[1-9]\\d*)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?/, "number"],
      [/\\b(?:true|false|null)\\b/, "keyword"],
      [/[{}[\\]]/, "@brackets"],
      [/[,:]/, "delimiter"],
      [/\\s+/, "white"],
    ],
  },
});

import { Code2, Download, FileCode2, FilePlus2, FolderOpen, Trash2, Upload } from "lucide-react";

type SourceFile = { id: string; name: string; content: string; };
const STORAGE_KEY = "nerith.code-editor.files.v1";
const starterFile: SourceFile = {
  id: "starter-momentum",
  name: "momentum_strategy.py",
  content: `"""
NERITH ALGO — strategy research template

This file is an editable local draft.
It is NOT executed by NERITH and does NOT place orders.
Use Backtesting to test supported strategies against historical CSV data.
"""

from dataclasses import dataclass


@dataclass
class StrategyConfig:
    fast_period: int = 12
    slow_period: int = 26
    risk_fraction: float = 0.01


def calculate_signal(fast_sma: float, slow_sma: float) -> str:
    """Return a descriptive research signal, not an order instruction."""
    if fast_sma > slow_sma:
        return "bullish_condition"
    if fast_sma < slow_sma:
        return "bearish_condition"
    return "neutral"
`,
};

type MonacoEnvironment = { getWorker: (_workerId: string, _label: string) => Worker };
(self as typeof self & { MonacoEnvironment?: MonacoEnvironment }).MonacoEnvironment = {
  getWorker() {
    return new EditorWorker();
  },
};

function readFiles(): SourceFile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [starterFile];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [starterFile];
    const valid = parsed.filter((item): item is SourceFile =>
      !!item && typeof item === "object" &&
      typeof item.id === "string" && typeof item.name === "string" &&
      typeof item.content === "string" &&
      /^[\w.-]{1,64}\.(py|js|ts|json|txt)$/i.test(item.name)
    );
    return valid.length ? valid : [starterFile];
  } catch {
    return [starterFile];
  }
}

function languageFor(name: string): string {
  const extension = name.split(".").pop()?.toLowerCase();
  if (extension === "py") return "python";
  if (extension === "js") return "javascript";
  if (extension === "ts") return "typescript";
  if (extension === "json") return "json";
  return "plaintext";
}

function nextFileName(files: SourceFile[]): string {
  let index = 1;
  let candidate = "strategy.py";
  const names = new Set(files.map((file) => file.name.toLowerCase()));
  while (names.has(candidate.toLowerCase())) {
    index += 1;
    candidate = `strategy_${index}.py`;
  }
  return candidate;
}

export default function CodeEditorPage() {
  const [files, setFiles] = useState<SourceFile[]>(readFiles);
  const [activeId, setActiveId] = useState(files[0]?.id ?? starterFile.id);
  const [storageError, setStorageError] = useState("");
  const [editorReady, setEditorReady] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelsRef = useRef<Map<string, monaco.editor.ITextModel>>(new Map());
  const activeIdRef = useRef(activeId);

  const activeFile = useMemo(() => files.find((file) => file.id === activeId) ?? files[0] ?? null, [files, activeId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(files));
        setStorageError("");
      } catch {
        setStorageError("Could not save this workspace in browser storage.");
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [files]);

  useEffect(() => {
    if (!hostRef.current) return;
    const editor = monaco.editor.create(hostRef.current, {
      theme: "vs-dark",
      automaticLayout: true,
      fontSize: 13,
      fontFamily: "'DM Mono', 'SFMono-Regular', Consolas, monospace",
      lineHeight: 21,
      minimap: { enabled: false },
      lineNumbers: "on",
      roundedSelection: false,
      scrollBeyondLastLine: false,
      tabSize: 4,
      insertSpaces: true,
      wordWrap: "on",
      padding: { top: 14, bottom: 18 },
      renderLineHighlight: "line",
      readOnly: false,
    });
    editorRef.current = editor;
    const subscription = editor.onDidChangeModelContent(() => {
      const id = activeIdRef.current;
      const model = editor.getModel();
      if (!id || !model) return;
      const content = model.getValue();
      setFiles((current) => current.map((file) => file.id === id ? { ...file, content } : file));
    });
    setEditorReady(true);
    return () => {
      subscription.dispose();
      editor.dispose();
      modelsRef.current.forEach((model) => model.dispose());
      modelsRef.current.clear();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!activeFile || !editorRef.current) return;
    activeIdRef.current = activeFile.id;
    let model = modelsRef.current.get(activeFile.id);
    if (!model || model.isDisposed()) {
      model = monaco.editor.createModel(
        activeFile.content,
        languageFor(activeFile.name),
        monaco.Uri.parse(`inmemory://nerith/${encodeURIComponent(activeFile.id)}/${activeFile.name}`),
      );
      modelsRef.current.set(activeFile.id, model);
    } else if (model.getValue() !== activeFile.content) {
      model.setValue(activeFile.content);
    }
    editorRef.current.setModel(model);
    editorRef.current.focus();
  }, [activeFile?.id]);

  function createFile() {
    const name = nextFileName(files);
    const file = { id: crypto.randomUUID(), name, content: `# ${name}\n\n\ndef build_signal():\n    return "neutral"\n` };
    setFiles((current) => [...current, file]);
    setActiveId(file.id);
  }

  function deleteActiveFile() {
    if (!activeFile || files.length <= 1) return;
    const index = files.findIndex((file) => file.id === activeFile.id);
    const next = files[index - 1] ?? files[index + 1];
    modelsRef.current.get(activeFile.id)?.dispose();
    modelsRef.current.delete(activeFile.id);
    setFiles((current) => current.filter((file) => file.id !== activeFile.id));
    if (next) setActiveId(next.id);
  }

  function exportActiveFile() {
    if (!activeFile) return;
    const url = URL.createObjectURL(new Blob([activeFile.content], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = activeFile.name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importFile(file?: File) {
    if (!file) return;
    const name = file.name.trim();
    if (!/^[\w.-]{1,64}\.(py|js|ts|json|txt)$/i.test(name)) {
      setStorageError("Supported files: .py, .js, .ts, .json and .txt");
      return;
    }
    try {
      const content = await file.text();
      const existing = files.find((item) => item.name.toLowerCase() === name.toLowerCase());
      const imported = { id: existing?.id ?? crypto.randomUUID(), name, content };
      if (existing) modelsRef.current.get(existing.id)?.setValue(content);
      setFiles((current) => existing
        ? current.map((item) => item.id === existing.id ? imported : item)
        : [...current, imported]);
      setActiveId(imported.id);
      setStorageError("");
    } catch {
      setStorageError("The selected file could not be read.");
    }
  }

  return (
    <section className="code-editor-page" aria-label="Code editor workspace">
      <div className="code-editor-heading">
        <div>
          <div className="eyebrow"><Code2 size={13} /> STRATEGY DEVELOPMENT</div>
          <h1>Code Editor<span className="heading-period">.</span></h1>
          <p className="page-description">Write and organize strategy source files in your local workspace.</p>
        </div>
        <div className="code-editor-actions">
          <label className="secondary-button code-import-button">
            <Upload size={14} /> Import file
            <input aria-label="Import source file" type="file" accept=".py,.js,.ts,.json,.txt" onChange={(event) => {
              void importFile(event.target.files?.[0]);
              event.currentTarget.value = "";
            }} />
          </label>
          <button className="secondary-button" onClick={exportActiveFile} disabled={!activeFile}><Download size={14} /> Export</button>
          <button className="primary-button" onClick={createFile}><FilePlus2 size={15} /> New file</button>
        </div>
      </div>

      <div className="code-editor-notice">
        <span className="code-notice-dot" />
        <span>Local editor only — source files are not executed and no orders are sent.</span>
        <span className="code-notice-storage">Saved in this browser</span>
      </div>

      <div className="code-workbench">
        <aside className="code-explorer">
          <div className="code-explorer-title"><span>EXPLORER</span><FolderOpen size={14} /></div>
          <div className="code-explorer-root">NERITH WORKSPACE</div>
          <div className="code-file-list">
            {files.map((file) => (
              <button key={file.id} className={`code-file-item ${file.id === activeFile?.id ? "active" : ""}`} onClick={() => setActiveId(file.id)}>
                <FileCode2 size={14} /><span>{file.name}</span>
              </button>
            ))}
          </div>
          <div className="code-explorer-footer">{files.length} {files.length === 1 ? "file" : "files"}</div>
        </aside>

        <div className="code-editor-main">
          <div className="code-tabs" role="tablist" aria-label="Open source files">
            {files.map((file) => (
              <button key={file.id} role="tab" aria-selected={file.id === activeFile?.id} className={file.id === activeFile?.id ? "active" : ""} onClick={() => setActiveId(file.id)}>
                <FileCode2 size={13} />{file.name}
              </button>
            ))}
            <span className="code-tabs-spacer" />
            <button className="code-icon-action" aria-label="Delete active file" title="Delete active file" onClick={deleteActiveFile} disabled={files.length <= 1}><Trash2 size={14} /></button>
          </div>
          <div className="code-editor-host" ref={hostRef} aria-label="Source code editor" />
          {!editorReady && <div className="code-editor-loading">Preparing editor…</div>}
          {!activeFile && <div className="code-editor-empty">Create or import a source file to begin.</div>}
          <div className="code-statusbar">
            <span>{activeFile ? languageFor(activeFile.name).toUpperCase() : "NO FILE"}</span>
            <span>UTF-8</span><span>SPACES: 4</span><span className="code-status-spacer" />
            <span>LOCAL DRAFT · NOT EXECUTED</span>
          </div>
        </div>
      </div>
      {storageError && <p className="code-editor-error" role="alert">{storageError}</p>}
      <p className="code-editor-footnote">The editor is a source-code workspace. It does not provide investment recommendations, connect to exchanges, run user code, or execute trades.</p>
    </section>
  );
}
