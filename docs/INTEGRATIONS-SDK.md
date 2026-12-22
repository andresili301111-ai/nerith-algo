# NERITH Provider SDK — version 1

The first Provider SDK contract is in `src/core/integrations/provider-sdk.ts`. It lets NERITH-owned and reviewed TypeScript modules register a normalized provider adapter without changing the Markets and Trading Core consumer APIs.

## Provider manifest

Each provider declares a stable lowercase ID, display name and semantic version, SDK API version (`"1"`), description, supported capabilities, supported market types and trust classification (`builtin` or `user`).

The registry validates IDs, version and capabilities and rejects duplicates. The four compiled CCXT exchanges are registered through this same Provider SDK contract, and Markets consumes its candle adapter rather than calling CCXT directly. `list()` returns defensive copies of manifest arrays.

## Adapter contract

A provider implements `ProviderAdapter`:

- `testConnection()`
- `fetchMarkets(marketCategory?)`
- optional `fetchTicker(symbol, marketCategory?)`
- optional `fetchCandles({ symbol, timeframe, since, limit, connectionId?, marketCategory? })`
- optional `fetchOrderBook(symbol, depth, marketCategory?)`
- optional `fetchTrades(symbol, limit, marketCategory?)`
- optional `fetchBalance(connectionId)` for account-read providers
- optional `fetchMyTrades(connectionId, symbol, limit)` for private read history
- optional `startStream(connectionId, symbol, streamType, marketCategory?)` and `stopStream(streamId)`
- optional `dispose()`

Use normalized NERITH DTOs (`IntegrationMarket`, `IntegrationTicker`, `IntegrationBalance`, `Candle`, `IntegrationOrderBook`, `IntegrationTrade`) rather than exposing provider-specific shapes to UI components. Market-category and contract-symbol differences should be normalized inside the provider adapter, not spread through Markets, Backtesting or strategy components. Private methods are optional and must be guarded by an explicit account-read capability; a provider must not expose order placement through SDK v1.

## Example

~~~ts
import { providerRegistry } from "../core/integrations/provider-sdk";
import type { ProviderAdapter } from "../core/integrations/provider-sdk";

const sampleFeed: ProviderAdapter = {
  manifest: {
    id: "sample-feed",
    name: "Sample Feed",
    version: "1.0.0",
    apiVersion: "1",
    description: "Example read-only market-data adapter.",
    capabilities: ["markets", "ticker", "ohlcv"],
    marketTypes: ["spot"],
    trust: "builtin",
  },

  async testConnection() {
    return { ok: true, message: "Provider reachable" };
  },

  async fetchMarkets() {
    return [];
  },

  async fetchTicker(symbol) {
    throw new Error("Implement the provider request for " + symbol);
  },
};

providerRegistry.register(sampleFeed);
~~~

The example is intentionally not registered by the product at startup. A real provider must have its network implementation, data validation, error mapping, cancellation and tests completed before registration.

## Errors and retries

Use `IntegrationProviderError` with a stable error code. Set `retryable` only for transient failures (for example a timeout or rate-limit response). Do not mark bad credentials, permission rejection, unsupported methods or invalid symbols as retryable.

`withProviderRecovery` has bounded attempts, bounded exponential delay and honors a provider-supplied retry delay. User-visible errors should be safe and must not contain credentials, request signatures or authorization headers.

## Security model and extension limits

SDK v1 is a compile-time extension API: no `eval`, remote script downloads, arbitrary plug-in binaries, plug-in access to the operating-system credential store, or order/transfer/withdrawal capability.

A trusted provider module must use the shared integration contracts and be reviewed before it is included in an application release. Built-in CCXT adapters are registered at application startup and expose the same market DTOs as reviewed extensions. Third-party plug-in isolation and user-installed SDK packages are future work and require a separate sandbox, permission manifest, signature and update model.

The current native CCXT registry is separately compiled with four exchange features: Binance, Bybit, OKX and Kraken. Adding more CCXT venues requires Cargo features and native adapter registration; registering a TypeScript provider does not silently add an exchange to the Rust binary.
