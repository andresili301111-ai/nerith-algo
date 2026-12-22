use ccxt::{
    types::{Balances, Market, Markets, OrderBook, Ticker, Trade, OHLCV},
    Config, ExchangeBase, ExchangeRuntime, Params, TypedExchange,
};
use keyring::Entry;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    sync::{watch, Mutex as AsyncMutex},
    time::{sleep, Duration, Instant},
};

const KEYRING_SERVICE: &str = "com.nerith.algo.exchange";
const METADATA_FILE: &str = "connections.json";
const MAX_CONNECTIONS: usize = 32;
const MAX_STREAMS: usize = 16;
const MAX_MARKETS_RETURNED: usize = 2_000;
const RATE_LIMIT_FLOOR: Duration = Duration::from_millis(180);
static STREAM_SEQUENCE: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExchangeDescriptor {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub license: String,
    pub market_types: Vec<String>,
    pub capabilities: Vec<String>,
    pub rest_available: bool,
    pub websocket_available: bool,
}

fn exchange_catalog() -> Vec<ExchangeDescriptor> {
    let common = vec![
        "markets".to_string(),
        "ticker".to_string(),
        "ohlcv".to_string(),
        "orderBook".to_string(),
        "trades".to_string(),
        "accountRead".to_string(),
        "websocket".to_string(),
    ];
    vec![
        ExchangeDescriptor {
            id: "binance".into(),
            name: "Binance".into(),
            vendor: "CCXT".into(),
            license: "MIT".into(),
            market_types: vec![
                "spot".into(),
                "margin".into(),
                "swap".into(),
                "future".into(),
            ],
            capabilities: common.clone(),
            rest_available: true,
            websocket_available: true,
        },
        ExchangeDescriptor {
            id: "bybit".into(),
            name: "Bybit".into(),
            vendor: "CCXT".into(),
            license: "MIT".into(),
            market_types: vec!["spot".into(), "linear".into(), "inverse".into()],
            capabilities: common.clone(),
            rest_available: true,
            websocket_available: true,
        },
        ExchangeDescriptor {
            id: "okx".into(),
            name: "OKX".into(),
            vendor: "CCXT".into(),
            license: "MIT".into(),
            market_types: vec!["spot".into(), "swap".into(), "future".into()],
            capabilities: common.clone(),
            rest_available: true,
            websocket_available: true,
        },
        ExchangeDescriptor {
            id: "kraken".into(),
            name: "Kraken".into(),
            vendor: "CCXT".into(),
            license: "MIT".into(),
            market_types: vec!["spot".into()],
            capabilities: common,
            rest_available: true,
            websocket_available: true,
        },
    ]
}

fn is_supported_exchange(id: &str) -> bool {
    matches!(id, "binance" | "bybit" | "okx" | "kraken")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionMetadata {
    pub id: String,
    pub exchange_id: String,
    pub label: String,
    pub has_credentials: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    pub id: String,
    pub exchange_id: String,
    pub label: String,
    pub connected: bool,
    pub market_count: usize,
    pub account_read_available: bool,
    pub account_read_status: String,
    pub account_read_message: Option<String>,
    pub live_order_execution: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialsInput {
    pub api_key: String,
    pub secret: String,
    pub passphrase: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredCredentials {
    api_key: String,
    secret: String,
    passphrase: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiError {
    code: String,
    message: String,
    retryable: bool,
    retry_after_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StreamEvent {
    stream_id: String,
    connection_id: String,
    exchange_id: String,
    stream_type: String,
    symbol: String,
    status: String,
    payload: Option<Value>,
    error: Option<String>,
    received_at: u64,
}

struct RuntimeConnection {
    metadata: ConnectionMetadata,
    exchange: AsyncMutex<ExchangeInstance>,
    account_read_available: AtomicBool,
    market_count: usize,
}

struct StreamHandle {
    connection_id: String,
    stop: watch::Sender<bool>,
}

#[derive(Default)]
pub struct IntegrationsState {
    connections: Mutex<HashMap<String, Arc<RuntimeConnection>>>,
    streams: Arc<Mutex<HashMap<String, StreamHandle>>>,
    rate_limits: Arc<AsyncMutex<HashMap<String, Instant>>>,
}

impl IntegrationsState {
    pub fn shutdown_all(&self) {
        if let Ok(mut streams) = self.streams.lock() {
            for (_, stream) in streams.drain() {
                let _ = stream.stop.send(true);
            }
        }
        if let Ok(mut connections) = self.connections.lock() {
            connections.clear();
        }
    }

    fn get_connection(&self, id: &str) -> Result<Arc<RuntimeConnection>, String> {
        self.connections
            .lock()
            .map_err(|_| "Integration runtime state is unavailable.".to_string())?
            .get(id)
            .cloned()
            .ok_or_else(|| {
                "Connect this integration before requesting account or market data.".to_string()
            })
    }

    fn insert_connection(&self, connection: Arc<RuntimeConnection>) -> Result<(), String> {
        let mut connections = self
            .connections
            .lock()
            .map_err(|_| "Integration runtime state is unavailable.".to_string())?;
        // Preserve the first live instance for a connection ID. This avoids
        // racing requests replacing a warmed public CCXT session and resetting
        // its per-instance rate limiter.
        if connections.contains_key(&connection.metadata.id) {
            return Ok(());
        }
        if connections.len() >= MAX_CONNECTIONS {
            return Err("The runtime connection limit has been reached.".into());
        }
        connections.insert(connection.metadata.id.clone(), connection);
        Ok(())
    }

    fn remove_connection(&self, id: &str) -> Result<(), String> {
        self.connections
            .lock()
            .map_err(|_| "Integration runtime state is unavailable.".to_string())?
            .remove(id);
        self.stop_connection_streams(id);
        Ok(())
    }

    async fn wait_for_exchange_rate_limit(&self, exchange_id: &str) {
        let delay = {
            let mut schedule = self.rate_limits.lock().await;
            let now = Instant::now();
            let slot = schedule.get(exchange_id).copied().unwrap_or(now).max(now);
            schedule.insert(exchange_id.to_string(), slot + RATE_LIMIT_FLOOR);
            slot.saturating_duration_since(now)
        };
        if !delay.is_zero() {
            sleep(delay).await;
        }
    }

    fn stop_connection_streams(&self, connection_id: &str) {
        if let Ok(mut streams) = self.streams.lock() {
            let ids: Vec<String> = streams
                .iter()
                .filter(|(_, stream)| stream.connection_id == connection_id)
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                if let Some(stream) = streams.remove(&id) {
                    let _ = stream.stop.send(true);
                }
            }
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn config_for(
    exchange_id: &str,
    credentials: Option<&StoredCredentials>,
    market_category: Option<&str>,
) -> Config {
    let mut config = Config::new()
        .enable_rate_limit(true)
        .timeout_ms(15_000)
        .verbose(false);
    if let Some(credentials) = credentials {
        config = config
            .api_key(&credentials.api_key)
            .secret(&credentials.secret);
        if let Some(passphrase) = credentials.passphrase.as_deref() {
            if !passphrase.is_empty() {
                config = config.password(passphrase);
            }
        }
    }
    let category = market_category.unwrap_or("spot");
    let default_type = match (exchange_id, category) {
        ("bybit", "linear" | "inverse") => "swap",
        (_, value) => value,
    };
    config = config.option_str("defaultType", default_type);
    if exchange_id == "bybit" && category == "inverse" {
        config = config.option_str("defaultSubType", "inverse");
    } else if exchange_id == "bybit" && category == "linear" {
        config = config.option_str("defaultSubType", "linear");
    }
    config
}

enum ExchangeInstance {
    Binance(ccxt::Binance),
    Bybit(ccxt::Bybit),
    Okx(ccxt::Okx),
    Kraken(ccxt::Kraken),
}

impl ExchangeInstance {
    fn new(
        exchange_id: &str,
        credentials: Option<&StoredCredentials>,
        market_category: Option<&str>,
    ) -> Result<Self, String> {
        if !is_supported_exchange(exchange_id) {
            return Err("This exchange is not included in the current NERITH build.".into());
        }
        let config = config_for(exchange_id, credentials, market_category);
        Ok(match exchange_id {
            "binance" => Self::Binance(ccxt::Binance::with_config(config)),
            "bybit" => Self::Bybit(ccxt::Bybit::with_config(config)),
            "okx" => Self::Okx(ccxt::Okx::with_config(config)),
            "kraken" => Self::Kraken(ccxt::Kraken::with_config(config)),
            _ => return Err("This exchange is not included in the current NERITH build.".into()),
        })
    }

    async fn load_markets(&mut self) -> Result<usize, String> {
        match self {
            Self::Binance(exchange) => load_markets_with(exchange).await,
            Self::Bybit(exchange) => load_markets_with(exchange).await,
            Self::Okx(exchange) => load_markets_with(exchange).await,
            Self::Kraken(exchange) => load_markets_with(exchange).await,
        }
    }

    async fn fetch_ticker(&mut self, symbol: &str) -> Result<Value, String> {
        match self {
            Self::Binance(exchange) => fetch_ticker_with(exchange, symbol).await,
            Self::Bybit(exchange) => fetch_ticker_with(exchange, symbol).await,
            Self::Okx(exchange) => fetch_ticker_with(exchange, symbol).await,
            Self::Kraken(exchange) => fetch_ticker_with(exchange, symbol).await,
        }
    }

    async fn fetch_candles(
        &mut self,
        symbol: &str,
        timeframe: &str,
        since: i64,
        limit: usize,
        market_category: Option<&str>,
    ) -> Result<Value, String> {
        let params = if market_category.is_some() && self.exchange_id() == "bybit" {
            Params::new().with_str("category", market_category.unwrap_or("spot"))
        } else {
            Params::none()
        };
        match self {
            Self::Binance(exchange) => {
                fetch_candles_with(exchange, symbol, timeframe, since, limit, params).await
            }
            Self::Bybit(exchange) => {
                fetch_candles_with(exchange, symbol, timeframe, since, limit, params).await
            }
            Self::Okx(exchange) => {
                fetch_candles_with(exchange, symbol, timeframe, since, limit, params).await
            }
            Self::Kraken(exchange) => {
                fetch_candles_with(exchange, symbol, timeframe, since, limit, params).await
            }
        }
    }

    async fn fetch_order_book(&mut self, symbol: &str, depth: usize) -> Result<Value, String> {
        match self {
            Self::Binance(exchange) => fetch_order_book_with(exchange, symbol, depth).await,
            Self::Bybit(exchange) => fetch_order_book_with(exchange, symbol, depth).await,
            Self::Okx(exchange) => fetch_order_book_with(exchange, symbol, depth).await,
            Self::Kraken(exchange) => fetch_order_book_with(exchange, symbol, depth).await,
        }
    }

    async fn fetch_trades(&mut self, symbol: &str, limit: usize) -> Result<Value, String> {
        match self {
            Self::Binance(exchange) => fetch_trades_with(exchange, symbol, limit).await,
            Self::Bybit(exchange) => fetch_trades_with(exchange, symbol, limit).await,
            Self::Okx(exchange) => fetch_trades_with(exchange, symbol, limit).await,
            Self::Kraken(exchange) => fetch_trades_with(exchange, symbol, limit).await,
        }
    }

    async fn fetch_markets(&mut self) -> Result<Value, String> {
        match self {
            Self::Binance(exchange) => fetch_markets_with(exchange).await,
            Self::Bybit(exchange) => fetch_markets_with(exchange).await,
            Self::Okx(exchange) => fetch_markets_with(exchange).await,
            Self::Kraken(exchange) => fetch_markets_with(exchange).await,
        }
    }

    async fn fetch_balance(&mut self) -> Result<Value, String> {
        match self {
            Self::Binance(exchange) => fetch_balance_with(exchange).await,
            Self::Bybit(exchange) => fetch_balance_with(exchange).await,
            Self::Okx(exchange) => fetch_balance_with(exchange).await,
            Self::Kraken(exchange) => fetch_balance_with(exchange).await,
        }
    }

    async fn fetch_my_trades(
        &mut self,
        symbol: Option<&str>,
        limit: usize,
    ) -> Result<Value, String> {
        match self {
            Self::Binance(exchange) => fetch_my_trades_with(exchange, symbol, limit).await,
            Self::Bybit(exchange) => fetch_my_trades_with(exchange, symbol, limit).await,
            Self::Okx(exchange) => fetch_my_trades_with(exchange, symbol, limit).await,
            Self::Kraken(exchange) => fetch_my_trades_with(exchange, symbol, limit).await,
        }
    }

    fn exchange_id(&self) -> &'static str {
        match self {
            Self::Binance(_) => "binance",
            Self::Bybit(_) => "bybit",
            Self::Okx(_) => "okx",
            Self::Kraken(_) => "kraken",
        }
    }
}

async fn load_markets_with<E: TypedExchange>(exchange: &mut E) -> Result<usize, String> {
    exchange
        .load_markets(false, ())
        .await
        .map(|markets| markets.len())
        .map_err(|error| ccxt_error(&error))
}

async fn fetch_ticker_with<E: TypedExchange>(
    exchange: &mut E,
    symbol: &str,
) -> Result<Value, String> {
    let ticker = exchange
        .fetch_ticker(symbol, Params::none())
        .await
        .map_err(|error| ccxt_error(&error))?;
    Ok(ticker_value(&ticker))
}

fn timeframe_ms(timeframe: &str) -> Option<i64> {
    match timeframe {
        "1m" => Some(60_000),
        "5m" => Some(300_000),
        "15m" => Some(900_000),
        "30m" => Some(1_800_000),
        "1h" => Some(3_600_000),
        "4h" => Some(14_400_000),
        "1d" => Some(86_400_000),
        _ => None,
    }
}

async fn fetch_candles_with<E: TypedExchange>(
    exchange: &mut E,
    symbol: &str,
    timeframe: &str,
    since: i64,
    limit: usize,
    params: Params,
) -> Result<Value, String> {
    let interval =
        timeframe_ms(timeframe).ok_or_else(|| "Unsupported OHLCV timeframe.".to_string())?;
    let now = now_ms() as i64;
    let page_budget = (limit + 999) / 1_000 + 1;
    let mut cursor = since;
    let mut pages = 0usize;
    let mut candles_by_time: HashMap<i64, [f64; 6]> = HashMap::new();

    while candles_by_time.len() < limit && pages < page_budget {
        let remaining = limit.saturating_sub(candles_by_time.len());
        let page_limit = remaining.min(1_000).max(1);
        let rows = exchange
            .fetch_ohlcv(
                symbol,
                Some(timeframe),
                Some(cursor),
                Some(page_limit as i64),
                params.clone(),
            )
            .await
            .map_err(|error| ccxt_error(&error))?;

        if rows.is_empty() {
            break;
        }

        let mut newest_seen: Option<i64> = None;
        for candle in &rows {
            let time = candle[0] as i64;
            if !candle.iter().all(|value| value.is_finite())
                || candle[0] <= 0.0
                || time < since
                || time < cursor
            {
                continue;
            }

            newest_seen = Some(newest_seen.map_or(time, |newest| newest.max(time)));

            // Only completed candles enter Markets/Backtesting. Avoid exposing
            // the exchange's still-forming current bar as historical data.
            if time.saturating_add(interval) <= now {
                candles_by_time.entry(time).or_insert(*candle);
            }
        }

        pages += 1;
        let Some(newest_seen) = newest_seen else {
            break;
        };
        let next_cursor = newest_seen.saturating_add(interval);
        if next_cursor <= cursor {
            break;
        }
        cursor = next_cursor;

        if rows.len() < page_limit {
            break;
        }
    }

    let mut ordered: Vec<[f64; 6]> = candles_by_time.into_values().collect();
    ordered.sort_by(|left, right| left[0].total_cmp(&right[0]));
    ordered.truncate(limit);

    let result = ordered
        .into_iter()
        .filter_map(|candle| {
            if candle[0] <= 0.0 {
                return None;
            }
            Some(json!({
                "time": candle[0] as i64,
                "open": candle[1],
                "high": candle[2],
                "low": candle[3],
                "close": candle[4],
                "volume": candle[5],
            }))
        })
        .collect();
    Ok(Value::Array(result))
}

async fn fetch_order_book_with<E: TypedExchange>(
    exchange: &mut E,
    symbol: &str,
    depth: usize,
) -> Result<Value, String> {
    let book = exchange
        .fetch_order_book(symbol, Some(depth as i64), Params::none())
        .await
        .map_err(|error| ccxt_error(&error))?;
    Ok(order_book_value(&book))
}

async fn fetch_trades_with<E: TypedExchange>(
    exchange: &mut E,
    symbol: &str,
    limit: usize,
) -> Result<Value, String> {
    let trades = exchange
        .fetch_trades(symbol, None, Some(limit as i64), Params::none())
        .await
        .map_err(|error| ccxt_error(&error))?;
    Ok(trades_value(&trades))
}

async fn fetch_markets_with<E: TypedExchange>(exchange: &mut E) -> Result<Value, String> {
    let markets = exchange
        .load_markets(false, ())
        .await
        .map_err(|error| ccxt_error(&error))?;
    let rows: Vec<Value> = markets
        .iter()
        .take(MAX_MARKETS_RETURNED)
        .map(|(_, market)| market_value(&market))
        .collect();
    Ok(Value::Array(rows))
}

async fn fetch_balance_with<E: TypedExchange>(exchange: &mut E) -> Result<Value, String> {
    let balances = exchange
        .fetch_balance(Params::none())
        .await
        .map_err(|error| ccxt_error(&error))?;
    Ok(balances_value(&balances))
}

async fn fetch_my_trades_with<E: TypedExchange>(
    exchange: &mut E,
    symbol: Option<&str>,
    limit: usize,
) -> Result<Value, String> {
    let trades = exchange
        .fetch_my_trades(symbol, None, Some(limit as i64), Params::none())
        .await
        .map_err(|error| ccxt_error(&error))?;
    Ok(trades_value(&trades))
}

fn ticker_value(ticker: &Ticker) -> Value {
    json!({
        "symbol": ticker.symbol,
        "timestamp": ticker.timestamp,
        "datetime": ticker.datetime,
        "high": ticker.high,
        "low": ticker.low,
        "bid": ticker.bid,
        "ask": ticker.ask,
        "open": ticker.open,
        "close": ticker.close,
        "last": ticker.last,
        "change": ticker.change,
        "percentage": ticker.percentage,
        "baseVolume": ticker.base_volume,
        "quoteVolume": ticker.quote_volume,
    })
}

fn order_book_value(book: &OrderBook) -> Value {
    json!({
        "symbol": book.symbol,
        "timestamp": book.timestamp,
        "datetime": book.datetime,
        "nonce": book.nonce,
        "bids": book.bids,
        "asks": book.asks,
    })
}

fn trade_value(trade: &Trade) -> Value {
    json!({
        "id": trade.id,
        "order": trade.order,
        "symbol": trade.symbol,
        "timestamp": trade.timestamp,
        "datetime": trade.datetime,
        "type": trade.trade_type,
        "side": trade.side,
        "takerOrMaker": trade.taker_or_maker,
        "price": trade.price,
        "amount": trade.amount,
        "cost": trade.cost,
    })
}

fn trades_value(trades: &[Trade]) -> Value {
    Value::Array(trades.iter().map(trade_value).collect())
}

fn candles_value(candles: &[[f64; 6]]) -> Value {
    Value::Array(
        candles
            .iter()
            .filter_map(|candle| {
                if candle.iter().all(|value| value.is_finite()) && candle[0] > 0.0 {
                    Some(json!({
                        "time": candle[0] as i64,
                        "open": candle[1],
                        "high": candle[2],
                        "low": candle[3],
                        "close": candle[4],
                        "volume": candle[5],
                    }))
                } else {
                    None
                }
            })
            .collect(),
    )
}

fn balances_value(balances: &Balances) -> Value {
    json!({
        "free": balances.free,
        "used": balances.used,
        "total": balances.total,
    })
}

fn market_value(market: &Market) -> Value {
    json!({
        "id": market.id,
        "symbol": market.symbol,
        "base": market.base,
        "quote": market.quote,
        "type": market.market_type,
        "spot": market.spot,
        "swap": market.swap,
        "future": market.future,
        "option": market.option,
        "contract": market.contract,
        "active": market.active,
        "linear": market.linear,
        "inverse": market.inverse,
        "taker": market.taker,
        "maker": market.maker,
        "limits": {
            "amount": {"min": market.limits.amount.min, "max": market.limits.amount.max},
            "price": {"min": market.limits.price.min, "max": market.limits.price.max},
            "cost": {"min": market.limits.cost.min, "max": market.limits.cost.max},
        },
        "precision": {
            "amount": market.precision.amount,
            "price": market.precision.price,
        },
    })
}

fn ccxt_error(error: &ccxt::ExchangeError) -> String {
    let (code, message, retryable, retry_after_ms) = if error.is("PermissionDenied")
        || error.is("AccountSuspended")
    {
        ("permission", "The exchange denied this account-read operation. Review API key scope and account restrictions.", false, None)
    } else if error.is("AuthenticationError") {
        (
            "authentication",
            "The exchange rejected the API credentials or account-read permission.",
            false,
            None,
        )
    } else if error.is("RateLimitExceeded") || error.is("DDoSProtection") {
        (
            "rate_limit",
            "The exchange rate limit was reached. Wait before retrying.",
            true,
            Some(1_500),
        )
    } else if error.is("NetworkError") || error.is("ExchangeNotAvailable") {
        (
            "network",
            "The exchange is unreachable or the request timed out.",
            true,
            Some(750),
        )
    } else if error.is("BadSymbol") || error.is("BadRequest") || error.is("ArgumentsRequired") {
        (
            "invalid_request",
            "The exchange rejected the market symbol or request parameters.",
            false,
            None,
        )
    } else if error.is("NotSupported") {
        (
            "unsupported",
            "This read operation is not supported by this exchange adapter.",
            false,
            None,
        )
    } else {
        (
            "exchange",
            "The exchange request failed. Check the connection and provider status.",
            false,
            None,
        )
    };
    serde_json::to_string(&ApiError {
        code: code.into(),
        message: message.into(),
        retryable,
        retry_after_ms,
    })
    .unwrap_or_else(|_| message.into())
}

fn validate_connection_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 80
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("Connection ID must use only letters, numbers, dashes or underscores.".into());
    }
    Ok(())
}

fn validate_symbol(symbol: &str) -> Result<(), String> {
    let mut settle_parts = symbol.split(':');
    let pair = settle_parts.next().unwrap_or_default();
    let settle = settle_parts.next();
    if settle_parts.next().is_some() {
        return Err("Market symbols may contain only one optional settle suffix.".into());
    }
    let parts: Vec<&str> = pair.split('/').collect();
    let valid_pair_part = |part: &str| {
        !part.is_empty()
            && part.len() <= 20
            && part.bytes().all(|byte| byte.is_ascii_alphanumeric())
    };
    let valid_settle = |part: &str| {
        !part.is_empty()
            && part.len() <= 32
            && part
                .bytes()
                .enumerate()
                .all(|(index, byte)| byte.is_ascii_alphanumeric() || (index > 0 && byte == b'-'))
    };
    if parts.len() != 2
        || !parts.iter().all(|part| valid_pair_part(part))
        || settle.is_some_and(|value| !valid_settle(value))
    {
        return Err("Market symbol must use BASE/QUOTE or BASE/QUOTE:SETTLE format, for example BTC/USDT:USDT.".into());
    }
    Ok(())
}

fn validate_market_category(exchange_id: &str, category: Option<&str>) -> Result<(), String> {
    let Some(category) = category else {
        return Ok(());
    };
    let supported = match exchange_id {
        "bybit" => matches!(category, "spot" | "linear" | "inverse"),
        "binance" => matches!(category, "spot" | "margin" | "swap" | "future"),
        "okx" => matches!(category, "spot" | "swap" | "future"),
        "kraken" => category == "spot",
        _ => false,
    };
    if supported {
        Ok(())
    } else {
        Err(format!(
            "Market category \"{category}\" is not supported by {exchange_id}."
        ))
    }
}

fn validate_timeframe(timeframe: &str) -> Result<(), String> {
    if !matches!(timeframe, "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d") {
        return Err("Unsupported timeframe. Use 1m, 5m, 15m, 30m, 1h, 4h or 1d.".into());
    }
    Ok(())
}

fn validate_limit(limit: usize, minimum: usize, maximum: usize) -> Result<(), String> {
    if limit < minimum || limit > maximum {
        return Err(format!("Limit must be between {minimum} and {maximum}."));
    }
    Ok(())
}

fn metadata_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut root = app
        .path()
        .app_config_dir()
        .map_err(|_| "NERITH could not access its application configuration folder.".to_string())?;
    root.push("integrations");
    fs::create_dir_all(&root).map_err(|_| {
        "NERITH could not create its integrations configuration folder.".to_string()
    })?;
    root.push(METADATA_FILE);
    Ok(root)
}

fn load_metadata(app: &AppHandle) -> Result<Vec<ConnectionMetadata>, String> {
    let path = metadata_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let bytes =
        fs::read(path).map_err(|_| "NERITH could not read integration metadata.".to_string())?;
    serde_json::from_slice(&bytes)
        .map_err(|_| "Integration metadata is damaged or has an unsupported format.".to_string())
}

fn save_metadata(app: &AppHandle, entries: &[ConnectionMetadata]) -> Result<(), String> {
    let path = metadata_path(app)?;
    let suffix = STREAM_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let temp = path.with_file_name(format!("connections.{}.{}.tmp", std::process::id(), suffix));
    let bytes = serde_json::to_vec_pretty(entries)
        .map_err(|_| "Integration metadata could not be encoded.".to_string())?;
    fs::write(&temp, bytes)
        .map_err(|_| "Integration metadata could not be written.".to_string())?;

    // Windows rename does not replace an existing destination. Keep a backup
    // of the previous non-sensitive metadata snapshot so a failed final move
    // can restore the old state before callers roll back any Keychain change.
    #[cfg(windows)]
    let backup = if path.exists() {
        let backup_path =
            path.with_file_name(format!("connections.{}.{}.bak", std::process::id(), suffix));
        if let Err(error) = fs::copy(&path, &backup_path) {
            let _ = fs::remove_file(&temp);
            return Err(format!(
                "The previous integration metadata could not be backed up: {error}"
            ));
        }
        if let Err(error) = fs::remove_file(&path) {
            let _ = fs::remove_file(&backup_path);
            let _ = fs::remove_file(&temp);
            return Err(format!(
                "The previous integration metadata could not be replaced: {error}"
            ));
        }
        Some(backup_path)
    } else {
        None
    };

    if let Err(error) = fs::rename(&temp, &path) {
        #[cfg(windows)]
        if let Some(backup_path) = backup.as_ref() {
            let _ = fs::rename(backup_path, &path);
        }
        let _ = fs::remove_file(&temp);
        return Err(format!("Integration metadata could not be saved: {error}"));
    }

    #[cfg(windows)]
    if let Some(backup_path) = backup {
        let _ = fs::remove_file(backup_path);
    }
    Ok(())
}

fn read_credentials(connection_id: &str) -> Result<Option<StoredCredentials>, String> {
    let entry = Entry::new(KEYRING_SERVICE, connection_id)
        .map_err(|_| "The operating-system credential store is unavailable.".to_string())?;
    let raw = match entry.get_password() {
        Ok(raw) => raw,
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(_) => {
            return Err("Saved API credentials could not be read from the operating-system credential store.".into());
        }
    };
    let credentials = serde_json::from_str(&raw)
        .map_err(|_| "Saved API credentials have an unsupported format. Remove and add this connection again.".to_string())?;
    Ok(Some(credentials))
}

fn write_credentials(connection_id: &str, credentials: &StoredCredentials) -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, connection_id)
        .map_err(|_| "The operating-system credential store is unavailable.".to_string())?;
    let raw = serde_json::to_string(credentials)
        .map_err(|_| "Credentials could not be encoded for secure storage.".to_string())?;
    entry.set_password(&raw).map_err(|_| {
        "The operating system could not save the API credentials securely.".to_string()
    })
}

fn delete_credentials(connection_id: &str) -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, connection_id)
        .map_err(|_| "The operating-system credential store is unavailable.".to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("The operating system could not remove the saved API credentials.".into()),
    }
}

fn connection_status(
    connection: &RuntimeConnection,
    account_message: Option<String>,
) -> ConnectionStatus {
    let account_read_available = connection.account_read_available.load(Ordering::Relaxed);
    ConnectionStatus {
        id: connection.metadata.id.clone(),
        exchange_id: connection.metadata.exchange_id.clone(),
        label: connection.metadata.label.clone(),
        connected: true,
        market_count: connection.market_count,
        account_read_available,
        account_read_status: if !connection.metadata.has_credentials {
            "not_configured".into()
        } else if account_read_available {
            "verified".into()
        } else {
            "unverified".into()
        },
        account_read_message: account_message,
        live_order_execution: false,
    }
}

#[tauri::command]
pub fn integrations_registry_list() -> Vec<ExchangeDescriptor> {
    exchange_catalog()
}

#[tauri::command]
pub fn integrations_list_connections(app: AppHandle) -> Result<Vec<ConnectionMetadata>, String> {
    load_metadata(&app)
}

#[tauri::command]
pub fn integrations_save_connection(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    id: String,
    exchange_id: String,
    label: String,
    credentials: Option<CredentialsInput>,
    clear_credentials: Option<bool>,
) -> Result<ConnectionMetadata, String> {
    validate_connection_id(&id)?;
    if id.starts_with("public-") {
        return Err("Connection IDs beginning with public- are reserved for NERITH public market-data sessions.".into());
    }
    if !is_supported_exchange(&exchange_id) {
        return Err("Select an exchange supported by this NERITH build.".into());
    }
    let label = label.trim();
    if label.is_empty() || label.len() > 80 {
        return Err("Connection label must contain between 1 and 80 characters.".into());
    }

    let clear_credentials = clear_credentials.unwrap_or(false);
    let mut entries = load_metadata(&app)?;
    let existing = entries.iter().find(|entry| entry.id == id).cloned();

    let new_credentials = if let Some(input) = credentials {
        if input.api_key.trim().is_empty()
            || input.secret.trim().is_empty()
            || input.api_key.len() > 512
            || input.secret.len() > 512
            || input
                .passphrase
                .as_ref()
                .is_some_and(|value| value.len() > 256)
        {
            return Err("API key and secret are both required and must be within the supported size limits.".into());
        }
        Some(StoredCredentials {
            api_key: input.api_key.trim().to_owned(),
            secret: input.secret.trim().to_owned(),
            passphrase: input
                .passphrase
                .filter(|value| !value.trim().is_empty())
                .map(|value| value.trim().to_owned()),
        })
    } else {
        None
    };

    if existing
        .as_ref()
        .is_some_and(|entry| entry.exchange_id != exchange_id)
        && new_credentials.is_none()
        && !clear_credentials
    {
        return Err("Changing the exchange for a saved connection requires new credentials or explicit credential removal.".into());
    }

    let previous_credentials = if existing.as_ref().is_some_and(|entry| entry.has_credentials) {
        read_credentials(&id)?
    } else {
        None
    };
    if existing.as_ref().is_some_and(|entry| entry.has_credentials)
        && previous_credentials.is_none()
        && new_credentials.is_none()
        && !clear_credentials
    {
        return Err("Connection metadata says credentials exist, but the operating-system credential store has no key. Supply a replacement API key or remove the saved key.".into());
    }

    let has_credentials = if clear_credentials {
        false
    } else if new_credentials.is_some() {
        true
    } else {
        existing.as_ref().is_some_and(|entry| entry.has_credentials)
    };

    if clear_credentials {
        delete_credentials(&id)?;
    } else if let Some(ref credentials) = new_credentials {
        write_credentials(&id, credentials)?;
    }

    let now = now_ms();
    let metadata = ConnectionMetadata {
        id: id.clone(),
        exchange_id,
        label: label.to_string(),
        has_credentials,
        created_at: existing
            .as_ref()
            .map(|entry| entry.created_at)
            .unwrap_or(now),
        updated_at: now,
    };
    entries.retain(|entry| entry.id != id);
    entries.push(metadata.clone());
    entries.sort_by(|left, right| left.label.to_lowercase().cmp(&right.label.to_lowercase()));

    if let Err(error) = save_metadata(&app, &entries) {
        // Keep the secret store and the non-secret metadata in sync if the
        // metadata transaction fails after a key was added, changed or removed.
        if let Some(previous) = previous_credentials.as_ref() {
            let _ = write_credentials(&id, previous);
        } else if new_credentials.is_some() || clear_credentials {
            let _ = delete_credentials(&id);
        }
        return Err(error);
    }

    state.remove_connection(&id)?;
    Ok(metadata)
}

#[tauri::command]
pub async fn integrations_connect(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    id: String,
) -> Result<ConnectionStatus, String> {
    validate_connection_id(&id)?;
    if let Ok(connection) = state.get_connection(&id) {
        return Ok(connection_status(&connection, None));
    }
    let metadata = load_metadata(&app)?
        .into_iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| "This integration is not saved in NERITH.".to_string())?;
    state
        .wait_for_exchange_rate_limit(&metadata.exchange_id)
        .await;
    let credentials = if metadata.has_credentials {
        Some(read_credentials(&metadata.id)?.ok_or_else(|| {
            "This connection is marked as having API credentials, but none exist in the operating-system credential store. Re-add the API key.".to_string()
        })?)
    } else {
        None
    };
    let mut exchange = ExchangeInstance::new(&metadata.exchange_id, credentials.as_ref(), None)?;
    let market_count = exchange.load_markets().await?;
    let mut account_read_available = false;
    let mut account_message = None;
    if metadata.has_credentials {
        match exchange.fetch_balance().await {
            Ok(_) => account_read_available = true,
            Err(_) => {
                account_message = Some("Public market data is connected, but account-read permission could not be verified. Check the API key permissions and passphrase.".into());
            }
        }
    } else {
        account_message =
            Some("No API credentials are stored. Only public market data is available.".into());
    }

    let connection = Arc::new(RuntimeConnection {
        metadata,
        exchange: AsyncMutex::new(exchange),
        account_read_available: AtomicBool::new(account_read_available),
        market_count,
    });
    state.insert_connection(connection.clone())?;
    Ok(connection_status(&connection, account_message))
}

#[tauri::command]
pub async fn integrations_test_connection(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    id: String,
) -> Result<ConnectionStatus, String> {
    let connection = match state.get_connection(&id) {
        Ok(connection) => connection,
        Err(_) => {
            return integrations_connect(app, state, id).await;
        }
    };
    if !connection.metadata.has_credentials {
        return Ok(connection_status(
            &connection,
            Some("Public market data is reachable. No account credentials were provided.".into()),
        ));
    }
    state
        .wait_for_exchange_rate_limit(&connection.metadata.exchange_id)
        .await;
    let result = connection.exchange.lock().await.fetch_balance().await;
    match result {
        Ok(_) => {
            connection
                .account_read_available
                .store(true, Ordering::Relaxed);
            Ok(connection_status(
                &connection,
                Some("Public market data and account read access were verified. NERITH did not test or use trading permissions.".into()),
            ))
        }
        Err(_) => {
            connection
                .account_read_available
                .store(false, Ordering::Relaxed);
            Ok(connection_status(
                &connection,
                Some("Public market data is reachable, but account read access was rejected. Verify the key, passphrase and read-only account permissions.".into()),
            ))
        }
    }
}

#[tauri::command]
pub fn integrations_disconnect(
    state: State<'_, IntegrationsState>,
    id: String,
) -> Result<(), String> {
    state.remove_connection(&id)
}

#[tauri::command]
pub fn integrations_delete_connection(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    id: String,
) -> Result<(), String> {
    validate_connection_id(&id)?;
    let mut entries = load_metadata(&app)?;
    let previous = entries.iter().find(|entry| entry.id == id).cloned();
    let previous_credentials = if previous.as_ref().is_some_and(|entry| entry.has_credentials) {
        read_credentials(&id)?
    } else {
        None
    };

    // Remove the runtime first so no new request can start with this
    // connection. Restore the credential item if the metadata transaction
    // cannot be committed.
    state.remove_connection(&id)?;
    delete_credentials(&id)?;
    entries.retain(|entry| entry.id != id);
    if let Err(error) = save_metadata(&app, &entries) {
        if let Some(credentials) = previous_credentials.as_ref() {
            let _ = write_credentials(&id, credentials);
        }
        return Err(error);
    }
    Ok(())
}

async fn resolve_connection(
    app: &AppHandle,
    state: &IntegrationsState,
    exchange_id: &str,
    connection_id: Option<&str>,
    market_category: Option<&str>,
) -> Result<Arc<RuntimeConnection>, String> {
    if !is_supported_exchange(exchange_id) {
        return Err("This exchange is not included in the current NERITH build.".into());
    }
    if let Some(id) = connection_id {
        let connection = state.get_connection(id)?;
        if connection.metadata.exchange_id != exchange_id {
            return Err("The selected connection belongs to a different exchange.".into());
        }
        return Ok(connection);
    }

    // Public clients are long-lived per exchange and market category. This
    // preserves CCXT's own per-instance rate limiter, avoids reloading the
    // complete markets catalogue on every ticker/book request, and keeps
    // anonymous public sessions separate from saved credential-bearing
    // account connections.
    let category_key = market_category.unwrap_or("default");
    let public_id = format!("public-{exchange_id}-{category_key}");
    if let Ok(connection) = state.get_connection(&public_id) {
        return Ok(connection);
    }

    // The caller already reserved a request slot. Reserve a second slot for
    // the initial load_markets request made while warming this new session.
    state.wait_for_exchange_rate_limit(exchange_id).await;
    let _ = app;
    let mut exchange = ExchangeInstance::new(exchange_id, None, market_category)?;
    let market_count = exchange.load_markets().await?;
    let connection = Arc::new(RuntimeConnection {
        metadata: ConnectionMetadata {
            id: public_id.clone(),
            exchange_id: exchange_id.to_string(),
            label: format!("{exchange_id} public data ({category_key})"),
            has_credentials: false,
            created_at: now_ms(),
            updated_at: now_ms(),
        },
        exchange: AsyncMutex::new(exchange),
        account_read_available: AtomicBool::new(false),
        market_count,
    });
    state.insert_connection(connection.clone())?;

    // A concurrent first request may have warmed this key while this task
    // loaded markets. Return the canonical stored connection when available.
    Ok(state.get_connection(&public_id).unwrap_or(connection))
}

#[tauri::command]
pub async fn integrations_fetch_ticker(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    exchange_id: String,
    connection_id: Option<String>,
    symbol: String,
    market_category: Option<String>,
) -> Result<Value, String> {
    validate_symbol(&symbol)?;
    validate_market_category(&exchange_id, market_category.as_deref())?;
    state.wait_for_exchange_rate_limit(&exchange_id).await;
    let connection = resolve_connection(
        &app,
        &state,
        &exchange_id,
        connection_id.as_deref(),
        market_category.as_deref(),
    )
    .await?;
    connection.exchange.lock().await.fetch_ticker(&symbol).await
}

#[tauri::command]
pub async fn integrations_fetch_candles(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    exchange_id: String,
    connection_id: Option<String>,
    symbol: String,
    timeframe: String,
    since: i64,
    limit: usize,
    market_category: Option<String>,
) -> Result<Value, String> {
    validate_symbol(&symbol)?;
    validate_timeframe(&timeframe)?;
    validate_market_category(&exchange_id, market_category.as_deref())?;
    validate_limit(limit, 1, 5_000)?;
    if since < 0 {
        return Err("Candle history start must be a non-negative timestamp.".into());
    }
    state.wait_for_exchange_rate_limit(&exchange_id).await;

    // Validate a selected saved connection, but keep the public candle client
    // separate from private credentials and cache it by venue/category.
    if let Some(id) = connection_id.as_deref() {
        let saved = state.get_connection(id)?;
        if saved.metadata.exchange_id != exchange_id {
            return Err("The selected connection belongs to a different exchange.".into());
        }
    }

    let connection =
        resolve_connection(&app, &state, &exchange_id, None, market_category.as_deref()).await?;
    connection
        .exchange
        .lock()
        .await
        .fetch_candles(
            &symbol,
            &timeframe,
            since,
            limit,
            market_category.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn integrations_fetch_order_book(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    exchange_id: String,
    connection_id: Option<String>,
    symbol: String,
    depth: usize,
    market_category: Option<String>,
) -> Result<Value, String> {
    validate_symbol(&symbol)?;
    validate_market_category(&exchange_id, market_category.as_deref())?;
    validate_limit(depth, 1, 1_000)?;
    state.wait_for_exchange_rate_limit(&exchange_id).await;
    let connection = resolve_connection(
        &app,
        &state,
        &exchange_id,
        connection_id.as_deref(),
        market_category.as_deref(),
    )
    .await?;
    connection
        .exchange
        .lock()
        .await
        .fetch_order_book(&symbol, depth)
        .await
}

#[tauri::command]
pub async fn integrations_fetch_trades(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    exchange_id: String,
    connection_id: Option<String>,
    symbol: String,
    limit: usize,
    market_category: Option<String>,
) -> Result<Value, String> {
    validate_symbol(&symbol)?;
    validate_market_category(&exchange_id, market_category.as_deref())?;
    validate_limit(limit, 1, 500)?;
    state.wait_for_exchange_rate_limit(&exchange_id).await;
    let connection = resolve_connection(
        &app,
        &state,
        &exchange_id,
        connection_id.as_deref(),
        market_category.as_deref(),
    )
    .await?;
    connection
        .exchange
        .lock()
        .await
        .fetch_trades(&symbol, limit)
        .await
}

#[tauri::command]
pub async fn integrations_fetch_markets(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    exchange_id: String,
    connection_id: Option<String>,
    market_category: Option<String>,
) -> Result<Value, String> {
    validate_market_category(&exchange_id, market_category.as_deref())?;
    state.wait_for_exchange_rate_limit(&exchange_id).await;
    let connection = resolve_connection(
        &app,
        &state,
        &exchange_id,
        connection_id.as_deref(),
        market_category.as_deref(),
    )
    .await?;
    connection.exchange.lock().await.fetch_markets().await
}

#[tauri::command]
pub async fn integrations_fetch_balance(
    state: State<'_, IntegrationsState>,
    connection_id: String,
) -> Result<Value, String> {
    let connection = state.get_connection(&connection_id)?;
    if !connection.metadata.has_credentials {
        return Err("Add a read-only API key before requesting account balances.".into());
    }
    if !connection.account_read_available.load(Ordering::Relaxed) {
        return Err("Account read permission is not verified. Run Test connection first.".into());
    }
    state
        .wait_for_exchange_rate_limit(&connection.metadata.exchange_id)
        .await;
    connection.exchange.lock().await.fetch_balance().await
}

#[tauri::command]
pub async fn integrations_fetch_my_trades(
    state: State<'_, IntegrationsState>,
    connection_id: String,
    symbol: Option<String>,
    limit: usize,
) -> Result<Value, String> {
    validate_limit(limit, 1, 500)?;
    if let Some(symbol) = symbol.as_deref() {
        validate_symbol(symbol)?;
    }
    let connection = state.get_connection(&connection_id)?;
    if !connection.metadata.has_credentials
        || !connection.account_read_available.load(Ordering::Relaxed)
    {
        return Err("Verify account read access before requesting private trade history.".into());
    }
    state
        .wait_for_exchange_rate_limit(&connection.metadata.exchange_id)
        .await;
    connection
        .exchange
        .lock()
        .await
        .fetch_my_trades(symbol.as_deref(), limit)
        .await
}

enum ProExchangeInner {
    Binance(ccxt_pro::Binance),
    Bybit(ccxt_pro::Bybit),
    Okx(ccxt_pro::Okx),
    Kraken(ccxt_pro::Kraken),
}

struct ProExchange {
    inner: ProExchangeInner,
    exchange_id: String,
    market_category: Option<String>,
}

impl ProExchange {
    fn new(exchange_id: &str, market_category: Option<&str>) -> Result<Self, String> {
        validate_market_category(exchange_id, market_category)?;
        let config = config_for(exchange_id, None, market_category);
        let inner = match exchange_id {
            "binance" => ProExchangeInner::Binance(ccxt_pro::Binance::with_config(config)),
            "bybit" => ProExchangeInner::Bybit(ccxt_pro::Bybit::with_config(config)),
            "okx" => ProExchangeInner::Okx(ccxt_pro::Okx::with_config(config)),
            "kraken" => ProExchangeInner::Kraken(ccxt_pro::Kraken::with_config(config)),
            _ => return Err("WebSocket support is not available for this exchange.".into()),
        };
        Ok(Self {
            inner,
            exchange_id: exchange_id.to_string(),
            market_category: market_category.map(str::to_owned),
        })
    }

    fn market_params(&self) -> Params {
        if self.exchange_id == "bybit" {
            Params::new().with_str(
                "category",
                self.market_category.as_deref().unwrap_or("spot"),
            )
        } else {
            Params::none()
        }
    }

    async fn load_markets(&mut self) -> Result<(), String> {
        match &mut self.inner {
            ProExchangeInner::Binance(exchange) => exchange
                .load_markets(false, ())
                .await
                .map(|_| ())
                .map_err(|error| ccxt_error(&error)),
            ProExchangeInner::Bybit(exchange) => exchange
                .load_markets(false, ())
                .await
                .map(|_| ())
                .map_err(|error| ccxt_error(&error)),
            ProExchangeInner::Okx(exchange) => exchange
                .load_markets(false, ())
                .await
                .map(|_| ())
                .map_err(|error| ccxt_error(&error)),
            ProExchangeInner::Kraken(exchange) => exchange
                .load_markets(false, ())
                .await
                .map(|_| ())
                .map_err(|error| ccxt_error(&error)),
        }
    }

    async fn watch_once(&mut self, stream_type: &str, symbol: &str) -> Result<Value, String> {
        let params = self.market_params();
        match (&mut self.inner, stream_type) {
            (ProExchangeInner::Binance(exchange), "ticker") => exchange
                .watch_ticker(symbol, params.clone())
                .await
                .map(|value| ticker_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Bybit(exchange), "ticker") => exchange
                .watch_ticker(symbol, params.clone())
                .await
                .map(|value| ticker_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Okx(exchange), "ticker") => exchange
                .watch_ticker(symbol, params.clone())
                .await
                .map(|value| ticker_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Kraken(exchange), "ticker") => exchange
                .watch_ticker(symbol, params.clone())
                .await
                .map(|value| ticker_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Binance(exchange), "orderBook") => exchange
                .watch_order_book(symbol, Some(20), params.clone())
                .await
                .map(|value| order_book_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Bybit(exchange), "orderBook") => exchange
                .watch_order_book(symbol, Some(20), params.clone())
                .await
                .map(|value| order_book_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Okx(exchange), "orderBook") => exchange
                .watch_order_book(symbol, Some(20), params.clone())
                .await
                .map(|value| order_book_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Kraken(exchange), "orderBook") => exchange
                .watch_order_book(symbol, Some(20), params.clone())
                .await
                .map(|value| order_book_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Binance(exchange), "trades") => exchange
                .watch_trades(symbol, None, Some(50), params.clone())
                .await
                .map(|value| trades_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Bybit(exchange), "trades") => exchange
                .watch_trades(symbol, None, Some(50), params.clone())
                .await
                .map(|value| trades_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Okx(exchange), "trades") => exchange
                .watch_trades(symbol, None, Some(50), params.clone())
                .await
                .map(|value| trades_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Kraken(exchange), "trades") => exchange
                .watch_trades(symbol, None, Some(50), params.clone())
                .await
                .map(|value| trades_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Binance(exchange), "ohlcv") => exchange
                .watch_ohlcv(symbol, Some("1m"), None, Some(100), params.clone())
                .await
                .map(|value| candles_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Bybit(exchange), "ohlcv") => exchange
                .watch_ohlcv(symbol, Some("1m"), None, Some(100), params.clone())
                .await
                .map(|value| candles_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Okx(exchange), "ohlcv") => exchange
                .watch_ohlcv(symbol, Some("1m"), None, Some(100), params.clone())
                .await
                .map(|value| candles_value(&value))
                .map_err(|error| ccxt_error(&error)),
            (ProExchangeInner::Kraken(exchange), "ohlcv") => exchange
                .watch_ohlcv(symbol, Some("1m"), None, Some(100), params.clone())
                .await
                .map(|value| candles_value(&value))
                .map_err(|error| ccxt_error(&error)),
            _ => Err("Unsupported WebSocket stream type.".into()),
        }
    }

    async fn unsubscribe(&mut self, stream_type: &str, symbol: &str) {
        let params = self.market_params();
        match (&mut self.inner, stream_type) {
            (ProExchangeInner::Binance(exchange), "ticker") => {
                let _ = exchange.un_watch_ticker(symbol, params.clone()).await;
            }
            (ProExchangeInner::Bybit(exchange), "ticker") => {
                let _ = exchange.un_watch_ticker(symbol, params.clone()).await;
            }
            (ProExchangeInner::Okx(exchange), "ticker") => {
                let _ = exchange.un_watch_ticker(symbol, params.clone()).await;
            }
            // Kraken 4.5.96 does not expose un_watch_ticker; dropping the stream task releases its client.
            (ProExchangeInner::Binance(exchange), "orderBook") => {
                let _ = exchange.un_watch_order_book(symbol, params.clone()).await;
            }
            (ProExchangeInner::Bybit(exchange), "orderBook") => {
                let _ = exchange.un_watch_order_book(symbol, params.clone()).await;
            }
            (ProExchangeInner::Okx(exchange), "orderBook") => {
                let _ = exchange.un_watch_order_book(symbol, params.clone()).await;
            }
            // Kraken 4.5.96 does not expose un_watch_order_book.
            (ProExchangeInner::Binance(exchange), "trades") => {
                let _ = exchange.un_watch_trades(symbol, params.clone()).await;
            }
            (ProExchangeInner::Bybit(exchange), "trades") => {
                let _ = exchange.un_watch_trades(symbol, params.clone()).await;
            }
            (ProExchangeInner::Okx(exchange), "trades") => {
                let _ = exchange.un_watch_trades(symbol, params.clone()).await;
            }
            (ProExchangeInner::Kraken(exchange), "trades") => {
                let _ = exchange.un_watch_trades(symbol, params.clone()).await;
            }
            (ProExchangeInner::Binance(exchange), "ohlcv") => {
                let _ = exchange
                    .un_watch_ohlcv(symbol, Some("1m"), params.clone())
                    .await;
            }
            (ProExchangeInner::Bybit(exchange), "ohlcv") => {
                let _ = exchange
                    .un_watch_ohlcv(symbol, Some("1m"), params.clone())
                    .await;
            }
            (ProExchangeInner::Okx(exchange), "ohlcv") => {
                let _ = exchange
                    .un_watch_ohlcv(symbol, Some("1m"), params.clone())
                    .await;
            }
            (ProExchangeInner::Kraken(exchange), "ohlcv") => {
                let _ = exchange
                    .un_watch_ohlcv(symbol, Some("1m"), params.clone())
                    .await;
            }
            _ => {}
        }
    }
}
fn emit_stream_event(
    app: &AppHandle,
    stream_id: &str,
    connection_id: &str,
    exchange_id: &str,
    stream_type: &str,
    symbol: &str,
    status: &str,
    payload: Option<Value>,
    error: Option<String>,
) {
    let event = StreamEvent {
        stream_id: stream_id.to_string(),
        connection_id: connection_id.to_string(),
        exchange_id: exchange_id.to_string(),
        stream_type: stream_type.to_string(),
        symbol: symbol.to_string(),
        status: status.to_string(),
        payload,
        error,
        received_at: now_ms(),
    };
    let _ = app.emit("integrations:stream", event);
}

#[tauri::command]
pub async fn integrations_start_stream(
    app: AppHandle,
    state: State<'_, IntegrationsState>,
    connection_id: String,
    symbol: String,
    stream_type: String,
    market_category: Option<String>,
) -> Result<String, String> {
    validate_symbol(&symbol)?;
    let connection = state.get_connection(&connection_id)?;
    let exchange_id = connection.metadata.exchange_id.clone();
    validate_market_category(&exchange_id, market_category.as_deref())?;
    if !matches!(
        stream_type.as_str(),
        "ticker" | "orderBook" | "trades" | "ohlcv"
    ) {
        return Err("Choose ticker, orderBook, trades or ohlcv for the market stream.".into());
    }
    state.wait_for_exchange_rate_limit(&exchange_id).await;
    let mut exchange = ProExchange::new(&exchange_id, market_category.as_deref())?;
    exchange.load_markets().await?;

    let sequence = STREAM_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let stream_id = format!("{connection_id}-{sequence}");
    {
        let streams = state
            .streams
            .lock()
            .map_err(|_| "WebSocket stream state is unavailable.".to_string())?;
        if streams.len() >= MAX_STREAMS {
            return Err(format!(
                "The WebSocket stream limit of {MAX_STREAMS} has been reached."
            ));
        }
    }

    let (stop_tx, mut stop_rx) = watch::channel(false);
    {
        let mut streams = state
            .streams
            .lock()
            .map_err(|_| "WebSocket stream state is unavailable.".to_string())?;
        if streams.len() >= MAX_STREAMS {
            return Err(format!(
                "The WebSocket stream limit of {MAX_STREAMS} has been reached."
            ));
        }
        streams.insert(
            stream_id.clone(),
            StreamHandle {
                connection_id: connection_id.clone(),
                stop: stop_tx,
            },
        );
    }

    let task_app = app.clone();
    let task_streams = Arc::clone(&state.streams);
    let task_stream_id = stream_id.clone();
    let task_connection_id = connection_id.clone();
    let task_exchange_id = exchange_id.clone();
    let task_stream_type = stream_type.clone();
    let task_symbol = symbol.clone();

    emit_stream_event(
        &app,
        &stream_id,
        &connection_id,
        &exchange_id,
        &stream_type,
        &symbol,
        "connecting",
        None,
        None,
    );

    tauri::async_runtime::spawn(async move {
        let mut backoff = Duration::from_millis(500);
        loop {
            tokio::select! {
                changed = stop_rx.changed() => {
                    let _ = changed;
                    exchange.unsubscribe(&task_stream_type, &task_symbol).await;
                    break;
                }
                result = exchange.watch_once(&task_stream_type, &task_symbol) => {
                    match result {
                        Ok(payload) => {
                            backoff = Duration::from_millis(500);
                            emit_stream_event(
                                &task_app,
                                &task_stream_id,
                                &task_connection_id,
                                &task_exchange_id,
                                &task_stream_type,
                                &task_symbol,
                                "data",
                                Some(payload),
                                None,
                            );
                        }
                        Err(error) => {
                            let retryable = error.contains("\"retryable\":true");
                            emit_stream_event(
                                &task_app,
                                &task_stream_id,
                                &task_connection_id,
                                &task_exchange_id,
                                &task_stream_type,
                                &task_symbol,
                                "error",
                                None,
                                Some(error),
                            );
                            if !retryable {
                                break;
                            }
                            tokio::select! {
                                _ = sleep(backoff) => {}
                                changed = stop_rx.changed() => {
                                    let _ = changed;
                                    exchange.unsubscribe(&task_stream_type, &task_symbol).await;
                                    break;
                                }
                            }
                            backoff = (backoff + backoff).min(Duration::from_secs(30));
                        }
                    }
                }
            }
        }
        emit_stream_event(
            &task_app,
            &task_stream_id,
            &task_connection_id,
            &task_exchange_id,
            &task_stream_type,
            &task_symbol,
            "stopped",
            None,
            None,
        );
        if let Ok(mut streams) = task_streams.lock() {
            streams.remove(&task_stream_id);
        }
    });

    Ok(stream_id)
}

#[tauri::command]
pub fn integrations_stop_stream(
    state: State<'_, IntegrationsState>,
    stream_id: String,
) -> Result<(), String> {
    let stream = state
        .streams
        .lock()
        .map_err(|_| "WebSocket stream state is unavailable.".to_string())?
        .remove(&stream_id);
    if let Some(stream) = stream {
        let _ = stream.stop.send(true);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_contains_only_compiled_exchange_features() {
        let ids: Vec<String> = exchange_catalog()
            .into_iter()
            .map(|exchange| exchange.id)
            .collect();
        assert_eq!(ids, vec!["binance", "bybit", "okx", "kraken"]);
        assert!(is_supported_exchange("bybit"));
        assert!(!is_supported_exchange("unknown"));
    }

    #[test]
    fn connection_ids_reject_paths_and_whitespace() {
        assert!(validate_connection_id("bybit-main_1").is_ok());
        assert!(validate_connection_id("public-binance-default").is_ok());
        assert!(validate_connection_id("../credentials").is_err());
        assert!(validate_connection_id("bad id").is_err());
    }

    #[test]
    fn symbols_and_timeframes_are_validated_before_network_calls() {
        assert!(validate_symbol("BTC/USDT").is_ok());
        assert!(validate_symbol("BTC/USDT:USDT").is_ok());
        assert!(validate_symbol("BTC/USDT:USDT-260626").is_ok());
        assert!(validate_symbol("BTC/USDT:USDT-").is_err());
        assert!(validate_symbol("BTC/USDT:").is_err());
        assert!(validate_symbol("BTC/USDT:USDT:USDT").is_err());
        assert!(validate_symbol("BTCUSDT").is_err());
        assert!(validate_symbol("../secret").is_err());
        assert!(validate_timeframe("1h").is_ok());
        assert!(validate_timeframe("7m").is_err());
    }

    #[test]
    fn market_categories_are_exchange_specific() {
        assert!(validate_market_category("bybit", Some("linear")).is_ok());
        assert!(validate_market_category("bybit", Some("inverse")).is_ok());
        assert!(validate_market_category("binance", Some("swap")).is_ok());
        assert!(validate_market_category("binance", Some("margin")).is_ok());
        assert!(validate_market_category("binance", Some("future")).is_ok());
        assert!(validate_market_category("okx", Some("swap")).is_ok());
        assert!(validate_market_category("okx", Some("future")).is_ok());
        assert!(validate_market_category("kraken", Some("swap")).is_err());
        assert!(validate_market_category("unknown", Some("spot")).is_err());
    }
    #[test]
    fn supported_ohlcv_timeframes_have_fixed_millisecond_intervals() {
        assert_eq!(timeframe_ms("1m"), Some(60_000));
        assert_eq!(timeframe_ms("5m"), Some(300_000));
        assert_eq!(timeframe_ms("15m"), Some(900_000));
        assert_eq!(timeframe_ms("30m"), Some(1_800_000));
        assert_eq!(timeframe_ms("1h"), Some(3_600_000));
        assert_eq!(timeframe_ms("4h"), Some(14_400_000));
        assert_eq!(timeframe_ms("1d"), Some(86_400_000));
        assert_eq!(timeframe_ms("1w"), None);
        assert_eq!(timeframe_ms("7m"), None);
    }

}
