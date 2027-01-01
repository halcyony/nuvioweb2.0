import { test, expect } from "@playwright/test";
import { installFakeAccount, enterPastStartup } from "./fakeAccount.mjs";

const headers = { "access-control-allow-origin": "*" };
test.use({ viewport: { width: 428, height: 730 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });

// A new phone whose account does not answer showed a stranger's Home for two
// minutes, without a word.
test("an account that is silent at first is named, and its own Home follows soon", async ({ page, context }) => {
  test.setTimeout(60000);
  await installFakeAccount(context, { addons: ["https://own.example"] });
  const addon = (host, name) => context.route(`https://${host}/**`, (route) => route.fulfill({ headers, json: route.request().url().endsWith("/manifest.json")
    ? { id: host, version: "1.0.0", name, types: ["movie"], idPrefixes: ["tt"], resources: ["catalog"], catalogs: [{ type: "movie", id: "films", name: `${name} films` }] }
    : { metas: [{ id: "tt9000001", type: "movie", name: "A Film" }] } }));
  await addon("own.example", "Own");
  await addon("v3-cinemeta.strem.io", "Standard");
  let down = true;
  await context.route("**/rest/v1/addons?**", (route) => (down ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
  await page.goto("/");
  await enterPastStartup(page, { expect });
  const line = page.locator(".home-line.is-account");
  await expect(line).toContainText("Your account hasn't loaded", { timeout: 15000 });
  await expect(page.locator(".home-notice")).toHaveCount(0);
  down = false;
  await expect(page.locator("#home")).toContainText("Own films", { timeout: 25000 });
  await expect(page.locator("#home")).not.toContainText("Standard films");
  await expect(line).toHaveCount(0);
});

test("an account that really has only the standard add-ons is not called a stand-in", async ({ page, context }) => {
  test.setTimeout(60000);
  await installFakeAccount(context, { addons: ["https://v3-cinemeta.strem.io", "https://opensubtitles-v3.strem.io"] });
  for (const host of ["v3-cinemeta.strem.io", "opensubtitles-v3.strem.io"]) await context.route(`https://${host}/**`, (route) => route.fulfill({ headers, json: route.request().url().endsWith("/manifest.json")
    ? { id: host, version: "1.0.0", name: host, types: ["movie"], idPrefixes: ["tt"], resources: ["catalog"], catalogs: host.startsWith("v3") ? [{ type: "movie", id: "films", name: "Standard films" }] : [] }
    : { metas: [{ id: "tt9000001", type: "movie", name: "A Film" }] } }));
  let down = false;
  await context.route("**/rest/v1/addons?**", (route) => (down ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
  await page.goto("/");
  await enterPastStartup(page, { expect });
  await expect(page.locator("#home")).toContainText("Standard films", { timeout: 15000 });
  await expect.poll(() => page.evaluate(() => localStorage.accountAddonsRead || "")).toContain("true");
  down = true;
  await page.reload();
  await enterPastStartup(page, { expect });
  await expect(page.locator("#home")).toContainText("Standard films", { timeout: 15000 });
  await page.waitForTimeout(3000);
  await expect(page.locator(".home-line.is-account")).toHaveCount(0);
});
