import { inflateSync } from "node:zlib";
import { test, expect } from "@playwright/test";
import {
  FAKE_IDENTITY_ORIGIN,
  enterPastStartup,
  fakeAccessToken,
  fakeAccount,
  fakeRefreshToken,
  installFakeAccount,
  signInWithFakeAccount
} from "./fakeAccount.mjs";

// "Set up another phone", walked through with two separate accounts: the phone
// that works makes a link, a phone with a new account opens it. Each account
// is a stand-in that keeps what is pushed to it, so what is compared at the
// end is what the account stores, not what the page shows.

const CORS = { "access-control-allow-origin": "*" };
const RPC = `${FAKE_IDENTITY_ORIGIN}/rest/v1/rpc`;
const PHONE = { width: 393, height: 852 };
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const TMDB_KEY = "0123456789abcdef0123456789abcdef";
const DEBRID_KEY = "PRIVATE-DEBRID-KEY";

const FILMS = "https://films.example.invalid/config-one";
const SERIES = "https://series.example.invalid";
const TASTE = "https://taste.example.invalid/person";
const MANIFESTS = {
  [FILMS]: ["org.films", "Film Shelf", ["top", "new"]],
  [SERIES]: ["org.series", "Series Shelf", ["top"]],
  [TASTE]: ["org.taste", "BingeCat", ["for-you"]]
};

const tiles = (prefix, folders = 2) => ({
  id: `${prefix}-tiles`,
  title: `${prefix} tiles`,
  folders: Array.from({ length: folders }, (_, index) => ({
    id: `${prefix}-${index}`,
    title: `${prefix} ${index}`,
    coverImageUrl: `https://art.example.invalid/${prefix}-${index}.jpg`,
    tileShape: "LANDSCAPE",
    hideTitle: true,
    sources: [{ provider: "addon", addonId: "org.films", addonBaseUrl: FILMS, type: "movie", catalogId: "top" }]
  }))
});

const homeItem = (order, addon_id, catalog_id, enabled = true, custom_title = "") => ({
  addon_id, type: "movie", catalog_id, enabled, order, custom_title, is_collection: false, collection_id: ""
});
const homeTile = (order, collection_id) => ({
  addon_id: "", type: "", catalog_id: "", enabled: true, order, custom_title: "", is_collection: true, collection_id
});

async function openPhone(browser, { addons = [], signedIn = true, viewport = PHONE, userAgent = IPHONE } = {}) {
  const context = await browser.newContext({ viewport, userAgent, serviceWorkers: "block" });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") return route.continue();
    const base = Object.keys(MANIFESTS).find((entry) => url.href.startsWith(`${entry}/`));
    if (!base) return route.abort("blockedbyclient");
    const [id, name, catalogs] = MANIFESTS[base];
    if (url.pathname.endsWith("/manifest.json")) {
      return route.fulfill({
        headers: CORS,
        json: {
          id, name, version: "1.0.0", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog"],
          catalogs: catalogs.map((catalog) => ({ type: "movie", id: catalog, name: catalog }))
        }
      });
    }
    return route.fulfill({
      headers: CORS,
      json: { metas: [{ id: "tt9000001", type: "movie", name: "Fixture film" }] }
    });
  });
  const account = await installFakeAccount(context, { addons, signedIn });
  const keep = { collections: [], home: null, credentials: [], failNext: new Set() };
  const keeper = (operation, answer) =>
    context.route(`${RPC}/${operation}`, async (route) => {
      if (keep.failNext.delete(operation)) return route.fulfill({ status: 500, json: { message: "down" } });
      const json = answer(route.request().postDataJSON());
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(json) });
    });
  await keeper("sync_pull_collections", () => (keep.collections.length ? [{ collections_json: keep.collections }] : []));
  await keeper("sync_push_collections", (body) => { keep.collections = body.p_collections_json; return null; });
  await keeper("sync_pull_home_catalog_settings", (body) =>
    keep.home && body.p_platform === "home_catalog_shared" ? [{ settings_json: keep.home }] : []);
  await keeper("sync_push_home_catalog_settings", (body) => { keep.home = body.p_settings_json; return null; });
  await keeper("sync_pull_provider_credentials", () => keep.credentials);
  await keeper("sync_push_provider_credentials", (body) => { keep.credentials = body.p_credentials; return null; });
  const page = await context.newPage();
  return { context, page, account, keep, setProfiles: account.setProfiles };
}

// The phone that already works, with something personal in every place a
// person has something personal.
async function openWorkingPhone(browser, options = {}) {
  const phone = await openPhone(browser, {
    addons: [{ url: FILMS, name: "My films" }, SERIES, TASTE],
    ...options
  });
  phone.account.store.get("addons:1")[1].enabled = false;
  phone.keep.collections = options.collections || [tiles("mood"), tiles("genre", 3)];
  phone.keep.home = {
    hide_unreleased_content: true,
    items: [
      homeTile(0, "genre-tiles"),
      homeItem(1, "org.taste", "for-you", true, "Picked for me"),
      homeTile(2, "mood-tiles"),
      homeItem(3, "org.films", "new", false),
      homeItem(4, "org.films", "top")
    ]
  };
  phone.keep.credentials = [
    { provider: "tmdb", credential_json: { api_key: TMDB_KEY } },
    { provider: "debrid:real-debrid", credential_json: { api_key: DEBRID_KEY } }
  ];
  const text = (value) => ({ type: "string", value });
  phone.account.store.set("settings:1", {
    version: 1,
    features: {
      theme_settings: { selected_theme: text("OCEAN"), selected_font: text("INTER") },
      layout_settings: {
        selected_layout: text("MODERN"),
        poster_labels_enabled: { type: "boolean", value: false },
        poster_card_width_dp: { type: "int", value: 140 },
        hide_unreleased_content: { type: "boolean", value: true }
      },
      player_settings: { subtitle_preferred_language: text("zh"), subtitle_size: { type: "int", value: 130 } },
      trakt_settings: { dismissed_next_up_keys: { type: "string_set", value: ["PRIVATE-DISMISSED"] } }
    }
  });
  phone.account.store.set("progress:1", [{
    content_id: "tt-private-watching", content_type: "movie", video_id: "tt-private-watching", season: null, episode: null,
    position: 900000, duration: 3000000, last_watched: Date.now(), progress_key: "tt-private-watching"
  }]);
  phone.account.store.set("library:1", [{ content_id: "tt-private-library", content_type: "movie", name: "Private title" }]);
  await phone.page.goto("/");
  await enterPastStartup(phone.page, { expect });
  await expect(phone.page.locator("#home")).toBeVisible();
  return phone;
}

async function openSharePage(page) {
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.locator('.settings-nav-item[data-section="phoneSetup"]').click();
  await expect(page.locator("#phoneSetupShare h1")).toHaveText("Set up another phone");
  await expect(page.locator(".phone-setup-switch").first()).toBeVisible();
}

async function makeLink(page) {
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (value) => { window.__copied = value; };
  });
  await page.getByRole("button", { name: "Make the QR code and link" }).click();
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.locator("#phoneSetupShare .phone-setup-status")).toHaveText("Link copied.");
  return page.evaluate(() => window.__copied);
}

const unpack = (link) => inflateSync(Buffer.from(link.split("#setup=z")[1], "base64url")).toString();
const hashOf = (link) => `/${link.slice(link.indexOf("#"))}`;
const storedAddons = (phone) =>
  phone.account.store.get("addons:1").map(({ url, enabled, name }) => ({ url, enabled, name: name || "" }));
const homeOf = (phone) =>
  phone.keep.home.items.map(({ addon_id, catalog_id, collection_id, enabled, custom_title }) =>
    [addon_id, catalog_id, collection_id, enabled, custom_title]);
// What this app reads from the stored tiles; the first account was seeded with
// the shorter form other apps write.
const tilesOf = (phone) =>
  phone.keep.collections.map(({ id, title, folders }) => ({
    id, title,
    folders: folders.map((folder) => ({
      id: folder.id, title: folder.title, coverImageUrl: folder.coverImageUrl, tileShape: folder.tileShape,
      hideTitle: folder.hideTitle,
      sources: folder.sources.map(({ addonId, addonBaseUrl, type, catalogId }) => ({ addonId, addonBaseUrl, type, catalogId }))
    }))
  }));

// The profile picker only; enterPastStartup would also skip Quick Setup.
const pickProfile = (page) => page.locator('#profileSelection [data-profile-id="1"]').click();

async function signInOnNewPhone(page) {
  await signInWithFakeAccount(page);
  await enterPastStartup(page, { expect });
}

for (const [name, viewport, userAgent] of [
  ["phone", PHONE, IPHONE],
  ["wide screen", { width: 1920, height: 1080 }, undefined]
]) {
  test(`a new account gets the same add-ons, tiles, rows and look (${name})`, async ({ browser }) => {
    test.setTimeout(90000);
    const first = await openWorkingPhone(browser, { viewport, userAgent });
    await openSharePage(first.page);
    await expect(first.page.locator(".phone-setup-warning")).toHaveText(
      "Anyone with this link can use your add-ons. Only open it on your own devices."
    );
    await expect(first.page.locator(".phone-setup-row", { hasText: "BingeCat" })).toContainText(
      "Recommendations follow this address, not the new phone's history."
    );
    const link = await makeLink(first.page);
    await expect(first.page.locator(".phone-setup-qr")).toBeVisible();
    expect(new URL(link).pathname).toBe("/");
    const sent = unpack(link);
    for (const secret of [
      fakeAccessToken, fakeRefreshToken, fakeAccount.email, fakeAccount.id, fakeAccount.owner,
      DEBRID_KEY, "PRIVATE", "tt-private", "Private title", "Fixture"
    ]) {
      expect(sent).not.toContain(secret);
    }

    const second = await openPhone(browser, { signedIn: false, viewport, userAgent });
    const { page } = second;
    await page.goto(hashOf(link));
    await expect(page.locator(".desktop-auth-setup-note")).toHaveText(
      "Sign in or create a Nuvio account to finish setting up this phone."
    );
    expect(page.url()).not.toContain("setup");
    await page.reload();
    await expect(page.locator(".desktop-auth-setup-note")).toBeVisible();
    await signInOnNewPhone(page);
    await expect(page.locator("#phoneSetup h1")).toHaveText("Ready to set up");
    await expect(page.locator("#phoneSetup")).not.toContainText("already has things in it");
    await expect(page.locator("#phoneSetup .phone-setup-list")).toContainText("BingeCat");
    await page.reload();
    await enterPastStartup(page, { expect });
    await page.getByRole("button", { name: "Set up this phone" }).click();
    await expect(page.locator("#phoneSetup h1")).toHaveText("All set");

    expect(storedAddons(second)).toEqual(storedAddons(first));
    expect(tilesOf(second)).toEqual(tilesOf(first));
    // The first account's rows as this app sends them: the same rows, in order.
    expect(homeOf(second)).toEqual(homeOf(first));
    expect(second.keep.home.hide_unreleased_content).toBe(true);
    const saved = second.account.store.get("settings:1").features;
    expect(saved.theme_settings.selected_theme.value).toBe("OCEAN");
    expect(saved.layout_settings.poster_labels_enabled.value).toBe(false);
    expect(saved.layout_settings.poster_card_width_dp.value).toBe(140);
    expect(saved.player_settings.subtitle_preferred_language.value).toBe("zh");
    expect(saved.player_settings.subtitle_size.value).toBe(130);
    const credentials = Object.fromEntries(
      second.keep.credentials.map((entry) => [entry.provider, Object.values(entry.credential_json)[0]])
    );
    expect(credentials.tmdb).toBe(TMDB_KEY);
    expect(JSON.stringify([...second.account.store, second.keep])).not.toMatch(/PRIVATE|tt-private|Private title/);

    await page.getByRole("button", { name: "Go to the home page" }).click();
    await expect(page.locator("#home")).toBeVisible();
    await page.reload();
    await enterPastStartup(page, { expect });
    await expect(page.locator("#home")).toBeVisible();
    await expect(page.locator("#phoneSetup")).toBeHidden();
    expect(first.account.unexpected).toEqual([]);
    expect(second.account.unexpected).toEqual([]);

    // Opened again, on an account that now has everything: nothing doubles.
    const before = [storedAddons(second), tilesOf(second), homeOf(second)];
    await page.goto(hashOf(link));
    await expect(page.locator("#phoneSetup h1")).toHaveText("Ready to set up");
    await expect(page.locator('input[value="add"]')).toBeChecked();
    await page.getByRole("button", { name: "Set up this phone" }).click();
    await expect(page.locator("#phoneSetup h1")).toHaveText("All set");
    expect([storedAddons(second), tilesOf(second), homeOf(second)]).toEqual(before);
    await first.context.close();
    await second.context.close();
  });
}

test("the Home Screen app of a set-up account skips Quick Setup", async ({ browser }) => {
  // Its storage is separate from Safari's, so only the account knows.
  const { context, page, account } = await openPhone(browser, { addons: [FILMS] });
  account.store.set("settings:1", {
    version: 1,
    features: { experience_settings: { addon_setup_skipped: { type: "boolean", value: true } } }
  });
  await page.goto("/");
  await pickProfile(page);
  await expect(page.locator("#home")).toBeVisible();
  await expect(page.locator("#quickSetup")).toBeHidden();
  await context.close();
});

test("an add-on that is switched off leaves no trace in the link", async ({ browser }) => {
  const { context, page } = await openWorkingPhone(browser);
  await openSharePage(page);
  await page.locator(".phone-setup-row", { hasText: "My films" }).locator("input").uncheck();
  await page.locator(".phone-setup-row", { hasText: "BingeCat" }).locator("input").uncheck();
  const sent = unpack(await makeLink(page));
  expect(sent).toContain(SERIES);
  expect(sent).not.toContain("config-one");
  expect(sent).not.toContain("My films");
  expect(sent).not.toContain("taste");
  expect(sent).not.toContain("Picked for me");
  await context.close();
});

test("a tile that still points at a removed add-on does not carry its address", async ({ browser }) => {
  const old = "https://old.example.invalid/OLD-PRIVATE-KEY";
  const stale = tiles("stale");
  stale.folders[0].sources = [
    { provider: "addon", addonId: "org.old", addonBaseUrl: old, type: "movie", catalogId: "top" },
    { provider: "addon", addonBaseUrl: old, type: "movie", catalogId: "new" }
  ];
  const { context, page } = await openWorkingPhone(browser, { collections: [stale, tiles("mood")] });
  await openSharePage(page);
  const sent = unpack(await makeLink(page));
  expect(sent).toContain("stale 0");
  expect(sent).toContain("config-one");
  expect(sent).not.toContain("OLD-PRIVATE-KEY");
  await context.close();
});

test("a profile that borrows the main profile's add-ons never removes them", async ({ browser }) => {
  test.setTimeout(60000);
  const first = await openWorkingPhone(browser);
  await openSharePage(first.page);
  const link = await makeLink(first.page);
  const second = await openPhone(browser);
  second.setProfiles([
    { profile_index: 1, name: "Main", is_primary: true },
    { profile_index: 2, name: "Second", uses_primary_addons: true }
  ]);
  second.account.store.set("addons:1", [{ url: "https://own.example.invalid", enabled: true, sort_order: 0 }]);
  await second.page.goto(hashOf(link));
  await second.page.getByText("Second", { exact: true }).click();
  await expect(second.page.locator("#phoneSetup h1")).toHaveText("Ready to set up");
  await expect(second.page.locator("#phoneSetup")).toContainText("films.example.invalid");
  await second.page.locator('input[value="replace"]').check();
  await second.page.getByRole("button", { name: "Set up this phone" }).click();
  await expect(second.page.locator("#phoneSetup h1")).toHaveText("All set");
  expect(storedAddons(second).map((addon) => addon.url)).toEqual([FILMS, SERIES, TASTE, "https://own.example.invalid"]);
  await first.context.close();
  await second.context.close();
});

test("a setup too long for an easy QR code offers the link only", async ({ browser }) => {
  // Random names do not compress.
  const collections = [tiles("mood", 60)];
  collections[0].folders.forEach((folder) => { folder.title = `${crypto.randomUUID()}${crypto.randomUUID()}`; });
  const { context, page } = await openWorkingPhone(browser, { collections });
  await openSharePage(page);
  await makeLink(page);
  await expect(page.locator(".phone-setup-qr")).toHaveCount(0);
  await expect(page.locator(".phone-setup-note")).toContainText("too long for a QR code");
  await context.close();
});

test("a broken link says so before and after sign-in, and can be left", async ({ browser }) => {
  const { context, page, account } = await openPhone(browser, { signedIn: false });
  await page.goto("/#setup=zAAAAbroken");
  await expect(page.locator(".desktop-auth-setup-note")).toContainText("did not come through whole");
  await signInOnNewPhone(page);
  await expect(page.locator("#phoneSetup h1")).toHaveText("This link did not work");
  await page.getByRole("button", { name: "Carry on without it" }).click();
  await expect(page.locator("#home")).toBeVisible();
  expect(account.store.get("addons:1")).toEqual([]);
  await context.close();
});

test("an empty account can paste a link, and keeps its own things when adding", async ({ browser }) => {
  test.setTimeout(60000);
  const first = await openWorkingPhone(browser);
  await openSharePage(first.page);
  const link = await makeLink(first.page);

  const second = await openPhone(browser);
  await second.page.goto("/");
  await pickProfile(second.page);
  await second.page.getByRole("button", { name: "Use a setup link" }).click();
  const box = second.page.locator("#phoneSetup .setup-link-box");
  await expect(box).toContainText("Have another phone set up? Open its setup link here");
  await box.locator("input").fill("https://example.invalid/not-a-setup");
  await box.getByRole("button", { name: "Open" }).click();
  await expect(box.locator(".setup-link-box-problem")).toContainText("not complete");
  // Something of its own arrives in the account meanwhile.
  second.account.store.set("addons:1", [{ url: "https://own.example.invalid", enabled: true, sort_order: 0 }]);
  second.keep.collections = [tiles("own")];
  await box.locator("input").fill(`Here you go: "${link}".`);
  await box.getByRole("button", { name: "Open" }).click();
  await expect(second.page.locator('input[value="add"]')).toBeChecked();
  await second.page.getByRole("button", { name: "Set up this phone" }).click();
  await expect(second.page.locator("#phoneSetup h1")).toHaveText("All set");
  expect(storedAddons(second).map((addon) => addon.url)).toEqual([FILMS, SERIES, TASTE, "https://own.example.invalid"]);
  expect(second.keep.collections.map((entry) => entry.id)).toEqual(["mood-tiles", "genre-tiles", "own-tiles"]);
  await first.context.close();
  await second.context.close();
});

for (const operation of ["sync_push_collections", "sync_push_home_catalog_settings", "sync_pull_collections"]) {
  test(`a failed ${operation} is never reported as done, and Try again finishes it`, async ({ browser }) => {
    test.setTimeout(60000);
    const first = await openWorkingPhone(browser);
    await openSharePage(first.page);
    const link = await makeLink(first.page);
    const second = await openPhone(browser);
    second.keep.collections = [tiles("own")];
    await second.page.goto(hashOf(link));
    await pickProfile(second.page);
    await expect(second.page.locator("#phoneSetup h1")).toHaveText("Ready to set up");
    second.keep.failNext.add(operation);
    await second.page.getByRole("button", { name: "Set up this phone" }).click();
    await expect(second.page.locator("#phoneSetup h1")).toHaveText("Not finished yet");
    // Its own tiles were not lost on the way.
    expect(second.keep.collections.map((entry) => entry.id)).toContain("own-tiles");
    await second.page.getByRole("button", { name: "Try again" }).click();
    await expect(second.page.locator("#phoneSetup h1")).toHaveText("All set");
    expect(second.keep.collections.map((entry) => entry.id)).toEqual(["mood-tiles", "genre-tiles", "own-tiles"]);
    await first.context.close();
    await second.context.close();
  });
}
