// Random-access byte sources for the demuxers: an HTTP source that reads
// with Range requests (needs CORS on the stream host) and an in-memory one
// for tests. Nothing here goes through a proxy.

import { combineAbortSignals } from "../../network/combineAbortSignals.js";

export class RemuxUnavailableError extends Error {
  constructor(reason, message = reason) {
    super(message);
    this.name = "RemuxUnavailableError";
    this.reason = reason;
  }
}

const PROBE_BYTES = 64 * 1024;
const CACHE_ENTRIES = 6;
const MAX_DIRECT_RETRIES = 2;
// The clips AIOStreams serves in place of a film (its StaticFiles list).
export const DELIVERY_NOTICES = new Set([
  "200", "401", "403", "429", "500", "content_proxy_limit_reached", "download_failed", "downloading",
  "no_matching_file", "payment_required", "store_limit_exceeded", "unavailable_for_legal_reasons"
]);
// A phone changes networks and a Usenet read can stall: a film should wait a
// moment and go on, not stop. About 15 s in all before giving up.
const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000];
// A read that brings nothing for this long is dropped and asked again: a server
// that went silent never says so.
const SILENCE_MS = 30000;

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener?.("abort", stop, { once: true });
  });
}

function discard(response) {
  response.body?.cancel?.().catch(() => {});
}

// AbortSignal.throwIfAborted is missing in older TV browsers.
function stopIfAborted(signal) {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

async function readRangeBody(response, limit, onSpeed, onBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) return new Uint8Array(await response.arrayBuffer()).subarray(0, limit);
  const bytes = new Uint8Array(limit);
  let received = 0;
  let firstAt = 0;
  let firstLength = 0;
  try {
    while (received < limit) {
      const { done, value } = await reader.read();
      onBytes?.();
      if (!firstAt && value) {
        firstAt = Date.now();
        firstLength = value.length;
      }
      if (done) return bytes.subarray(0, received);
      const remaining = limit - received;
      bytes.set(value.subarray(0, remaining), received);
      received += Math.min(value.length, remaining);
    }
    const took = Date.now() - firstAt;
    if (took > 20) onSpeed?.((received - firstLength) / took);
    // Even a 206 can contain more bytes than the requested range.
    void reader.cancel().catch(() => {});
    return bytes;
  } finally {
    reader.releaseLock();
  }
}

function parseUrl(address) {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

function noticeName(target, original) {
  if (target?.origin !== original?.origin) return "";
  const name = /^\/static\/([\w-]+)\.mp4$/.exec(target?.pathname || "")?.[1];
  return DELIVERY_NOTICES.has(name) ? name : "";
}

function parseTotalSize(contentRange) {
  const match = /\/(\d+)\s*$/.exec(String(contentRange || ""));
  return match ? Number(match[1]) : NaN;
}

/**
 * Opens `url` for ranged reads. Throws RemuxUnavailableError with reason
 * "cors" (fetch refused, usually missing Access-Control-Allow-Origin),
 * "http" (bad status), "notice" (a clip that explains a failure came instead
 * of the film), "no-range" (server ignored Range) or "no-size".
 */
export async function openHttpSource(
  url,
  { fetchImpl = globalThis.fetch, headers = {}, retryDelaysMs = RETRY_DELAYS_MS, silenceMs = SILENCE_MS, signal: sourceSignal, onRetry } = {}
) {
  if (typeof fetchImpl !== "function") {
    throw new RemuxUnavailableError("no-fetch");
  }
  // After the first answer, read from where the link led: a link that only
  // redirects should not have to work out the file again for every read.
  let address = url;
  const original = parseUrl(url);
  const send = (target, start, end, signal, method) =>
    fetchImpl(target, {
      method,
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      signal,
      headers: {
        ...(target === url || parseUrl(target)?.origin === original?.origin ? headers : {}),
        ...(method === "HEAD" ? {} : { Range: `bytes=${start}-${end}` })
      }
    });
  const request = async (start, end, signal, method = "GET", firstTarget = address) => {
    const previousAddress = address;
    let target = firstTarget;
    const visited = new Set([target]);
    for (let retry = 0; ; retry += 1) {
      stopIfAborted(signal);
      const response = await send(target, start, end, signal, method);
      if (signal?.aborted) {
        discard(response);
        stopIfAborted(signal);
      }
      const landed = response.redirected && /^https?:\/\//i.test(response.url)
        ? parseUrl(response.url)
        : null;
      const notice = noticeName(landed, original);
      if (notice) {
        discard(response);
        throw new RemuxUnavailableError("notice", notice);
      }
      if (method !== "GET") return response;
      if (response.status !== 200) {
        if (response.status === 206) {
          if (address === previousAddress) address = landed?.href ?? target;
        } else {
          discard(response);
        }
        return response;
      }
      // Some browsers follow redirects without Range. Cancel the full response
      // before reissuing the range at the final URL.
      discard(response);
      if (!landed || retry >= MAX_DIRECT_RETRIES || visited.has(landed.href)) {
        throw new RemuxUnavailableError("no-range");
      }
      target = landed.href;
      visited.add(target);
    }
  };

  const controller = new AbortController();
  const opening = combineAbortSignals(controller.signal, sourceSignal);
  let size;
  let head;
  try {
    let response;
    try {
      response = await request(0, PROBE_BYTES - 1, opening.signal);
    } catch (error) {
      if (error instanceof RemuxUnavailableError || opening.signal.aborted) throw error;
      throw new RemuxUnavailableError("cors", String(error?.message || error));
    }
    if (response.status !== 206) throw new RemuxUnavailableError("http", `HTTP ${response.status}`);
    size = parseTotalSize(response.headers.get("content-range"));
    head = await readRangeBody(response, PROBE_BYTES);
    if (!Number.isFinite(size)) {
      try {
        const headResponse = await request(0, 0, opening.signal, "HEAD");
        size = Number(headResponse.headers.get("content-length"));
      } catch (error) {
        if (opening.signal.aborted || error?.reason === "notice") throw error;
        size = NaN;
      }
    }
  } finally {
    opening.dispose();
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new RemuxUnavailableError("no-size");
  }

  const cache = [{ start: 0, bytes: head }];
  const remember = (start, bytes) => {
    cache.unshift({ start, bytes });
    cache.length = Math.min(cache.length, CACHE_ENTRIES);
  };

  // What reading has taken so far, for the playback report.
  // Reads overlap: the time in which at least one of them was under way counts once.
  let active = 0;
  let activeSince = 0;
  const stats = { reads: 0, bytes: 0, busyMs: 0, retries: 0, waitingSince: 0, bytesPerMs: 0 };

  return {
    url,
    size,
    stats,
    /** Reads [start, end) and resolves with exactly those bytes (clamped to the file). */
    async read(start, end, { signal: readSignal } = {}) {
      for (const signal of [sourceSignal, readSignal]) {
        if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      const from = Math.max(0, Math.floor(start));
      const to = Math.min(size, Math.floor(end));
      if (to <= from) {
        return new Uint8Array(0);
      }
      for (const entry of cache) {
        if (from >= entry.start && to <= entry.start + entry.bytes.length) {
          return entry.bytes.subarray(from - entry.start, to - entry.start);
        }
      }
      const { signal, dispose } = combineAbortSignals(sourceSignal, readSignal);
      let finishRetry;
      let succeeded = false;
      const startedAt = Date.now();
      if (!active) activeSince = startedAt;
      active += 1;
      stats.waitingSince ||= startedAt;
      try {
        let result;
        let bytes;
        let readAddress;
        for (let attempt = 0; ; attempt += 1) {
          const silence = new AbortController();
          const both = combineAbortSignals(signal, silence.signal);
          let timer;
          const heard = () => {
            clearTimeout(timer);
            timer = setTimeout(() => silence.abort(), silenceMs);
          };
          try {
            // Where the link led may be gone for good, while the link itself
            // leads somewhere else by now.
            readAddress = attempt >= 2 ? url : address;
            heard();
            result = await request(from, to - 1, both.signal, "GET", readAddress);
            if (readAddress !== url && [401, 403, 404, 410].includes(result.status)) {
              // The redirect target has expired: ask the original link again.
              heard();
              result = await request(from, to - 1, both.signal, "GET", address === readAddress ? url : address);
            }
            heard();
            if (result.status >= 500 || result.status === 429) throw new Error(`Range read failed with HTTP ${result.status}`);
            bytes = result.status === 206 ? await readRangeBody(result, to - from, (bytesPerMs) => { stats.bytesPerMs = bytesPerMs; }, heard) : null;
            if (bytes && bytes.length < to - from) throw new Error("Range read ended early");
            break;
          } catch (error) {
            if (signal?.aborted || (error?.name === "AbortError" && !silence.signal.aborted) || error instanceof RemuxUnavailableError) throw error;
            if (attempt >= retryDelaysMs.length) {
              // "Aborted" means nobody wants it any more: the player would just stop.
              throw silence.signal.aborted ? new Error("The source does not answer") : error;
            }
            stats.retries += 1;
            if (attempt === 0) finishRetry = onRetry?.();
            await pause(retryDelaysMs[attempt], signal);
          } finally {
            clearTimeout(timer);
            both.dispose();
          }
        }
        if (result.status !== 206) {
          throw new Error(`Range read failed with HTTP ${result.status}`);
        }
        // The link may lead to another copy by now. Parts of two films make no
        // film: a new start opens the new one.
        const total = parseTotalSize(result.headers.get("content-range"));
        if (Number.isFinite(total) && total !== size) throw new Error("The file behind the link has changed");
        if (bytes.length < to - from) throw new Error("Range read ended early");
        if (to - from <= 256 * 1024) remember(from, bytes);
        succeeded = true;
        stats.reads += 1;
        stats.bytes += bytes.length;
        const now = Date.now();
        stats.busyMs += now - activeSince;
        activeSince = now;
        return bytes;
      } finally {
        active -= 1;
        stats.waitingSince = active ? Date.now() : 0;
        dispose();
        finishRetry?.(succeeded);
      }
    }
  };
}

export function createMemorySource(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    url: "memory:",
    size: data.length,
    reads: 0,
    async read(start, end) {
      this.reads += 1;
      return data.subarray(Math.max(0, start), Math.min(data.length, end));
    }
  };
}
