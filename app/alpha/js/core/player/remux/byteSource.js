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
// A phone changes networks and a Usenet read can stall: a film should wait a
// moment and go on, not stop. About 15 s in all before giving up.
const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000];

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

/**
 * AIOStreams answers a film it can't deliver by redirecting to a short clip
 * that says so (/static/download_failed.mp4). That clip is not the film.
 */
function noticeName(address) {
  return /^https?:\/\/[^/]+\/static\/([\w-]+)\.mp4(?:[?#]|$)/i.exec(address)?.[1] || "";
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
  { fetchImpl = globalThis.fetch, headers = {}, retryDelaysMs = RETRY_DELAYS_MS, signal: sourceSignal, onRetry } = {}
) {
  if (typeof fetchImpl !== "function") {
    throw new RemuxUnavailableError("no-fetch");
  }
  // After the first answer, read from where the link led: a link that only
  // redirects should not have to work out the file again for every read.
  let address = url;
  const send = (start, end, signal, method) =>
    fetchImpl(address, {
      method,
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      signal,
      headers: method === "HEAD" ? { ...headers } : { ...headers, Range: `bytes=${start}-${end}` }
    });
  const request = async (start, end, signal, method = "GET") => {
    const response = await send(start, end, signal, method);
    const landed = response.redirected ? String(response.url || "") : "";
    const notice = noticeName(landed);
    if (notice) {
      discard(response);
      throw new RemuxUnavailableError("notice", notice);
    }
    // Safari on iPhone follows a redirect without the Range header, so the
    // whole file starts coming. Ask again at the address it led to.
    if (method !== "GET" || response.status !== 200 || !/^https?:/i.test(landed) || landed === address) return response;
    discard(response);
    address = landed;
    return send(start, end, signal, method);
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
    if (response.status === 200) {
      controller.abort();
      throw new RemuxUnavailableError("no-range");
    }
    if (response.status !== 206) throw new RemuxUnavailableError("http", `HTTP ${response.status}`);
    if (response.redirected && /^https?:\/\//i.test(String(response.url || ""))) address = response.url;
    size = parseTotalSize(response.headers.get("content-range"));
    head = new Uint8Array(await response.arrayBuffer());
    if (!Number.isFinite(size)) {
      try {
        const headResponse = await request(0, 0, opening.signal, "HEAD");
        size = Number(headResponse.headers.get("content-length"));
      } catch (error) {
        if (opening.signal.aborted) throw error;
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

  return {
    url,
    size,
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
      try {
        let result;
        let bytes;
        for (let attempt = 0; ; attempt += 1) {
          try {
            result = await request(from, to - 1, signal);
            if (result.status >= 500 || result.status === 429) throw new Error(`Range read failed with HTTP ${result.status}`);
            bytes = result.status === 206 ? new Uint8Array(await result.arrayBuffer()) : null;
            if (bytes && bytes.length < to - from) throw new Error("Range read ended early");
            break;
          } catch (error) {
            if (signal?.aborted || error?.name === "AbortError" || error instanceof RemuxUnavailableError || attempt >= retryDelaysMs.length) throw error;
            if (attempt === 0) finishRetry = onRetry?.();
            await pause(retryDelaysMs[attempt], signal);
          }
        }
        if (address !== url && [401, 403, 404, 410].includes(result.status)) {
          // The redirect target has expired: ask the original link again.
          address = url;
          result = await request(from, to - 1, signal);
          bytes = null;
          if (result.redirected && result.url) address = result.url;
        }
        if (result.status !== 206 && !(result.status === 200 && from === 0 && to === size)) {
          throw new Error(`Range read failed with HTTP ${result.status}`);
        }
        bytes ||= new Uint8Array(await result.arrayBuffer());
        const exact = bytes.length > to - from ? bytes.subarray(0, to - from) : bytes;
        if (to - from <= 256 * 1024) remember(from, exact);
        succeeded = true;
        return exact;
      } finally {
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
