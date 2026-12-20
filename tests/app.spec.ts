import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("restored dashboard explains the local demo and exposes all workspace sections", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByText("LOCAL WORKSPACE", { exact: true })).toBeVisible();
  await expect(page.getByText("Designed for clarity. Built for control.", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Exchange accounts, live balances and order execution are not connected/)).toBeVisible();

  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await expect(navigation.getByRole("button")).toHaveCount(8);
  for (const section of ["Overview", "Strategies", "Builder", "Bots", "Markets", "Backtesting", "Integrations", "Settings"]) {
    await expect(navigation.getByRole("button", { name: section, exact: true })).toBeVisible();
  }
  await expect(page.getByText("Stored locally", { exact: true })).toBeVisible();
  await expect(page.getByText("CSV import", { exact: true })).toBeVisible();
  await expect(page.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Strategy library/ })).toHaveCount(0);
});

test("user can create and persist a strategy locally from Strategies", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await expect(page.getByRole("tabpanel").getByRole("heading", { name: "Strategies", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New strategy" }).click();
  await page.getByRole("button", { name: /Blank strategy/ }).click();
  await page.getByPlaceholder("e.g. BTC trend following").fill("Playwright test strategy");
  await page.getByRole("button", { name: "Save strategy" }).click();

  await expect(page.getByRole("heading", { name: "Playwright test strategy" })).toBeVisible();
  await expect(page.getByText("Strategy saved locally on this device.")).toBeVisible();
  await page.reload();
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Playwright test strategy" })).toBeVisible();
});

test("Code Editor is nested under Strategies and can create a local source file", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("tab", { name: "Code editor" }).click();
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
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("tab", { name: "Code editor" }).click();
  await expect(page.getByRole("tab", { name: "saved_strategy.py", exact: true })).toBeVisible();
});


test("Code Editor toggles the bottom panel with Ctrl+Backquote", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("tab", { name: "Code editor" }).click();
  const panel = page.locator(".ide-bottom-panel");
  await expect(panel).not.toHaveClass(/is-hidden/);
  await page.keyboard.press("Control+Backquote");
  await expect(panel).toHaveClass(/is-hidden/);
  await page.keyboard.press("Control+Backquote");
  await expect(panel).not.toHaveClass(/is-hidden/);
});

test("browser preview never pretends to provide a native terminal", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("tab", { name: "Code editor" }).click();
  await page.getByRole("button", { name: "TERMINAL", exact: true }).click();
  await expect(page.getByText("Native terminal is available in the installed desktop application, not in the browser preview.")).toBeVisible();
});

test("Code Editor reports TypeScript diagnostics in the Problems panel", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("tab", { name: "Code editor" }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "diagnostic-check.ts",
    mimeType: "text/plain",
    buffer: Buffer.from('const amount: number = "not a number";\n'),
  });
  await page.getByRole("button", { name: "PROBLEMS" }).click();
  await expect(page.getByText(/Type 'string' is not assignable to type 'number'/)).toBeVisible({ timeout: 10000 });
});

test("Code Editor exposes a read-only Source Control panel in browser preview", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("tab", { name: "Code editor" }).click();
  await page.getByTitle("Source control").click();
  await expect(page.getByRole("button", { name: "SOURCE CONTROL", exact: true })).toHaveClass(/active/);
  await expect(page.getByText("Git status is available in the native desktop workspace.")).toBeVisible();
});


test("Markets loads read-only Bybit history without exchange credentials", async ({ page }) => {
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

  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Markets", exact: true }).click();
  await page.getByRole("button", { name: "Load market history" }).click();
  await expect(page.getByRole("heading", { name: "BTC/USDT · 1h" })).toBeVisible();
  await expect(page.getByText("PUBLIC DATA · NO ORDERS")).toBeVisible();
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeEnabled();
  await expect(page.getByText("Bybit public API")).toBeVisible();
  expect(intercepted).toBe(true);
});
