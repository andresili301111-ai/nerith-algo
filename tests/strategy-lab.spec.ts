import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("visual strategy builder adds and persists nodes", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Builder", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Strategy Builder" })).toBeVisible();
  await expect(page.locator(".react-flow__node-condition .react-flow__handle")).toHaveCount(3);
  await expect(page.locator(".builder-condition-inputs").getByText("Fast SMA")).toBeVisible();
  await expect(page.locator(".builder-condition-inputs").getByText("Slow SMA")).toBeVisible();
  await page.getByRole("button", { name: "RSI indicator" }).click();
  await expect(page.locator(".builder-canvas").getByText("RSI indicator")).toBeVisible();
  await page.getByRole("button", { name: "Save flow" }).click();
  await expect(page.getByRole("button", { name: "Saved locally" })).toBeVisible();
});

test("builder upgrades a previously saved single-input crossover flow", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("nerith.strategy-flow.v1", JSON.stringify({
    nodes: [
      { id: "market", type: "input", position: { x: 40, y: 180 }, data: { label: "Market data · OHLCV" } },
      { id: "indicator", position: { x: 320, y: 180 }, data: { label: "Indicator · SMA 20" } },
      { id: "condition", position: { x: 640, y: 180 }, data: { label: "Condition · Cross above" } },
      { id: "output", type: "output", position: { x: 960, y: 180 }, data: { label: "Signal · Enter long" } }
    ],
    edges: [
      { id: "e1", source: "market", target: "indicator" },
      { id: "e2", source: "indicator", target: "condition" },
      { id: "e3", source: "condition", target: "output" }
    ]
  })));
  await page.reload();
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Builder", exact: true }).click();
  await expect(page.locator(".react-flow__node-condition .react-flow__handle")).toHaveCount(3);
  await expect(page.locator(".builder-condition-inputs").getByText("Fast SMA")).toBeVisible();
  await expect(page.locator(".builder-condition-inputs").getByText("Slow SMA")).toBeVisible();
});

test("builder will not save a crossover condition with missing inputs", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Builder", exact: true }).click();
  await page.getByRole("button", { name: "Condition", exact: true }).click();
  await page.getByRole("button", { name: "Save flow" }).click();
  await expect(page.getByRole("alert")).toContainText("Connect both inputs");
});

test("CSV candles can be imported and simulated locally", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Backtesting", exact: true }).click();
  const closes = [10,10,10,10,10,11,12,13,14,15,14,13,12,11,10,9,8,7,6,5];
  const lines = ["time,open,high,low,close,volume", ...closes.map((close, i) => {
    const time = new Date(Date.UTC(2024, 0, 1, i)).toISOString();
    return [time, close, close + 1, close - 1, close, 1000].join(",");
  })];
  await page.locator('input[type="file"]').setInputFiles({
    name: "sample-candles.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(lines.join("\n")),
  });
  await expect(page.getByText(/20 candles loaded/)).toBeVisible();
  await page.getByLabel("Fast SMA").fill("3");
  await page.getByLabel("Slow SMA").fill("5");
  await page.getByRole("button", { name: /Run backtest/ }).click();
  await expect(page.getByText("FINAL EQUITY")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Strategy performance" })).toBeVisible();
  await page.getByLabel("Quote currency").fill("EUR");
  await expect(page.getByRole("heading", { name: "Waiting for a backtest" })).toBeVisible();
  await page.getByRole("button", { name: /Run backtest/ }).click();
  await expect(page.locator(".backtest-metrics").getByText(/€/).first()).toBeVisible();
  await page.getByLabel("Quote currency").fill("USDT");
  await expect(page.getByRole("heading", { name: "Waiting for a backtest" })).toBeVisible();
  await page.getByRole("button", { name: /Run backtest/ }).click();
  await expect(page.locator(".backtest-metrics").getByText(/USDT/).first()).toBeVisible();
  await page.getByLabel("Quote currency").fill("US");
  await page.getByRole("button", { name: /Run backtest/ }).click();
  await expect(page.getByRole("alert")).toContainText("3–5 letter currency or token code");
  await page.getByLabel("Fee (%) per side").fill("0.5");
  await expect(page.getByRole("heading", { name: "Waiting for a backtest" })).toBeVisible();
});

test("strategy templates expose type-specific valid parameters", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("button", { name: "New strategy" }).click();
  await page.getByRole("button", { name: /Bollinger Mean Reversion/ }).click();
  await expect(page.getByText("Band period")).toBeVisible();
  await expect(page.getByText("Standard deviations", { exact: true })).toBeVisible();
  await expect(page.getByText("Fast SMA period")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save strategy" })).toBeEnabled();
  await page.getByRole("button", { name: "Save strategy" }).click();
  await expect(page.getByText("Strategy saved locally on this device.")).toBeVisible();
  await expect(page.locator(".strategy-status.ready").getByText("Configured")).toBeVisible();
});

test("moving-average strategy cannot be marked Ready with reversed periods", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("button", { name: "New strategy" }).click();
  await page.getByRole("button", { name: /Blank strategy/ }).click();
  await page.getByLabel("Fast SMA period").fill("50");
  await page.getByLabel("Slow SMA period").fill("20");
  await expect(page.getByRole("button", { name: "Save strategy" })).toBeDisabled();
  await expect(page.getByText("Slow SMA must be greater than Fast SMA.")).toBeVisible();
});
