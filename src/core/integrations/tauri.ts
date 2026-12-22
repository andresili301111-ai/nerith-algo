import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ConnectionMetadata,
  ConnectionStatus,
  ExchangeDescriptor,
  IntegrationBalance,
  IntegrationCandle,
  IntegrationCredentials,
  IntegrationMarket,
  IntegrationOrderBook,
  IntegrationStreamEvent,
  IntegrationTicker,
  IntegrationTrade,
} from "./types";
import { IntegrationProviderError, withProviderRecovery } from "./provider-sdk";

function requireDesktop(): void {
  if (!isTauri()) {
    throw new IntegrationProviderError({
      code: "runtime",
      message: "Exchange connections and secure credential storage are available in the NERITH desktop application.",
    });
  }
}

function normalizeError(error: unknown): IntegrationProviderError {
  if (error instanceof IntegrationProviderError) return error;
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw) as {
      code?: string;
      message?: string;
      retryable?: boolean;
      retryAfterMs?: number;
    };
    if (parsed && typeof parsed.message === "string") {
      const knownCodes = [
        "authentication", "permission", "rate_limit", "network",
        "invalid_request", "unsupported", "provider", "runtime",
      ] as const;
      const code = knownCodes.find((candidate) => candidate === parsed.code) ?? "provider";
      return new IntegrationProviderError({
        code,
        message: parsed.message,
        retryable: parsed.retryable,
        retryAfterMs: parsed.retryAfterMs,
      });
    }
  } catch {
    // Tauri may surface a plain string instead of JSON.
  }
  return new IntegrationProviderError({
    code: "provider",
    message: raw || "The integration request failed.",
  });
}

async function call<T>(
  command: string,
  args?: Record<string, unknown>,
  retry = false,
): Promise<T> {
  requireDesktop();
  const operation = async () => {
    try {
      return await invoke<T>(command, args);
    } catch (error) {
      throw normalizeError(error);
    }
  };
  return retry ? withProviderRecovery(operation) : operation();
}

export const integrationsApi = {
  available: isTauri,

  registry: () => call<ExchangeDescriptor[]>("integrations_registry_list"),
  listConnections: () => call<ConnectionMetadata[]>("integrations_list_connections"),

  saveConnection: (input: {
    id: string;
    exchangeId: string;
    label: string;
    credentials?: IntegrationCredentials;
    clearCredentials?: boolean;
  }) => call<ConnectionMetadata>("integrations_save_connection", {
    id: input.id,
    exchangeId: input.exchangeId,
    label: input.label,
    credentials: input.credentials ?? null,
    clearCredentials: input.clearCredentials ?? false,
  }),

  connect: (id: string) => call<ConnectionStatus>("integrations_connect", { id }, true),
  testConnection: (id: string) => call<ConnectionStatus>("integrations_test_connection", { id }, true),
  disconnect: (id: string) => call<void>("integrations_disconnect", { id }),
  deleteConnection: (id: string) => call<void>("integrations_delete_connection", { id }),

  fetchTicker: (
    exchangeId: string,
    symbol: string,
    connectionId?: string,
    marketCategory?: string,
  ) => call<IntegrationTicker>("integrations_fetch_ticker", {
    exchangeId,
    symbol,
    connectionId: connectionId ?? null,
    marketCategory: marketCategory ?? null,
  }, true),

  fetchCandles: (input: {
    exchangeId: string;
    symbol: string;
    timeframe: string;
    since: number;
    limit: number;
    connectionId?: string;
    marketCategory?: string;
  }) => call<IntegrationCandle[]>("integrations_fetch_candles", {
    exchangeId: input.exchangeId,
    symbol: input.symbol,
    timeframe: input.timeframe,
    since: input.since,
    limit: input.limit,
    connectionId: input.connectionId ?? null,
    marketCategory: input.marketCategory ?? null,
  }, true),

  fetchOrderBook: (
    exchangeId: string,
    symbol: string,
    depth: number,
    connectionId?: string,
    marketCategory?: string,
  ) => call<IntegrationOrderBook>("integrations_fetch_order_book", {
    exchangeId,
    symbol,
    depth,
    connectionId: connectionId ?? null,
    marketCategory: marketCategory ?? null,
  }, true),

  fetchTrades: (
    exchangeId: string,
    symbol: string,
    limit: number,
    connectionId?: string,
    marketCategory?: string,
  ) => call<IntegrationTrade[]>("integrations_fetch_trades", {
    exchangeId,
    symbol,
    limit,
    connectionId: connectionId ?? null,
    marketCategory: marketCategory ?? null,
  }, true),

  fetchMarkets: (exchangeId: string, connectionId?: string, marketCategory?: string) =>
    call<IntegrationMarket[]>("integrations_fetch_markets", {
      exchangeId,
      connectionId: connectionId ?? null,
      marketCategory: marketCategory ?? null,
    }, true),

  fetchBalance: (connectionId: string) =>
    call<IntegrationBalance>("integrations_fetch_balance", { connectionId }, true),

  fetchMyTrades: (connectionId: string, symbol?: string, limit = 100) =>
    call<IntegrationTrade[]>("integrations_fetch_my_trades", {
      connectionId,
      symbol: symbol ?? null,
      limit,
    }, true),

  startStream: (
    connectionId: string,
    symbol: string,
    streamType: "ticker" | "orderBook" | "trades" | "ohlcv",
    marketCategory?: string,
  ) => call<string>("integrations_start_stream", {
    connectionId,
    symbol,
    streamType,
    marketCategory: marketCategory ?? null,
  }),

  stopStream: (streamId: string) => call<void>("integrations_stop_stream", { streamId }),

  listenStreams: async (
    handler: (event: IntegrationStreamEvent) => void,
  ): Promise<UnlistenFn> => {
    requireDesktop();
    try {
      return await listen<IntegrationStreamEvent>("integrations:stream", (event) => {
        handler(event.payload);
      });
    } catch (error) {
      throw normalizeError(error);
    }
  },
};
