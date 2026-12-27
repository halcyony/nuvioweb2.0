import test from "node:test";
import assert from "node:assert/strict";
import { openHttpSource } from "./byteSource.js";

const FILE = Uint8Array.from({ length: 200000 }, (_, index) => index % 251);

function server({ fail = () => null, redirectTo = "" } = {}) {
  const calls = [];
  const fetchImpl = async (url, { headers, signal }) => {
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);
    calls.push([url, start]);
    signal?.throwIfAborted();
    const problem = fail(calls.length, url);
    if (problem instanceof Error) throw problem;
    if (problem) return { status: problem, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
    const body = FILE.slice(start, Math.min(end + 1, FILE.length));
    return {
      status: 206,
      redirected: Boolean(redirectTo) && url !== redirectTo,
      url: redirectTo || url,
      headers: new Headers({ "content-range": `bytes ${start}-${end}/${FILE.length}` }),
      arrayBuffer: async () => body.buffer
    };
  };
  return { calls, fetchImpl };
}

const quick = [1, 1, 1];

test("without AbortSignal.any, a source opens and either signal can still cancel a range", async (t) => {
  const anyDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Object.defineProperty(AbortSignal, "any", { ...anyDescriptor, value: undefined });
  t.after(() => Object.defineProperty(AbortSignal, "any", anyDescriptor));
  for (const cancelSource of [false, true]) {
    const fileController = new AbortController();
    const readController = new AbortController();
    const { fetchImpl } = server();
    const source = await openHttpSource("https://a.example/file", {
      signal: fileController.signal,
      fetchImpl: (url, init) => init.headers.Range.startsWith("bytes=160000-")
        ? new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }))
        : fetchImpl(url, init)
    });
    assert.deepEqual(await source.read(150000, 150010, { signal: readController.signal }), FILE.slice(150000, 150010));
    const held = source.read(160000, 160010, { signal: readController.signal });
    (cancelSource ? fileController : readController).abort();
    await assert.rejects(held, { name: "AbortError" });
  }
});

test("a dropped connection and a server hiccup are tried again", async () => {
  const { calls, fetchImpl } = server({ fail: (n) => (n === 2 ? new TypeError("Load failed") : n === 3 ? 502 : null) });
  const source = await openHttpSource("https://a.example/f.mkv", { fetchImpl, retryDelaysMs: quick });
  const bytes = await source.read(150000, 150010);
  assert.deepEqual([...bytes], [...FILE.slice(150000, 150010)]);
  assert.equal(calls.length, 4);
});

test("it gives up in the end, and at once when no longer wanted", async () => {
  const { fetchImpl } = server({ fail: (n) => (n > 1 ? new TypeError("Load failed") : null) });
  const source = await openHttpSource("https://a.example/f.mkv", { fetchImpl, retryDelaysMs: quick });
  await assert.rejects(source.read(150000, 150010), /Load failed/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(source.read(160000, 160010, { signal: controller.signal }), { name: "AbortError" });
});

test("reads go to where the link led, and back to the link when that has expired", async () => {
  const direct = "https://cdn.example/x";
  let expired = false;
  const { calls, fetchImpl } = server({ redirectTo: direct, fail: (_, url) => (expired && url === direct ? 403 : null) });
  const source = await openHttpSource("https://a.example/play", { fetchImpl, retryDelaysMs: quick });
  await source.read(100000, 100010);
  expired = true;
  assert.equal((await source.read(150000, 150010)).length, 10);
  assert.deepEqual(calls.map(([url]) => url), ["https://a.example/play", direct, direct, "https://a.example/play"]);
});

// Safari on iPhone drops Range when it follows a redirect (seen in the server's
// own log on 27 Dec 2026: every page read arrived as "range: null").
function safari({ lands = "https://a.example/stream/token", expire = () => false } = {}) {
  const file = Uint8Array.from({ length: 300000 }, (_, i) => i % 251), calls = [], cancelled = [];
  const fetchImpl = async (url, { headers }) => {
    const viaLink = url === "https://a.example/play";
    calls.push(viaLink ? "link" : "file");
    if (!viaLink && expire(calls.length)) return new Response(null, { status: 410 });
    const range = viaLink ? null : /bytes=(\d+)-(\d+)/.exec(headers.Range);
    const start = range ? Number(range[1]) : 0, end = range ? Math.min(Number(range[2]) + 1, file.length) : file.length;
    const response = new Response(new ReadableStream({
      start(c) { c.enqueue(file.slice(start, end)); if (range) c.close(); },
      cancel() { cancelled.push(url); }
    }), { status: range ? 206 : 200, headers: range ? { "content-range": `bytes ${start}-${end - 1}/${file.length}` } : {} });
    Object.defineProperties(response, { redirected: { value: viaLink }, url: { value: viaLink ? lands : url } });
    return response;
  };
  return { file, calls, cancelled, fetchImpl };
}

test("a redirect that loses Range is asked again at its target, and the whole file is stopped", async () => {
  const { file, calls, cancelled, fetchImpl } = safari();
  const source = await openHttpSource("https://a.example/play", { fetchImpl, retryDelaysMs: quick });
  assert.equal(source.size, file.length);
  assert.deepEqual(await source.read(200000, 200050), file.slice(200000, 200050));
  assert.deepEqual(calls, ["link", "file", "file"]);
  assert.deepEqual(cancelled, ["https://a.example/play"]);
});

test("an expired target is worked out again from the link", async () => {
  const { file, calls, fetchImpl } = safari({ expire: (n) => n === 3 });
  const source = await openHttpSource("https://a.example/play", { fetchImpl, retryDelaysMs: quick });
  assert.deepEqual(await source.read(200000, 200050), file.slice(200000, 200050));
  assert.deepEqual(calls, ["link", "file", "file", "link", "file"]);
});

test("a failure clip is not taken for the film", async () => {
  const { fetchImpl, calls } = safari({ lands: "https://a.example/static/download_failed.mp4" });
  await assert.rejects(openHttpSource("https://a.example/play", { fetchImpl, retryDelaysMs: quick }), { reason: "notice", message: "download_failed" });
  assert.deepEqual(calls, ["link"]);
});

test("a server that ignores Range without redirecting is still refused", async () => {
  const fetchImpl = async () => new Response(new Uint8Array(10), { status: 200 });
  await assert.rejects(openHttpSource("https://a.example/f.mkv", { fetchImpl }), { reason: "no-range" });
});
