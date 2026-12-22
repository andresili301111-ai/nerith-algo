import type { Candle } from "../trading/types";
import type {
  IntegrationCapability,
  IntegrationErrorCode,
  IntegrationMarket,
  IntegrationOrderBook,
  IntegrationTicker,
  IntegrationTrade,
} from "./types";

export interface ProviderManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: "1";
  description: string;
  capabilities: IntegrationCapability[];
  marketTypes: string[];
  trust: "builtin" | "user";
}

export interface ProviderMarketRequest {
  symbol: string;
  timeframe: string;
  since: number;
  limit: number;
  connectionId?: string;
  marketCategory?: string;
}

export interface ProviderAdapter {
  manifest: ProviderManifest;
  testConnection(): Promise<{ ok: boolean; message?: string }>;
  fetchMarkets(marketCategory?: string): Promise<IntegrationMarket[]>;
  fetchTicker?(symbol: string, marketCategory?: string): Promise<IntegrationTicker>;
  fetchCandles?(request: ProviderMarketRequest): Promise<Candle[]>;
  fetchOrderBook?(symbol: string, depth: number, marketCategory?: string): Promise<IntegrationOrderBook>;
  fetchTrades?(symbol: string, limit: number, marketCategory?: string): Promise<IntegrationTrade[]>;
  fetchBalance?(connectionId: string): Promise<import("./types").IntegrationBalance>;
  fetchMyTrades?(connectionId: string, symbol?: string, limit?: number): Promise<IntegrationTrade[]>;
  startStream?(connectionId: string, symbol: string, streamType: "ticker" | "orderBook" | "trades" | "ohlcv", marketCategory?: string): Promise<string>;
  stopStream?(streamId: string): Promise<void>;
  dispose?(): Promise<void> | void;
}

export class IntegrationProviderError extends Error {
  readonly code: IntegrationErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(input: {
    code: IntegrationErrorCode;
    message: string;
    retryable?: boolean;
    retryAfterMs?: number;
  }) {
    super(input.message);
    this.name = "IntegrationProviderError";
    this.code = input.code;
    this.retryable = input.retryable ?? false;
    this.retryAfterMs = input.retryAfterMs;
  }
}

function validateManifest(manifest: ProviderManifest): void {
  if (!/^[a-z][a-z0-9-]{1,47}$/.test(manifest.id)) {
    throw new IntegrationProviderError({
      code: "invalid_request",
      message: "Provider IDs must use lowercase letters, numbers and dashes.",
    });
  }
  if (!manifest.name.trim() || !manifest.version.trim() || manifest.apiVersion !== "1") {
    throw new IntegrationProviderError({
      code: "invalid_request",
      message: "Provider manifest is incomplete or uses an unsupported SDK API version.",
    });
  }
  if (manifest.capabilities.length === 0) {
    throw new IntegrationProviderError({
      code: "invalid_request",
      message: "A provider must declare at least one capability.",
    });
  }
  if (manifest.capabilities.some((capability) => ![
    "markets", "ticker", "ohlcv", "orderBook", "trades", "accountRead", "websocket",
  ].includes(capability))) {
    throw new IntegrationProviderError({
      code: "invalid_request",
      message: "The provider declares an unknown capability.",
    });
  }
}

/**
 * Compile-time provider registry for trusted NERITH extensions.
 * Arbitrary JavaScript is never evaluated or loaded from the network.
 */
export class ProviderRegistry {
  private readonly providers = new Map<string, ProviderAdapter>();

  register(adapter: ProviderAdapter): void {
    validateManifest(adapter.manifest);
    if (this.providers.has(adapter.manifest.id)) {
      throw new IntegrationProviderError({
        code: "invalid_request",
        message: `Provider "${adapter.manifest.id}" is already registered.`,
      });
    }
    this.providers.set(adapter.manifest.id, adapter);
  }

  unregister(id: string): boolean {
    return this.providers.delete(id);
  }

  get(id: string): ProviderAdapter {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new IntegrationProviderError({
        code: "unsupported",
        message: `Provider "${id}" is not registered in this runtime.`,
      });
    }
    return provider;
  }

  list(): ProviderManifest[] {
    return [...this.providers.values()].map(({ manifest }) => ({
      ...manifest,
      capabilities: [...manifest.capabilities],
      marketTypes: [...manifest.marketTypes],
    }));
  }

  async disposeAll(): Promise<void> {
    await Promise.all([...this.providers.values()].map((provider) => provider.dispose?.()));
    this.providers.clear();
  }
}

export const providerRegistry = new ProviderRegistry();

export async function withProviderRecovery<T>(
  operation: () => Promise<T>,
  options: { attempts?: number; baseDelayMs?: number; maxDelayMs?: number } = {},
): Promise<T> {
  const attempts = Math.max(1, Math.min(options.attempts ?? 3, 5));
  const baseDelayMs = Math.max(100, options.baseDelayMs ?? 400);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 8_000);
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const retryable = error instanceof IntegrationProviderError
        ? error.retryable
        : false;
      if (!retryable || attempt === attempts - 1) throw error;

      const retryAfterMs = error instanceof IntegrationProviderError
        ? error.retryAfterMs
        : undefined;
      const exponentialDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      const delay = Math.min(maxDelayMs, Math.max(retryAfterMs ?? 0, exponentialDelay));
      await new Promise((resolve) => globalThis.setTimeout(resolve, delay));
    }
  }

  throw lastError;
}
