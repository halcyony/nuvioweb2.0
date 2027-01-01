import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const ADDON = "https://weak.example.invalid";

test("a tile whose picture fails shows its name, and the picture once there is a signal", async ({ page, context }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  let signal = false;
  await installFakeAccount(context, { addons: [ADDON] });
  await context.route(`${ADDON}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith(".svg")) return signal
      ? route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' })
      : route.abort("internetdisconnected");
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: pathname === "/manifest.json"
      ? { id: "example.weak", version: "1.0.0", name: "Weak", types: ["movie"], resources: ["catalog"], catalogs: [{ type: "movie", id: "films", name: "Films" }] }
      : { metas: [] } });
  });
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) => route.fulfill({ json: [{ collections_json: [{ id: "c", title: "Tiles", folders: [{ id: "f", title: "Deep Space", hideTitle: true, tileShape: "LANDSCAPE", coverImageUrl: `${ADDON}/tile.svg`, sources: [{ provider: "addon", addonId: "example.weak", addonBaseUrl: ADDON, type: "movie", catalogId: "films" }] }] }] }] }));
  await openSignedInHome(page, { expect });
  const picture = page.locator("#home .home-collection-card .content-poster");
  await expect(picture).toHaveClass(/image-failed/);
  const name = () => page.locator("#home .home-collection-card .home-poster-frame").evaluate((node) => getComputedStyle(node, "::after").content);
  // Home may draw the row again just then, with a picture that has yet to fail.
  await expect.poll(name).toBe('"Deep Space"');
  if (process.env.SHOT) await page.screenshot({ path: "/tmp/failed.png" });
  signal = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(picture).not.toHaveClass(/image-failed/);
  await expect.poll(name).not.toBe('"Deep Space"');
});
