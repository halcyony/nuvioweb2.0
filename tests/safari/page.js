// Plays a clip in several ways and reports how far each one gets.
const run = new URLSearchParams(location.search).get("run") || "ios";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const post = (body) => fetch("/result", { method: "POST", body: JSON.stringify({ run, ...body }) });
window.addEventListener("error", (event) => void post({ name: "page error", message: String(event.message) }));
window.addEventListener("unhandledrejection", (event) => void post({ name: "rejection", message: String(event.reason) }));

const ranges = (buffered) => Array.from({ length: buffered.length }, (_, i) => `${buffered.start(i).toFixed(3)}-${buffered.end(i).toFixed(3)}`).join(",");

function makeVideo() {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  video.style.cssText = "width:300px;height:170px;background:#333";
  document.getElementById("stage").replaceChildren(video);
  return video;
}

async function watch(name, video, describe, { seconds = 8, required = false, from = 0 } = {}) {
  const events = [];
  for (const type of ["loadedmetadata", "loadeddata", "canplay", "playing", "waiting", "stalled", "seeking", "seeked", "error", "pause"]) {
    video.addEventListener(type, () => events.length < 24 && events.push(type));
  }
  let play = "none";
  try {
    play = "pending";
    video.play().then(() => (play = "ok"), (error) => (play = `${error.name}: ${error.message}`));
  } catch (error) {
    play = error.name;
  }
  await wait(seconds * 1000);
  const moved = video.currentTime - from;
  const state = describe();
  // Read from the saved place, not from the start of the film.
  const wasted = from > 5 && /^0\./.test(state.video || "");
  await post({ name, ok: moved > 1 && !wasted, required, at: video.currentTime, state: video.readyState, paused: video.paused, play, size: `${video.videoWidth}x${video.videoHeight}`, error: video.error?.message || video.error?.code || "", events: events.join(" "), ...state });
}

async function main() {
  await post({
    name: "browser",
    agent: navigator.userAgent,
    mediaSource: typeof MediaSource,
    managed: typeof ManagedMediaSource
  });
  const { openForPlayback, convertStuckSound, RemuxSession } = await import("/js/core/player/remux/remuxAudio.js");
  const { createTrackWriter } = await import("/js/core/player/remux/trackWriter.js");

  const open = async (clip) => openForPlayback(new URL(clip, location.href).href, {});

  // The player exactly as the app uses it.
  const session = async (name, clip, startTime = 0, jumpTo = 0) => {
    const video = makeVideo();
    // The app itself moves to the saved place as soon as the length is known.
    if (jumpTo) video.addEventListener("loadedmetadata", () => (video.currentTime = jumpTo), { once: true });
    const probe = await open(clip);
    const fatal = [];
    const player = new RemuxSession({ video, demuxer: probe.demuxer, videoTrack: probe.videoTrack, audioTrack: probe.audioTracks[probe.startIndex].track, onFatal: (error) => fatal.push(String(error)) });
    await player.start({ startTime });
    await watch(name, video, () => ({ fatal, video: player.videoBuffer ? ranges(player.videoBuffer.buffered) : "", audio: ranges(player.audioBuffer.buffered), streaming: player.mediaSource.streaming, jumps: player.stats.restarts, codecs: [probe.videoTrack?.codec, probe.audioTracks[probe.startIndex].track.codec].join(" ") }), { required: true, from: startTime || jumpTo });
    player.destroy();
  };

  // The same bytes put together by hand, one thing changed at a time.
  const byHand = async (name, clip, { kinds = ["video", "audio"], duration = true, Source = globalThis.ManagedMediaSource || MediaSource, mode = "segments" } = {}) => {
    const video = makeVideo();
    const probe = await open(clip);
    const tracks = { video: probe.videoTrack, audio: probe.audioTracks[probe.startIndex].track };
    const source = new Source();
    video.disableRemotePlayback = true;
    video.src = URL.createObjectURL(source);
    await new Promise((resolve) => source.addEventListener("sourceopen", resolve, { once: true }));
    if (duration) source.duration = probe.demuxer.durationSeconds;
    const writers = new Map();
    for (const kind of kinds) {
      const writer = createTrackWriter(tracks[kind], probe.demuxer);
      const buffer = source.addSourceBuffer(writer.mime);
      if (mode) buffer.mode = mode;
      writers.set(tracks[kind].id, { writer, buffer });
    }
    const append = (buffer, bytes) => new Promise((resolve, reject) => {
      buffer.addEventListener("updateend", resolve, { once: true });
      buffer.addEventListener("error", () => reject(new Error("append")), { once: true });
      buffer.appendBuffer(bytes);
    });
    for (const { writer, buffer } of writers.values()) await append(buffer, writer.init);
    let seconds = 0;
    for await (const batch of probe.demuxer.createReader({ trackIds: [...writers.keys()] })) {
      for (const { track, samples } of batch) {
        const entry = writers.get(track.id);
        if (!entry) continue;
        for (const segment of entry.writer.push(samples)) {
          const shift = -entry.writer.presentationShift;
          if (entry.buffer.timestampOffset !== shift) entry.buffer.timestampOffset = shift;
          await append(entry.buffer, segment.bytes);
          seconds = segment.lastDts / segment.timescale;
        }
      }
      if (seconds > 15) break;
    }
    await watch(name, video, () => ({ buffers: [...writers.values()].map(({ buffer }) => ranges(buffer.buffered)), streaming: source.streaming }));
  };

  // No finger has touched the page: what the app does when a search took long.
  // It starts without sound, holds the film, and then turns the sound on.
  const untouched = async (name, { gate = false, autoplay = false, late = false } = {}) => {
    const video = makeVideo();
    video.muted = gate;
    video.autoplay = autoplay;
    const probe = await open("/film.mkv");
    const player = new RemuxSession({ video, demuxer: probe.demuxer, videoTrack: probe.videoTrack, audioTrack: probe.audioTracks[probe.startIndex].track });
    const log = [];
    const note = (what) => log.push(`${what} paused=${video.paused} ready=${video.readyState} at=${video.currentTime.toFixed(1)}`);
    await player.start({});
    const play = async (what) => {
      try {
        await Promise.race([video.play(), wait(5000).then(() => { throw new Error("no answer"); })]);
        note(`${what} ok`);
      } catch (error) {
        note(`${what} ${error.name} ${error.message.slice(0, 60)}`);
      }
    };
    await play("first play");
    if (gate) {
      if (late) await wait(1500);
      else video.pause();
      video.muted = false;
      note("sound on");
      await wait(50);
      note("just after");
      await play("second play");
    }
    await wait(3000);
    note("end");
    await post({ name, log, video: ranges(player.videoBuffer.buffered), audio: ranges(player.audioBuffer.buffered) });
    player.destroy();
  };

  // How late converted sound comes out: a tone that starts at exactly 1 s.
  const lateness = async () => {
    const chunks = [];
    const encoder = new AudioEncoder({ output: (chunk) => chunks.push(chunk), error: (error) => chunks.push(error) });
    encoder.configure({ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 192000, aac: { format: "aac" } });
    for (let block = 0; block < 100; block += 1) {
      const data = new Float32Array(1536 * 2);
      for (let i = 0; i < 1536; i += 1) {
        const at = block * 1536 + i;
        data[i] = data[1536 + i] = at < 48000 ? 0 : 0.8 * Math.sin(((at - 48000) * 2 * Math.PI * 1000) / 48000);
      }
      encoder.encode(new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: 1536, numberOfChannels: 2, timestamp: Math.round((block * 1536 * 1e6) / 48000), data }));
    }
    await encoder.flush();
    let heard = null;
    let total = 0;
    const decoder = new AudioDecoder({ error: (error) => (heard = String(error)), output: (data) => {
      const plane = new Float32Array(data.numberOfFrames);
      data.copyTo(plane, { planeIndex: 0, format: "f32-planar" });
      const index = plane.findIndex((value) => Math.abs(value) > 0.2);
      if (heard === null && index >= 0) heard = { stamp: data.timestamp / 1e6 + index / 48000, counted: (total + index) / 48000 };
      total += data.numberOfFrames;
    } });
    decoder.configure({ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, description: new Uint8Array([0x11, 0x90]) });
    chunks.forEach((chunk) => decoder.decode(chunk));
    await decoder.flush();
    await post({ name: "converted sound", heard, first: chunks.slice(0, 4).map((chunk) => [chunk.timestamp, chunk.duration, chunk.byteLength]), chunks: chunks.length });
  };

  const attempts = [
    ["app, DD+", () => session("app, DD+", "/eac3.mkv")],
    ["lateness", lateness],
    ["app, DD+ converted", async () => {
      await convertStuckSound({ kind: "audio", codec: "ec-3" });
      await session("app, DD+ converted", "/eac3.mkv");
    }],
    ["untouched, sound on", () => untouched("untouched, sound on")],
    ["untouched, sound on, autoplay", () => untouched("untouched, sound on, autoplay", { autoplay: true })],
    ["untouched, as the app", () => untouched("untouched, as the app", { gate: true, autoplay: true })],
    ["untouched, sound on while playing", () => untouched("untouched, sound on while playing", { gate: true, autoplay: true, late: true })],
    ["app, film", () => session("app, film", "/film.mkv")],
    ["app, film from 12 s", () => session("app, film from 12 s", "/film.mkv", 12)],
    ["app, film moved to 12 s", () => session("app, film moved to 12 s", "/film.mkv", 0, 12)],
    ["app, multi", () => session("app, multi", "/multi.mkv")],
    ["by hand", () => byHand("by hand", "/film.mkv")],
    ["picture only", () => byHand("picture only", "/film.mkv", { kinds: ["video"] })],
    ["sound only", () => byHand("sound only", "/film.mkv", { kinds: ["audio"] })],
    ["no duration", () => byHand("no duration", "/film.mkv", { duration: false })]
  ];
  if (globalThis.ManagedMediaSource && globalThis.MediaSource) attempts.push(["plain MediaSource", () => byHand("plain MediaSource", "/film.mkv", { Source: MediaSource })]);
  for (const [name, attempt] of attempts) {
    try {
      await attempt();
    } catch (error) {
      await post({ name, ok: false, required: name.startsWith("app,"), thrown: `${error?.name}: ${error?.message} ${String(error?.stack || "").slice(0, 300)}` });
    }
  }
  await post({ name: "end" });
}

main().catch((error) => post({ name: "stopped", ok: false, required: true, message: String(error?.stack || error) }).then(() => post({ name: "end" })));
