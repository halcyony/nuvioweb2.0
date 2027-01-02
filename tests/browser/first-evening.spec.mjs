import { expect, test } from "@playwright/test";
import { FAKE_IDENTITY_ORIGIN, fakeAccount, installFakeAccount, signInWithFakeAccount } from "./fakeAccount.mjs";

const rpc = `${FAKE_IDENTITY_ORIGIN}/rest/v1/rpc`;
const profilePull = `${rpc}/sync_pull_profiles`;
const authToken = `${FAKE_IDENTITY_ORIGIN}/auth/v1/token?grant_type=password`;
const unavailable = (route) => route.fulfill({ status: 503, json: { message: "Unavailable" } });

test.use({ trace: "off", screenshot: "off" });

test.beforeEach(async ({ context }) => {
  await context.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1"
    ? route.continue() : route.abort());
});

test("a failed first profile pull shows Try again and never offers the default profile", async ({ context, page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const account = await installFakeAccount(context, { signedIn: false });
  account.setProfiles([{ profile_index: 1, name: "Main" }, { profile_index: 2, name: "Family" }]);
  await context.route(profilePull, unavailable, { times: 1 });

  await page.goto("/");
  await signInWithFakeAccount(page);
  await expect(page.getByText("Profiles did not load.")).toBeVisible();
  await expect(page.locator(".profile-card")).toHaveCount(0);
  await expect(page.locator('[data-action="add-profile"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".profile-card .profile-name")).toHaveText(["Main", "Family"]);
});

test("a whole-list push refuses to send an unread local list after a read failure", async ({ context, page }) => {
  const account = await installFakeAccount(context);
  const profiles = [{ profile_index: 1, name: "Main" }, { profile_index: 2, name: "Family" }];
  account.setProfiles(profiles);
  await context.route(profilePull, unavailable);
  await page.goto("/__fixture/harness");

  const pushed = await page.evaluate(async () => {
    const { AuthManager } = await import("/__fixture/source/js/core/auth/authManager.js");
    const { ProfileSyncService } = await import("/__fixture/source/js/core/profile/profileSyncService.js");
    await AuthManager.bootstrap();
    return ProfileSyncService.push();
  });
  expect(account.profiles()).toEqual(profiles);
  expect(pushed).toBe(false);
});

test("Create refuses a failed refresh and uses the next index from a fresh account list", async ({ context, page }) => {
  const account = await installFakeAccount(context, { signedIn: false });
  await page.goto("/");
  await signInWithFakeAccount(page);
  await page.getByRole("button", { name: "Add Profile" }).click();
  await page.locator('[data-role="editor-name-input"]').fill("New profile");
  const newer = [...account.profiles(), { profile_index: 2, name: "Family" }];
  account.setProfiles(newer);
  await context.route(profilePull, unavailable, { times: 1 });
  const create = page.getByRole("button", { name: "Create", exact: true });
  await create.click();

  await expect(page.getByText("Profiles did not load.")).toBeVisible();
  expect(account.profiles()).toEqual(newer);
  await create.click();
  await expect.poll(() => account.profiles().map(({ profile_index, name }) => [profile_index, name]))
    .toEqual([[1, "Fixture"], [2, "Family"], [3, "New profile"]]);
});

test("a confirmed empty account can still create a profile", async ({ context, page }) => {
  const account = await installFakeAccount(context, { signedIn: false });
  account.setProfiles([]);
  await page.goto("/");
  await signInWithFakeAccount(page);
  await page.getByRole("button", { name: "Add Profile" }).click();
  await page.locator('[data-role="editor-name-input"]').fill("New profile");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => account.profiles().map(({ name }) => name)).toContain("New profile");
});

test("sign-in stays disabled while the account opens", async ({ context, page }) => {
  await installFakeAccount(context, { signedIn: false });
  const { promise, resolve } = Promise.withResolvers();
  await context.route(profilePull, async (route) => {
    await promise;
    await route.fallback();
  }, { times: 1 });
  await page.goto("/");
  await signInWithFakeAccount(page);
  try {
    await expect(page.getByText("Opening your account", { exact: true })).toBeVisible({ timeout: 3000 });
    await expect(page.locator(".desktop-auth-submit")).toBeDisabled();
  } finally {
    resolve();
  }
  await expect(page.locator(".profile-card .profile-name")).toHaveText(["Fixture"]);
});

for (const [stage, endpoint] of [["password request", authToken], ["owner request", `${rpc}/get_sync_owner`]]) {
  test(`a silent ${stage} times out and sign-in can be retried`, async ({ context, page }) => {
    await installFakeAccount(context, { signedIn: false });
    const held = Promise.withResolvers();
    const arrived = Promise.withResolvers();
    await context.route(endpoint, async (route) => {
      arrived.resolve();
      await held.promise;
      await route.abort().catch(() => {});
    }, { times: 1 });
    await page.clock.install();
    await page.goto("/");
    await signInWithFakeAccount(page);
    await arrived.promise;
    try {
      await page.clock.fastForward(21_000);
      await expect(page.getByRole("alert")).toContainText("Sign-in timed out", { timeout: 3000 });
      await expect(page.getByRole("button", { name: "Sign In", exact: true })).toBeEnabled();
      expect(await page.evaluate(() => localStorage.getItem("access_token") === null &&
        localStorage.getItem("refresh_token") === null)).toBe(true);
      await signInWithFakeAccount(page);
      await expect(page.locator(".profile-card .profile-name")).toHaveText(["Fixture"]);
    } finally {
      held.resolve();
    }
  });
}

test("dismissing Install Nuvio preserves both form fields", async ({ context, page }) => {
  await installFakeAccount(context, { signedIn: false });
  await page.goto("/");
  await page.locator("#desktop-auth-email").fill(fakeAccount.email);
  await page.locator("#desktop-auth-password").fill(fakeAccount.password);
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Install Nuvio" })).toHaveCount(0);
  await expect(page.locator("#desktop-auth-email")).toHaveValue(fakeAccount.email);
  expect(await page.locator("#desktop-auth-password").evaluate((field, expected) => field.value === expected, fakeAccount.password)).toBe(true);
});

test("a wrong password clears the password field and keeps the email for retry", async ({ context, page }) => {
  await installFakeAccount(context, { signedIn: false });
  await page.goto("/");
  await page.locator("#desktop-auth-email").fill(fakeAccount.email);
  await page.locator("#desktop-auth-password").fill("incorrect");
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("#desktop-auth-email")).toHaveValue(fakeAccount.email);
  expect(await page.locator("#desktop-auth-password").evaluate((field) => field.value === "")).toBe(true);
});

test("a phone that was used before shows its saved profiles when they can't be read", async ({ context, page }) => {
  const account = await installFakeAccount(context, { signedIn: false });
  account.setProfiles([{ profile_index: 1, name: "Main" }, { profile_index: 2, name: "Family" }]);
  await page.goto("/");
  await signInWithFakeAccount(page);
  await page.locator('[data-profile-id="2"]').first().click();
  await expect.poll(() => page.evaluate(() => localStorage.hasEverSelectedProfile)).toBe("true");
  await context.route(profilePull, unavailable);
  await page.reload();
  await expect(page.locator(".profile-card .profile-name")).toHaveText(["Main", "Family"], { timeout: 20000 });
  await expect(page.getByText("Profiles did not load.")).toHaveCount(0);
});
