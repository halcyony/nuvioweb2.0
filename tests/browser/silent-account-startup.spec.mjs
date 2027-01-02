import { test, expect } from "@playwright/test";
import { FAKE_IDENTITY_ORIGIN, enterPastStartup, installFakeAccount, openSignedInHome, signInWithFakeAccount } from "./fakeAccount.mjs";

const provider = "http://127.0.0.1:4373";
const rpc = (name) => `${FAKE_IDENTITY_ORIGIN}/rest/v1/rpc/${name}`;
const ownRow = (page) => page.locator('#home .home-poster-card[data-item-id="fixture:original"]').first();

async function installAccount(context, options) {
  await context.route("**/*", (route) =>
    [provider, "http://127.0.0.1:4371"].includes(new URL(route.request().url()).origin)
      ? route.continue() : route.abort("blockedbyclient")
  );
  return installFakeAccount(context, { addons: [`${provider}/basic`], ...options });
}

async function visitHome(page) {
  await openSignedInHome(page, { expect });
  await expect(ownRow(page)).toBeVisible();
}

for (const operation of ["get_sync_owner", "sync_pull_profiles", "sync_pull_profile_locks"]) {
  test(`returning device shows its own Home rows within 8s while ${operation} is silent`, async ({ context, page }) => {
    const account = await installAccount(context);
    await visitHome(page);
    let received = false;
    await context.route(rpc(operation), () => { received = true; });
    await page.reload({ waitUntil: "commit" });
    await expect(ownRow(page)).toBeVisible({ timeout: 8000 });
    expect(received).toBe(true);
    expect(account.unexpected).toEqual([]);
  });
}

test("a cached PIN is required while the profile lock list is silent", async ({ context, page }) => {
  const account = await installAccount(context);
  await visitHome(page);
  account.store.set("profile-locks", [{ profile_index: 1, pin_enabled: true }]);
  // Read the enabled lock online first. The chosen profile is still the one
  // this device used before the lock was enabled.
  await page.reload({ waitUntil: "commit" });
  const profile = page.locator('#profileSelection [data-profile-id="1"]');
  await expect(profile.getByRole("img", { name: "PIN protected" })).toBeVisible();
  await context.route(rpc("sync_pull_profile_locks"), () => {});
  await page.reload({ waitUntil: "commit" });
  await expect(profile).toBeVisible({ timeout: 8000 });
  await profile.click();
  await expect(page.getByRole("textbox", { name: "4-digit PIN" })).toBeVisible();
  await expect(ownRow(page)).toHaveCount(0);
});

test("a returning profile with unknown PIN status stays closed", async ({ context, page }) => {
  await installAccount(context);
  await visitHome(page);
  await page.evaluate(() => localStorage.removeItem("profileLockStates"));
  await context.route(rpc("sync_pull_profile_locks"), () => {});
  await page.reload({ waitUntil: "commit" });
  const profile = page.locator('#profileSelection [data-profile-id="1"]');
  await expect(profile).toBeVisible({ timeout: 8000 });
  await profile.click();
  await expect(page.getByText("Could not check whether this profile has a PIN.")).toBeVisible();
  await expect(ownRow(page)).toHaveCount(0);
});

test("a late different owner removes the previous account's rows", async ({ context, page }) => {
  const account = await installAccount(context);
  await visitHome(page);
  const oldAccountPulls = [];
  const countAccountPull = (request) => {
    if (request.url().startsWith(`${FAKE_IDENTITY_ORIGIN}/rest/v1/`) &&
        request.url() !== rpc("get_sync_owner") && request.url() !== rpc("get_avatar_catalog")) {
      oldAccountPulls.push(request.url());
    }
  };
  const { promise: answer, resolve: release } = Promise.withResolvers();
  await context.route(rpc("get_sync_owner"), async (route) => {
    await answer;
    await route.fulfill({ json: "fixture-other-owner" });
  });
  page.on("request", countAccountPull);
  await page.reload({ waitUntil: "commit" });
  try {
    // Give the cached rows time to paint before sending the conflicting reply.
    // The dedicated silent-owner test above enforces the 8s startup budget.
    await expect(ownRow(page)).toBeVisible({ timeout: 12000 });
    expect(oldAccountPulls).toEqual([]);
  } finally {
    page.off("request", countAccountPull);
    account.setProfiles([{ profile_index: 1, name: "Other account", is_primary: true }]);
    account.store.set("addons:1", []);
    release();
  }
  await expect(page.locator('#profileSelection [data-profile-id="1"]')).toContainText("Other account");
  await expect(ownRow(page)).toHaveCount(0);
  const storage = await page.evaluate(() => ({
    owner: localStorage.getItem("nuvioAccountOwnerMarker"),
    activeProfile: localStorage.getItem("activeProfileId"),
    addons: localStorage.getItem("installedAddonUrls") || ""
  }));
  expect(storage.owner).toBe("fixture-other-owner");
  expect(storage.activeProfile).toBeNull();
  expect(storage.addons).not.toContain(`${provider}/basic`);
});

test("a new device shows its account rows within 40s after a silent add-on read", async ({ context, page }) => {
  test.setTimeout(45000);
  await installAccount(context, { signedIn: false });
  let reads = 0;
  await context.route(`${FAKE_IDENTITY_ORIGIN}/rest/v1/addons?*`, (route) => {
    if (++reads > 1) return route.fallback();
  });
  await page.goto("/");
  await signInWithFakeAccount(page);
  await enterPastStartup(page, { expect });
  await expect(ownRow(page)).toBeVisible({ timeout: 40000 });
  expect(reads).toBeGreaterThan(1);
});

for (const [label, cachedLocks] of [["empty", {}], ["partial", { 2: true }]]) {
  test(`a returning device can open an unlocked profile with a legacy PIN list that is ${label}`, async ({ context, page }) => {
    await installAccount(context);
    await visitHome(page);
    await page.evaluate((locks) => localStorage.setItem("profileLockStates", JSON.stringify(locks)), cachedLocks);
    await context.route(rpc("sync_pull_profile_locks"), (route) => route.abort("internetdisconnected"));
    await page.reload({ waitUntil: "commit" });
    await expect(ownRow(page)).toBeVisible({ timeout: 8000 });
  });
}

test("late owner verification checks PINs and locks a profile opened with stale PIN information", async ({ context, page }) => {
  const account = await installAccount(context);
  await visitHome(page);
  account.store.set("profile-locks", [{ profile_index: 1, pin_enabled: true }]);
  const { promise: answer, resolve: release } = Promise.withResolvers();
  await context.route(rpc("get_sync_owner"), async (route) => {
    await answer;
    await route.fallback();
  });
  try {
    await page.reload({ waitUntil: "commit" });
    await expect(ownRow(page)).toBeVisible({ timeout: 12000 });
  } finally {
    release();
  }
  await expect(page.getByRole("textbox", { name: "4-digit PIN" })).toBeVisible();
  await expect(ownRow(page)).toBeHidden();
});

test("a PIN set elsewhere arrives although every account answer takes long", async ({ context, page }) => {
  test.setTimeout(60000);
  const account = await installAccount(context);
  await visitHome(page);
  account.store.set("profile-locks", [{ profile_index: 1, pin_enabled: true }]);
  for (const operation of ["get_sync_owner", "sync_pull_profiles", "sync_pull_profile_locks"]) {
    await context.route(rpc(operation), async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 7000));
      await route.fallback().catch(() => {});
    });
  }
  await page.reload({ waitUntil: "commit" });
  await expect(ownRow(page)).toBeVisible({ timeout: 12000 });
  await expect(page.getByRole("textbox", { name: "4-digit PIN" })).toBeVisible({ timeout: 20000 });
});

test("a PIN list that could not be read is asked for again", async ({ context, page }) => {
  const account = await installAccount(context);
  await visitHome(page);
  account.store.set("profile-locks", [{ profile_index: 1, pin_enabled: true }]);
  const { promise: answer, resolve: release } = Promise.withResolvers();
  let refused = 0;
  await context.route(rpc("get_sync_owner"), async (route) => {
    await answer;
    await route.fallback();
  });
  await context.route(rpc("sync_pull_profile_locks"), (route) => (++refused > 1 ? route.fallback() : route.abort("internetdisconnected")));
  await page.clock.install();
  await page.reload({ waitUntil: "commit" });
  await expect(ownRow(page)).toBeVisible({ timeout: 12000 });
  release();
  await expect.poll(() => refused).toBe(1);
  await expect(page.getByRole("textbox", { name: "4-digit PIN" })).toHaveCount(0);
  await page.clock.fastForward(61000);
  await expect(page.getByRole("textbox", { name: "4-digit PIN" })).toBeVisible();
});
