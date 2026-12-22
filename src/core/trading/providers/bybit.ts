import type { Candle, MarketDataProvider, Timeframe } from "../types";
import { normalizeMarketSymbol, timeframeMilliseconds, validateCandles } from "../market-data";

export type BybitMarketCategory = "spot" | "linear" | "inverse";

type BybitPayload = {
  retCode?: unknown;
  result?: { list?: unknown };
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const BASE_URL = "https://api.bybit.com";
const MAX_PAGE_SIZE = 1000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const BYBIT_INTERVAL: Record<Timeframe, string> = {
  "1m": "1",
  "5m": "5",
  "15m": "15",
  "30m": "30",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};

/**
 * Credential-free historical candle adapter for Bybit V5.
 *
 * The adapter is deliberately read-only: it calls only /v5/market/kline,
 * never sends credentials, and cannot submit or cancel orders.
 */
export class BybitPublicMarketData implements MarketDataProvider {
  readonly id = "bybit-public";
  readonly name = "Bybit public market data";

  constructor(
    private readonly category: BybitMarketCategory = "spot",
    private readonly fetcher: FetchLike = globalThis.fetch.bind(globalThis),
    private readonly baseUrl = BASE_URL,
    private readonly clock: () => number = Date.now,
  ) {
    if (category !== "spot" && category !== "linear" && category !== "inverse") {
      throw new Error("Bybit market category must be spot, linear or inverse.");
    }
  }

  async fetchCandles(
    market: string,
    timeframe: Timeframe,
    since: number,
    limit: number,
  ): Promise<Candle[]> {
    const normalizedMarket = normalizeMarketSymbol(market);
    if (!Number.isSafeInteger(since) || since < 0) {
      throw new Error("Market history start must be a non-negative millisecond timestamp.");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) {
      throw new Error("Market history limit must be between 1 and 5000 candles.");
    }

    const intervalMs = timeframeMilliseconds(timeframe);
    const symbol = normalizedMarket.split(":")[0].replace("/", "");
    const now = this.clock();
    const requestedEnd = since + limit * intervalMs - 1;
    if (!Number.isSafeInteger(requestedEnd)) {
      throw new Error("Requested market history range is too large.");
    }

    // Bybit returns the newest candles first. Page backwards from the requested
    // end, then sort once; this avoids silently skipping older candles.
    const candles = new Map<number, Candle>();
    let cursor = Math.min(requestedEnd, now - 1);
    let pages = 0;
    const maxPages = Math.ceil(limit / MAX_PAGE_SIZE) + 1;

    while (candles.size < limit && cursor >= since && pages < maxPages) {
      const pageLimit = Math.min(MAX_PAGE_SIZE, limit - candles.size);
      const url = new URL("/v5/market/kline", this.baseUrl);
      url.searchParams.set("category", this.category);
      url.searchParams.set("symbol", symbol);
      url.searchParams.set("interval", BYBIT_INTERVAL[timeframe]);
      url.searchParams.set("start", String(since));
      url.searchParams.set("end", String(cursor));
      url.searchParams.set("limit", String(pageLimit));

      const response = await this.fetcher(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok || response.redirected) {
        throw new Error(`Bybit public market request failed (HTTP ${response.status}).`);
      }

      const body = await response.text();
      if (body.length > MAX_RESPONSE_BYTES) {
        throw new Error("Bybit market response exceeded the 4 MiB safety limit.");
      }

      let payload: BybitPayload;
      try {
        payload = JSON.parse(body) as BybitPayload;
      } catch {
        throw new Error("Bybit returned an invalid market-data response.");
      }

      if (payload.retCode !== 0) {
        if (payload.retCode === 10006 || payload.retCode === 10016) {
          throw new Error("Bybit public API is rate-limited or temporarily unavailable. Wait before retrying.");
        }
        throw new Error(`Bybit rejected the public market-data request (code ${String(payload.retCode ?? "unknown")}).`);
      }

      const rows = payload.result?.list;
      if (!Array.isArray(rows) || rows.length > pageLimit) {
        throw new Error("Bybit returned an invalid candle page.");
      }
      if (rows.length === 0) break;

      let oldest = Number.POSITIVE_INFINITY;
      for (const raw of rows) {
        if (!Array.isArray(raw) || raw.length < 6) {
          throw new Error("Bybit returned a malformed candle row.");
        }
        const time = Number(raw[0]);
        const candle: Candle = {
          time,
          open: Number(raw[1]),
          high: Number(raw[2]),
          low: Number(raw[3]),
          close: Number(raw[4]),
          volume: Number(raw[5]),
        };
        if (!Number.isSafeInteger(time) || time < since || time > cursor || time % intervalMs !== 0) {
          throw new Error("Bybit returned a candle outside the requested interval or time range.");
        }
        // Historical tests must not accidentally include the still-forming bar.
        if (time + intervalMs <= now) {
          validateCandles([candle]);
          const previous = candles.get(time);
          if (previous && (
            previous.open !== candle.open || previous.high !== candle.high ||
            previous.low !== candle.low || previous.close !== candle.close ||
            previous.volume !== candle.volume
          )) {
            throw new Error("Bybit returned conflicting candles for the same timestamp.");
          }
          candles.set(time, candle);
        }
        oldest = Math.min(oldest, time);
      }

      pages += 1;
      if (!Number.isFinite(oldest) || oldest > cursor) {
        throw new Error("Bybit candle pagination did not advance.");
      }
      if (rows.length < pageLimit || oldest <= since) break;
      cursor = oldest - 1;
    }

    return candles.size
      ? validateCandles([...candles.values()].sort((left, right) => left.time - right.time).slice(-limit))
      : [];
  }
}
