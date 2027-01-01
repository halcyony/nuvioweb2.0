// The whole app on a simulated iPhone, tapped through by Safari's own driver:
// Home, a title, Play. Prints what the film did. The account and the add-on are
// made up and answered here; nothing leaves this machine.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { installFakeAccount } from "../browser/fakeAccount.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const dist = path.join(root, "app/alpha/dist");
const PORT = 8124;
const SITE = `http://localhost:${PORT}`;
const ADDON = "https://sources.example";
const ID = "tt9000001";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".wasm": "application/wasm", ".woff2": "font/woff2", ".xml": "application/xml" };
const media = (name) => readFile(path.join(root, "tests/fixtures/media", name));
const clips = {
  "/film.mkv": gunzipSync(await media("breaks/film.mkv.gz")),
  "/subtitles.mkv": await media("multi-audio/subtitles.mkv"),
  "/ac3.mkv": await media("multi-audio/ac3-only.mkv")
};
export const cases = [
  { name: "film", clip: "/film.mkv" },
  { name: "film after a search of 12 s", clip: "/film.mkv", after: 12 },
  { name: "saved place after 12 s", clip: "/film.mkv", after: 12, saved: 12 },
  { name: "AC-3 after 12 s", clip: "/ac3.mkv", after: 12, least: 0.7 }
];
let now = cases[0];

// Just enough of Playwright's context for the browser tests' own account.
const routes = [];
const scripts = [];
const context = {
  route: async (pattern, handler) => void routes.unshift({ start: pattern.replace(/\*+$/, ""), handler }),
  addInitScript: async (script, argument) => void scripts.push(`(${script})(${JSON.stringify(argument) ?? ""});`)
};
const account = await installFakeAccount(context, { addons: [ADDON], startsByItself: true });
const film = { id: ID, type: "movie", name: "Original Film", description: "A film." };
await context.route(`${ADDON}/**`, async (route) => {
  const { pathname } = new URL(route.request().url());
  const json = (body) => route.fulfill({ body: JSON.stringify(body) });
  if (pathname === "/manifest.json") return json({ id: "example.sources", version: "1.0.0", name: "Sources", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta", "stream"], catalogs: [{ type: "movie", id: "films", name: "Films" }] });
  if (pathname.startsWith("/catalog/")) return json({ metas: [film] });
  if (pathname.startsWith("/meta/")) return json({ meta: film });
  await new Promise((resolve) => setTimeout(resolve, (now.after || 0) * 1000));
  return json({ streams: [{ name: "1080p (nzb)", title: "Film 1080p WEB-DL", url: `${SITE}${now.clip}` }] });
});

function inPage(site) {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(site)) return real(input, init);
    const body = /GET|HEAD/.test(request.method) ? undefined : await request.text();
    return real(`/outside?url=${encodeURIComponent(request.url)}`, { method: request.method, headers: request.headers, body, signal: request.signal });
  };
  window.__events = [];
  const began = Date.now();
  const note = (text) => window.__events.length < 60 && window.__events.push(`${((Date.now() - began) / 1000).toFixed(1)} ${text}`);
  for (const type of ["loadstart", "loadedmetadata", "loadeddata", "playing", "pause", "waiting", "emptied", "error", "playbackneedstap"]) {
    document.addEventListener(type, ({ target }) => target?.id === "videoPlayer" && note(`${type}@${target.currentTime.toFixed(1)}/${target.readyState}${target.muted ? " muted" : ""}`), true);
  }
  for (const type of ["touchend", "click"]) {
    document.addEventListener(type, (event) => note(`${type}${event.isTrusted ? "" : " by script"} on ${event.target.className || event.target.id || event.target.tagName}`), true);
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    const answer = play.call(this);
    if (this.id === "videoPlayer") {
      note(`play()${this.muted ? " muted" : ""}`);
      answer?.then(() => note("play ok"), (error) => note(`play ${error.name}`));
    }
    return answer;
  };
  const load = HTMLMediaElement.prototype.load;
  HTMLMediaElement.prototype.load = function () {
    if (this.id === "videoPlayer") note(`load()${navigator.userActivation?.isActive ? " in a tap" : ""}`);
    return load.call(this);
  };
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, SITE);
  try {
    if (url.pathname === "/outside") {
      const target = url.searchParams.get("url");
      const chunks = [];
      for await (const part of request) chunks.push(part);
      const text = Buffer.concat(chunks).toString();
      const match = routes.find(({ start }) => target.startsWith(start));
      if (!match) return void response.writeHead(404).end();
      await match.handler({
        request: () => ({ url: () => target, method: () => request.method, headers: () => request.headers, postDataJSON: () => JSON.parse(text || "null") }),
        fulfill: async ({ status = 200, body = "" }) => void response.writeHead(status, { "content-type": "application/json" }).end(status === 204 ? undefined : body)
      });
      return;
    }
    const clip = clips[url.pathname];
    if (clip) {
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || "");
      const from = range ? Number(range[1]) : 0;
      const to = range && range[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1;
      response.writeHead(range ? 206 : 200, { "content-type": "video/x-matroska", "accept-ranges": "bytes", "content-length": to - from + 1, ...(range ? { "content-range": `bytes ${from}-${to}/${clip.length}` } : {}) });
      return void response.end(clip.subarray(from, to + 1));
    }
    const file = path.join(dist, url.pathname === "/" ? "index.html" : url.pathname);
    if (!file.startsWith(dist) || url.pathname === "/sw.js") throw new Error("not served");
    let content = await readFile(file);
    if (url.pathname === "/") {
      content = content.toString().replace("<head>", () => `<head><script>if (localStorage.getItem("lastCase") !== "${now.name}") { localStorage.clear(); sessionStorage.clear(); localStorage.setItem("lastCase", "${now.name}"); }(${inPage})("${SITE}");${scripts.join("")}</script>`);
    }
    response.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    response.end(content);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(PORT, resolve));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const look = `
  const video = document.getElementById("videoPlayer");
  return { route: history.state?.route, time: video?.currentTime, ready: video?.readyState, paused: video?.paused, muted: video?.muted,
    tap: Boolean(document.querySelector(".player-tap-to-start")), text: document.body.innerText.replace(/\\s+/g, " ").slice(0, 160), events: window.__events };`;

/** driver: { open(url), run(script), tap(selector) → whether it was there } */
export async function playAll(driver) {
  let failed = false;
  for (const entry of cases) {
    now = entry;
    account.store.set("progress:1", entry.saved ? [{ content_id: ID, content_type: "movie", video_id: ID, position: entry.saved * 1000, duration: 40000, last_watched: Date.now() - 60000, progress_key: ID }] : []);
    await driver.open("about:blank");
    await driver.open(`${SITE}/`);
    const press = async (selector, seconds = 25) => {
      for (let i = 0; i < seconds; i += 1) {
        if (await driver.tap(selector)) return true;
        await wait(1000);
      }
      console.log(`  ${selector} not there: ${JSON.stringify(await driver.run(look))}`);
      return false;
    };
    for (let i = 0; i < 20 && !(await driver.run(look)).route; i += 1) await wait(1000);
    for (let i = 0; i < 8 && (await driver.run(look)).route === "profileSelection"; i += 1) {
      await driver.tap("#profileSelection [data-profile-id='1']");
      await wait(2500);
    }
    const pressed = (await press(`#home .home-poster-card[data-item-id="${ID}"]`)) && (await press('button[data-action="playDefault"]'));
    let seen = {};
    const goal = (entry.saved || 0) + (entry.least || 2);
    for (let i = 0; pressed && i < 30 && !(seen.time > goal); i += 1) {
      await wait(1000);
      seen = await driver.run(look);
      if (seen.tap) {
        console.log(`  ${entry.name}: asked for a tap`);
        await driver.tap(".player-tap-to-start");
      }
    }
    const ok = seen.time > goal;
    failed ||= !ok;
    console.log(`${ok ? "PASS" : "FAIL"} ${entry.name}: ${JSON.stringify(seen)}`);
  }
  server.close();
  server.closeAllConnections();
  return failed;
}

// Safari's own driver, on the simulated iPhone named in PHONE.
async function phoneDriver(base) {
  const call = async (method, where, body) => {
    const answer = await fetch(`${base}${where}`, { method, body: body && JSON.stringify(body), headers: { "content-type": "application/json" } });
    const { value } = await answer.json();
    if (value?.error) throw Object.assign(new Error(`${value.error}: ${value.message}`), { kind: value.error });
    return value;
  };
  const open = () => call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "Safari", platformName: "iOS", "safari:useSimulator": true, "safari:deviceUDID": process.env.PHONE } } });
  // A phone that has just started can keep the driver waiting.
  const { sessionId } = await open().catch(() => wait(20000).then(open)).catch(() => wait(20000).then(open));
  const at = `/session/${sessionId}`;
  const clicks = () => call("POST", `${at}/execute/sync`, { script: "return (window.__events || []).filter((text) => / click on /.test(text)).length", args: [] });
  return {
    open: (url) => call("POST", `${at}/url`, { url }),
    run: (script) => call("POST", `${at}/execute/sync`, { script, args: [] }),
    tap: async (selector) => {
      try {
        const found = await call("POST", `${at}/element`, { using: "css selector", value: selector });
        const before = await clicks();
        const finger = (pause) => call("POST", `${at}/actions`, { actions: [{ type: "pointer", id: "finger", parameters: { pointerType: "touch" }, actions: [
          { type: "pointerMove", duration: 0, origin: found, x: 0, y: 0 },
          { type: "pointerDown", button: 0 },
          { type: "pause", duration: pause },
          { type: "pointerUp", button: 0 }
        ] }] });
        await finger(60);
        await wait(700);
        if ((await clicks()) > before) return true;
        // The simulator now and then leaves out the click that follows a touch.
        console.log(`  clicked by script: ${selector}`);
        await call("POST", `${at}/execute/sync`, { script: "arguments[0].click()", args: [found] });
        return true;
      } catch (error) {
        if (!["no such element", "element not interactable", "stale element reference", "element click intercepted", "move target out of bounds"].includes(error.kind)) throw error;
        return false;
      }
    },
    close: () => call("DELETE", at)
  };
}

if (process.argv[2]) {
  const driver = await phoneDriver(process.argv[2]);
  const failed = await playAll(driver);
  await driver.close();
  process.exit(failed ? 1 : 0);
}
