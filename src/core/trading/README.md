# NERITH local trading core

This folder is the first engine boundary for the desktop application. It is intentionally independent from React and browser state so the same deterministic domain logic can later run behind Tauri commands.

## Modules

- `types.ts`: typed market, candle, strategy, order, portfolio and provider contracts.
- `indicators.ts`: SMA, EMA, Wilder RSI, Bollinger Bands, ATR and MACD.
- `market-data.ts`: strict OHLCV validation, CCXT settlement-symbol normalization, timeframe aggregation, bounded TTL cache and provider boundary.
- `strategy-runtime.ts`: validated declarative rules. It does not evaluate arbitrary JavaScript and never uses `eval`.
- `risk.ts`: order/portfolio guardrails and risk-based position sizing.
- `paper-exchange.ts`: deterministic local order simulation with market/limit/stop triggers, fills, fees, slippage, balances and order history.

## Current safety boundary

The local paper-exchange remains a deterministic simulation and does not place real orders. Public exchange market data and gated account-read calls now run through the native CCXT integration layer described in `docs/INTEGRATIONS-ARCHITECTURE.md`. API credentials are stored outside this Trading Core in the operating-system credential store; the core receives normalized market DTOs. No order placement, transfers or withdrawals are exposed.

The paper exchange uses candle OHLC ranges to decide whether an order was touched. It cannot infer the true intrabar path or queue position. Results are simulations, not predictions. Market orders are filled at the next supplied candle open; limit and stop orders use conservative gap-aware trigger prices plus configured slippage.

Markets now adapts CCXT OHLCV data into the existing `MarketDataProvider` contract. The native CCXT layer paginates history, removes unfinished candles and deduplicates timestamps before the shared candle validation runs. The local paper exchange, existing React strategy interface, current SMA backtester and visual Builder remain separate; the Builder is not yet compiled into an executable strategy and no live execution is wired.
