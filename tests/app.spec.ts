import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("spatial workspace boots with the core, local-only controls and all navigation sections", async ({ page }) => {
  await expect(page.getByText("NERITH // QUANT WORKSPACE")).toBeVisible();
  await expect(page.getByText("LOCAL RESEARCH ENVIRONMENT")).toBeVisible();
  await expect(page.getByText("READ-ONLY EXCHANGE DATA")).toBeVisible();
  await expect(page.locator(".nq-sidebar")).toBeVisible();
  for (const section of ["Overview", "Strategies", "Builder", "Code Editor", "Bots", "Markets", "Backtesting", "Integrations", "Settings"]) {
    await expect(page.locator(".nq-sidebar").getByRole("button", { name: new RegExp(section) })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: /RUN VISUAL TEST/ })).toBeVisible();
  await expect(page.getByText("VISUAL SIMULATION ONLY")).toBeVisible();
  await expect(page.getByText("DEMO TICKER · NOT EXCHANGE DATA")).toBeVisible();
  await expect(page.getByText("LIVE EXECUTION OFFLINE")).toBeVisible();
});

test("user can create and persist a strategy locally from Strategies", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Strategies", exact: true }).click();
  await expect(page.locator(".page-heading").getByRole("heading", { name: "Strategies", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New strategy" }).click();
  await page.getByRole("button", { name: /Blank strategy/ }).click();
  await page.getByPlaceholder("e.g. BTC trend following").fill("Playwright test strategy");
  await page.getByRole("button", { name: "Save strategy" }).click();

  await expect(page.getByRole("heading", { name: "Playwright test strategy" })).toBeVisible();
  await expect(page.getByText("Strategy saved locally on this device.")).toBeVisible();
  await page.reload();
  await page.locator(".nq-sidebar").getByRole("button", { name: "Strategies", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Playwright test strategy" })).toBeVisible();
});

test("Code Editor is a first-class workspace section and can create a local source file", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Code Editor", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Code Editor/ })).toBeVisible();
  await expect(page.getByText("LOCAL DRAFT · NOT EXECUTED")).toBeVisible();
  await expect(page.getByRole("tab", { name: "momentum_strategy.py", exact: true })).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept("strategy.py"));
  await page.getByTitle("New file").click();
  await expect(page.getByRole("tab", { name: "strategy.py", exact: true })).toBeVisible();
});


test("Code Editor migrates previously saved local source files", async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem("nerith.code-editor.files.v1", JSON.stringify([
      { id: "legacy-file-1", name: "saved_strategy.py", content: "# saved strategy from the previous editor" }
    ]));
  });
  await page.locator(".nq-sidebar").getByRole("button", { name: "Code Editor", exact: true }).click();
  await expect(page.getByRole("tab", { name: "saved_strategy.py", exact: true })).toBeVisible();
});


test("Code Editor toggles the bottom panel with Ctrl+Backquote", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Code Editor", exact: true }).click();
  const panel = page.locator(".ide-bottom-panel");
  await expect(panel).not.toHaveClass(/is-hidden/);
  await page.keyboard.press("Control+Backquote");
  await expect(panel).toHaveClass(/is-hidden/);
  await page.keyboard.press("Control+Backquote");
  await expect(panel).not.toHaveClass(/is-hidden/);
});

test("browser preview never pretends to provide a native terminal", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Code Editor", exact: true }).click();
  await page.getByRole("button", { name: "TERMINAL", exact: true }).click();
  await expect(page.getByText("Native terminal is available in the installed desktop application, not in the browser preview.")).toBeVisible();
});

test("Code Editor reports TypeScript diagnostics in the Problems panel", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Code Editor", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "diagnostic-check.ts",
    mimeType: "text/plain",
    buffer: Buffer.from('const amount: number = "not a number";\n'),
  });
  await page.getByRole("button", { name: "PROBLEMS" }).click();
  await expect(page.getByText(/Type 'string' is not assignable to type 'number'/)).toBeVisible({ timeout: 10000 });
});

test("Code Editor exposes a read-only Source Control panel in browser preview", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Code Editor", exact: true }).click();
  await page.getByTitle("Source control").click();
  await expect(page.getByRole("button", { name: "SOURCE CONTROL", exact: true })).toHaveClass(/active/);
  await expect(page.getByText("Git status is available in the native desktop workspace.")).toBeVisible();
});


test("Markets loads read-only CCXT Bybit history without exchange credentials", async ({ page }) => {
  const interval = 60 * 60 * 1000;
  let intercepted = false;
  await page.route(/https:\/\/api\.bybit\.com\/v5\/market\/kline.*/, async (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("category")).toBe("spot");
    expect(url.searchParams.get("symbol")).toBe("BTCUSDT");
    expect(url.searchParams.get("interval")).toBe("60");
    const end = Number(url.searchParams.get("end"));
    expect(Number.isSafeInteger(end)).toBe(true);
    // Build fixtures from the exact request range, avoiding a clock-boundary race.
    const latestClosedStart = Math.floor(end / interval) * interval;
    const rows = Array.from({ length: 3 }, (_, index) => [
      String(latestClosedStart - index * interval),
      "60000", "61000", "59000", "60500", "12", "726000",
    ]);
    intercepted = true;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ retCode: 0, result: { list: rows } }),
    });
  });

  await page.locator(".nq-sidebar").getByRole("button", { name: "Markets", exact: true }).click();
  await page.getByRole("button", { name: "Load market history" }).click();
  await expect(page.getByRole("heading", { name: "BTC/USDT · 1h" })).toBeVisible();
  await expect(page.getByText("CCXT MARKET API · READ ONLY")).toBeVisible();
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeEnabled();
  await expect(page.getByText("CCXT unified API")).toBeVisible();
  expect(intercepted).toBe(true);
});


test("Integrations exposes the compiled exchange registry and keeps browser preview credential-free", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Integrations", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Integrations", exact: true })).toBeVisible();
  await expect(page.getByText("Desktop runtime required")).toBeVisible();
  await expect(page.locator(".nq-int-provider").filter({ hasText: "Bybit" })).toBeVisible();
  await expect(page.locator(".nq-int-provider").filter({ hasText: "Binance" })).toBeVisible();
  await expect(page.locator(".nq-int-provider").filter({ hasText: "OKX" })).toBeVisible();
  await expect(page.locator(".nq-int-provider").filter({ hasText: "Kraken" })).toBeVisible();
  await expect(page.getByRole("button", { name: /SAVE CONNECTION/ })).toBeDisabled();
  await expect(page.locator('input[placeholder="Paste API key"]')).toBeDisabled();
  await expect(page.locator('input[placeholder="Paste API secret"]')).toBeDisabled();
  await expect(page.getByText("NO ORDER ENDPOINTS")).toBeVisible();

  await page.locator(".nq-int-side").getByRole("button", { name: "Market data" }).click();
  await expect(page.getByRole("heading", { name: "Market data", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Ticker/ })).toBeDisabled();
  await expect(page.getByText("PUBLIC ENDPOINTS")).toBeVisible();
});


test("Integrations exposes the OHLCV stream option", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Integrations", exact: true }).click();
  await page.locator(".nq-int-side").getByRole("button", { name: "WebSocket streams" }).click();
  await expect(page.getByRole("option", { name: "OHLCV · 1m" })).toBeAttached();
});


test("Markets shows only the market categories compiled for the selected exchange", async ({ page }) => {
  await page.locator(".nq-sidebar").getByRole("button", { name: "Markets", exact: true }).click();
  const exchange = page.getByLabel("Exchange");
  const category = page.getByLabel("Market category");

  await exchange.selectOption("binance");
  await expect(category.locator("option")).toHaveText([
    "Spot", "Margin", "Perpetual swap", "Dated futures",
  ]);

  await exchange.selectOption("okx");
  await expect(category.locator("option")).toHaveText([
    "Spot", "Perpetual swap", "Dated futures",
  ]);

  await exchange.selectOption("bybit");
  await expect(category.locator("option")).toHaveText([
    "Spot", "USDT perpetual", "Inverse perpetual",
  ]);

  await exchange.selectOption("kraken");
  await expect(category.locator("option")).toHaveText(["Spot"]);
});
