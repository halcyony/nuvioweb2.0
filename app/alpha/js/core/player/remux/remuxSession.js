// Plays one progressive file through Media Source Extensions with a chosen
// audio track: demux -> fMP4 (codecs untouched) -> one SourceBuffer for video,
// one for audio. Seeking re-reads from the nearest keyframe; switching audio
// swaps only the audio SourceBuffer. AC-3/E-AC-3 tracks the browser can't
// play are converted to Opus or AAC on the way (audioTranscoder.js).

import { createTranscodingWriter } from "./audioTranscoder.js";
import { createTrackWriter } from "./trackWriter.js";

const BUFFER_AHEAD_SECONDS = 30;
const BUFFER_BEHIND_SECONDS = 20;
// iPhones give a page about 105 MB for picture data. A 4K film fills that in
// under a minute, so what is kept is limited by size as well as by time.
const BUFFER_AHEAD_BYTES = 45e6;
const BUFFER_BEHIND_BYTES = 15e6;
const FULL_BUFFER_PATIENCE_MS = 1000;
const STUCK_WITH_SECONDS = 3;
const STUCK_AFTER_CHECKS = 7;
// A hole where the film stands is read again after this many seconds.
const HOLE_AFTER_CHECKS = 2;
const LONGEST_SKIP_SECONDS = 60;
const HURRIED_JUMP_MS = 600;
const JUMP_REST_MS = 250;

/** How many seconds to hold for a film of this weight. */
export function bufferWindow({ bytesPerSecond = 0 } = {}) {
  const limit = (bytes, seconds, least) =>
    bytesPerSecond > 0 ? Math.max(least, Math.min(seconds, bytes / bytesPerSecond)) : seconds;
  return {
    ahead: limit(BUFFER_AHEAD_BYTES, BUFFER_AHEAD_SECONDS, 6),
    behind: limit(BUFFER_BEHIND_BYTES, BUFFER_BEHIND_SECONDS, 3)
  };
}
const IN_RANGE_TOLERANCE = 0.3;

function mediaSourceConstructor() {
  return globalThis.ManagedMediaSource || globalThis.MediaSource || null;
}

function once(target, eventName, { timeoutMs = 0, errorEvent = "" } = {}) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const cleanup = () => {
      target.removeEventListener(eventName, onEvent);
      if (errorEvent) target.removeEventListener(errorEvent, onError);
      if (timer) clearTimeout(timer);
    };
    const onEvent = (event) => {
      cleanup();
      resolve(event);
    };
    const onError = () => {
      cleanup();
      reject(new Error(`${errorEvent} while waiting for ${eventName}`));
    };
    target.addEventListener(eventName, onEvent);
    if (errorEvent) target.addEventListener(errorEvent, onError);
    if (timeoutMs) {
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${eventName}`));
      }, timeoutMs);
    }
  });
}

function isAbort(error) {
  return error?.name === "AbortError" || error?.name === "RemuxStale";
}

class StaleError extends Error {
  constructor() {
    super("stale");
    this.name = "RemuxStale";
  }
}

/** Copies the track untouched, or converts it when describeRemuxSource marked it `transcode`. */
export async function openAudioWriter(track, demuxer) {
  return track.transcode ? createTranscodingWriter(track, demuxer) : createTrackWriter(track, demuxer);
}

export function canRemuxInThisBrowser() {
  const MediaSourceCtor = mediaSourceConstructor();
  return Boolean(MediaSourceCtor && typeof MediaSourceCtor.isTypeSupported === "function");
}

export function isRemuxTrackPlayable(track) {
  const MediaSourceCtor = mediaSourceConstructor();
  if (!MediaSourceCtor || !track?.sampleEntry || track.unsupportedReason) return false;
  try {
    return MediaSourceCtor.isTypeSupported(`${track.kind}/mp4; codecs="${track.codec}"`);
  } catch (_) {
    return false;
  }
}

export class RemuxSession {
  constructor({ video, demuxer, videoTrack, audioTrack, onFatal = () => {}, onStuck = null }) {
    this.video = video;
    this.demuxer = demuxer;
    this.videoTrack = videoTrack || null;
    this.audioTrack = audioTrack;
    this.onFatal = onFatal;
    this.onStuck = onStuck;
    this.generation = 0;
    this.destroyed = false;
    this.fatal = false;
    this.controller = null;
    this.op = Promise.resolve();
    this.readerDone = false;
    this.lastVideoDts = null;
    this.wantedAudio = audioTrack;
    this.keyTimes = [];
    // How far each buffer has been filled, in seconds, also where it was
    // emptied again since.
    this.filledTo = new Map();
    this.wakeListeners = new Set();
    const size = Number(demuxer?.fileSize || 0);
    const seconds = Number(demuxer?.durationSeconds || 0);
    this.createdAt = Date.now();
    this.bytesPerSecond = size > 0 && seconds > 0 ? size / seconds : 0;
    this.window = bufferWindow({ bytesPerSecond: this.bytesPerSecond });
    this.stats = { appendedSegments: 0, restarts: 0, audioSwitches: 0 };
    this.handleSeeking = () => this.onSeeking();
    this.handleWake = () => this.wake();
    this.handleError = (event) => {
      if (event.target !== this.video || this.destroyed) return;
      // Keep the player's own failure handling (source fallback, startup
      // error) out of it: this session falls back to the plain file instead.
      event.stopPropagation();
      this.fail(new Error(`Media element error ${this.video.error?.code || ""} during remux`));
    };
  }

  async start({ startTime = 0, autoplay = false } = {}) {
    const MediaSourceCtor = mediaSourceConstructor();
    if (!MediaSourceCtor) throw new Error("MediaSource unavailable");
    this.mediaSource = new MediaSourceCtor();
    this.objectUrl = URL.createObjectURL(this.mediaSource);
    globalThis.addEventListener?.("error", this.handleError, true);
    if (globalThis.ManagedMediaSource && MediaSourceCtor === globalThis.ManagedMediaSource) {
      this.video.disableRemotePlayback = true;
    }
    this.video.removeAttribute("src");
    Array.from(this.video.querySelectorAll?.("source") || []).forEach((node) => node.remove());
    this.video.src = this.objectUrl;
    await once(this.mediaSource, "sourceopen", { timeoutMs: 15000 });
    if (this.destroyed) return;
    if (this.demuxer.durationSeconds > 0) {
      this.mediaSource.duration = this.demuxer.durationSeconds;
    }
    if (this.videoTrack) {
      this.videoWriter = createTrackWriter(this.videoTrack, this.demuxer);
      this.videoBuffer = this.mediaSource.addSourceBuffer(this.videoWriter.mime);
      this.videoBuffer.mode = "segments";
    }
    this.audioWriter = await openAudioWriter(this.audioTrack, this.demuxer);
    if (this.destroyed) {
      this.audioWriter.close?.();
      return;
    }
    this.audioBuffer = this.mediaSource.addSourceBuffer(this.audioWriter.mime);
    this.audioBuffer.mode = "segments";
    if (this.videoBuffer) await this.enqueue(() => this.appendNow(this.videoBuffer, this.videoWriter.init));
    await this.enqueue(() => this.appendNow(this.audioBuffer, this.audioWriter.init));
    this.applyShift(this.audioBuffer, this.audioWriter);

    this.video.addEventListener("seeking", this.handleSeeking);
    this.video.addEventListener("timeupdate", this.handleWake);
    this.video.addEventListener("playing", this.handleWake);
    // The player moves to the saved place as soon as the length is known, which
    // can be before this line: reading from the start would fetch a whole film
    // that nobody is going to see.
    const moved = startTime > 0 ? 0 : Number(this.video.currentTime || 0);
    const from = startTime > 0 ? startTime : moved;
    // This jump is ours: the run below already reads from there.
    if (from > 0) this.ownSeek = from;
    if (from > 0 && !moved) this.video.currentTime = from;
    this.run(from);
    this.watchHoles();
    if (this.onStuck) this.watchStart();
    if (autoplay) {
      this.video.play()?.catch?.(() => {});
    }
  }

  aheadIn(buffer, time) {
    try {
      for (let index = 0; index < (buffer?.buffered.length || 0); index += 1) {
        const end = buffer.buffered.end(index);
        if (buffer.buffered.start(index) <= time + IN_RANGE_TOLERANCE && end > time) return end - time;
      }
    } catch (_) {
      // Detached meanwhile.
    }
    return 0;
  }

  get bufferedAheadSeconds() {
    const time = Number(this.video.currentTime || 0);
    const buffers = [this.videoBuffer, this.audioBuffer].filter(Boolean);
    return buffers.length ? Math.min(...buffers.map((buffer) => this.aheadIn(buffer, time))) : 0;
  }

  // Read far enough ahead, also when a part of it is gone again: without that
  // a hole would have the whole rest of the film read at once.
  hasEnough() {
    if (this.bufferedAheadSeconds >= this.window.ahead) return true;
    const time = Number(this.video.currentTime || 0);
    return [this.videoBuffer, this.audioBuffer].filter(Boolean).every((buffer) => (this.filledTo.get(buffer) || 0) - time >= this.window.ahead + 1);
  }

  // Picture and sound are there, nobody paused, and still the clock stands: the
  // browser accepted a format it does not play. Told once, before the first
  // second has been shown.
  watchStart() {
    const from = Number(this.video.currentTime || 0);
    let still = 0;
    let last = from;
    this.startWatch = setInterval(() => {
      const time = Number(this.video.currentTime || 0);
      if (this.destroyed || this.fatal || Math.abs(time - from) > 1) {
        clearInterval(this.startWatch);
        return;
      }
      const held = this.video.paused || this.video.seeking || globalThis.document?.hidden || this.bufferedAheadSeconds < STUCK_WITH_SECONDS;
      still = held || time !== last ? 0 : still + 1;
      last = time;
      if (still < STUCK_AFTER_CHECKS) return;
      clearInterval(this.startWatch);
      this.onStuck();
    }, 1000);
  }

  // Nothing there where the film stands, though the reader is already further
  // on: taken out by the browser (it may, when memory runs low) or with a
  // neighbour. Nobody would fetch that part again.
  watchHoles() {
    let missing = 0;
    this.holeWatch = setInterval(() => {
      if (this.destroyed || this.fatal) {
        clearInterval(this.holeWatch);
        return;
      }
      const time = Number(this.video.currentTime || 0);
      const hole = !this.video.seeking && !this.video.ended &&
        [this.videoBuffer, this.audioBuffer].some((buffer) => buffer && this.aheadIn(buffer, time) < 0.1 && (this.filledTo.get(buffer) || 0) > time + 1);
      missing = hole ? missing + 1 : 0;
      if (missing < HOLE_AFTER_CHECKS) return;
      missing = 0;
      if (this.holeReadAt !== undefined && Math.abs(time - this.holeReadAt) < 1) {
        // Read again and still nothing: the film itself has nothing here.
        const next = this.nextFilled(time);
        if (next > time && next - time < LONGEST_SKIP_SECONDS) this.video.currentTime = next;
        return;
      }
      this.holeReadAt = time;
      this.readAgainFrom(time);
    }, 1000);
  }

  /** Where every buffer has something again after `time`, or 0. */
  nextFilled(time) {
    let next = 0;
    for (const buffer of [this.videoBuffer, this.audioBuffer]) {
      if (!buffer || this.aheadIn(buffer, time) >= 0.1) continue;
      const ranges = Array.from({ length: buffer.buffered.length }, (_, index) => buffer.buffered.start(index));
      const start = ranges.find((value) => value > time);
      if (start === undefined) return 0;
      next = Math.max(next, start + 0.01);
    }
    return next;
  }

  /** Where this session stands, in numbers only, for the playback report. */
  describe() {
    const reads = this.demuxer?.source?.stats || {};
    const time = Number(this.video.currentTime || 0);
    // What is there without a gap from where the film stands, and where the
    // buffer begins: a film that starts at 0.4 s waits at 0 for ever.
    const from = (buffer) => {
      try {
        return buffer?.buffered.length ? buffer.buffered.start(0) : 0;
      } catch {
        return 0;
      }
    };
    return {
      seconds: (Date.now() - this.createdAt) / 1000,
      megabytes: (reads.bytes || 0) / 1e6,
      speed: reads.busyMs ? reads.bytes / 1000 / reads.busyMs : 0,
      needs: this.bytesPerSecond / 1e6,
      reads: reads.reads || 0,
      retries: reads.retries || 0,
      waiting: reads.waitingSince ? (Date.now() - reads.waitingSince) / 1000 : 0,
      video: this.aheadIn(this.videoBuffer, time),
      audio: this.aheadIn(this.audioBuffer, time),
      videoFrom: from(this.videoBuffer),
      audioFrom: from(this.audioBuffer),
      appended: this.stats.appendedSegments,
      restarts: this.stats.restarts,
      position: time,
      ready: Number(this.video.readyState || 0),
      converted: Boolean(this.audioTrack?.transcode),
      paused: this.video.paused === true,
      closed: Boolean(this.mediaSource) && this.mediaSource.readyState === "closed"
    };
  }

  isBuffered(time) {
    return [this.videoBuffer, this.audioBuffer].filter(Boolean).every((buffer) => {
      try {
        for (let index = 0; index < buffer.buffered.length; index += 1) {
          if (buffer.buffered.start(index) <= time + IN_RANGE_TOLERANCE && buffer.buffered.end(index) > time + 0.5) return true;
        }
      } catch (_) {
        return false;
      }
      return false;
    });
  }

  wake() {
    for (const resolve of this.wakeListeners) resolve();
    this.wakeListeners.clear();
  }

  sleep(ms) {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wakeListeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakeListeners.add(done);
    });
  }

  enqueue(task) {
    const next = this.op.then(task, task);
    this.op = next.catch(() => {});
    return next;
  }

  async appendNow(buffer, bytes, generation = null) {
    if (this.destroyed) throw new StaleError();
    for (let attempt = 0; ; attempt += 1) {
      try {
        buffer.appendBuffer(bytes);
        await once(buffer, "updateend", { errorEvent: "error" });
        this.stats.appendedSegments += 1;
        return;
      } catch (error) {
        if (error?.name !== "QuotaExceededError") throw error;
        const madeRoom = await this.evict(buffer, true);
        // After a jump this piece belongs to the place that was left.
        if (this.destroyed || (generation !== null && generation !== this.generation)) throw new StaleError();
        if (madeRoom) continue;
        // Full while there is film to watch is no fault: hold less from now on
        // and wait until some of it has been played.
        const ahead = this.bufferedAheadSeconds;
        if (ahead > 1) this.window.ahead = Math.max(3, Math.min(this.window.ahead, ahead * 0.7));
        else if (attempt >= 6) throw error;
        await this.sleep(FULL_BUFFER_PATIENCE_MS);
      }
    }
  }

  async removeNow(buffer, start, end) {
    if (end <= start || buffer.updating) return;
    buffer.remove(start, end);
    await once(buffer, "updateend", { errorEvent: "error" });
  }

  async evict(buffer, aggressive = false) {
    const time = Number(this.video.currentTime || 0);
    const keepBehind = aggressive ? 2 : Math.min(10, this.window.behind / 2);
    try {
      if (buffer.buffered.length && time - buffer.buffered.start(0) > (aggressive ? keepBehind : this.window.behind)) {
        // A browser clears on to the next picture that decoding can start from.
        // Where that one is still to come, the pictures on screen now go too:
        // the clearing ends before the one they started from.
        let end = time - keepBehind;
        if (buffer === this.videoBuffer) {
          const shownFrom = Math.max(...this.keyTimes.filter((key) => key <= time + 0.01), -1);
          end = Math.min(end, shownFrom - 0.05);
          const first = buffer.buffered.start(0);
          this.keyTimes = this.keyTimes.filter((key) => key >= first - 1);
        }
        await this.removeNow(buffer, buffer.buffered.start(0), end);
      }
      if (aggressive && buffer.buffered.length) {
        const end = buffer.buffered.end(buffer.buffered.length - 1);
        // Full, and nothing to show, be it picture or sound: film from before a jump back fills it
        // further on. It makes room, except for what is being read right now.
        const filled = this.filledTo.get(buffer) ?? -1;
        for (let index = buffer.buffered.length - 1; index >= 0 && this.bufferedAheadSeconds < 1; index -= 1) {
          const from = buffer.buffered.start(index);
          const to = buffer.buffered.end(index);
          if (from > time + 0.5 && !(filled > from && filled <= to + 0.5)) {
            await this.removeNow(buffer, from, to);
            return true;
          }
        }
        if (end > time + BUFFER_AHEAD_SECONDS) await this.removeNow(buffer, time + BUFFER_AHEAD_SECONDS, end);
      }
    } catch (_) {
      // Eviction is best effort.
    }
    return false;
  }

  applyShift(buffer, writer) {
    if (!buffer || !writer.shiftKnown) return;
    const offset = -writer.presentationShift;
    if (buffer.timestampOffset !== offset && !buffer.updating) buffer.timestampOffset = offset;
  }

  async appendSegments(buffer, writer, segments, generation) {
    for (const segment of segments) {
      if (generation !== this.generation) throw new StaleError();
      await this.enqueue(async () => {
        if (generation !== this.generation) throw new StaleError();
        this.applyShift(buffer, writer);
        await this.evict(buffer);
        await this.appendNow(buffer, segment.bytes, generation);
      });
      if (generation !== this.generation) throw new StaleError();
      if (buffer === this.videoBuffer) {
        this.lastVideoDts = segment.lastDts;
        for (const key of segment.keyTimes || []) if (!this.keyTimes.includes(key)) this.keyTimes.push(key);
      }
      this.filledTo.set(buffer, segment.lastDts / segment.timescale);
    }
  }

  async run(startTime, { skipVideoThroughDts = null } = {}) {
    const generation = ++this.generation;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.readerDone = false;
    // A run keeps the writers it started with: a stale run must never feed a
    // writer a later switch or seek installed (a converting writer would
    // encode the same audio twice).
    const { videoWriter, audioWriter } = this;
    videoWriter?.reset({ skipThroughDts: skipVideoThroughDts });
    audioWriter.reset({ startTime });
    const trackIds = [this.videoTrack?.id, this.audioTrack.id].filter((id) => id !== undefined && id !== null);
    try {
      const reader = this.demuxer.createReader({ trackIds, startTime, signal: controller.signal, readAhead: true });
      for await (const batch of reader) {
        if (generation !== this.generation) return;
        for (const { track, samples } of batch) {
          const isVideo = this.videoTrack && track.id === this.videoTrack.id;
          const writer = isVideo ? videoWriter : audioWriter;
          const buffer = isVideo ? this.videoBuffer : this.audioBuffer;
          if (generation !== this.generation) return;
          const segments = await writer.push(samples);
          await this.appendSegments(buffer, writer, segments, generation);
        }
        while (generation === this.generation && !this.destroyed && this.hasEnough()) {
          await this.sleep(1000);
        }
      }
      if (generation !== this.generation) return;
      if (videoWriter) await this.appendSegments(this.videoBuffer, videoWriter, videoWriter.flush(), generation);
      if (generation !== this.generation) return;
      const audioTail = await audioWriter.flush();
      if (generation !== this.generation) return;
      await this.appendSegments(this.audioBuffer, audioWriter, audioTail, generation);
      this.readerDone = true;
      await this.enqueue(() => {
        if (generation === this.generation && this.mediaSource.readyState === "open" && !this.videoBuffer?.updating && !this.audioBuffer.updating) {
          this.mediaSource.endOfStream();
        }
      });
    } catch (error) {
      if (isAbort(error) || generation !== this.generation || this.destroyed) return;
      this.fail(error);
    }
  }

  async resetBuffersFor(buffers) {
    await this.enqueue(async () => {
      for (const buffer of buffers) {
        if (!buffer) continue;
        if (this.mediaSource.readyState === "open") buffer.abort();
      }
    });
  }

  onSeeking() {
    if (this.destroyed || this.fatal) return;
    const time = Number(this.video.currentTime || 0);
    const own = this.ownSeek;
    this.ownSeek = null;
    if (own && Math.abs(time - own) < 0.05) return;
    if (this.isBuffered(time)) {
      this.wake();
      return;
    }
    this.readAgainFrom(time);
  }

  readAgainFrom(time) {
    this.stats.restarts += 1;
    // A finger dragging along the bar asks for dozens of places: only where it
    // rests is worth reading.
    const hurried = Date.now() - (this.lastRestartAt || 0) < HURRIED_JUMP_MS;
    this.lastRestartAt = Date.now();
    this.generation += 1;
    const { generation } = this;
    this.controller?.abort();
    // Pictures already given belong to the old place: a sound picked before the
    // first new one arrives must not skip everything up to there.
    this.lastVideoDts = null;
    this.filledTo.clear();
    this.wake();
    this.resetBuffersFor([this.videoBuffer, this.audioBuffer])
      .then(async () => {
        if (hurried) await new Promise((resolve) => setTimeout(resolve, JUMP_REST_MS));
        if (generation === this.generation && !this.destroyed) await this.run(time);
      })
      .catch((error) => this.fail(error));
  }

  /** Swaps the audio track; video keeps playing from what is already buffered. */
  async switchAudio(audioTrack) {
    if (this.destroyed || this.fatal || audioTrack === this.wantedAudio) return;
    this.wantedAudio = audioTrack;
    this.stats.audioSwitches += 1;
    this.generation += 1;
    this.controller?.abort();
    this.wake();
    const writer = await openAudioWriter(audioTrack, this.demuxer);
    // Another one was picked meanwhile: that one counts.
    if (this.destroyed || this.fatal || this.wantedAudio !== audioTrack) {
      writer.close?.();
      return;
    }
    const previousWriter = this.audioWriter;
    const previousMime = previousWriter.mime;
    await this.enqueue(async () => {
      if (this.mediaSource.readyState === "open") this.audioBuffer.abort();
      await this.removeNow(this.audioBuffer, 0, Infinity);
      this.filledTo.delete(this.audioBuffer);
      if (writer.mime !== previousMime) {
        if (typeof this.audioBuffer.changeType !== "function") throw new Error("SourceBuffer.changeType unavailable");
        this.audioBuffer.changeType(writer.mime);
      }
      this.audioBuffer.timestampOffset = 0;
      await this.appendNow(this.audioBuffer, writer.init);
    });
    this.audioTrack = audioTrack;
    this.audioWriter = writer;
    previousWriter.close?.();
    const time = Number(this.video.currentTime || 0);
    this.run(time, { skipVideoThroughDts: this.lastVideoDts });
  }

  fail(error) {
    if (this.fatal || this.destroyed) return;
    this.fatal = true;
    this.generation += 1;
    this.controller?.abort();
    this.onFatal(error);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    clearInterval(this.startWatch);
    clearInterval(this.holeWatch);
    this.generation += 1;
    this.controller?.abort();
    this.wake();
    globalThis.removeEventListener?.("error", this.handleError, true);
    this.audioWriter?.close?.();
    this.video.removeEventListener("seeking", this.handleSeeking);
    this.video.removeEventListener("timeupdate", this.handleWake);
    this.video.removeEventListener("playing", this.handleWake);
    if (this.objectUrl) {
      try {
        URL.revokeObjectURL(this.objectUrl);
      } catch (_) {
        // Already revoked.
      }
    }
  }
}
