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
  "/large-eac3.mkv": await readFile(path.join(root, "tests/safari/clips/large-eac3.mkv")),
  "/large-aac.mkv": await readFile(path.join(root, "tests/safari/clips/large-aac.mkv")),
  "/ac3.mkv": await media("multi-audio/ac3-only.mkv")
};
export const cases = [
  { name: "warm up", clip: "/film.mkv" },
  { name: "1080p AAC with subtitles", clip: "/large-aac.mkv", after: 12 },
  { name: "1080p E-AC-3 with subtitles", clip: "/large-eac3.mkv", after: 12 },
  { name: "louder", clip: "/large-aac.mkv", after: 12, louder: true },
  { name: "louder E-AC-3", clip: "/large-eac3.mkv", after: 12, louder: true }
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
  const Context = window.AudioContext;
  window.AudioContext = class extends Context {
    constructor(...all) {
      super(...all);
      note(`audio context ${this.state}`);
      this.addEventListener("statechange", () => note(`audio context ${this.state}`));
    }
  };
  const warn = console.warn;
  console.warn = (...all) => {
    if (/playback|sound/i.test(String(all[0]))) note(all.map(String).join(" ").slice(0, 120));
    warn(...all);
  };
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
      content = content.toString().replace("<head>", () => `<head><script>if (localStorage.getItem("lastCase") !== "${now.name}") { localStorage.clear(); sessionStorage.clear(); localStorage.setItem("lastCase", "${now.name}"); }(${inPage})("${SITE}");${now.louder ? `localStorage.setItem("playerSettings", JSON.stringify({ __profileScoped: true, version: 1, profiles: { 1: { audioAmplificationDb: 6, persistAudioAmplification: true } } }));` : ""}${scripts.join("")}</script>`);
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
    // Without a touch that arrived, asking for one is the right answer.
    const told = (seen.events || []).join("|");
    const ok = seen.time > goal || (/needstap/.test(told) && !/touchend|click on/.test(told.split("needstap")[0]));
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
  // Exit 2: no session. The workflow starts the driver and Safari again.
  const { sessionId } = await open().catch((error) => (console.log(String(error)), process.exit(2)));
  const at = `/session/${sessionId}`;
  return {
    open: (url) => call("POST", `${at}/url`, { url }),
    run: (script) => call("POST", `${at}/execute/sync`, { script, args: [] }),
    // One real touch, on the profile, is all the permission the film gets: the
    // simulator often leaves out the click that follows a touch, so the rest is
    // clicked by script, which gives the page no permission at all.
    tap: async (selector) => {
      try {
        const found = await call("POST", `${at}/element`, { using: "css selector", value: selector });
        if (/profileSelection|tap-to-start/.test(selector)) {
          await call("POST", `${at}/element/${Object.values(found)[0]}/click`, {});
          await wait(700);
        }
        await call("POST", `${at}/execute/sync`, { script: "arguments[0].isConnected && arguments[0].click()", args: [found] });
        return true;
      } catch (error) {
        if (!["no such element", "element not interactable", "stale element reference", "element click intercepted"].includes(error.kind)) throw error;
        return false;
      }
    },
    close: () => call("DELETE", at)
  };
}

if (process.argv[2]) {
  const driver = await phoneDriver(process.argv[2]);
  const failed = await playAll(driver).catch((error) => (console.log(String(error)), process.exit(2)));
  await driver.close();
  process.exit(failed ? 1 : 0);
}
