import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("restored dashboard explains the local demo and exposes all workspace sections", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "Overview." })).toBeVisible();
  await expect(page.getByText("LOCAL DEMO", { exact: true })).toBeVisible();
  await expect(page.getByText(/No exchange accounts, live balances or orders are connected/)).toBeVisible();

  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await expect(navigation.getByRole("button")).toHaveCount(8);
  for (const section of ["Overview", "Strategies", "Builder", "Bots", "Markets", "Backtesting", "Integrations", "Settings"]) {
    await expect(navigation.getByRole("button", { name: section, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: /Manage strategies/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Backtesting/ }).first()).toBeVisible();
});

test("user can create and persist a strategy locally from Strategies", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await expect(page.getByRole("tabpanel").getByRole("heading", { name: "Strategies." })).toBeVisible();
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
  await page.getByRole("button", { name: "New file" }).click();
  await expect(page.getByRole("tab", { name: "strategy.py", exact: true })).toBeVisible();
});

test("Code Editor exposes command palette and workspace-wide search", async ({ page }) => {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Strategies", exact: true }).click();
  await page.getByRole("tab", { name: "Code editor" }).click();
  await page.getByRole("button", { name: "Commands" }).click();
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await expect(page.getByRole("dialog").getByText("New file", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Search workspace" }).click();
  await page.getByPlaceholder("Search in all workspace files…").fill("calculate_signal");
  await page.keyboard.press("Enter");
  await expect(page.getByText("momentum_strategy.py:19", { exact: true })).toBeVisible();
});
