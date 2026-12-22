import { expect, test } from "@playwright/test";
import { expectAccessible, expectNoHorizontalScroll, fresh, signIn } from "./helpers.ts";

test.describe("StockPilot", () => {
  test("landing and sign-in pages state demo mode and pass accessibility checks in both themes", async ({ page }) => {
    for (const scheme of ["light", "dark"] as const) {
      await fresh(page, scheme);
      await expect(page.getByRole("note")).toContainText("Demo mode");
      await expectAccessible(page, `landing ${scheme}`);
      await expectNoHorizontalScroll(page, "landing");
      await page.goto("./#/login");
      await expect(page.getByRole("heading", { name: "Demo accounts" })).toBeVisible();
      await expectAccessible(page, `login ${scheme}`);
    }
  });

  for (const scheme of ["light", "dark"] as const) test(`every page passes accessibility checks and fits the screen (${scheme})`, async ({ page }) => {
    await fresh(page, scheme);
    await signIn(page, "admin");
    const pages: [string, string][] = [
      ["/app", "Good"], ["/app/products", "Products"], ["/app/products/prod-009", "Butter biscuits 300 g"], ["/app/scan", "Scan"],
      ["/app/movements", "Stock movements"], ["/app/purchasing", "Purchasing"], ["/app/suppliers", "Purchasing"], ["/app/reorder", "Reorder plan"],
      ["/app/analytics", "Analytics"], ["/app/sync", "Sync"], ["/app/settings", "Settings"],
    ];
    for (const [path, heading] of pages) {
      await page.goto(`./#${path}`);
      await expect(page.getByRole("heading", { level: 1, name: new RegExp(heading) })).toBeVisible();
      await expectAccessible(page, `${path} ${scheme}`);
      await expectNoHorizontalScroll(page, path);
    }
    await page.goto("./#/app/purchasing");
    await page.getByRole("table").getByRole("link").first().click();
    await expect(page.getByRole("heading", { level: 2, name: "Lines" })).toBeVisible();
    await expectAccessible(page, `order ${scheme}`);
    await page.goto("./#/app/products/prod-009");
    await page.getByRole("button", { name: "Sale" }).click();
    await expect(page.getByRole("dialog", { name: "Record stock" })).toBeVisible();
    await expectAccessible(page, `record dialog ${scheme}`);
  });

  test("two devices sell the same stock offline; the server accepts one and refuses the other", async ({ page }) => {
    await fresh(page);
    await signIn(page, "manager");
    await page.goto("./#/app/sync");
    await page.getByRole("button", { name: "Download data to this device" }).click();
    const me = page.getByRole("switch", { name: "This device network" });
    const till = page.getByRole("switch", { name: "Shop till network" });
    await me.click();
    await till.click();
    const sells = page.getByRole("button", { name: "Sell", exact: true });
    await sells.nth(0).click();
    await sells.nth(1).click();
    await expect(page.getByTestId("lab-me-stock")).toHaveText("9");
    await expect(page.getByTestId("lab-till-stock")).toHaveText("9");
    await till.click(); // the till reconnects first: its sale is accepted
    await expect(page.getByText("Shop till synced.").or(page.getByRole("link", { name: /Offline/ }))).toBeVisible();
    await me.click();
    await expect(page.getByText(/Refused .*: Only 9 in stock\./).first()).toBeVisible();
    await expect(page.getByTestId("lab-me-stock")).toHaveText("9");
    await expect(page.getByLabel("1 rejected changes")).toBeVisible();
  });

  test("the app opens and records stock with no network after the first visit", async ({ page, context, isMobile }) => {
    test.skip(isMobile, "service worker behaviour is the same on mobile");
    await fresh(page);
    await signIn(page, "clerk");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // now controlled by the service worker, which caches the app's files
    await expect(page.getByRole("heading", { level: 1, name: /^Good/ })).toBeVisible();
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: /^Good/ })).toBeVisible();
    await page.goto("./#/app/scan");
    await page.getByLabel("Barcode or SKU").fill("BIS-300");
    await page.getByLabel("Barcode or SKU").press("Enter");
    await page.getByRole("button", { name: "Sell 1" }).click();
    await expect(page.getByRole("link", { name: /1 waiting/ })).toBeVisible();
    await context.setOffline(false);
  });

  test("mobile navigation reaches every page", async ({ page, isMobile }) => {
    test.skip(!isMobile, "mobile layout only");
    await fresh(page);
    await signIn(page, "manager");
    await page.getByRole("navigation", { name: "Quick navigation" }).getByRole("button", { name: "More" }).click();
    const dialog = page.getByRole("dialog", { name: "All pages" });
    await dialog.getByRole("link", { name: "Analytics" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
    await expect(dialog).toBeHidden();
  });
});

test("screenshots", async ({ page, isMobile }) => {
  test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to refresh docs/screenshots");
  const dir = isMobile ? "docs/screenshots/mobile-" : "docs/screenshots/";
  const shot = (name: string) => page.screenshot({ path: `${dir}${name}.png` });
  await fresh(page);
  await page.waitForTimeout(300);
  if (!isMobile) await shot("landing");
  await signIn(page, "manager");
  await page.waitForTimeout(400);
  await shot("dashboard");
  if (!isMobile) await page.screenshot({ path: "public/screenshots/dashboard.jpg", type: "jpeg", quality: 82 });
  await page.goto("./#/app/products/prod-010"); await page.getByText("How this is calculated").click(); await page.waitForTimeout(300); await shot("product-forecast");
  await page.goto("./#/app/scan"); await page.getByLabel("Barcode or SKU").fill("2000000000091"); await page.getByLabel("Barcode or SKU").press("Enter"); await page.waitForTimeout(200); await shot("scan");
  if (isMobile) return;
  await page.goto("./#/app/products"); await page.waitForTimeout(300); await shot("products");
  await page.goto("./#/app/reorder"); await page.waitForTimeout(300); await shot("reorder");
  await page.goto("./#/app/purchasing"); await page.waitForTimeout(300); await shot("purchasing");
  await page.goto("./#/app/analytics"); await page.waitForTimeout(400); await shot("analytics");
  await page.goto("./#/app/sync");
  await page.getByRole("button", { name: "Download data to this device" }).click();
  await page.getByRole("switch", { name: "This device network" }).click();
  await page.getByRole("switch", { name: "Shop till network" }).click();
  await page.getByRole("button", { name: "Sell", exact: true }).nth(0).click();
  await page.getByRole("button", { name: "Sell", exact: true }).nth(1).click();
  await page.getByRole("switch", { name: "Shop till network" }).click();
  await page.waitForTimeout(300);
  await page.getByRole("switch", { name: "This device network" }).click();
  await page.waitForTimeout(600);
  await page.getByRole("heading", { name: /Sync lab/ }).scrollIntoViewIfNeeded();
  await shot("sync-lab");
  await page.evaluate(() => localStorage.setItem("stockpilot-theme", "dark"));
  await page.goto("./#/app"); await page.reload(); await page.waitForTimeout(400); await shot("dashboard-dark");
});
