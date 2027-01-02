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

// Add-ons that take long to name a title, and shows with a next episode to look
// up, used to hold the whole row back for minutes, until it went away.
test("Continue Watching shows at once, while add-ons are still looking up names", async ({ page, context }) => {
  const account = await installFakeAccount(context, { addons: ["https://sources.example"], signedIn: false });
  const now = Date.now();
  const watching = (id, minutes) => ({ content_id: id, content_type: "movie", video_id: id, position: 900000, duration: 3000000, last_watched: now - minutes * 60000, progress_key: id });
  account.store.set("progress:1", [watching("tt9000001", 1), watching("tt9000003", 2)]);
  account.store.set("watched:1", Array.from({ length: 40 }, (_, index) => ({ content_id: `tt91000${index + 10}`, content_type: "series", title: `Show ${index}`, season: 1, episode: 1, watched_at: now - index * 3600000 })));
  let answer = () => {};
  const answered = new Promise((resolve) => (answer = resolve));
  await context.route("https://sources.example/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: body }).catch(() => {});
    if (pathname === "/manifest.json") return json({ id: "example.sources", version: "1.0.0", name: "Sources", types: ["movie", "series"], idPrefixes: ["tt"], resources: ["catalog", "meta"], catalogs: [{ type: "movie", id: "films", name: "Films" }] });
    if (pathname.startsWith("/catalog/")) return json({ metas: [{ id: "tt9000002", type: "movie", name: "Other Film" }] });
    await answered;
    return json({ meta: { id: "tt9000001", type: "movie", name: "A Film" } });
  });
  await page.goto("/");
  await signInWithFakeAccount(page);
  await enterPastStartup(page, { expect });
  const cards = page.locator('#home .home-continue-card[data-action="resumeProgress"]');
  await expect(cards).toHaveCount(2, { timeout: 5000 });
  await expect(cards.first()).toContainText("35m left");
  await expect(cards.first()).not.toContainText("tt9000001");
  await page.locator('#home [data-desktop-route="settings"]').click();
  await expect(page.locator("#settings")).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state?.route)).toBe("settings");
  await page.goBack();
  await expect(cards).toHaveCount(2, { timeout: 1000 });
  // A name that comes after four seconds still finds its card, and until then
  // no number stands in for it.
  await page.waitForTimeout(4000);
  await expect(page.locator("#home")).not.toContainText("tt900", { timeout: 1000 });
  answer();
  await expect(cards.first()).toContainText("A Film");
});
