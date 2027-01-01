import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

// The page a phone opens to say what its player can do (/check/).
test("the player check runs all its clips and ends with a result to copy", async ({ page }) => {
  test.setTimeout(180000);
  // The test server sends whole files only.
  await page.route("**/check/*.mkv", async (route) => {
    const clip = await readFile(new URL(`../../app/alpha${new URL(route.request().url()).pathname}`, import.meta.url));
    const [, from, to] = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || "bytes=0-");
    const end = Math.min(clip.length - 1, to ? Number(to) : clip.length - 1);
    await route.fulfill({ status: 206, headers: { "content-range": `bytes ${from}-${end}/${clip.length}`, "content-type": "video/x-matroska" }, body: clip.subarray(Number(from), end + 1) });
  });
  await page.goto("/check/index.html");
  await page.getByRole("button", { name: "Start" }).click();
  const report = page.locator("#report");
  await expect(report).toBeVisible({ timeout: 170000 });
  const lines = (await report.inputValue()).split("\n");
  expect(lines.filter((line) => /^\d+ /.test(line))).toHaveLength(14);
  expect(lines.find((line) => line.startsWith("3 AAC as the app"))).toMatch(/again ok, moves after/);
  expect(lines.find((line) => line.startsWith("11 "))).toMatch(/converted.*moves after/);
  expect(lines.find((line) => line.startsWith("13 "))).toMatch(/mlpa converted.*moves after/);
  expect(lines.find((line) => line.startsWith("14 "))).toMatch(/dtsc converted.*moves after/);
});
