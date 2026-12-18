import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { AlertCircle, Play, Square, ShieldCheck, TerminalSquare } from "lucide-react";

type Props = { native: boolean; root: string; visible: boolean };

export default function TerminalPanel({ native, root, visible }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fitAddon = useRef<FitAddon | null>(null);
  const sessionId = useRef<string | null>(null);
  const dataListener = useRef<UnlistenFn | null>(null);
  const exitListener = useRef<UnlistenFn | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [trusted, setTrusted] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!native || !root) {
      setTrusted(false);
      return;
    }
    let cancelled = false;
    setTrusted(false);
    invoke<boolean>("workspace_trust_status")
      .then((value) => { if (!cancelled) setTrusted(value); })
      .catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { cancelled = true; };
  }, [native, root]);

  useEffect(() => {
    if (!native || !host.current) return;
    const instance = new Terminal({
      fontSize: 12,
      fontFamily: "'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace",
      theme: {
        background: "#101010",
        foreground: "#d0d0d0",
        cursor: "#e5e5e5",
        selectionBackground: "#414141",
      },
      cursorBlink: true,
      scrollback: 5000,
      convertEol: true,
    });
    const fit = new FitAddon();
    instance.loadAddon(fit);
    instance.open(host.current);
    terminal.current = instance;
    fitAddon.current = fit;

    const input = instance.onData((data) => {
      const id = sessionId.current;
      if (id) {
        void invoke("terminal_write", { id, data }).catch((reason: unknown) => {
          console.debug("NERITH terminal input rejected", reason);
        });
      }
    });

    const resize = new ResizeObserver(() => {
      if (!visibleRef.current) return;
      try { fit.fit(); } catch { return; }
      const id = sessionId.current;
      if (id) {
        void invoke("terminal_resize", { id, cols: instance.cols, rows: instance.rows }).catch(() => {});
      }
    });
    resize.observe(host.current);

    return () => {
      input.dispose();
      resize.disconnect();
      const id = sessionId.current;
      sessionId.current = null;
      if (id) void invoke("terminal_close", { id }).catch(() => {});
      dataListener.current?.();
      exitListener.current?.();
      dataListener.current = null;
      exitListener.current = null;
      instance.dispose();
      terminal.current = null;
      fitAddon.current = null;
    };
  }, [native]);

  useEffect(() => {
    if (!visible || !native) return;
    const fit = fitAddon.current;
    const instance = terminal.current;
    if (!fit || !instance) return;
    const frame = window.requestAnimationFrame(() => {
      try { fit.fit(); } catch { return; }
      const id = sessionId.current;
      if (id) void invoke("terminal_resize", { id, cols: instance.cols, rows: instance.rows }).catch(() => {});
    });
    return () => window.cancelAnimationFrame(frame);
  }, [visible, native, trusted]);

  const closeTerminal = useCallback(async () => {
    const id = sessionId.current;
    if (!id) return;
    sessionId.current = null;
    dataListener.current?.();
    exitListener.current?.();
    dataListener.current = null;
    exitListener.current = null;
    try { await invoke("terminal_close", { id }); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    setRunning(false);
    terminal.current?.write("\r\n[terminal session closed]\r\n");
  }, []);

  const startTerminal = useCallback(async () => {
    if (!native || !root || sessionId.current) return;
    const instance = terminal.current;
    if (!instance) {
      setError("Terminal view is not ready yet.");
      return;
    }
    try {
      if (!trusted) {
        const accepted = window.confirm(
          "Trust this workspace and start a local shell? Commands will run with your operating-system user privileges. This is not a sandbox."
        );
        if (!accepted) return;
        await invoke("trust_workspace");
        setTrusted(true);
      }
      const id = "nerith-" + Date.now().toString(36);
      sessionId.current = id;
      const offData = await listen<string>("terminal:data:" + id, (event) => {
        const binary = atob(event.payload);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        instance.write(bytes, () => {
          void invoke("terminal_ack_output", { id, count: 1 }).catch(() => {});
        });
      });
      dataListener.current = offData;
      let offExit: UnlistenFn | null = null;
      offExit = await listen("terminal:exit:" + id, () => {
        if (sessionId.current === id) {
          sessionId.current = null;
          setRunning(false);
          instance.write("\r\n[terminal process exited]\r\n");
        }
        offData();
        offExit?.();
        dataListener.current = null;
        exitListener.current = null;
      });
      exitListener.current = offExit;
      try { fitAddon.current?.fit(); } catch {}
      await invoke("terminal_create", {
        id,
        shell: null,
        cwd: root,
        cols: instance.cols || 80,
        rows: instance.rows || 24,
      });
      setRunning(true);
      setError("");
      instance.focus();
    } catch (reason) {
      const id = sessionId.current;
      sessionId.current = null;
      dataListener.current?.();
      exitListener.current?.();
      dataListener.current = null;
      exitListener.current = null;
      if (id) void invoke("terminal_close", { id }).catch(() => {});
      setRunning(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [native, root, trusted]);

  return <div className="nerith-terminal" style={{ display: visible ? "flex" : "none" }}>
    <div className="nerith-terminal-toolbar">
      <span className="nerith-terminal-label"><TerminalSquare size={13} /> LOCAL TERMINAL</span>
      <span className="nerith-terminal-cwd">{root || "No workspace selected"}</span>
      {running
        ? <button className="nerith-terminal-action" onClick={() => void closeTerminal()}><Square size={12} /> Stop</button>
        : <button className="nerith-terminal-action" disabled={!native || !root} onClick={() => void startTerminal()}><Play size={12} /> {trusted ? "Start" : "Trust & Start"}</button>}
    </div>
    {!native && <div className="nerith-terminal-placeholder"><TerminalSquare size={19} /><span>Native terminal is available in the installed desktop application, not in the browser preview.</span></div>}
    {native && !root && <div className="nerith-terminal-placeholder"><AlertCircle size={17} /><span>Open a workspace folder before starting a terminal.</span></div>}
    {native && root && !trusted && <div className="nerith-terminal-placeholder"><ShieldCheck size={19} /><span>This workspace is not trusted yet. Trust is required before local commands can run.</span><button onClick={() => void startTerminal()}>Trust & Start Terminal</button></div>}
    <div ref={host} className="nerith-terminal-host" style={{ display: native && root && trusted ? "block" : "none" }} />
    <div className="nerith-terminal-footnote">Local shell · runs with your OS user permissions · not sandboxed</div>
    {error && <div className="nerith-terminal-error"><AlertCircle size={13} />{error}</div>}
  </div>;
}
