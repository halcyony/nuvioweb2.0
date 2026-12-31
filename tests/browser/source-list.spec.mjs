import { test, expect } from "@playwright/test";
import { installFakeAccount, enterPastStartup } from "./fakeAccount.mjs";

const ADDON = "https://source-list.example.invalid";
const film = { id: "tt7000001", type: "movie", name: "A Fixture Film", poster: "/assets/fit-poster.svg" };
const qualities = ["2160p", "1080p", "720p"];
const streams = Array.from({ length: 12 }, (_, index) => ({
  name: `Fixture ${qualities[index % 3]}`,
  title: `Copy ${index}`,
  url: `https://files.example.invalid/${index}.mp4`,
  behaviorHints: { filename: `copy-${index}.${qualities[index % 3]}.mp4` }
}));

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

test("sources can be narrowed by quality, and the last one played is marked", async ({ context, page, baseURL }) => {
  await context.route("**/*", (route) => route.request().url().startsWith(`${baseURL}/`) ? route.continue() : route.abort("blockedbyclient"));
  const account = await installFakeAccount(context, { addons: [ADDON] });
  account.store.set("library:1", [{ content_id: film.id, content_type: "movie", name: film.name, poster: film.poster, poster_shape: "POSTER", genres: [], added_at: 1700000000000 }]);
  await context.route(`${ADDON}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const json = pathname === "/manifest.json"
      ? { id: "example.sourcelist", version: "1.0.0", name: "Fixture", types: ["movie"], resources: ["catalog", "meta", "stream"], catalogs: [{ type: "movie", id: "films", name: "Films" }] }
      : pathname.startsWith("/meta/") ? { meta: film } : pathname.startsWith("/stream/") ? { streams } : { metas: [film] };
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json });
  });
  await context.addInitScript(() => {
    localStorage.setItem("streamPreferences", JSON.stringify({ 1: [{ key: "tt7000001", streamId: "none", cachedAtMs: Date.now(), resumeIdentity: 'file:["example.sourcelist","","copy-4.1080p.mp4",""]' }] }));
  });
  await page.goto("/");
  await enterPastStartup(page, { expect });
  await page.getByRole("button", { name: "View Details" }).click();
  await page.locator('button[data-action="playDefault"]').click();
  const cards = page.locator("#stream .stream-route-card-action[data-action='playStream']");
  await expect(cards).toHaveCount(12);

  const marked = cards.filter({ has: page.locator(".stream-route-last-used") });
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText("Copy 4");

  await page.getByRole("button", { name: "1080p", exact: true }).tap();
  await expect(cards).toHaveCount(4);
  await expect(page.getByRole("button", { name: "1080p", exact: true })).toHaveAttribute("aria-pressed", "true");
  if (process.env.SHOT) await page.screenshot({ path: "/tmp/sources.png" });
  // With a keyboard, Enter narrows the list and starts nothing.
  await page.getByRole("button", { name: "All", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(cards).toHaveCount(12);
  await expect(page.locator("#stream")).toBeVisible();
  expect(await page.locator("#stream").evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(393);
});
