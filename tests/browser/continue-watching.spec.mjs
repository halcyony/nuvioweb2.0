import { test, expect } from "@playwright/test";
import { installFakeAccount, signInWithFakeAccount, enterPastStartup } from "./fakeAccount.mjs";

// After signing in, Continue Watching comes from the account. When that download
// fails, Home says so and asks again instead of looking like lost history.
test("Continue Watching says when it did not load, and comes by itself later", async ({ page, context }) => {
  const account = await installFakeAccount(context, { addons: ["https://sources.example"], signedIn: false });
  await context.route("https://sources.example/**", (route) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: route.request().url().endsWith("/manifest.json")
    ? { id: "example.sources", version: "1.0.0", name: "Sources", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog"], catalogs: [{ type: "movie", id: "films", name: "Films" }] }
    : { metas: [{ id: "tt9000002", type: "movie", name: "Other Film" }] } }));
  const id = "tt9000001";
  account.store.set("progress:1", [{ content_id: id, content_type: "movie", video_id: id, position: 900000, duration: 3000000, last_watched: Date.now() - 60000, progress_key: id }]);
  let failing = true;
  await context.route("**/rest/v1/rpc/sync_pull_watch_progress", (route) =>
    failing ? route.fulfill({ status: 503, json: {}, headers: { "access-control-allow-origin": "*" } }) : route.fallback()
  );
  await page.goto("/");
  await signInWithFakeAccount(page);
  await enterPastStartup(page, { expect });
  await expect(page.locator(".home-line")).toContainText("Continue Watching didn't load (HTTP 503)");
  failing = false;
  await expect(page.locator("#home")).toContainText("35m left", { timeout: 30000 });
  await expect(page.locator(".home-line")).toHaveCount(0);
});
