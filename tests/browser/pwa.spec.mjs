import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

test.beforeEach(async ({ context, request }) => {
  await request.post("/__test/build?revision=0");
  // Context routing covers page and worker-owned outgoing fetches in Chromium.
  // Worker update scripts are deliberately served by the real loopback server.
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === "http://127.0.0.1:4371") await route.continue();
    else await route.abort("blockedbyclient");
  });
});

test("real worker replaces a stale cached shell and refreshes runtime config", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.locator("#account .desktop-auth-card")).toBeVisible();
  // Upstream deliberately disables automatic registration on localhost.
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.reload();
  expect(await page.evaluate(() => globalThis.__NUVIO_PWA_APP__)).toBe(0);
  const oldCache = await page.evaluate(async () => (await caches.keys()).find((key) => key.endsWith("-fixture-0")));
  expect(oldCache).toBeTruthy();
  expect(await page.evaluate(async (key) => (await (await caches.open(key)).match("/app.bundle.js")).text(), oldCache)).toContain("__NUVIO_PWA_APP__=0");
  // Code-split screens are precached too, so they open offline.
  expect(await page.evaluate(async (key) => (await (await caches.open(key)).keys()).some((request) => /\/chunks\/playerScreen-[^/]+\.js$/.test(request.url)), oldCache)).toBe(true);

  await request.post("/__test/build?revision=1");
  // An active old worker intentionally keeps the old shell until an update activates.
  expect(await page.evaluate(async () => (await fetch("/app.bundle.js")).text())).toContain("__NUVIO_PWA_APP__=0");
  expect(await page.evaluate(async () => (await fetch("/nuvio.env.js")).text())).toContain("__NUVIO_PWA_CONFIG__=1");
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  // The new build installs and then waits: the open page keeps the old one
  // until the user taps "Reload", which posts SKIP_WAITING.
  await expect.poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting))).toBe(true);
  expect(await page.evaluate(async () => (await fetch("/app.bundle.js")).text())).toContain("__NUVIO_PWA_APP__=0");
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).waiting.postMessage({ type: "SKIP_WAITING" }));
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).filter((key) => key.startsWith("nuvio-app-shell-")))).toEqual([oldCache.replace(/0$/, "1")]);
  await expect.poll(() => page.evaluate(async () => (await fetch("/app.bundle.js")).text())).toContain("__NUVIO_PWA_APP__=1");
  await page.reload();
  expect(await page.evaluate(() => globalThis.__NUVIO_PWA_APP__)).toBe(1);
  expect(await page.evaluate(() => globalThis.__NUVIO_PWA_CONFIG__)).toBe(1);
  await expect(page.locator("#account .desktop-auth-card")).toBeVisible();
});

test("preview host revalidates unversioned assets, protects config and supports navigation fallback", async ({ page, request }) => {
  for (const path of ["/", "/app.bundle.js", "/css/base.css"]) {
    const response = await request.get(path);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("no-cache");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  }
  for (const path of ["/sw.js", "/nuvio.env.js"]) {
    expect((await request.get(path)).headers()["cache-control"]).toContain("no-store");
  }
  expect((await request.get("/missing.js")).status()).toBe(404);
  expect((await request.get("/api/unavailable")).status()).toBe(404);
  await page.goto("/library");
  await expect(page.locator("#account .desktop-auth-card")).toBeVisible();
  await page.reload();
  await expect(page.locator("#account .desktop-auth-card")).toBeVisible();
});

test("pictures already seen are there without a signal, lists are not kept", async ({ page, context }) => {
  const host = "https://pictures.example.invalid";
  const closed = "https://closed.example.invalid";
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  let signal = true;
  const asked = [];
  await context.route(/^https:\/\/(?:pictures|closed)\.example\.invalid\//, (route) => {
    const url = route.request().url();
    asked.push(url);
    if (!signal) return route.abort("internetdisconnected");
    const headers = { "access-control-allow-origin": url.startsWith(host) ? "*" : "https://someone-else.example.invalid" };
    return url.endsWith(".json") ? route.fulfill({ headers, json: { metas: [] } }) : route.fulfill({ headers, contentType: "image/png", body: png });
  });
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const show = (url) => page.evaluate((src) => new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = src;
  }), url);
  const saved = () => page.evaluate(async () => (await (await caches.open("nuvio-pictures-v1")).keys()).map(({ url }) => url).sort());

  expect(await show(`${host}/poster.png`)).toBe(true);
  // A host that may not be read still shows, it is only not kept.
  expect(await show(`${closed}/poster.png`)).toBe(true);
  await page.evaluate((url) => fetch(url), `${host}/catalog.json`);
  await expect.poll(saved).toEqual([`${host}/poster.png`]);

  await page.evaluate((url) => navigator.serviceWorker.controller.postMessage({ type: "KEEP_PICTURES", urls: [url, "http://x/", 5] }), `${host}/tile.png`);
  await expect.poll(saved).toEqual([`${host}/poster.png`, `${host}/tile.png`]);

  signal = false;
  await page.reload();
  asked.length = 0;
  expect(await show(`${host}/poster.png`)).toBe(true);
  expect(await show(`${host}/tile.png`)).toBe(true);
  expect(asked).toEqual([]);

  // Not seen before: it keeps trying for a few seconds and gets it once the signal is back.
  const late = show(`${host}/late.png`);
  await page.waitForTimeout(700);
  signal = true;
  expect(await late).toBe(true);
});

test("a restarted worker brings the saved pictures back to the limit", async ({ page, context }) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await context.route("https://pictures.example.invalid/**", (route) =>
    route.fulfill({ headers: { "access-control-allow-origin": "*" }, contentType: "image/png", body: png }));
  await page.goto("/");
  await page.evaluate(async () => {
    const cache = await caches.open("nuvio-pictures-v1");
    for (let index = 0; index < 1520; index += 1) await cache.put(`https://pictures.example.invalid/old-${index}.png`, new Response("x"));
    await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.evaluate(() => { new Image().src = "https://pictures.example.invalid/new.png"; });
  const names = () => page.evaluate(async () => (await (await caches.open("nuvio-pictures-v1")).keys()).map(({ url }) => url.split("/").pop()));
  await expect.poll(async () => (await names()).length).toBe(1500);
  const kept = await names();
  expect(kept).toContain("new.png");
  expect(kept).not.toContain("old-0.png");
});

test("saved files of two versions mixed up are replaced, and what the person saved stays", async ({ page, context }) => {
  await context.route("**/version.txt*", (route) => route.fulfill({ body: "abc1234" }));
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    await navigator.serviceWorker.ready;
    localStorage.setItem("kept", "yes");
  });
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const mixUp = () => page.evaluate(async () => {
    const name = (await caches.keys()).find((key) => key.startsWith("nuvio-app-shell-"));
    const cache = await caches.open(name);
    await cache.put("/app.bundle.js", new Response('import "./chunks/chunk-GONE.js";', { headers: { "content-type": "text/javascript" } }));
  });
  await mixUp();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible({ timeout: 15000 });
  expect(await page.evaluate(() => localStorage.getItem("kept"))).toBe("yes");
});

test("without an answer from the server the saved files are left alone", async ({ page, context }) => {
  await context.route("**/version.txt*", (route) => route.abort("internetdisconnected"));
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    await navigator.serviceWorker.ready;
    const cache = await caches.open((await caches.keys()).find((key) => key.startsWith("nuvio-app-shell-")));
    await cache.put("/app.bundle.js", new Response('import "./chunks/chunk-GONE.js";', { headers: { "content-type": "text/javascript" } }));
  });
  await page.reload();
  await expect(page.getByText("Code: BOOT-ASSET")).toBeVisible({ timeout: 20000 });
  expect(await page.evaluate(async () => (await caches.keys()).filter((key) => key.startsWith("nuvio-app-shell-")).length)).toBe(1);
});

test("Home without a connection shows the saved tiles and their pictures", async ({ page, context }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const host = "https://tiles.example.invalid";
  let signal = true;
  await installFakeAccount(context);
  await context.route(`${host}/**`, (route) => signal
    ? route.fulfill({ headers: { "access-control-allow-origin": "*" }, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' })
    : route.abort("internetdisconnected"));
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) => route.fulfill({ json: [{ collections_json: [{ id: "c", title: "Tiles", folders: [{ id: "f", title: "Deep Space", hideTitle: true, tileShape: "LANDSCAPE", coverImageUrl: `${host}/tile.svg`, sources: [{ provider: "tmdb", tmdbSourceType: "DISCOVER", title: "Films", mediaType: "MOVIE" }] }] }] }] }));
  await openSignedInHome(page, { expect });
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.reload();
  const picture = page.locator("#home .home-collection-card .content-poster");
  await expect(picture).toBeVisible({ timeout: 15000 });
  await expect.poll(() => page.evaluate(async () => (await (await caches.open("nuvio-pictures-v1")).keys()).length)).toBe(1);

  signal = false;
  await context.setOffline(true);
  await page.reload();
  await expect(picture).toBeVisible({ timeout: 20000 });
  await expect.poll(() => picture.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator(".app-offline-notice")).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: "/tmp/offline.png" });
  await context.setOffline(false);
});
