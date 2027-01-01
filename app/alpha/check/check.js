// A page for one phone: plays small made-up clips the way the app does and in
// simpler ways, and says which of them move. No account, no add-on, no film.
import { openForPlayback, convertStuckSound, RemuxSession } from "../js/core/player/remux/remuxAudio.js";
import { canTranscodeInThisBrowser } from "../js/core/player/remux/audioTranscoder.js";

const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lines = [];
const reached = (buffer) => {
  try {
    return buffer?.buffered.length ? `${buffer.buffered.start(0).toFixed(2)}-${buffer.buffered.end(buffer.buffered.length - 1).toFixed(1)}` : "none";
  } catch {
    return "gone";
  }
};

function newVideo() {
  const video = document.createElement("video");
  video.playsInline = true;
  video.preload = "auto";
  $("stage").replaceChildren(video);
  return video;
}

// Waits until the film moves, at most `seconds`; answers when it did.
async function moves(video, seconds = 7) {
  const from = video.currentTime;
  const began = Date.now();
  while (Date.now() - began < seconds * 1000) {
    await wait(100);
    if (video.currentTime > from + 0.3) return `moves after ${((Date.now() - began) / 1000).toFixed(1)} s`;
  }
  return "STANDS STILL";
}

const play = (video) => Promise.race([video.play().then(() => "ok", (error) => error.name), wait(4000).then(() => "no answer")]);

async function one(name, clip, { muted = false, gate = false, sound = true, nudge = false, louder = false } = {}) {
  $("say").textContent = `${name} …`;
  const video = shared || newVideo();
  video.muted = muted || gate;
  const events = [];
  const note = ({ type }) => events.length < 14 && events.push(type);
  const types = ["playing", "waiting", "stalled", "pause", "error", "seeked", "canplay"];
  for (const type of types) video.addEventListener(type, note);
  const said = [];
  let session = null;
  let context = null;
  try {
    if (clip.endsWith(".mp4")) {
      video.src = clip;
    } else {
      const probe = await openForPlayback(new URL(clip, location.href).href, {});
      const track = probe.audioTracks[probe.startIndex].track;
      session = new RemuxSession({ video, demuxer: probe.demuxer, videoTrack: sound === "only" ? null : probe.videoTrack, audioTrack: track, onFatal: (error) => said.push(`fatal ${String(error).slice(0, 80)}`) });
      await session.start({});
      said.push(`${track.codec}${track.transcode ? " converted" : ""}`);
    }
    if (louder) {
      context = new AudioContext();
      context.createMediaElementSource(video).connect(context.destination);
      said.push(`context ${context.state}`);
    }
    said.push(`play ${await play(video)}`);
    if (gate) {
      video.pause();
      await wait(300);
      video.muted = false;
      said.push(`again ${await play(video)}`);
    }
    said.push(await moves(video));
    if (nudge && /STANDS/.test(said.at(-1))) {
      video.currentTime += 0.2;
      said.push(`after a nudge: ${await moves(video, 4)}`);
    }
    const quality = video.getVideoPlaybackQuality?.();
    said.push(`at ${video.currentTime.toFixed(2)} state ${video.readyState}${video.paused ? " paused" : ""}${video.seeking ? " seeking" : ""}${video.muted ? " muted" : ""} rate ${video.playbackRate}`, `${video.videoWidth}x${video.videoHeight}`, `frames ${quality?.totalVideoFrames ?? "?"}/${quality?.droppedVideoFrames ?? "?"}`);
    if (session) said.push(`picture ${reached(session.videoBuffer)} sound ${reached(session.audioBuffer)} streaming ${session.mediaSource?.streaming}`);
    if (context) said.push(`context ${context.state}`);
    if (video.error) said.push(`error ${video.error.code} ${video.error.message}`);
  } catch (error) {
    said.push(`failed ${error?.name}: ${String(error?.message).slice(0, 120)}`);
  }
  lines.push(`${name}: ${said.join(", ")} [${events.join(" ")}]`);
  for (const type of types) video.removeEventListener(type, note);
  video.pause();
  session?.destroy();
  await context?.close().catch(() => {});
  video.removeAttribute("src");
  video.load();
}

let shared = null;

async function run() {
  // One element for everything, allowed by this tap, as in the app.
  // The second one, for after clip 9, needs its permission during the tap too.
  const second = newVideo();
  second.load();
  shared = newVideo();
  shared.load();
  const Source = globalThis.ManagedMediaSource || globalThis.MediaSource;
  const plays = ["mp4a.40.2", "opus", "ac-3", "ec-3", "flac"].map((codec) => `${codec} ${Source?.isTypeSupported(`audio/mp4; codecs="${codec}"`) ? "yes" : "no"}`);
  const encodes = await Promise.all(["mp4a.40.2", "opus"].map(async (codec) => `${codec} ${await globalThis.AudioEncoder?.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 }).then(({ supported }) => (supported ? "yes" : "no"), () => "error") ?? "none"}`));
  lines.push("Nuvio player check 3", navigator.userAgent, `home screen app: ${navigator.standalone === true}`, `plays: ${plays.join(", ")}`, `makes: ${encodes.join(", ")}`, `converts: ${await canTranscodeInThisBrowser()}`);
  await one("1 plain file", "/check/plain.mp4");
  await one("2 AAC", "/check/aac.mkv", { nudge: true });
  await one("3 AAC as the app", "/check/aac.mkv", { gate: true, nudge: true });
  await one("4 AC-3", "/check/ac3.mkv", { nudge: true });
  await one("5 DD+", "/check/eac3.mkv", { nudge: true });
  await one("6 DD+ silent", "/check/eac3.mkv", { muted: true });
  await one("7 DD+ as the app", "/check/eac3.mkv", { gate: true, nudge: true });
  await one("8 DD+ sound only", "/check/eac3.mkv", { sound: "only" });
  await one("9 DD+ and louder", "/check/eac3.mkv", { louder: true });
  // A taken-over element stays taken over: a new one from here on.
  shared = second;
  $("stage").replaceChildren(shared);
  for (const codec of ["ec-3", "ac-3"]) await convertStuckSound({ kind: "audio", codec });
  await one("10 DD+ converted, silent", "/check/eac3.mkv", { muted: true });
  await one("11 DD+ converted", "/check/eac3.mkv");
  await one("12 AC-3 converted as the app", "/check/ac3.mkv", { gate: true });
  await one("13 TrueHD as the app", "/check/truehd.mkv", { gate: true });
  await one("14 DTS as the app", "/check/dts.mkv", { gate: true });
}

$("go").addEventListener("click", async () => {
  $("go").hidden = true;
  await run().catch((error) => lines.push(`stopped: ${String(error?.stack || error).slice(0, 400)}`));
  $("say").textContent = "Done. Copy the result and paste it in the chat.";
  $("report").value = lines.join("\n");
  $("report").hidden = false;
  $("copy").hidden = false;
});
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("report").value);
  } catch {
    $("report").select();
    document.execCommand("copy");
  }
  $("copy").textContent = "Copied";
});
