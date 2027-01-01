import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// The list a title was opened from knows its name, picture and description.
// An add-on that takes seconds for the rest must not leave the page empty.
const film = { id: "tt9000001", type: "movie", name: "A Slow Film", description: "What the list says.", releaseInfo: "2024", genres: ["Drama"] };
const show = { id: "tt9000002", type: "series", name: "A Slow Show", description: "What the list says too." };

async function open(page, context, item) {
  await installFakeAccount(context, { addons: ["https://sources.example"] });
  let answer = () => {};
  const answered = new Promise((resolve) => (answer = resolve));
  const asked = [];
  await context.route("https://sources.example/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    asked.push(pathname);
    const json = (body) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: body }).catch(() => {});
    if (pathname === "/manifest.json") return json({ id: "example.sources", version: "1.0.0", name: "Sources", types: ["movie", "series"], idPrefixes: ["tt"], resources: ["catalog", "meta", "stream"], catalogs: [{ type: "movie", id: "films", name: "Films" }, { type: "series", id: "shows", name: "Shows" }] });
    if (pathname.startsWith("/catalog/movie")) return json({ metas: [film] });
    if (pathname.startsWith("/catalog/")) return json({ metas: [show] });
    if (pathname.startsWith("/stream/")) return json({ streams: [] });
    await answered;
    return json({ meta: { ...item, description: "All of it.", cast: ["Somebody"], ...(item.type === "series" ? { videos: [1, 2].map((episode) => ({ id: `${item.id}:1:${episode}`, season: 1, episode, title: `Part ${episode}` })) } : {}) } });
  });
  await openSignedInHome(page, { expect });
  await page.locator(`#home .home-poster-card[data-item-id="${item.id}"]`).first().click();
  return { answer, asked };
}

for (const width of [390, 1440]) {
  test(`a film's page is there at once, ${width} wide`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    const { answer } = await open(page, context, film);
    const detail = page.locator("#detail");
    await expect(detail).toContainText("What the list says.", { timeout: 1500 });
    await expect(detail.locator('button[data-action="playDefault"]')).toBeVisible();
    await page.screenshot({ path: `/tmp/early-film-${width}.png` });
    // Marked as watched meanwhile: it stays so.
    const watched = detail.locator('button[data-action="toggleWatched"]');
    await watched.click();
    await expect(watched).toHaveClass(/is-selected/);
    answer();
    await expect(detail).toContainText("All of it.");
    await expect(detail).toContainText("Somebody");
    await expect(watched).toHaveClass(/is-selected/);
  });
}

test("a show's page is there at once, and Play waits for its episodes", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { answer, asked } = await open(page, context, show);
  const detail = page.locator("#detail");
  await expect(detail).toContainText("What the list says too.", { timeout: 1500 });
  await expect(detail).not.toContainText("No episodes available");
  await page.screenshot({ path: "/tmp/early-show.png" });
  await detail.locator('button[data-action="playDefault"]').click();
  await page.waitForTimeout(500);
  expect(asked.some((path) => path.startsWith("/stream/"))).toBe(false);
  answer();
  await expect.poll(() => asked.some((path) => path.startsWith("/stream/series/tt9000002:1:1") || path.startsWith("/stream/series/tt9000002%3A1%3A1"))).toBe(true);
});

test("leaving the early page for the sources and going back shows the film, not Home", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { answer } = await open(page, context, film);
  await page.locator('#detail button[data-action="playDefault"]').click();
  await expect(page.locator("#stream")).toBeVisible();
  await page.waitForTimeout(500);
  answer();
  await page.goBack();
  await expect(page.locator("#detail")).toBeVisible();
  await expect(page.locator("#detail")).toContainText("A Slow Film");
});
