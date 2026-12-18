# NERITH local trading core

This folder is the first engine boundary for the desktop application. It is intentionally independent from React and browser state so the same deterministic domain logic can later run behind Tauri commands.

## Modules

- `types.ts`: typed market, candle, strategy, order, portfolio and provider contracts.
- `indicators.ts`: SMA, EMA, Wilder RSI, Bollinger Bands, ATR and MACD.
- `market-data.ts`: strict OHLCV validation, symbol normalization, timeframe aggregation, bounded TTL cache and provider boundary.
- `strategy-runtime.ts`: validated declarative rules. It does not evaluate arbitrary JavaScript and never uses `eval`.
- `risk.ts`: order/portfolio guardrails and risk-based position sizing.
- `paper-exchange.ts`: deterministic local order simulation with market/limit/stop triggers, fills, fees, slippage, balances and order history.

## Current safety boundary

This is a local simulation foundation, not a live exchange connector. It does not store API keys, send network requests, custody assets or place real orders. The provider contract is an interface only; a concrete exchange adapter requires separate API terms, rate-limit handling, secure credential storage and legal review.

The paper exchange uses candle OHLC ranges to decide whether an order was touched. It cannot infer the true intrabar path or queue position. Results are simulations, not predictions. Market orders are filled at the next supplied candle open; limit and stop orders use conservative gap-aware trigger prices plus configured slippage.

The existing React interface and current SMA backtester remain intact. This core is additive and is not yet wired to live trading or to the visual Builder compiler.
