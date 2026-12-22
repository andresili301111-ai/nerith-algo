import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleDot,
  Database,
  KeyRound,
  Link2,
  LoaderCircle,
  LockKeyhole,
  Plus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { integrationsApi } from "../../core/integrations/tauri";
import type {
  ConnectionMetadata,
  ConnectionStatus,
  ExchangeDescriptor,
  IntegrationStreamEvent,
} from "../../core/integrations/types";
import "./integrations.css";

type View = "connections" | "markets" | "account" | "streams";
type ResultState = { label: string; value: unknown; receivedAt: number } | null;

const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"];
const STREAM_TYPES = [
  { id: "ticker", label: "Ticker" },
  { id: "orderBook", label: "Order book" },
  { id: "trades", label: "Trades" },
  { id: "ohlcv", label: "OHLCV · 1m" },
] as const;

const PREVIEW_CAPABILITIES = ["markets", "ticker", "ohlcv", "orderBook", "trades", "accountRead", "websocket"] as const;
const PREVIEW_REGISTRY: ExchangeDescriptor[] = [
  { id: "bybit", name: "Bybit", vendor: "CCXT", license: "MIT", marketTypes: ["spot", "linear", "inverse"], capabilities: [...PREVIEW_CAPABILITIES], restAvailable: true, websocketAvailable: true },
  { id: "binance", name: "Binance", vendor: "CCXT", license: "MIT", marketTypes: ["spot", "margin", "swap", "future"], capabilities: [...PREVIEW_CAPABILITIES], restAvailable: true, websocketAvailable: true },
  { id: "okx", name: "OKX", vendor: "CCXT", license: "MIT", marketTypes: ["spot", "swap", "future"], capabilities: [...PREVIEW_CAPABILITIES], restAvailable: true, websocketAvailable: true },
  { id: "kraken", name: "Kraken", vendor: "CCXT", license: "MIT", marketTypes: ["spot"], capabilities: [...PREVIEW_CAPABILITIES], restAvailable: true, websocketAvailable: true },
];

function formatDate(value: number): string {
  return new Date(value).toLocaleString();
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "No data returned.";
}

function toSafeConnectionId(exchangeId: string, label: string): string {
  const clean = label.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return `${exchangeId}-${clean || "connection"}-${Date.now().toString(36)}`;
}

function normalizeInputSymbol(symbol: string): string {
  const raw = symbol.trim().toUpperCase();
  const separator = raw.indexOf(":");
  const pairPart = separator >= 0 ? raw.slice(0, separator) : raw;
  const settlePart = separator >= 0 ? raw.slice(separator + 1) : undefined;
  const pair = pairPart.replace(/[-_\s]+/g, "/");
  return settlePart === undefined ? pair : pair + ":" + settlePart.replace(/[\s_]+/g, "");
}
function toCcxtSymbol(exchangeId: string, category: string, symbol: string): string {
  const normalized = normalizeInputSymbol(symbol);
  if (normalized.includes(":")) return normalized;
  const [base, quote] = normalized.split("/");
  if (!base || !quote) return normalized;

  if (exchangeId === "bybit" && category === "linear" && quote === "USDT") {
    return `${normalized}:USDT`;
  }
  if (exchangeId === "bybit" && category === "inverse" && quote === "USD") {
    return `${normalized}:${base}`;
  }
  if ((exchangeId === "binance" || exchangeId === "okx") && category === "swap" && quote === "USDT") {
    return `${normalized}:USDT`;
  }
  return normalized;
}

function statusLabel(status?: ConnectionStatus): string {
  if (!status) return "Not connected";
  if (!status.connected) return "Disconnected";
  if (status.accountReadStatus === "verified") return "Account read verified";
  if (status.accountReadStatus === "unverified") return "Public data connected";
  return "Public data connected";
}

export default function IntegrationsPage() {
  const [view, setView] = useState<View>("connections");
  const [registry, setRegistry] = useState<ExchangeDescriptor[]>([]);
  const [connections, setConnections] = useState<ConnectionMetadata[]>([]);
  const [statuses, setStatuses] = useState<Record<string, ConnectionStatus>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedExchange, setSelectedExchange] = useState("bybit");
  const [marketCategory, setMarketCategory] = useState("spot");
  const [selectedConnection, setSelectedConnection] = useState("");
  const [label, setLabel] = useState("Primary account");
  const [apiKey, setApiKey] = useState("");
  const [secret, setSecret] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [marketSymbol, setMarketSymbol] = useState("BTC/USDT");
  const [timeframe, setTimeframe] = useState("1h");
  const [candleLimit, setCandleLimit] = useState("200");
  const [result, setResult] = useState<ResultState>(null);
  const [marketBusy, setMarketBusy] = useState(false);
  const [streamType, setStreamType] = useState<"ticker" | "orderBook" | "trades" | "ohlcv">("ticker");
  const [activeStreams, setActiveStreams] = useState<Record<string, string>>({});
  const [streamEvents, setStreamEvents] = useState<IntegrationStreamEvent[]>([]);

  const desktopAvailable = integrationsApi.available();
  const currentExchange = registry.find((exchange) => exchange.id === selectedExchange);
  const activeConnection = connections.find((connection) => connection.id === selectedConnection);
  const activeStatus = selectedConnection ? statuses[selectedConnection] : undefined;

  const refresh = useCallback(async () => {
    if (!integrationsApi.available()) {
      setRegistry(PREVIEW_REGISTRY);
      return;
    }
    setError("");
    try {
      const [available, saved] = await Promise.all([
        integrationsApi.registry(),
        integrationsApi.listConnections(),
      ]);
      setRegistry(available);
      setConnections(saved);
      setSelectedExchange((previous) => available.some((exchange) => exchange.id === previous)
        ? previous
        : available[0]?.id ?? "bybit");
      setSelectedConnection((previous) => saved.some((connection) => connection.id === previous)
        ? previous
        : saved[0]?.id ?? "");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load the integration registry.");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!integrationsApi.available()) return undefined;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void integrationsApi.listenStreams((event) => {
      if (cancelled) return;
      setStreamEvents((previous) => [event, ...previous].slice(0, 80));
      if (event.status === "stopped") {
        setActiveStreams((previous) => {
          const next = { ...previous };
          delete next[event.streamId];
          return next;
        });
      }
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch((reason) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "Stream event listener could not start.");
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const runAction = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The integration action failed.");
    } finally {
      setBusy(null);
    }
  };

  const connect = (connection: ConnectionMetadata) => runAction(`connect:${connection.id}`, async () => {
    const status = await integrationsApi.connect(connection.id);
    setStatuses((previous) => ({ ...previous, [connection.id]: status }));
    setSelectedConnection(connection.id);
    setNotice(`${connection.label} · ${status.marketCount.toLocaleString()} markets loaded.`);
  });

  const test = (connection: ConnectionMetadata) => runAction(`test:${connection.id}`, async () => {
    const status = await integrationsApi.testConnection(connection.id);
    setStatuses((previous) => ({ ...previous, [connection.id]: status }));
    setSelectedConnection(connection.id);
    setNotice(status.accountReadAvailable
      ? "Public market data and account read access are responding. No trading permissions were used."
      : "Public market data is responding. Account read access was not verified.");
  });

  const disconnect = (connection: ConnectionMetadata) => runAction(`disconnect:${connection.id}`, async () => {
    await integrationsApi.disconnect(connection.id);
    setStatuses((previous) => {
      const next = { ...previous };
      delete next[connection.id];
      return next;
    });
    setNotice(`${connection.label} disconnected. Saved metadata and credentials were retained.`);
  });

  const save = () => runAction("save", async () => {
    const trimmedKey = apiKey.trim();
    const trimmedSecret = secret.trim();
    if (Boolean(trimmedKey) !== Boolean(trimmedSecret)) {
      throw new Error("Enter both the API key and secret, or leave both empty for public market data only.");
    }
    if (selectedExchange === "okx" && trimmedKey && !passphrase.trim()) {
      throw new Error("OKX API connections require the API passphrase configured when the key was created.");
    }
    const id = selectedConnection || toSafeConnectionId(selectedExchange, label);
    const saved = await integrationsApi.saveConnection({
      id,
      exchangeId: selectedExchange,
      label: label.trim(),
      credentials: trimmedKey && trimmedSecret
        ? { apiKey: trimmedKey, secret: trimmedSecret, passphrase: passphrase.trim() || undefined }
        : undefined,
    });
    setApiKey("");
    setSecret("");
    setPassphrase("");
    setSelectedConnection(saved.id);
    setStatuses((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
    setNotice(trimmedKey
      ? "Connection saved. Credentials were handed directly to the operating-system credential store."
      : "Public-data connection saved. No credentials were stored.");
    await refresh();
  });

  const removeCredentials = (connection: ConnectionMetadata) => runAction(`clear-key:${connection.id}`, async () => {
    const updated = await integrationsApi.saveConnection({
      id: connection.id,
      exchangeId: connection.exchangeId,
      label: connection.label,
      clearCredentials: true,
    });
    setStatuses((previous) => {
      const next = { ...previous };
      delete next[connection.id];
      return next;
    });
    setNotice("Saved API credentials removed from the operating-system credential store.");
    await refresh();
    setSelectedConnection(updated.id);
  });

  const removeConnection = (connection: ConnectionMetadata) => {
    if (!window.confirm(`Delete "${connection.label}" and remove its saved API credentials from the operating-system credential store?`)) return;
    void runAction(`delete:${connection.id}`, async () => {
      await integrationsApi.deleteConnection(connection.id);
      setStatuses((previous) => {
        const next = { ...previous };
        delete next[connection.id];
        return next;
      });
      setNotice(`${connection.label} deleted.`);
      setSelectedConnection("");
      await refresh();
    });
  };

  const selectConnection = (connection: ConnectionMetadata) => {
    setSelectedConnection(connection.id);
    setSelectedExchange(connection.exchangeId);
    setMarketCategory("spot");
    setLabel(connection.label);
    setApiKey("");
    setSecret("");
    setPassphrase("");
  };

  const selectSavedConnection = (connectionId: string) => {
    setSelectedConnection(connectionId);
    const connection = connections.find((entry) => entry.id === connectionId);
    if (connection) {
      setSelectedExchange(connection.exchangeId);
      setMarketCategory("spot");
    }
  };



  const runMarketRequest = (kind: "ticker" | "candles" | "orderBook" | "trades" | "markets") => {
    const requestSymbol = toCcxtSymbol(selectedExchange, marketCategory, marketSymbol);
    void runAction(`market:${kind}`, async () => {
      setMarketBusy(true);
      try {
        const value = kind === "ticker"
          ? await integrationsApi.fetchTicker(selectedExchange, requestSymbol, undefined, marketCategory)
          : kind === "candles"
            ? await integrationsApi.fetchCandles({
              exchangeId: selectedExchange,
              symbol: requestSymbol,
              timeframe,
              since: Date.now() - Number(candleLimit) * (
                timeframe === "1m" ? 60_000
                  : timeframe === "5m" ? 300_000
                    : timeframe === "15m" ? 900_000
                      : timeframe === "30m" ? 1_800_000
                        : timeframe === "1h" ? 3_600_000
                          : timeframe === "4h" ? 14_400_000 : 86_400_000
              ),
              limit: Number(candleLimit),
              marketCategory,
            })
            : kind === "orderBook"
              ? await integrationsApi.fetchOrderBook(selectedExchange, requestSymbol, 25, undefined, marketCategory)
              : kind === "trades"
                ? await integrationsApi.fetchTrades(selectedExchange, requestSymbol, 50, undefined, marketCategory)
                : await integrationsApi.fetchMarkets(selectedExchange, undefined, marketCategory);
        setResult({ label: kind.toUpperCase(), value, receivedAt: Date.now() });
      } finally {
        setMarketBusy(false);
      }
    });
  };

  const readAccount = (kind: "balance" | "myTrades") => {
    if (!selectedConnection) {
      setError("Select and connect an exchange account first.");
      return;
    }
    void runAction(`account:${kind}`, async () => {
      const status = statuses[selectedConnection]?.connected
        ? statuses[selectedConnection]
        : await integrationsApi.connect(selectedConnection);
      setStatuses((previous) => ({ ...previous, [selectedConnection]: status }));
      if (!status.accountReadAvailable) {
        throw new Error(status.accountReadMessage || "Account read access is not verified. Check the exchange's read-only API permissions.");
      }
      const accountSymbol = toCcxtSymbol(selectedExchange, "spot", marketSymbol);
      const value = kind === "balance"
        ? await integrationsApi.fetchBalance(selectedConnection)
        : await integrationsApi.fetchMyTrades(selectedConnection, accountSymbol, 100);
      setResult({ label: kind === "balance" ? "ACCOUNT BALANCE" : "MY TRADES", value, receivedAt: Date.now() });
    });
  };

  const startStream = () => {
    if (!selectedConnection) {
      setError("Select and connect a saved integration before starting a stream.");
      return;
    }
    void runAction("stream:start", async () => {
      if (!statuses[selectedConnection]?.connected) {
        const status = await integrationsApi.connect(selectedConnection);
        setStatuses((previous) => ({ ...previous, [selectedConnection]: status }));
      }
      const streamSymbol = toCcxtSymbol(selectedExchange, marketCategory, marketSymbol);
      const streamId = await integrationsApi.startStream(selectedConnection, streamSymbol, streamType, marketCategory);
      setActiveStreams((previous) => ({ ...previous, [streamId]: streamType }));
      setView("streams");
      setNotice(`${streamType} stream started for ${marketSymbol}.`);
    });
  };

  const stopStream = (streamId: string) => {
    void runAction(`stream:stop:${streamId}`, async () => {
      await integrationsApi.stopStream(streamId);
      setActiveStreams((previous) => {
        const next = { ...previous };
        delete next[streamId];
        return next;
      });
    });
  };

  const selectedStreamEvents = useMemo(
    () => streamEvents.filter((event) => !selectedConnection || event.connectionId === selectedConnection),
    [streamEvents, selectedConnection],
  );

  const activeConnectionName = useMemo(
    () => connections.find((connection) => connection.id === selectedConnection)?.label ?? "No account selected",
    [connections, selectedConnection],
  );

  return (
    <div className="nq-integrations">
      <div className="nq-int-heading">
        <div>
          <div className="nq-int-eyebrow">NERITH SYSTEMS / PROVIDER INFRASTRUCTURE</div>
          <h1>Integrations</h1>
          <p>One provider layer for exchanges, market feeds and future extensions.</p>
        </div>
        <div className="nq-int-engine"><span className="nq-int-dot" /> CCXT RUNTIME <b>4.5.98</b></div>
      </div>

      {!desktopAvailable && (
        <div className="nq-int-banner warning">
          <CircleAlert size={16} />
          <div>
            <strong>Desktop runtime required</strong>
            <span>Secure exchange connections and the native CCXT engine are available in the installed NERITH desktop app, not in this browser preview.</span>
          </div>
        </div>
      )}

      <div className="nq-int-safety">
        <div className="nq-int-safety-icon"><LockKeyhole size={15} /></div>
        <div>
          <strong>Read-only integration boundary</strong>
          <span>API credentials are stored in macOS Keychain or Windows Credential Manager. NERITH exposes public data and account-read methods only. Order placement, transfers and withdrawals are not available.</span>
        </div>
        <div className="nq-int-safety-status"><ShieldCheck size={14} /> NO ORDER ENDPOINTS</div>
      </div>

      {error && <div className="nq-int-message error" role="alert"><CircleAlert size={14}/><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error"><X size={13}/></button></div>}
      {notice && <div className="nq-int-message success" role="status"><Check size={14}/><span>{notice}</span><button onClick={() => setNotice("")} aria-label="Dismiss message"><X size={13}/></button></div>}

      <div className="nq-int-layout">
        <aside className="nq-int-side">
          <div className="nq-int-side-title">SYSTEM MODULES <button onClick={() => void refresh()} disabled={!desktopAvailable || busy !== null} aria-label="Refresh integration registry"><RefreshCw size={13}/></button></div>
          {([
            ["connections", "Connections", <Link2 size={15}/>],
            ["markets", "Market data", <Activity size={15}/>],
            ["account", "Account read", <LockKeyhole size={15}/>],
            ["streams", "WebSocket streams", <Radio size={15}/>],
          ] as const).map(([id, title, icon]) => (
            <button key={id} className={view === id ? "active" : ""} onClick={() => setView(id)}>
              {icon}<span>{title}</span>
              {id === "connections" && <b>{connections.length.toString().padStart(2, "0")}</b>}
              {id === "streams" && <b>{Object.keys(activeStreams).length.toString().padStart(2, "0")}</b>}
            </button>
          ))}
          <div className="nq-int-side-rule"/>
          <div className="nq-int-side-title">COMPILED PROVIDERS</div>
          {registry.map((exchange) => (
            <button key={exchange.id} className={selectedExchange === exchange.id ? "provider-active" : "provider-item"} onClick={() => { setSelectedExchange(exchange.id); setMarketCategory("spot"); }}>
              <span className="nq-int-exchange-mark">{exchange.name.slice(0, 1)}</span><span>{exchange.name}</span><i>{exchange.websocketAvailable ? "REST · WS" : "REST"}</i>
            </button>
          ))}
          <div className="nq-int-side-foot">
            <span>REGISTRY STATE</span>
            <strong>{registry.length.toString().padStart(2, "0")} PROVIDERS / {connections.length.toString().padStart(2, "0")} SAVED</strong>
          </div>
        </aside>

        <main className="nq-int-main">
          {view === "connections" && (
            <section className="nq-int-pane">
              <div className="nq-int-pane-head">
                <div><div className="nq-int-eyebrow">01 / EXCHANGE REGISTRY</div><h2>Connections</h2><p>Connect an exchange for public markets or save an API key for account read access.</p></div>
                <span className="nq-int-count">{connections.length} SAVED</span>
              </div>

              <div className="nq-int-provider-grid">
                {registry.map((exchange) => (
                  <button
                    className={selectedExchange === exchange.id ? "nq-int-provider selected" : "nq-int-provider"}
                    key={exchange.id}
                    onClick={() => { setSelectedExchange(exchange.id); setMarketCategory("spot"); }}
                  >
                    <span className="nq-int-provider-symbol">{exchange.name.slice(0, 1)}</span>
                    <span className="nq-int-provider-copy"><strong>{exchange.name}</strong><small>{exchange.marketTypes.join(" · ")}</small></span>
                    {selectedExchange === exchange.id && <Check size={14}/>}
                    <small className="nq-int-provider-meta">{exchange.restAvailable ? "REST" : "—"} {exchange.websocketAvailable ? " / WS" : ""} · {exchange.license}</small>
                  </button>
                ))}
              </div>

              <div className="nq-int-form-panel">
                <div className="nq-int-form-head">
                  <div><div className="nq-int-eyebrow">02 / CONNECTION CONFIGURATION</div><h3>{selectedConnection ? "Edit saved connection" : "Add a connection"}</h3></div>
                  <span>{currentExchange?.name ?? selectedExchange.toUpperCase()}</span>
                </div>
                <div className="nq-int-form-grid">
                  <label>Connection label<input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="Primary account"/></label>
                  <label>Provider<select value={selectedExchange} onChange={(event) => { setSelectedExchange(event.target.value); setSelectedConnection(""); setMarketCategory("spot"); }}><option value="">Select provider</option>{registry.map((exchange) => <option value={exchange.id} key={exchange.id}>{exchange.name}</option>)}</select></label>
                  <label>API key <span className="nq-int-optional">OPTIONAL · PUBLIC DATA WITHOUT KEY</span><input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} disabled={!desktopAvailable} placeholder={activeConnection?.hasCredentials ? "Saved in system credential store" : "Paste API key"}/></label>
                  <label>API secret<input type="password" autoComplete="new-password" value={secret} onChange={(event) => setSecret(event.target.value)} disabled={!desktopAvailable} placeholder={activeConnection?.hasCredentials ? "Saved in system credential store" : "Paste API secret"}/></label>
                  {(selectedExchange === "okx" || passphrase.length > 0) && <label>API passphrase<input type="password" autoComplete="off" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} disabled={!desktopAvailable} placeholder="Required by some providers"/></label>}
                </div>
                <div className="nq-int-form-note"><KeyRound size={13}/><span>Key and secret are sent once to the native runtime and stored in the operating-system credential vault. They are never put in browser storage, logs or connection metadata.</span></div>
                <div className="nq-int-actions">
                  <button className="nq-int-primary" disabled={!desktopAvailable || busy !== null || !selectedExchange || !label.trim()} onClick={save}>
                    {busy === "save" ? <LoaderCircle size={14} className="spin"/> : <Plus size={14}/>} SAVE CONNECTION
                  </button>
                  {selectedConnection && activeConnection && <button className="nq-int-quiet" disabled={!desktopAvailable || busy !== null} onClick={() => removeCredentials(activeConnection)}><KeyRound size={13}/> REMOVE SAVED KEY</button>}
                  {selectedConnection && <button className="nq-int-quiet" onClick={() => {setSelectedConnection("");setApiKey("");setSecret("");setPassphrase("");setLabel("Primary account");}}>NEW</button>}
                </div>
              </div>

              <div className="nq-int-connections">
                <div className="nq-int-section-head"><div className="nq-int-eyebrow">03 / SAVED CONNECTIONS</div><span>{connections.length} ENTRIES</span></div>
                {connections.length === 0 ? (
                  <div className="nq-int-empty"><Database size={22}/><strong>No saved connections</strong><span>Add a public connection or store a read-only API key.</span></div>
                ) : connections.map((connection) => {
                  const status = statuses[connection.id];
                  const selected = selectedConnection === connection.id;
                  return (
                    <div className={selected ? "nq-int-connection selected" : "nq-int-connection"} key={connection.id}>
                      <button className="nq-int-connection-main" onClick={() => selectConnection(connection)}>
                        <span className="nq-int-connection-mark">{connection.exchangeId.slice(0, 1).toUpperCase()}</span>
                        <span className="nq-int-connection-copy"><strong>{connection.label}</strong><small>{connection.exchangeId.toUpperCase()} · {connection.hasCredentials ? "CREDENTIAL STORED" : "PUBLIC DATA ONLY"}</small></span>
                        <span className={status?.connected ? "nq-int-state online" : "nq-int-state"}><i/>{statusLabel(status)}</span>
                      </button>
                      <div className="nq-int-connection-actions">
                        <button disabled={busy !== null || !desktopAvailable} onClick={() => void connect(connection)}>{busy === `connect:${connection.id}` ? <LoaderCircle size={13} className="spin"/> : <Link2 size={13}/>} CONNECT</button>
                        <button disabled={busy !== null || !desktopAvailable} onClick={() => void test(connection)}><Activity size={13}/> TEST</button>
                        {status?.connected
                          ? <button disabled={busy !== null} onClick={() => void disconnect(connection)}><Unplug size={13}/> DISCONNECT</button>
                          : <button disabled={busy !== null} onClick={() => removeConnection(connection)}><Trash2 size={13}/> DELETE</button>}
                      </div>
                      {status?.accountReadMessage && <div className="nq-int-status-message"><CircleAlert size={12}/>{status.accountReadMessage}</div>}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {view === "markets" && (
            <section className="nq-int-pane">
              <div className="nq-int-pane-head">
                <div><div className="nq-int-eyebrow">02 / UNIFIED MARKET API</div><h2>Market data</h2><p>Fetch the same normalized market objects from different CCXT exchanges.</p></div>
                <span className="nq-int-count">PUBLIC ENDPOINTS</span>
              </div>
              <div className="nq-int-query">
                <label>Exchange<select value={selectedExchange} onChange={(event) => { setSelectedExchange(event.target.value); setMarketCategory("spot"); }}>{registry.map((exchange) => <option key={exchange.id} value={exchange.id}>{exchange.name}</option>)}</select></label>
                <label>Market category<select aria-label="Market category" value={marketCategory} onChange={(event) => setMarketCategory(event.target.value)}><option value="spot">Spot</option>{selectedExchange === "bybit"
                    ? <><option value="linear">USDT perpetual</option><option value="inverse">Inverse perpetual</option></>
                    : selectedExchange === "binance"
                      ? <><option value="margin">Margin</option><option value="swap">Perpetual swap</option><option value="future">Dated futures</option></>
                      : selectedExchange === "okx"
                        ? <><option value="swap">Perpetual swap</option><option value="future">Dated futures</option></>
                        : null}</select></label>
                <label>Symbol<input value={marketSymbol} onChange={(event) => setMarketSymbol(event.target.value.toUpperCase())} placeholder="BTC/USDT"/></label>
                <label>Timeframe<select value={timeframe} onChange={(event) => setTimeframe(event.target.value)}>{TIMEFRAMES.map((frame) => <option value={frame} key={frame}>{frame}</option>)}</select></label>
                <label>Candles<select value={candleLimit} onChange={(event) => setCandleLimit(event.target.value)}>{["50","100","200","500","1000","2000","5000"].map((amount) => <option value={amount} key={amount}>{Number(amount).toLocaleString()}</option>)}</select></label>
              </div>
              <div className="nq-int-endpoint-grid">
                {([
                  ["ticker", "Ticker", "Last price, bid/ask and 24h fields."],
                  ["candles", "OHLCV candles", "Normalized time, OHLC and volume."],
                  ["orderBook", "Order book", "Aggregated bid/ask depth."],
                  ["trades", "Recent trades", "Public trade prints and timestamps."],
                  ["markets", "Market catalogue", "Symbols, market types, precision and limits."],
                ] as const).map(([id, title, description]) => (
                  <button key={id} className="nq-int-endpoint" disabled={!desktopAvailable || busy !== null || marketBusy} onClick={() => runMarketRequest(id)}>
                    <span><strong>{title}</strong><small>{description}</small></span>
                    {busy === `market:${id}` ? <LoaderCircle size={14} className="spin"/> : <ArrowUpRight size={14}/>}
                  </button>
                ))}
              </div>
              <div className="nq-int-result">
                <div className="nq-int-section-head"><div><div className="nq-int-eyebrow">RESPONSE INSPECTOR</div><strong>{result?.label ?? "WAITING FOR REQUEST"}</strong></div><div className="nq-int-result-actions">{result && <span>{formatDate(result.receivedAt)}</span>}<button disabled={!result} onClick={() => setResult(null)} aria-label="Clear result"><X size={13}/></button></div></div>
                {result ? <pre>{formatJson(result.value)}</pre> : <div className="nq-int-result-empty">Select a unified endpoint above to inspect its response.</div>}
              </div>
            </section>
          )}

          {view === "account" && (
            <section className="nq-int-pane">
              <div className="nq-int-pane-head">
                <div><div className="nq-int-eyebrow">03 / PRIVATE READ API</div><h2>Account access</h2><p>Read balances and personal trade history after account-read access is verified.</p></div>
                <span className="nq-int-count">NO WRITE METHODS</span>
              </div>
              <div className="nq-int-account-select">
                <label>Saved connection<select value={selectedConnection} onChange={(event) => selectSavedConnection(event.target.value)}><option value="">Select an account…</option>{connections.map((connection) => <option value={connection.id} key={connection.id}>{connection.label} · {connection.exchangeId.toUpperCase()}</option>)}</select></label>
                <div className="nq-int-account-summary">
                  <span>SELECTED</span><strong>{activeConnectionName}</strong>
                  <small>{activeStatus?.accountReadStatus === "verified" ? "Account read verified" : activeConnection?.hasCredentials ? "Key stored · permission not yet verified" : "No API key stored"}</small>
                </div>
              </div>
              <div className="nq-int-account-warning"><ShieldCheck size={16}/><div><strong>Use read-only exchange keys</strong><span>NERITH checks account access by requesting balance data. A successful response proves this read endpoint works; it does not prove that the key lacks trading permissions. Set read-only permissions at the exchange.</span></div></div>
              <div className="nq-int-endpoint-grid account">
                <button className="nq-int-endpoint" disabled={!desktopAvailable || !activeConnection?.hasCredentials || busy !== null} onClick={() => readAccount("balance")}><span><strong>Fetch balances</strong><small>Free, used and total by asset.</small></span>{busy === "account:balance" ? <LoaderCircle size={14} className="spin"/> : <ArrowDownToLine size={14}/>}</button>
                <button className="nq-int-endpoint" disabled={!desktopAvailable || !activeStatus?.accountReadAvailable || busy !== null} onClick={() => readAccount("myTrades")}><span><strong>Fetch my trades</strong><small>Private fills and executions history.</small></span>{busy === "account:myTrades" ? <LoaderCircle size={14} className="spin"/> : <ArrowDownToLine size={14}/>}</button>
              </div>
              {activeStatus?.accountReadMessage && <div className="nq-int-status-message"><CircleAlert size={12}/>{activeStatus.accountReadMessage}</div>}
              <div className="nq-int-result">
                <div className="nq-int-section-head"><div><div className="nq-int-eyebrow">PRIVATE RESPONSE INSPECTOR</div><strong>{result?.label ?? "NO PRIVATE REQUEST"}</strong></div><div className="nq-int-result-actions">{result && <span>{formatDate(result.receivedAt)}</span>}<button disabled={!result} onClick={() => setResult(null)} aria-label="Clear result"><X size={13}/></button></div></div>
                {result ? <pre>{formatJson(result.value)}</pre> : <div className="nq-int-result-empty">Private data is not requested automatically. Start with an explicit read operation.</div>}
              </div>
            </section>
          )}

          {view === "streams" && (
            <section className="nq-int-pane">
              <div className="nq-int-pane-head">
                <div><div className="nq-int-eyebrow">04 / WEBSOCKET MANAGER</div><h2>Live streams</h2><p>Subscribe to ticker, order book or public trade updates and monitor reconnections.</p></div>
                <span className="nq-int-count">{Object.keys(activeStreams).length} ACTIVE</span>
              </div>
              <div className="nq-int-stream-controls">
                <label>Connection<select value={selectedConnection} onChange={(event) => selectSavedConnection(event.target.value)}><option value="">Select saved connection…</option>{connections.map((connection) => <option value={connection.id} key={connection.id}>{connection.label} · {connection.exchangeId.toUpperCase()}</option>)}</select></label>
                <label>Symbol<input value={marketSymbol} onChange={(event) => setMarketSymbol(event.target.value.toUpperCase())}/></label>
                <label>Market category<select value={marketCategory} onChange={(event) => setMarketCategory(event.target.value)}><option value="spot">Spot</option>{selectedExchange === "bybit"
                  ? <><option value="linear">USDT perpetual</option><option value="inverse">Inverse perpetual</option></>
                  : selectedExchange === "binance"
                    ? <><option value="margin">Margin</option><option value="swap">Perpetual swap</option><option value="future">Dated futures</option></>
                    : selectedExchange === "okx"
                      ? <><option value="swap">Perpetual swap</option><option value="future">Dated futures</option></>
                      : null}</select></label>
                <label>Stream type<select value={streamType} onChange={(event) => setStreamType(event.target.value as typeof streamType)}>{STREAM_TYPES.map((type) => <option value={type.id} key={type.id}>{type.label}</option>)}</select></label>
                <button className="nq-int-primary" disabled={!desktopAvailable || !selectedConnection || busy !== null} onClick={startStream}>{busy === "stream:start" ? <LoaderCircle size={13} className="spin"/> : <Radio size={13}/>} START STREAM</button>
              </div>
              <div className="nq-int-active-streams">
                <div className="nq-int-section-head"><div className="nq-int-eyebrow">ACTIVE SUBSCRIPTIONS</div><span>{Object.keys(activeStreams).length} OPEN</span></div>
                {Object.entries(activeStreams).length === 0
                  ? <div className="nq-int-result-empty">No active subscriptions. Start a market stream to receive updates.</div>
                  : Object.entries(activeStreams).map(([streamId, type]) => <div className="nq-int-stream-row" key={streamId}><span className="nq-int-live-pulse"/><span><strong>{type}</strong><small>{streamId}</small></span><button disabled={busy !== null} onClick={() => stopStream(streamId)}><Unplug size={13}/> STOP</button></div>)}
              </div>
              <div className="nq-int-result">
                <div className="nq-int-section-head"><div><div className="nq-int-eyebrow">STREAM EVENT LOG</div><strong>{selectedStreamEvents.length} EVENTS</strong></div><button className="nq-int-clear" onClick={() => setStreamEvents([])}>CLEAR LOG</button></div>
                {selectedStreamEvents.length === 0
                  ? <div className="nq-int-result-empty">Stream lifecycle and reconnect events will appear here.</div>
                  : <div className="nq-int-event-list">{selectedStreamEvents.map((event, index) => <div className="nq-int-event" key={`${event.streamId}-${event.receivedAt}-${index}`}><span className={`state ${event.status}`}>{event.status.toUpperCase()}</span><strong>{event.exchangeId} · {event.streamType} · {event.symbol}</strong><small>{formatDate(event.receivedAt)}</small>{event.error && <p>{event.error}</p>}{event.payload && <pre>{formatJson(event.payload)}</pre>}</div>)}</div>}
              </div>
            </section>
          )}
        </main>
      </div>

      <div className="nq-int-footer">
        <span><CircleDot size={11}/> LOCAL DESKTOP RUNTIME</span>
        <span>CCXT REST + CCXT-PRO WS</span>
        <span>ACCOUNT READ ONLY · ORDER EXECUTION OFFLINE</span>
        <button onClick={() => void refresh()} disabled={!desktopAvailable || busy !== null}><RefreshCw size={11}/> REFRESH</button>
      </div>
    </div>
  );
}
