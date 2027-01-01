// Serves the page player's own source and two small clips to Safari, and prints
// what the test page reports. Used by .github/workflows/safari.yml.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const root = path.resolve(import.meta.dirname, "../..");
const app = path.join(root, "app/alpha");
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html" };
const clips = {
  "/film.mkv": gunzipSync(await readFile(path.join(root, "tests/fixtures/media/breaks/film.mkv.gz"))),
  "/large-eac3.mkv": await readFile(path.join(root, "tests/safari/clips/large-eac3.mkv")),
  "/multi.mkv": await readFile(path.join(root, "tests/fixtures/media/multi-audio/multi-audio.mkv"))
};
const waiting = new Set((process.argv[2] || "ios").split(","));
let failed = false;

const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (request.method === "POST" && url.pathname === "/result") {
    let body = "";
    for await (const part of request) body += part;
    response.end("ok");
    const { run, name, ...rest } = JSON.parse(body);
    console.log(`[${run}] ${name}: ${JSON.stringify(rest)}`);
    if (rest.ok === false && rest.required) failed = true;
    if (name === "end") waiting.delete(run);
    if (!waiting.size) {
      server.close();
      setTimeout(() => process.exit(failed ? 1 : 0), 300);
    }
    return;
  }
  const clip = clips[url.pathname];
  if (clip) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || "");
    const from = range ? Number(range[1]) : 0;
    const to = range && range[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1;
    response.writeHead(range ? 206 : 200, {
      "content-type": "video/x-matroska",
      "accept-ranges": "bytes",
      "content-length": to - from + 1,
      ...(range ? { "content-range": `bytes ${from}-${to}/${clip.length}` } : {})
    });
    response.end(clip.subarray(from, to + 1));
    return;
  }
  const base = url.pathname === "/" || url.pathname.startsWith("/safari/") ? path.join(root, "tests") : app;
  const file = path.join(base, url.pathname === "/" ? "safari/index.html" : url.pathname);
  try {
    if (!file.startsWith(base)) throw new Error("outside");
    const content = await readFile(file);
    response.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    response.end(content);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(8123, () => console.log("ready"));
setTimeout(() => {
  console.log(`no answer from: ${[...waiting].join(", ")}`);
  process.exit(1);
}, Number(process.env.LIMIT_MS || 420000));
