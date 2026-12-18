import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("compact dashboard explains the local demo and offers clear next steps", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "Overview." })).toBeVisible();
  await expect(page.getByText("LOCAL DEMO", { exact: true })).toBeVisible();
  await expect(page.getByText(/No exchange accounts, live balances or orders are connected/)).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main navigation" }).getByRole("button")).toHaveCount(5);
  await expect(page.getByRole("button", { name: /Create a strategy/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Test a strategy/ })).toBeVisible();
});

test("user can create and persist a strategy locally from the compact workspace", async ({ page }) => {
  await page.getByRole("button", { name: "Create strategy" }).click();
  await page.getByRole("tab", { name: "My strategies" }).click();
  await expect(page.getByRole("heading", { name: "Strategies." })).toBeVisible();
  await page.getByRole("button", { name: "New strategy" }).click();
  await page.getByRole("button", { name: /Blank strategy/ }).click();
  await page.getByPlaceholder("e.g. BTC trend following").fill("Playwright test strategy");
  await page.getByRole("button", { name: "Save strategy" }).click();

  await expect(page.getByRole("heading", { name: "Playwright test strategy" })).toBeVisible();
  await expect(page.getByText("Strategy saved locally on this device.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Create strategy" }).click();
  await page.getByRole("tab", { name: "My strategies" }).click();
  await expect(page.getByRole("heading", { name: "Playwright test strategy" })).toBeVisible();
});

test("Code Editor is nested under Create strategy and can create a local source file", async ({ page }) => {
  await page.getByRole("button", { name: "Create strategy" }).click();
  await page.getByRole("tab", { name: "Code editor" }).click();
  await expect(page.getByRole("heading", { name: /Code Editor/ })).toBeVisible();
  await expect(page.getByText("LOCAL DRAFT · NOT EXECUTED")).toBeVisible();
  await expect(page.getByRole("tab", { name: "momentum_strategy.py", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New file" }).click();
  await expect(page.getByRole("tab", { name: "strategy.py", exact: true })).toBeVisible();
});
