import "../src/core/trading/providers/ccxt";
import { toCcxtSymbol } from "../src/core/trading/providers/ccxt";
import { expect, test } from "@playwright/test";
import { IntegrationProviderError, ProviderRegistry, providerRegistry, withProviderRecovery } from "../src/core/integrations/provider-sdk";
import type { ProviderAdapter } from "../src/core/integrations/provider-sdk";

function adapter(id = "sample-feed"): ProviderAdapter {
  return {
    manifest: {
      id,
      name: "Sample Feed",
      version: "1.0.0",
      apiVersion: "1",
      description: "Deterministic adapter used by the provider SDK tests.",
      capabilities: ["markets", "ticker"],
      marketTypes: ["spot"],
      trust: "user",
    },
    async testConnection() { return { ok: true }; },
    async fetchMarkets() { return []; },
  };
}

test("provider registry registers, lists, resolves and unregisters providers", () => {
  const registry = new ProviderRegistry();
  const provider = adapter();
  registry.register(provider);
  expect(registry.get("sample-feed")).toBe(provider);
  expect(registry.list()).toHaveLength(1);
  expect(registry.unregister("sample-feed")).toBe(true);
  expect(registry.list()).toHaveLength(0);
});

test("provider registry rejects duplicate IDs and invalid manifests", () => {
  const registry = new ProviderRegistry();
  registry.register(adapter());
  expect(() => registry.register(adapter())).toThrow(/already registered/);
  expect(() => registry.register(adapter("../external"))).toThrow(/Provider IDs/);
});

test("provider registry returns defensive copies of manifest collections", () => {
  const registry = new ProviderRegistry();
  registry.register(adapter());
  const listed = registry.list();
  listed[0].capabilities.push("ohlcv");
  expect(registry.get("sample-feed").manifest.capabilities).toEqual(["markets", "ticker"]);
});

test("provider recovery retries transient errors and stops on permanent failures", async () => {
  let attempts = 0;
  const result = await withProviderRecovery(async () => {
    attempts += 1;
    if (attempts < 2) {
      throw new IntegrationProviderError({
        code: "network",
        message: "temporary timeout",
        retryable: true,
        retryAfterMs: 100,
      });
    }
    return "connected";
  }, { attempts: 3, baseDelayMs: 100 });
  expect(result).toBe("connected");
  expect(attempts).toBe(2);

  let permanentAttempts = 0;
  await expect(withProviderRecovery(async () => {
    permanentAttempts += 1;
    throw new IntegrationProviderError({ code: "authentication", message: "invalid key" });
  })).rejects.toThrow("invalid key");
  expect(permanentAttempts).toBe(1);
});


test("CCXT exchange adapters are registered through the Provider SDK", () => {
  const builtIns = providerRegistry.list().filter((provider) => provider.id.startsWith("ccxt-"));
  expect(builtIns.map((provider) => provider.id).sort()).toEqual([
    "ccxt-binance",
    "ccxt-bybit",
    "ccxt-kraken",
    "ccxt-okx",
  ]);
  for (const id of ["ccxt-binance", "ccxt-bybit", "ccxt-okx", "ccxt-kraken"]) {
    const provider = providerRegistry.get(id);
    expect(provider.manifest.trust).toBe("builtin");
    expect(typeof provider.fetchCandles).toBe("function");
    expect(typeof provider.fetchMarkets).toBe("function");
  }
});


test("CCXT market symbols are normalized per exchange and contract category", () => {
  expect(toCcxtSymbol("bybit", "linear", "BTC/USDT")).toBe("BTC/USDT:USDT");
  expect(toCcxtSymbol("bybit", "linear", "btc-usdt")).toBe("BTC/USDT:USDT");
  expect(toCcxtSymbol("bybit", "inverse", "BTC/USD")).toBe("BTC/USD:BTC");
  expect(toCcxtSymbol("binance", "swap", "BTC/USDT")).toBe("BTC/USDT:USDT");
  expect(toCcxtSymbol("okx", "swap", "BTC/USDT")).toBe("BTC/USDT:USDT");
  expect(toCcxtSymbol("binance", "future", "BTC/USDT:USDT-260626")).toBe("BTC/USDT:USDT-260626");
  expect(toCcxtSymbol("kraken", "spot", "BTC/USD")).toBe("BTC/USD");
});

test("CCXT manifests expose only the market categories enabled for each native venue", () => {
  const marketTypes = (id: string) => providerRegistry.get(id).manifest.marketTypes;
  expect(marketTypes("ccxt-binance")).toEqual(["spot", "margin", "swap", "future"]);
  expect(marketTypes("ccxt-bybit")).toEqual(["spot", "linear", "inverse"]);
  expect(marketTypes("ccxt-okx")).toEqual(["spot", "swap", "future"]);
  expect(marketTypes("ccxt-kraken")).toEqual(["spot"]);
});
