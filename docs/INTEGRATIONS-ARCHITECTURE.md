# NERITH Integrations architecture

**Status:** first desktop-native CCXT integration layer  
**Implementation baseline:** CCXT Rust crates `ccxt` / `ccxt-pro` 4.5.98  
**Last reviewed:** 2026-12-22

## Scope and implementation status

NERITH uses the official CCXT Rust crates in the Tauri backend. The WebView does not instantiate exchange clients and does not receive API secrets after the save operation.

The current release is deliberately compiled with four exchange features: Binance, Bybit, OKX and Kraken. The Cargo feature list is explicit in `src-tauri/Cargo.toml`. NERITH does **not** claim that all exchanges supported by the wider CCXT project are already compiled into the application. New venues require a verified Cargo feature, a native adapter registration, capability review and tests.

CCXT's Rust port is marked by its maintainers as work in progress. Its static request/response suites do not amount to production certification of every endpoint, and the maintainers document unported exchange signing paths. Treat this integration as a research and account-read foundation; verify each exchange and market type before relying on it for important workflows.

## Component map

| Component | Responsibility |
|---|---|
| `src-tauri/src/integrations.rs` | Native exchange instances, connection lifecycle, CCXT calls, secret-store access, rate limiting, WebSocket tasks and error classification |
| `src/core/integrations/types.ts` | Stable UI-facing contracts for providers, connections, normalized market data and stream events |
| `src/core/integrations/tauri.ts` | Typed Tauri command client; browser preview is blocked from private operations |
| `src/core/integrations/provider-sdk.ts` | Versioned TypeScript provider manifest, compile-time provider registry and retry helpers |
| `src/core/trading/providers/ccxt.ts` | Adapts the native CCXT candle endpoint to NERITH's existing `MarketDataProvider` contract |
| `src/features/integrations/IntegrationsPage.tsx` | Connection administration, public market inspection, account read and stream monitor |
| `src/features/markets/MarketsPage.tsx` | Uses the same CCXT market-data adapter as the rest of the app |

The native `ExchangeInstance` adapter currently has explicit, typed variants for the four compiled venues. This avoids dynamic code loading and keeps the selected native capabilities auditable.

## Unified Market API

The following read operations are exposed through native Tauri commands:

- `integrations_fetch_markets`
- `integrations_fetch_ticker`
- `integrations_fetch_candles`
- `integrations_fetch_order_book`
- `integrations_fetch_trades`

Responses are normalized by CCXT and then converted to NERITH DTOs. OHLCV timestamps are milliseconds since Unix epoch; candle validation remains enforced by the existing Trading Core. Candle history is paginated in bounded batches (up to 1,000 per request, max 5,000 per command), deduplicated by timestamp, sorted chronologically and filtered to completed bars so an in-progress candle is not passed into Markets or Backtesting.

The compiled market categories currently exposed are:

| Exchange | Categories |
|---|---|
| Bybit | Spot, linear perpetual, inverse perpetual |
| Binance | Spot, margin, perpetual swap, dated futures |
| OKX | Spot, perpetual swap, dated futures |
| Kraken | Spot |

Category values are validated per exchange before any network request. Bybit linear/inverse use CCXT `defaultType=swap` with the matching `defaultSubType`; public Bybit V5 requests also carry the correct `category` parameter.

For perpetual contracts, NERITH normalizes common USDT symbols to CCXT settlement notation (for example `BTC/USDT:USDT`). Dated futures require the exact CCXT market symbol including its settlement and expiry (for example `BTC/USDT:USDT-260626`). The Trading Core accepts this canonical settlement suffix and preserves its expiry hyphen.

Timeframes are validated before dispatch. Not every venue offers every timeframe or every market type. A symbol or timeframe can still be rejected by an exchange even when it is syntactically valid.

Anonymous public requests reuse a native session cached by exchange and market category. The first request loads the market catalogue; later requests reuse the same client. This preserves CCXT's per-instance rate limiter and avoids reloading every market catalogue for each request. When a saved account connection is selected, public ticker, order-book, trades and market-catalogue requests use that connected instance; public candle history is deliberately kept on a separate credential-free session. When a saved account connection is selected, ticker, order-book, trades and market-catalogue requests use that connected instance. Candle requests validate the selected connection and use a category-aware public session so private credentials are not unnecessarily attached to public market-data calls.

## Private API boundary

New saved connections default to Spot for account reads. In SDK v1, balance and private trade-history calls use that connection's configured default market type; selecting derivative account categories and private WebSocket streams is not exposed yet.

Only these account-read methods are exposed:

- `integrations_fetch_balance`
- `integrations_fetch_my_trades`

`integrations_connect` and `integrations_test_connection` call the exchange balance endpoint when credentials are present. A successful response proves that the account-read endpoint accepted the credentials. It does **not** prove that the key has no order/trade/withdraw permissions. Users must create read-only keys at the exchange and review the permission screen themselves.

The NERITH command surface intentionally does not expose `create_order`, `cancel_order`, transfer, deposit or withdrawal methods. The Rust CCXT dependency can contain methods outside this wrapper; their existence in a library does not make them reachable through the NERITH command layer.

Live order execution is not implemented or enabled.

## Credential lifecycle

Connection labels, exchange identifiers and timestamps are stored under the application configuration directory in `integrations/connections.json`. API keys, secrets and passphrases are stored separately through the `keyring` crate:

- macOS: native Keychain backend (`apple-native`)
- Windows: native Credential Manager backend (`windows-native`)

The identifier is scoped to the service `com.nerith.algo.exchange` and the connection ID. Keys are not written to localStorage, the metadata JSON file, UI logs or normal command responses. The UI clears the input fields after the save operation.

Credentials necessarily exist in process memory while the native exchange instance is active. This implementation does not claim cryptographic memory zeroization. Linux credential-store support is not configured in this desktop build; the supported secure-storage targets are macOS and Windows.

## Rate limiting and recovery

CCXT's instance-level rate limiter is enabled for every exchange instance, with a 15-second request timeout. NERITH also reserves a conservative 180 ms slot per exchange across saved and temporary sessions, so repeatedly creating temporary market-data clients does not bypass the app-level floor.

CCXT error classes are reduced to safe categories for the UI: authentication/permission, rate limit, network/availability, invalid request/symbol, unsupported endpoint and provider failure.

The TypeScript client retries only errors explicitly classified as retryable, respects the returned retry delay, and uses bounded exponential backoff. The native WebSocket manager retries transient failures from 500 ms up to 30 seconds and emits lifecycle events to the stream monitor.

## WebSocket scope

CCXT-Pro is used in the Tauri backend. The current public stream manager supports ticker updates, order-book updates, public trade updates and 1-minute OHLCV candle updates. WebSocket subscriptions are limited to 16 concurrent streams per application session.

Each stream has a NERITH stream ID and can be stopped independently. Events include the exchange, symbol, state, receive timestamp and payload or a safe error message.

Private account streams, user-data subscriptions and automatic order synchronization are not enabled.

## Provider SDK boundary

The TypeScript `ProviderRegistry` accepts providers compiled into the application. A provider must declare a validated manifest and normalized capabilities. The registry rejects malformed manifests and duplicate IDs. The four compiled CCXT exchanges are registered through this same Provider SDK contract, and Markets consumes its candle adapter rather than calling CCXT directly.

This version does **not** download arbitrary JavaScript from the Internet, evaluate plug-in code, hot-load untrusted binaries, or provide an isolated third-party sandbox. A third-party provider must be reviewed, packaged and compiled into a NERITH build. This is a deliberate trust boundary, not a claim that arbitrary user plug-ins are already supported.

See [INTEGRATIONS-SDK.md](./INTEGRATIONS-SDK.md) for the API contract.

## Future execution boundary

The read-only API and the future execution API must remain separate. Before any real order path is implemented, NERITH needs an explicit execution capability and per-connection authorization model; exchange-specific permission and market precision checks; a risk gate shared with the Trading Core; sandbox/testnet verification and idempotent client order IDs; user confirmation and an auditable action log; and legal and terms-of-service review for each supported jurisdiction and provider.

Until those controls are implemented and separately approved, the app must keep order placement, cancellation, transfers and withdrawals unavailable.


## Rust dependency pinning

The native adapters use `ccxt`, `ccxt-pro`, `ccxt-base` and `ccxt-common` as one release-aligned set. Keep the direct `ccxt` and `ccxt-pro` dependencies pinned to the same exact version and commit the regenerated `src-tauri/Cargo.lock` with that change. Mixing generated CCXT releases can produce incompatible exchange and runtime types at compile time. The current build is pinned to 4.5.98 across all four crates.
