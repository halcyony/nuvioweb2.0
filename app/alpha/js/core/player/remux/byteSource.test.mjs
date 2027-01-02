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

test("a redirected MP4 under /static/ is playable unless it is a known same-origin notice", async () => {
  for (const lands of ["https://cdn.example/static/download_failed.mp4", "https://a.example/static/film.mp4"]) {
    const { fetchImpl, file } = safari({ lands });
    assert.equal((await openHttpSource("https://a.example/play", { fetchImpl })).size, file.length);
  }
});

function redirectChain(answers, onCancel) {
  const calls = [], cancelled = [];
  const fetchImpl = async (url, { signal }) => {
    signal?.throwIfAborted();
    const [status, landed] = answers[calls.length];
    calls.push(url);
    const response = new Response(new ReadableStream({
      start(controller) {
        if (status === 206) {
          controller.enqueue(FILE.slice(0, 65536));
          controller.close();
        }
      },
      cancel() { cancelled.push(url); onCancel?.(); }
    }), { status, headers: { "content-range": "bytes 0-65535/200000" } });
    Object.defineProperties(response, { url: { value: landed || url }, redirected: { value: Boolean(landed) } });
    return response;
  };
  return { fetchImpl, calls, cancelled };
}

test("a failure clip on the direct retry is discarded even when it honours Range", async () => {
  const link = "https://a.example/play", target = "https://cdn.example/file";
  const { fetchImpl, calls, cancelled } = redirectChain([
    [200, target], [206, "https://a.example/static/download_failed.mp4"]
  ]);
  await assert.rejects(openHttpSource(link, { fetchImpl }), { reason: "notice" });
  assert.deepEqual(calls, [link, target]);
  // The first response stays open until cancelled. The 206 may already have arrived.
  assert.ok(cancelled.includes(link));
});

test("recover another dropped Range, then stop and cancel if the hop budget is exhausted", async () => {
  const link = "https://a.example/play", target = "https://cdn.example/first", second = "https://cdn.example/second";
  const success = redirectChain([[200, target], [200, second], [206]]);
  assert.equal((await openHttpSource(link, success)).size, FILE.length);
  assert.deepEqual(success.calls, [link, target, second]);
  assert.deepEqual(success.cancelled, [link, target]);
  const exhausted = redirectChain([[200, target], [200, second], [200, link]]);
  await assert.rejects(openHttpSource(link, exhausted), { reason: "no-range" });
  assert.deepEqual(exhausted.calls, [link, target, second]);
  assert.deepEqual(exhausted.cancelled, [link, target, second]);
});

test("cancellation during a discarded response prevents a direct retry", async () => {
  const controller = new AbortController();
  const link = "https://a.example/play", target = "https://cdn.example/file";
  const { fetchImpl, calls } = redirectChain([[200, target], [206]], () => controller.abort());
  await assert.rejects(openHttpSource(link, { fetchImpl, signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(calls, [link]);
});

test("cancel a full response during playback instead of reading the whole file", async () => {
  const link = "https://a.example/play";
  const { fetchImpl, calls, cancelled } = redirectChain([[206], [200]]);
  const source = await openHttpSource(link, { fetchImpl });
  await assert.rejects(source.read(150000, 150020), { reason: "no-range" });
  assert.deepEqual(calls, [link, link]);
  assert.deepEqual(cancelled, [link]);
});

test("an expired parallel read reuses the target another read has refreshed", async () => {
  const link = "https://a.example/play", old = "https://cdn.example/old", fresh = "https://cdn.example/fresh";
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let linkRequests = 0;
  const fetchImpl = async (url, { headers }) => {
    const start = Number(/bytes=(\d+)/.exec(headers.Range)[1]);
    if (url === old) {
      if (start === 160000) await held;
      return new Response(null, { status: 410 });
    }
    const response = new Response(FILE.slice(start, start + (start === 0 ? 65536 : 10)), {
      status: 206,
      headers: { "content-range": "bytes 0-65535/200000" }
    });
    if (url === link) Object.defineProperties(response, {
      redirected: { value: true }, url: { value: ++linkRequests === 1 ? old : fresh }
    });
    return response;
  };
  const source = await openHttpSource(link, { fetchImpl });
  const staleRead = source.read(160000, 160010);
  assert.deepEqual(await source.read(170000, 170010), FILE.slice(170000, 170010));
  release();
  assert.deepEqual(await staleRead, FILE.slice(160000, 160010));
  assert.equal(linkRequests, 2);
});

test("a direct retry cannot consume an oversized partial response", async () => {
  const link = "https://a.example/play", target = "https://cdn.example/file";
  const { fetchImpl: noRange, cancelled } = redirectChain([[200, target]]);
  const fetchImpl = async (url, init) => {
    if (url === link) return noRange(url, init);
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(FILE.slice(0, 100_000)); },
      cancel() { cancelled.push(url); }
    }), { status: 206, headers: { "content-range": "bytes 0-99999/200000" } });
    response.arrayBuffer = () => { throw new Error("Read without a body limit"); };
    return response;
  };
  const source = await openHttpSource(link, { fetchImpl });
  assert.deepEqual(await source.read(65_000, 65_535), FILE.slice(65_000, 65_535));
  assert.deepEqual(cancelled, [link, target]);
});

test("every AIOStreams failure clip is recognised, also a time-out", async () => {
  for (const name of ["200", "401", "403", "429", "500", "content_proxy_limit_reached", "download_failed", "downloading",
    "no_matching_file", "payment_required", "store_limit_exceeded", "unavailable_for_legal_reasons"]) {
    const { fetchImpl } = safari({ lands: `https://a.example/static/${name}.mp4` });
    await assert.rejects(openHttpSource("https://a.example/play", { fetchImpl, retryDelaysMs: quick }), { reason: "notice", message: name });
  }
});

test("a browser without AbortSignal.throwIfAborted can still read, and cancel", async (t) => {
  const own = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "throwIfAborted");
  delete AbortSignal.prototype.throwIfAborted;
  t.after(() => Object.defineProperty(AbortSignal.prototype, "throwIfAborted", own));
  const { file, fetchImpl } = safari();
  const controller = new AbortController();
  const source = await openHttpSource("https://a.example/play", { fetchImpl, signal: controller.signal, retryDelaysMs: quick });
  assert.deepEqual(await source.read(200000, 200050), file.slice(200000, 200050));
  controller.abort();
  await assert.rejects(source.read(100000, 100050), { name: "AbortError" });
});

test("a read that goes silent is dropped and asked again", async () => {
  const { calls, fetchImpl } = server();
  let silent = 1;
  const source = await openHttpSource("https://a.example/f.mkv", {
    retryDelaysMs: quick,
    silenceMs: 20,
    fetchImpl: async (url, init) => {
      if (calls.length && silent-- > 0) {
        calls.push(["silent"]);
        return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
      }
      return fetchImpl(url, init);
    }
  });
  assert.deepEqual(await source.read(150000, 150010), FILE.slice(150000, 150010));
  assert.equal(source.stats.retries, 1);
});

test("a server that stays broken where the link led is left for the link itself", async () => {
  const { calls, fetchImpl } = server({ redirectTo: "https://b.example/f.mkv", fail: (n, url) => (n > 1 && url.startsWith("https://b") ? 502 : null) });
  const source = await openHttpSource("https://a.example/play", { fetchImpl, retryDelaysMs: quick });
  assert.deepEqual(await source.read(150000, 150010), FILE.slice(150000, 150010));
  assert.deepEqual(calls.slice(1).map(([url]) => new URL(url).host), ["b.example", "b.example", "a.example"]);
});

test("another file behind the link is not mixed with the first one", async () => {
  const { fetchImpl } = server();
  let changed = false;
  const source = await openHttpSource("https://a.example/play", {
    retryDelaysMs: quick,
    fetchImpl: async (url, init) => {
      const response = await fetchImpl(url, init);
      if (changed) response.headers.set("content-range", response.headers.get("content-range").replace(/\d+$/, "123456"));
      return response;
    }
  });
  changed = true;
  await assert.rejects(source.read(150000, 150010), /has changed/);
});

test("silence to the end is a failure, not a cancellation", async () => {
  const { calls, fetchImpl } = server();
  const source = await openHttpSource("https://a.example/f.mkv", {
    retryDelaysMs: quick,
    silenceMs: 10,
    fetchImpl: (url, init) => calls.length ? new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })) : fetchImpl(url, init)
  });
  await assert.rejects(source.read(150000, 150010), (error) => error.name !== "AbortError" && /does not answer/.test(error.message));
});

test("a link that goes silent after its target has expired is asked again", async () => {
  const direct = "https://b.example/f.mkv";
  let expired = false;
  let silent = 1;
  const { fetchImpl } = server({ redirectTo: direct, fail: (_, url) => (expired && url === direct ? 403 : null) });
  const source = await openHttpSource("https://a.example/play", {
    retryDelaysMs: quick,
    silenceMs: 20,
    fetchImpl: (url, init) => expired && url !== direct && silent-- > 0
      ? new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }))
      : fetchImpl(url, init)
  });
  expired = true;
  assert.deepEqual(await source.read(150000, 150010), FILE.slice(150000, 150010));
});

test("reads at the same time count their shared time once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const { fetchImpl } = server();
  let answer = null;
  const source = await openHttpSource("https://a.example/f.mkv", {
    fetchImpl: async (url, init) => {
      await answer;
      return fetchImpl(url, init);
    }
  });
  let release;
  answer = new Promise((resolve) => { release = resolve; });
  const reading = Promise.all([0, 1, 2].map((part) => source.read(100000 + part * 1000, 101000 + part * 1000)));
  assert.equal(source.stats.waitingSince, 1000);
  t.mock.timers.tick(60);
  release();
  await reading;
  assert.equal(source.stats.busyMs, 60);
  assert.equal(source.stats.waitingSince, 0);
});
