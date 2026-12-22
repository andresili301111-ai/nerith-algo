import type { Candle, MarketDataProvider, Timeframe } from "../types";
import { BybitPublicMarketData } from "./bybit";
import { integrationsApi } from "../../integrations/tauri";
import {
  providerRegistry,
  type ProviderAdapter,
  type ProviderManifest,
} from "../../integrations/provider-sdk";
import type { IntegrationMarket } from "../../integrations/types";

export type CcxtExchangeId = "binance" | "bybit" | "okx" | "kraken";

const EXCHANGES: Array<{
  id: CcxtExchangeId;
  name: string;
  marketTypes: string[];
}> = [
  { id: "binance", name: "Binance", marketTypes: ["spot", "margin", "swap", "future"] },
  { id: "bybit", name: "Bybit", marketTypes: ["spot", "linear", "inverse"] },
  { id: "okx", name: "OKX", marketTypes: ["spot", "swap", "future"] },
  { id: "kraken", name: "Kraken", marketTypes: ["spot"] },
];

export function toCcxtSymbol(exchangeId: CcxtExchangeId, category: string, symbol: string): string {
  const raw = symbol.trim().toUpperCase();
  const separator = raw.indexOf(":");
  const pairPart = separator >= 0 ? raw.slice(0, separator) : raw;
  const settlePart = separator >= 0 ? raw.slice(separator + 1) : undefined;
  const pair = pairPart.replace(/[-_\s]+/g, "/");
  const normalized = settlePart === undefined ? pair : pair + ":" + settlePart.replace(/[\s_]+/g, "");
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

function createCcxtProvider(exchange: (typeof EXCHANGES)[number]): ProviderAdapter {
  const manifest: ProviderManifest = {
    id: `ccxt-${exchange.id}`,
    name: `${exchange.name} · CCXT`,
    version: "4.5.98",
    apiVersion: "1",
    description: `Native CCXT provider for ${exchange.name}; read-only market and account methods.`,
    capabilities: ["markets", "ticker", "ohlcv", "orderBook", "trades", "accountRead", "websocket"],
    marketTypes: [...exchange.marketTypes],
    trust: "builtin",
  };

  return {
    manifest,

    async testConnection() {
      if (!integrationsApi.available()) {
        if (exchange.id === "bybit") {
          const candles = await new BybitPublicMarketData().fetchCandles("BTC/USDT", "1m", Date.now() - 120_000, 1);
          return { ok: candles.length > 0, message: "Bybit public market data reachable." };
        }
        return { ok: false, message: "Use the NERITH desktop runtime to test this provider." };
      }
      const markets = await integrationsApi.fetchMarkets(exchange.id);
      return { ok: markets.length > 0, message: `${markets.length.toLocaleString()} markets loaded.` };
    },

    async fetchMarkets(marketCategory = "spot"): Promise<IntegrationMarket[]> {
      return integrationsApi.fetchMarkets(exchange.id, undefined, marketCategory);
    },

    async fetchTicker(symbol, marketCategory = "spot") {
      return integrationsApi.fetchTicker(
        exchange.id,
        toCcxtSymbol(exchange.id, marketCategory, symbol),
        undefined,
        marketCategory,
      );
    },

    async fetchCandles(request): Promise<Candle[]> {
      const symbol = toCcxtSymbol(exchange.id, request.marketCategory ?? "spot", request.symbol);
      if (!integrationsApi.available()) {
        if (exchange.id === "bybit") {
          const category = request.marketCategory === "linear"
            ? "linear"
            : request.marketCategory === "inverse"
              ? "inverse"
              : "spot";
          return new BybitPublicMarketData(category).fetchCandles(
            symbol,
            request.timeframe as Timeframe,
            request.since,
            request.limit,
          );
        }
        throw new Error("Connect to the NERITH desktop runtime to use this exchange provider.");
      }
      return integrationsApi.fetchCandles({
        exchangeId: exchange.id,
        connectionId: request.connectionId,
        symbol,
        timeframe: request.timeframe,
        since: request.since,
        limit: request.limit,
        marketCategory: request.marketCategory,
      });
    },

    async fetchOrderBook(symbol, depth, marketCategory = "spot") {
      return integrationsApi.fetchOrderBook(
        exchange.id,
        toCcxtSymbol(exchange.id, marketCategory, symbol),
        depth,
        undefined,
        marketCategory,
      );
    },

    async fetchTrades(symbol, limit, marketCategory = "spot") {
      return integrationsApi.fetchTrades(
        exchange.id,
        toCcxtSymbol(exchange.id, marketCategory, symbol),
        limit,
        undefined,
        marketCategory,
      );
    },

    async fetchBalance(connectionId) {
      return integrationsApi.fetchBalance(connectionId);
    },

    async fetchMyTrades(connectionId, symbol, limit) {
      return integrationsApi.fetchMyTrades(connectionId, symbol, limit);
    },

    async startStream(connectionId, symbol, streamType, marketCategory = "spot") {
      return integrationsApi.startStream(
        connectionId,
        toCcxtSymbol(exchange.id, marketCategory, symbol),
        streamType,
        marketCategory,
      );
    },

    async stopStream(streamId) {
      return integrationsApi.stopStream(streamId);
    },
  };
}

for (const exchange of EXCHANGES) {
  const id = `ccxt-${exchange.id}`;
  if (!providerRegistry.list().some((provider) => provider.id === id)) {
    providerRegistry.register(createCcxtProvider(exchange));
  }
}

/**
 * MarketDataProvider facade backed by the same compile-time provider registry
 * used by the NERITH Provider SDK. Existing Trading Core consumers remain
 * exchange-agnostic.
 */
export class CcxtMarketDataProvider implements MarketDataProvider {
  readonly id: string;
  readonly name: string;

  constructor(
    private readonly exchangeId: CcxtExchangeId,
    private readonly category = "spot",
    private readonly connectionId?: string,
  ) {
    this.id = `ccxt-${exchangeId}-${category}`;
    this.name = `${exchangeId.toUpperCase()} · CCXT`;
  }

  async fetchCandles(
    market: string,
    timeframe: Timeframe,
    since: number,
    limit: number,
  ): Promise<Candle[]> {
    const provider = providerRegistry.get(`ccxt-${this.exchangeId}`);
    if (!provider.fetchCandles) {
      throw new Error(`The ${this.exchangeId} provider does not implement candle history.`);
    }
    return provider.fetchCandles({
      symbol: market,
      timeframe,
      since,
      limit,
      connectionId: this.connectionId,
      marketCategory: this.category,
    });
  }
}
