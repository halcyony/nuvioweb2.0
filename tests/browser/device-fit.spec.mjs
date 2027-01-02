import { test, expect } from "@playwright/test";
import { installFakeAccount, enterPastStartup } from "./fakeAccount.mjs";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const LG = "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/68.0.3440.106 Safari/537.36";
const SAMSUNG = "Mozilla/5.0 (SMART-TV; Linux; Tizen 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/5.0 TV Safari/537.36";
const ADDON = "https://device-fit.example.invalid";
const film = { id: "tt9000001", type: "movie", name: "A Fixture With a Longer Title", description: "A synthetic story used solely to check responsive layout. ".repeat(5), poster: "/assets/fit-poster.svg", background: "/assets/fit-poster.svg" };
const matrix = [
  ...[[375, 667], [393, 852], [430, 932]].flatMap(([w, h]) => [[w, h], [h, w]].map(([width, height]) => ({ kind: "iPhone", width, height, touch: true, userAgent: IPHONE, notch: w !== 375 }))),
  ...[[360, 800], [412, 915], [700, 840]].map(([width, height]) => ({ kind: "Android", width, height, touch: true, userAgent: ANDROID })),
  ...[[820, 1180], [1180, 820]].map(([width, height]) => ({ kind: "tablet", width, height, touch: true, userAgent: ANDROID })),
  ...[[1366, 768], [1920, 1080]].map(([width, height]) => ({ kind: "PC", width, height })),
  ...[[1280, 720], [1920, 1080]].map(([width, height]) => ({ kind: "TV", width, height, userAgent: width === 1280 ? SAMSUNG : LG }))
];

async function seed(context, baseURL) {
  await context.route("**/*", route => route.request().url().startsWith(`${baseURL}/`) ? route.continue() : route.abort("blockedbyclient"));
  const account = await installFakeAccount(context, { addons: [ADDON] });
  account.store.set("library:1", [{ content_id: film.id, content_type: "movie", name: film.name, poster: film.poster, poster_shape: "POSTER", genres: [], added_at: 1700000000000 }]);
  await context.route("**/fit-poster.svg", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 150"><rect width="100" height="150" fill="#345573"/></svg>' }));
  await context.route(`${ADDON}/**`, route => {
    const pathname = new URL(route.request().url()).pathname;
    const json = pathname === "/manifest.json"
      ? { id: "example.devicefit", version: "1.0.0", name: "Fixture", types: ["movie"], resources: ["catalog", "meta", "stream"], catalogs: [{ type: "movie", id: "films", name: "Fixture Films", extra: [{ name: "search" }] }] }
      : pathname.startsWith("/meta/") ? { meta: film }
      : pathname.startsWith("/stream/") ? { streams: [{ name: "Fixture source", title: "A synthetic copy", url: `${baseURL}/fixture.mp4` }] }
      : { metas: [film, ...Array.from({ length: 7 }, (_, i) => ({ ...film, id: `tt900000${i + 2}`, name: `Fixture title ${i + 2}` }))] };
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json });
  });
  await context.route("**/rest/v1/rpc/sync_pull_collections", route => route.fulfill({ json: [{ collections_json: [{ id: "collection", title: "Fixture Collection", folders: [{ id: "films", title: "Fixture Tile", tileShape: "LANDSCAPE", sources: [{ provider: "addon", addonId: "example.devicefit", addonBaseUrl: ADDON, type: "movie", catalogId: "films" }] }] }] }] }));
  return account;
}

// This deliberately measures the hit area, not the icon. Deliberately clipped
// rows of posters are horizontally scrollable, so only visible controls and
// the active screen's outer scrolling box are checked.
async function inspect(page, screen, touch, safe) {
  return page.locator(`#${screen}`).evaluate((root, { touch, safe }) => {
    const problems = [];
    const edges = { left: safe.left || 0, top: safe.top || 0, right: innerWidth - (safe.right || 0), bottom: innerHeight - (safe.bottom || 0) };
    const visible = node => {
      const r = node.getBoundingClientRect();
      const s = getComputedStyle(node);
      if (!r.width || !r.height || s.visibility === "hidden" || s.display === "none" || r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight) return false;
      const x = Math.min(innerWidth - 1, Math.max(0, (r.left + r.right) / 2));
      const y = Math.min(innerHeight - 1, Math.max(0, (r.top + r.bottom) / 2));
      const hit = document.elementFromPoint(x, y);
      return node.contains(hit);
    };
    const label = node => `${node.tagName.toLowerCase()}.${String(node.className).split(" ").slice(0, 2).join(".")} ${(node.getAttribute("aria-label") || node.innerText || "").trim().slice(0, 45)}`;
    if (document.scrollingElement.scrollWidth > innerWidth + 1) problems.push(`document width ${document.scrollingElement.scrollWidth} > ${innerWidth}`);
    if (root.scrollWidth > root.clientWidth + 1) problems.push(`screen width ${root.scrollWidth} > ${root.clientWidth}`);
    const controls = [...root.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], .focusable[data-action]')].filter(node => !node.disabled && visible(node));
    for (const node of controls) {
      const r = node.getBoundingClientRect();
      if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) continue; // partly scrolled out
      const hit = node.matches('input[type="checkbox"], input[type="radio"]') ? node.closest("label") || node : node;
      const box = hit.getBoundingClientRect();
      if (touch && (box.width < (node.matches(".desktop-hero-carousel-dot") ? 23.5 : 43.5) || box.height < 43.5)) problems.push(`touch ${label(node)} ${Math.round(box.width)}x${Math.round(box.height)}`);
      // Fixed controls must always clear the safe area. A normal scrollable
      // row may pass the bottom edge; ensure it has enough remaining scroll
      // to bring the entire control into the safe rectangle.
      let verticalUnsafe = r.top < edges.top - 1 || r.bottom > edges.bottom + 1;
      if (verticalUnsafe && !node.closest(".home-modern-hero-card")) {
        const positions = [];
        let fixed = false;
        for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor);
          if (ancestor !== root && (style.position === "fixed" || style.position === "sticky") && ancestor.scrollHeight <= ancestor.clientHeight) { fixed = true; break; }
          positions.push([ancestor, ancestor.scrollTop, ancestor.scrollLeft]);
        }
        if (!fixed) {
          node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
          const after = node.getBoundingClientRect();
          verticalUnsafe = after.top < edges.top - 1 || after.bottom > edges.bottom + 1;
          for (const [ancestor, top, left] of positions) { ancestor.scrollTop = top; ancestor.scrollLeft = left; }
        }
      }
      if (r.left < edges.left - 1 || r.right > edges.right + 1 || verticalUnsafe) problems.push(`safe area ${label(node)}`);
      const css = getComputedStyle(node);
      if (node.scrollWidth > node.clientWidth + 1 && css.overflowX === "hidden" && css.textOverflow !== "ellipsis" && css.webkitLineClamp === "none" && node.childElementCount === 0 && node.innerText?.trim()) problems.push(`clipped text ${label(node)}`);
    }
    for (const node of root.querySelectorAll("h1, h2, h3, p, label")) {
      if (!visible(node) || !node.textContent.trim()) continue;
      const style = getComputedStyle(node);
      if (style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none" || node.matches(".is-truncated")) continue;
      if (/hidden|clip/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 2) problems.push(`clipped text ${label(node)}`);
      if (/hidden|clip/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 2) problems.push(`clipped text ${label(node)}`);
    }
    for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i], b = controls[j];
      if (a.contains(b) || b.contains(a)) continue;
      // The fixed navigation floats over scrollable content by design.
      if (Boolean(a.closest(".desktop-navigation")) !== Boolean(b.closest(".desktop-navigation"))) continue;
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 4 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 4) problems.push(`overlap ${label(a)} / ${label(b)}`);
    }
    return problems;
  }, { touch, safe });
}

async function keyCheck(page, screen, tv) {
  // Enter keyboard mode with a real key; all focus that the app displays must
  // have a visual indicator, including the card-art ring.
  await page.keyboard.press(tv ? "ArrowDown" : "Tab");
  return page.locator(`#${screen}`).evaluate(root => {
    const focused = [...root.querySelectorAll(".focused, :focus-visible")].filter(el => el.getBoundingClientRect().width && el.getBoundingClientRect().height);
    if (!focused.length) return "no visible focused control";
    const ring = el => {
      const s = getComputedStyle(el);
      return (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none" || s.borderColor !== getComputedStyle(el.parentElement).borderColor;
    };
    return focused.some(el => ring(el) || [...el.children].some(ring)) ? null : "focus has no visible ring";
  });
}

// Use only remote keys on TV, never clicks or programmatic focus. The target
// geometry is only used to choose a direction, not to move the focus itself.
async function remoteActivate(page, target, screen) {
  const tried = new Set();
  for (let step = 0; step < 50; step++) {
    const move = await target.evaluate((node, screen) => {
      const root = document.getElementById(screen);
      const active = document.activeElement;
      const current = active !== document.body && root.contains(active) ? active : root.querySelector(".focused");
      if (current && (node === current || node.contains(current))) return { reached: true };
      const target = node.getBoundingClientRect();
      const now = current?.getBoundingClientRect();
      if (!now) return { id: "none", keys: ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"] };
      const dx = (target.left + target.right - now.left - now.right) / 2;
      const dy = (target.top + target.bottom - now.top - now.bottom) / 2;
      const vertical = dy < 0 ? "ArrowUp" : "ArrowDown";
      const horizontal = dx < 0 ? "ArrowLeft" : "ArrowRight";
      return { id: `${current.className}:${current.textContent.trim().slice(0, 40)}:${now.x}:${now.y}`, keys: Math.abs(dx) > Math.abs(dy) ? [horizontal, vertical] : [vertical, horizontal] };
    }, screen);
    if (move.reached) { await page.keyboard.press("Enter"); return; }
    const key = [...new Set([...move.keys, "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"])].find(key => !tried.has(`${move.id}:${key}`));
    if (!key) break;
    tried.add(`${move.id}:${key}`);
    await page.keyboard.press(key);
  }
  throw new Error(`Remote could not reach ${await target.getAttribute("class")} on ${screen}`);
}

for (const device of [...matrix, ...Array.from({ length: 15 }, (_, again) => ({ ...matrix.find((entry) => entry.width === 360), again }))]) test.describe(`${device.kind} ${device.width}x${device.height} ${device.again ?? ""}`, () => {
  test.use({ viewport: { width: device.width, height: device.height }, hasTouch: !!device.touch, isMobile: !!device.touch, userAgent: device.userAgent, reducedMotion: "reduce" });
  test("core routes fit with fake account", async ({ page, context, baseURL }, info) => {
    test.setTimeout(90000);
    const account = await seed(context, baseURL);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let safe = {};
    if (device.notch) {
      safe = device.width < device.height ? { top: 47, bottom: 34 } : { left: 47, right: 47, bottom: 21 };
      // Desktop Chromium may not implement safe-area override. Substitute only
      // the CSS env() values in the served build; this checks layout with the
      // insets, not notch behaviour in a real mobile browser.
      await context.route("**/css/*.css*", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace(/env\(safe-area-inset-(top|bottom|left|right)(?:,[^)]+)?\)/g, (_, edge) => `${safe[edge] || 0}px`);
        await route.fulfill({ response, body });
      });
      info.annotations.push({ type: "simulation", description: "Safe-area CSS env() values substituted, real notch not tested" });
    }
    const check = async screen => {
      await expect(page.locator(`#${screen}`)).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__)).toBe(screen);
      await page.evaluate(() => document.fonts.ready);
      // A text can count as cut off for the moment its picture or font arrives:
      // only what stays wrong is a fault.
      let layout = await inspect(page, screen, device.touch, safe);
      for (let attempt = 0; layout.length && attempt < 5; attempt += 1) {
        await page.waitForTimeout(400);
        layout = await inspect(page, screen, device.touch, safe);
      }
      const focus = await keyCheck(page, screen, device.kind === "TV");
      await page.screenshot({ path: info.outputPath(`${screen}.png`) });
      expect.soft(layout, `${screen}: geometry`).toEqual([]);
      expect.soft(focus, `${screen}: keyboard focus`).toBeNull();
    };
    const tv = device.kind === "TV";
    if (tv) await context.addInitScript(() => { delete Object.hasOwn; });
    const activate = async (target, screen) => tv ? remoteActivate(page, target, screen) : target.click();
    const back = async (expected) => {
      if (tv) {
        await page.evaluate(keyCode => {
          const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true });
          Object.defineProperty(event, "keyCode", { get: () => keyCode });
          (document.activeElement || document.body).dispatchEvent(event);
        }, device.width === 1280 ? 10009 : 461);
        // The app intentionally treats Back presses within 300ms as one.
        await page.waitForTimeout(350);
      } else await page.goBack();
      await expect.poll(() => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__)).toBe(expected);
    };
    await page.goto("/");
    if (device.notch) {
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--browser-safe-area-bottom").trim())).toBe(`${safe.bottom}px`);
    }
    await expect(page.locator('#profileSelection [data-profile-id="1"]')).toBeVisible();
    await check("profileSelection");
    if (tv) expect(await page.evaluate(() => Object.hasOwn({ own: 1 }, "own"))).toBe(true);
    if (tv) {
      await activate(page.locator('#profileSelection [data-profile-id="1"]'), "profileSelection");
      await expect.poll(() => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__)).not.toBe("profileSelection");
      if (await page.locator("#quickSetup").isVisible()) await activate(page.getByRole("button", { name: "Skip setup", exact: true }), "quickSetup");
    } else await enterPastStartup(page, { expect });
    await expect(page.locator("#home .home-collection-card").first()).toBeVisible();
    await check("home");
    await activate(page.locator("#home .home-collection-card").first(), "home");
    await expect(page.locator('#folderDetail .seeall-card[data-action="openDetail"]').first()).toBeVisible();
    await check("folderDetail");
    // Failed twice on GitHub and never here: say what happened to the press.
    await page.evaluate(() => {
      window.__presses = [];
      const set = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML").set;
      Object.defineProperty(Element.prototype, "innerHTML", { ...Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML"), set(value) {
        if (this.id === "folderDetail" || this.closest?.("#folderDetail")) window.__presses.push(`drawn in ${window.__NUVIO_CURRENT_ROUTE__} ${this.id}.${this.className} ${Math.round(performance.now())} ${new Error().stack.split("\n").slice(2, 10).map((line) => line.trim().split(" ")[1]).join("<")}`);
        set.call(this, value);
      } });
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
        window.addEventListener(type, (event) => {
          window.__presses.push(`${type} ${event.target.className || event.target.id} ${Math.round(event.timeStamp)} at ${Math.round(performance.now())}`);
          if (type === "pointerdown") window.__pressedCard = event.target.closest(".seeall-card");
        }, true);
      }
    });
    await activate(page.locator('#folderDetail .seeall-card[data-action="openDetail"]').first(), "folderDetail");
    await expect(page.locator('#detail [data-action="playDefault"]')).toBeVisible().catch(async (error) => {
      const seen = await page.evaluate(() => JSON.stringify([window.__NUVIO_CURRENT_ROUTE__, window.__presses, document.querySelector("#detail")?.innerText.slice(0, 200), [...document.querySelectorAll('[role="dialog"], dialog')].map((node) => node.className), window.__pressedCard?.isConnected, performance.getEntriesByType("navigation")[0]?.type, history.length, location.hash]));
      throw new Error(`The title did not open: ${seen}`, { cause: error });
    });
    await check("detail");
    await activate(page.locator('#detail [data-action="playDefault"]'), "detail");
    await expect(page.locator('#stream [data-action="playStream"]').first()).toBeVisible();
    await check("stream");
    for (const screen of ["detail", "folderDetail", "home"]) {
      await back(screen);
      await expect(page.locator(`#${screen}`)).toBeVisible();
    }
    for (const screen of ["search", "library", "settings"]) {
      await activate(page.locator(`#home [data-desktop-route="${screen}"]`), "home");
      if (screen === "search" && !tv) {
        await page.locator("#search .search-input-field").fill("Fixture");
        await expect(page.locator("#search .search-result-card").first()).toBeVisible();
      }
      if (screen === "library") await expect(page.locator("#library .library-grid-card").first()).toBeVisible();
      await check(screen);
      await back("home");
      await expect(page.locator("#home")).toBeVisible();
    }
    expect(account.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test("Android install metadata resolves from the app start URL", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest.display).toBe("standalone");
  const manifestURL = new URL(response.url());
  const start = new URL(manifest.start_url, manifestURL);
  const scope = new URL(manifest.scope, manifestURL);
  expect(start.origin).toBe(manifestURL.origin);
  expect(start.pathname.startsWith(scope.pathname)).toBe(true);
  expect((await request.get(start.href)).ok()).toBe(true);
  for (const purpose of ["any", "maskable"]) for (const size of [192, 512]) {
    const icon = manifest.icons.find(icon => icon.purpose.split(" ").includes(purpose) && icon.sizes === `${size}x${size}`);
    expect(icon, `${purpose} ${size}px icon`).toBeTruthy();
    const image = await request.get(new URL(icon.src, manifestURL).href);
    expect(image.ok()).toBe(true);
    const bytes = await image.body();
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(size);
    expect(bytes.readUInt32BE(20)).toBe(size);
  }
});
