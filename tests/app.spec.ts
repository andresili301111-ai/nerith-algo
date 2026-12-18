import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("dashboard loads and clearly identifies demo data", async ({ page }) => {
  await expect(page.getByRole("heading", { name: /Good evening/ })).toBeVisible();
  await expect(page.getByText("DEMO ENVIRONMENT")).toBeVisible();
  await expect(page.getByText(/sample data, not live balances/)).toBeVisible();
});

test("user can create and persist a strategy locally", async ({ page }) => {
  await page.getByRole("button", { name: "Strategies" }).click();
  await expect(page.getByRole("heading", { name: "Strategies." })).toBeVisible();
  await page.getByRole("button", { name: "New strategy" }).click();
  await page.getByRole("button", { name: /Blank strategy/ }).click();
  await page.getByPlaceholder("e.g. BTC trend following").fill("Playwright test strategy");
  await page.getByRole("button", { name: "Save strategy" }).click();

  await expect(page.getByRole("heading", { name: "Playwright test strategy" })).toBeVisible();
  await expect(page.getByText("Strategy saved locally on this device.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Strategies" }).click();
  await expect(page.getByRole("heading", { name: "Playwright test strategy" })).toBeVisible();
});


test("Code Editor opens with a Python template and saves edits locally", async ({ page }) => {
  await page.getByRole("button", { name: "Code Editor" }).click();
  await expect(page.getByRole("heading", { name: "Code Editor." })).toBeVisible();
  await expect(page.getByText("Safe mode: code is edited and stored locally only.", { exact: false })).toBeVisible();
  await expect(page.getByText("strategy.py", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Save files" }).click();
  await expect(page.getByRole("status")).toContainText("Saved to this browser");
});

test("Code Editor performs only a basic delimiter check and does not execute code", async ({ page }) => {
  await page.getByRole("button", { name: "Code Editor" }).click();
  await page.getByRole("button", { name: "Basic check" }).click();
  await expect(page.getByRole("status")).toContainText("Basic bracket and string checks passed");
  await expect(page.getByText(/Python execution and full syntax diagnostics are not available/)).toBeVisible();
});
