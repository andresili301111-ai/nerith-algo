import { useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { python } from "@codemirror/lang-python";
import { oneDark } from "@codemirror/theme-one-dark";
import { bracketMatching } from "@codemirror/language";
import { AlertCircle, Check, Code2, FileCode2, FilePlus2, Save, ShieldAlert, Trash2 } from "lucide-react";

type CodeFile = { id: string; name: string; content: string; updatedAt: number };
const STORAGE_KEY = "nerith-code-editor-files-v1";
const starterCode = `# NERITH ALGO — Python strategy template
# Research code only. This file is not executed by the app.

def generate_signal(candles):
    """
    candles: sequence of dictionaries with open, high, low, close.
    Return: "buy", "sell", or None.
    """
    if len(candles) < 21:
        return None

    closes = [float(candle["close"]) for candle in candles]
    fast_sma = sum(closes[-5:]) / 5
    slow_sma = sum(closes[-20:]) / 20

    if fast_sma > slow_sma:
        return "buy"
    if fast_sma < slow_sma:
        return "sell"
    return None
`;

function createStarterFile(): CodeFile {
  return { id: crypto.randomUUID(), name: "strategy.py", content: starterCode, updatedAt: Date.now() };
}

function loadFiles(): CodeFile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [createStarterFile()];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [createStarterFile()];
    const files = parsed.filter((item): item is CodeFile =>
      item && typeof item.id === "string" && typeof item.name === "string" &&
      typeof item.content === "string" && typeof item.updatedAt === "number" &&
      /^[\w.-]+\.py$/i.test(item.name)
    );
    return files.length ? files : [createStarterFile()];
  } catch {
    return [createStarterFile()];
  }
}

function inspectBrackets(source: string): string | null {
  const stack: string[] = [];
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  let quote = "";
  let escaped = false;
  let comment = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (comment) {
      if (char === "\n") comment = false;
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "#") { comment = true; continue; }
    if (char === "'" || char === '"') { quote = char; continue; }
    if (char === "(" || char === "[" || char === "{") stack.push(char);
    else if (char in pairs) {
      if (stack.pop() !== pairs[char]) return `Unexpected closing bracket '${char}' near character ${i + 1}.`;
    }
  }
  if (quote) return "A string appears to be missing its closing quote.";
  if (stack.length) return `Missing closing bracket for '${stack[stack.length - 1]}'.`;
  return null;
}

export default function CodeEditorPage() {
  const [files, setFiles] = useState<CodeFile[]>(loadFiles);
  const [activeId, setActiveId] = useState(() => loadFiles()[0]?.id ?? "");
  const [message, setMessage] = useState("Files are stored in this browser on this device.");
  const [checkState, setCheckState] = useState<{ ok: boolean; text: string } | null>(null);
  const activeFile = files.find((file) => file.id === activeId) ?? files[0];
  const extensions = useMemo(() => [python(), bracketMatching()], []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(files));
    } catch {
      setMessage("Could not save locally. Check available browser storage.");
    }
  }, [files]);

  useEffect(() => {
    if (!files.some((file) => file.id === activeId) && files[0]) setActiveId(files[0].id);
  }, [files, activeId]);

  const updateContent = (content: string) => {
    if (!activeFile) return;
    setFiles((current) => current.map((file) =>
      file.id === activeFile.id ? { ...file, content, updatedAt: Date.now() } : file
    ));
    setCheckState(null);
    setMessage("Unsaved changes are stored locally as you type.");
  };

  const createFile = () => {
    const base = `strategy-${files.length + 1}.py`;
    const name = window.prompt("New Python file name:", base);
    if (!name) return;
    const normalized = name.trim().endsWith(".py") ? name.trim() : `${name.trim()}.py`;
    if (!/^[\w.-]+\.py$/i.test(normalized)) {
      setMessage("Use letters, numbers, dots, dashes or underscores in the filename.");
      return;
    }
    if (files.some((file) => file.name.toLowerCase() === normalized.toLowerCase())) {
      setMessage("A file with that name already exists.");
      return;
    }
    const next = { id: crypto.randomUUID(), name: normalized, content: "# Write your Python strategy here.\n", updatedAt: Date.now() };
    setFiles((current) => [...current, next]);
    setActiveId(next.id);
    setCheckState(null);
    setMessage("New file created locally.");
  };

  const renameFile = () => {
    if (!activeFile) return;
    const name = window.prompt("Rename Python file:", activeFile.name);
    if (!name) return;
    const normalized = name.trim().endsWith(".py") ? name.trim() : `${name.trim()}.py`;
    if (!/^[\w.-]+\.py$/i.test(normalized) || files.some((file) => file.id !== activeFile.id && file.name.toLowerCase() === normalized.toLowerCase())) {
      setMessage("Invalid filename or a file with that name already exists.");
      return;
    }
    setFiles((current) => current.map((file) => file.id === activeFile.id ? { ...file, name: normalized } : file));
    setMessage("File renamed.");
  };

  const deleteFile = () => {
    if (!activeFile || files.length <= 1) {
      setMessage("Keep at least one Python file in the workspace.");
      return;
    }
    if (!window.confirm(`Delete ${activeFile.name}? This only removes the local editor copy.`)) return;
    const remaining = files.filter((file) => file.id !== activeFile.id);
    setFiles(remaining);
    setActiveId(remaining[0].id);
    setCheckState(null);
    setMessage("File deleted from local workspace.");
  };

  const saveNow = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(files));
      setMessage("Saved to this browser on this device.");
    } catch {
      setMessage("Save failed. Check available browser storage.");
    }
  };

  const runCheck = () => {
    if (!activeFile?.content.trim()) {
      setCheckState({ ok: false, text: "The file is empty." });
      return;
    }
    const issue = inspectBrackets(activeFile.content);
    setCheckState(issue
      ? { ok: false, text: issue }
      : { ok: true, text: "Basic bracket and string checks passed. This is not a full Python syntax check." });
  };

  return (
    <div className="code-editor-page">
      <div className="page-heading">
        <div><div className="eyebrow"><Code2 size={12} /> DEVELOPMENT / PYTHON</div><h1>Code Editor<span className="heading-period">.</span></h1><p className="page-description">Write and organize Python strategy files in your local workspace.</p></div>
        <div className="code-editor-actions">
          <button className="secondary-button" onClick={runCheck}><Check size={14} /> Basic check</button>
          <button className="primary-button" onClick={saveNow}><Save size={14} /> Save files</button>
        </div>
      </div>

      <div className="code-editor-notice"><ShieldAlert size={15} /><span>Safe mode: code is edited and stored locally only. It is not executed, connected to an exchange, or allowed to access API keys.</span></div>

      <section className="panel code-workspace">
        <aside className="code-file-sidebar">
          <div className="code-file-heading"><span>EXPLORER</span><button aria-label="Create Python file" onClick={createFile}><FilePlus2 size={15} /></button></div>
          <div className="code-file-list">
            {files.map((file) => <button key={file.id} className={file.id === activeFile?.id ? "code-file active" : "code-file"} onClick={() => { setActiveId(file.id); setCheckState(null); }}><FileCode2 size={14} /><span>{file.name}</span></button>)}
          </div>
          <div className="code-file-tools">
            <button onClick={renameFile} disabled={!activeFile}>Rename file</button>
            <button onClick={deleteFile} disabled={!activeFile || files.length <= 1}><Trash2 size={13} /> Delete</button>
          </div>
        </aside>
        <div className="code-editor-main">
          <div className="code-tab"><FileCode2 size={14} /><span>{activeFile?.name ?? "No file selected"}</span><span className="code-language">PYTHON</span></div>
          {activeFile && <CodeMirror
            value={activeFile.content}
            height="520px"
            theme={oneDark}
            extensions={extensions}
            onChange={updateContent}
            basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true, autocompletion: true }}
            aria-label="Python code editor"
          />}
          <div className="code-statusbar"><span>Python · UTF-8</span><span>{activeFile?.content.split("\n").length ?? 0} lines</span></div>
        </div>
      </section>

      <div className="code-editor-footer">
        <div className="code-editor-status" role="status">{checkState ? checkState.ok ? <Check size={14} /> : <AlertCircle size={14} /> : <Save size={14} />}<span>{checkState?.text ?? message}</span></div>
        <span>LOCAL WORKSPACE · NO EXECUTION</span>
      </div>
      <p className="code-editor-footnote">Files remain in this browser's local storage. They are not yet synced to a NERITH account or connected to Backtesting. Python execution and full syntax diagnostics are not available in this build.</p>
    </div>
  );
}
