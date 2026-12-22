import { expect, test } from "@playwright/test";
import { BybitPublicMarketData } from "../src/core/trading/providers/bybit";

test("Bybit inverse candles use the inverse category and normalized contract symbol", async () => {
  const now = 1_700_000_100_000;
  const candleTime = Math.floor(now / 60_000) * 60_000 - 60_000;
  let requestedUrl = "";

  const provider = new BybitPublicMarketData(
    "inverse",
    async (input) => {
      requestedUrl = String(input);
      return new Response(JSON.stringify({
        retCode: 0,
        result: {
          list: [[String(candleTime), "1", "2", "1", "2", "3"]],
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    "https://api.bybit.com",
    () => now,
  );

  const candles = await provider.fetchCandles("BTC/USD:BTC", "1m", candleTime, 1);

  const url = new URL(requestedUrl);
  expect(url.searchParams.get("category")).toBe("inverse");
  expect(url.searchParams.get("symbol")).toBe("BTCUSD");
  expect(candles).toHaveLength(1);
  expect(candles[0].time).toBe(candleTime);
});
