import { test, expect } from "@playwright/test";

test("a startup file that fails once is fetched again without anybody pressing Retry", async ({ page }) => {
  let asked = 0;
  await page.route("**/app.bundle.js*", (route) => ((asked += 1) === 1 ? route.abort("connectionreset") : route.continue()));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible({ timeout: 15000 });
  expect(asked).toBe(2);
});

test("a part that keeps failing is named after one more try", async ({ page }) => {
  let asked = 0;
  await page.route("**/app.bundle.js*", (route) => {
    asked += 1;
    return route.fulfill({ contentType: "text/javascript", body: 'import "./chunks/chunk-GONE.js";' });
  });
  await page.goto("/");
  await expect(page.getByText("Code: BOOT-ASSET")).toBeVisible({ timeout: 15000 });
  await expect(page.getByText("missing chunk-GONE.js (HTTP 404)")).toBeVisible();
  await expect(page.getByText("Saved files in use: no")).toBeVisible();
  // Two starts and the check itself.
  expect(asked).toBe(3);
});
