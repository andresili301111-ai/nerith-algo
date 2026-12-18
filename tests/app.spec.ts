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
