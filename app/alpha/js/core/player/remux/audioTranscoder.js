// Plays AC-3 and E-AC-3 audio tracks in browsers whose Media Source Extensions
// reject them (Chromium and Firefox, usually), and DTS and TrueHD, which none
// takes. Each frame is decoded with FFmpeg (WASM, loaded on demand), mixed down to stereo
// and encoded with WebCodecs' AudioEncoder: to Opus, or to AAC where Media Source
// takes no Opus (Safari and every browser on iPhone). The packets become
// fMP4 segments for the audio SourceBuffer, with the same interface as
// trackWriter.js except that push() and flush() return promises.
//
// Only audio is converted; video is still copied untouched.

import { dOpsFromOpusHead, parseAc3Frame, parseEac3Frame } from "./codecs.js";
import { audioSampleEntry, createInitSegment, createMediaSegment, esdsBox } from "./fmp4.js";

export const TRANSCODE_SAMPLE_RATE = 48000;
const output = (mime, config, frameUnits, sampleEntry, lateUnits = null) => ({
  mime,
  config: { sampleRate: TRANSCODE_SAMPLE_RATE, numberOfChannels: 2, ...config },
  frameUnits,
  sampleEntry,
  // Where the encoder puts silence in front without saying so, and gives its
  // packets the times of what went in: the packets are counted instead.
  lateUnits
});
const OUTPUTS = [
  output('audio/mp4; codecs="opus"', { codec: "opus", bitrate: 160000 }, 960, () =>
    audioSampleEntry("Opus", 2, TRANSCODE_SAMPLE_RATE, dOpsFromOpusHead(null, 2))
  ),
  output('audio/mp4; codecs="mp4a.40.2"', { codec: "mp4a.40.2", bitrate: 192000, aac: { format: "aac" } }, 1024, () =>
    // AudioSpecificConfig: AAC-LC, 48 kHz, stereo.
    audioSampleEntry("mp4a", 2, TRANSCODE_SAMPLE_RATE, esdsBox(0x40, new Uint8Array([0x11, 0x90]))),
    // Apple's encoder: 44 ms, measured on a Mac and a simulated iPhone.
    2112
  )
];
const FRAGMENT_UNITS = TRANSCODE_SAMPLE_RATE; // about 1 s of audio per segment
const AC3_CODECS = new Set(["ac-3", "ec-3"]);
const DTS_CODECS = new Set(["dtsc", "dtse", "dtsh", "dtsl", "dtsx"]);
const TRUEHD_CODECS = new Set(["mlpa"]);
// TrueHD comes in pieces of less than a millisecond: gathered before encoding.
const ENCODE_UNITS = 1024;
// Sound further behind its own time than this has a gap in front.
const GAP_SECONDS = 0.03;
const LONGEST_GAP_SECONDS = 120;
// A track of which nothing could be read for this long is a broken copy.
const UNREADABLE_SECONDS = 3;
// Tracks the demuxers flag for these reasons can't be read at all.
const BLOCKING_REASONS = new Set(["encrypted", "compressed", "no-samples"]);
const CENTER = Math.SQRT1_2;

/** True when `track` is an AC-3, E-AC-3, DTS or TrueHD track this module could convert. */
export function isTranscodeCandidate(track) {
  return Boolean(
    track &&
    track.kind === "audio" &&
    [AC3_CODECS, DTS_CODECS, TRUEHD_CODECS].some((codecs) => codecs.has(track.codec)) &&
    !BLOCKING_REASONS.has(track.unsupportedReason)
  );
}

let supportPromise = null;

/** The first stereo format this browser both makes and plays from a page, or null. */
export async function findTranscodeOutput(env = globalThis) {
  const Encoder = env.AudioEncoder;
  const MediaSourceCtor = env.ManagedMediaSource || env.MediaSource;
  if (typeof Encoder?.isConfigSupported !== "function" || typeof env.AudioData !== "function") return null;
  if (typeof MediaSourceCtor?.isTypeSupported !== "function") return null;
  for (const entry of OUTPUTS) {
    if (!MediaSourceCtor.isTypeSupported(entry.mime)) continue;
    const answer = await Encoder.isConfigSupported({ ...entry.config }).catch(() => null);
    if (answer?.supported) return entry;
  }
  return null;
}

function transcodeOutput() {
  supportPromise ||= findTranscodeOutput().catch(() => null);
  return supportPromise;
}

/** Whether sound can be converted here. */
export async function canTranscodeInThisBrowser(env = globalThis) {
  return Boolean(await (env === globalThis ? transcodeOutput() : findTranscodeOutput(env)));
}

/**
 * Keeps the frames of independent substream 0 from an E-AC-3 access unit.
 * Dependent substreams only add channels (7.1) and other independent
 * substreams are separate programs; the stereo mix needs neither.
 * Plain AC-3 frames pass through untouched.
 */
export function independentFrames(data) {
  if (!data || data.length < 6 || data[0] !== 0x0b || data[1] !== 0x77) return data;
  if (data[5] >> 3 <= 10) return data; // bsid <= 10: classic AC-3
  const keep = [];
  let kept = 0;
  let position = 0;
  while (position + 4 <= data.length) {
    if (data[position] !== 0x0b || data[position + 1] !== 0x77) break;
    const strmtyp = data[position + 2] >> 6;
    const substreamId = (data[position + 2] >> 3) & 7;
    const size = ((((data[position + 2] & 7) << 8) | data[position + 3]) + 1) * 2;
    if (position + size > data.length) break;
    if (strmtyp !== 1 && substreamId === 0) {
      keep.push(data.subarray(position, position + size));
      kept += size;
    }
    position += size;
  }
  if (!keep.length || position < data.length) return data;
  if (keep.length === 1) return keep[0];
  const out = new Uint8Array(kept);
  let offset = 0;
  for (const part of keep) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// Channel order out of FFmpeg's decoder for each AC-3 audio coding mode:
// ascending AV_CH_* bits, with the LFE (bit 3) after the front channels.
const ACMOD_FRONT = [
  ["L", "R"], // 1+1 dual mono, decoded as a pair
  ["C"],
  ["L", "R"],
  ["L", "R", "C"],
  ["L", "R"],
  ["L", "R", "C"],
  ["L", "R"],
  ["L", "R", "C"]
];
const ACMOD_SURROUND = [[], [], [], [], ["S"], ["S"], ["SL", "SR"], ["SL", "SR"]];

/** Channel roles of a frame's decoded output, from its header. */
export function channelRoles(frame) {
  const info = parseAc3Frame(frame) || parseEac3Frame(frame);
  if (!info) return null;
  return [
    ...ACMOD_FRONT[info.acmod],
    ...(info.lfeon ? ["LFE"] : []),
    ...ACMOD_SURROUND[info.acmod]
  ];
}

function rolesForCount(count) {
  return (
    {
      1: ["C"],
      2: ["L", "R"],
      3: ["L", "R", "C"],
      4: ["L", "R", "SL", "SR"],
      5: ["L", "R", "C", "SL", "SR"],
      6: ["L", "R", "C", "LFE", "SL", "SR"],
      7: ["L", "R", "C", "LFE", "S", "SL", "SR"],
      8: ["L", "R", "C", "LFE", "SL", "SR", "SL", "SR"]
    }[count] || ["L", "R", "C", "LFE", "SL", "SR"]
  );
}

// [left gain, right gain] per role, as in the Web Audio speaker downmix to
// stereo: centre and surrounds at -3 dB, LFE dropped.
const GAINS = {
  L: [1, 0],
  R: [0, 1],
  C: [CENTER, CENTER],
  S: [0.5, 0.5],
  SL: [CENTER, 0],
  SR: [0, CENTER],
  LFE: [0, 0]
};

/**
 * Mixes decoded channels down to stereo.
 * @param {Float32Array[]} channelData
 * @param {string[]|null} roles From channelRoles(); guessed from the count when missing or mismatched.
 * @returns {[Float32Array, Float32Array]}
 */
export function downmixToStereo(channelData, roles = null) {
  const count = channelData.length;
  const frames = channelData[0]?.length || 0;
  if (count === 2) return [channelData[0], channelData[1]];
  if (count === 1 || (roles?.length === 1 && roles[0] === "C"))
    return [channelData[0], channelData[0]];
  const use = roles?.length === count ? roles : rolesForCount(count);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let channel = 0; channel < count; channel += 1) {
    const [gainLeft, gainRight] = GAINS[use[channel]] || [0, 0];
    const input = channelData[channel];
    if (gainLeft)
      for (let index = 0; index < frames; index += 1) left[index] += input[index] * gainLeft;
    if (gainRight)
      for (let index = 0; index < frames; index += 1) right[index] += input[index] * gainRight;
  }
  for (let index = 0; index < frames; index += 1) {
    left[index] = Math.max(-1, Math.min(1, left[index]));
    right[index] = Math.max(-1, Math.min(1, right[index]));
  }
  return [left, right];
}

const greatestCommon = (a, b) => (b ? greatestCommon(b, a % b) : a);

/**
 * Brings a stereo stream to 48 kHz, piece after piece without a seam between
 * them, and takes out what 48 kHz cannot hold. Half a millisecond late, always.
 * @param {number} sampleRate
 * @returns {(sides: Float32Array[]) => Float32Array[]}
 */
export function createResampler(sampleRate) {
  if (!sampleRate || sampleRate === TRANSCODE_SAMPLE_RATE) return (sides) => sides;
  const common = greatestCommon(sampleRate, TRANSCODE_SAMPLE_RATE);
  const phases = TRANSCODE_SAMPLE_RATE / common;
  const step = sampleRate / common;
  const half = Math.ceil(24 * Math.max(1, sampleRate / TRANSCODE_SAMPLE_RATE));
  const taps = half * 2;
  const cut = Math.min(1, TRANSCODE_SAMPLE_RATE / sampleRate) * 0.94;
  const table = new Float32Array(phases * taps);
  for (let phase = 0; phase < phases; phase += 1) {
    const row = table.subarray(phase * taps, (phase + 1) * taps);
    let sum = 0;
    for (let tap = 0; tap < taps; tap += 1) {
      const x = phase / phases - (tap - half + 1);
      const angle = Math.PI * x * cut;
      const edge = Math.abs(x) >= half ? 0 : 0.42 + 0.5 * Math.cos((Math.PI * x) / half) + 0.08 * Math.cos((2 * Math.PI * x) / half);
      row[tap] = edge * (Math.abs(angle) < 1e-9 ? 1 : Math.sin(angle) / angle);
      sum += row[tap];
    }
    for (let tap = 0; tap < taps; tap += 1) row[tap] /= sum;
  }
  let fed = 0;
  let sent = 0;
  // The next output can still begin a little before the newest piece.
  const kept = taps + Math.ceil(step / phases);
  const tails = [new Float32Array(kept), new Float32Array(kept)];
  return (sides) => {
    const frames = sides[0].length;
    const firstIn = fed - kept;
    fed += frames;
    const count = Math.floor((fed * phases) / step) - sent;
    const out = sides.map((side, index) => {
      const input = new Float32Array(kept + frames);
      input.set(tails[index]);
      input.set(side, kept);
      tails[index] = input.slice(frames);
      const made = new Float32Array(count);
      for (let position = 0; position < count; position += 1) {
        const at = (sent + position) * step;
        const row = (at % phases) * taps;
        const start = Math.floor(at / phases) - taps + 1 - firstIn;
        let sum = 0;
        for (let tap = 0; tap < taps; tap += 1) sum += input[start + tap] * table[row + tap];
        made[position] = sum;
      }
      return made;
    });
    sent += count;
    return out;
  };
}

/** Presentation time of a demuxed sample, in seconds. */
function sampleSeconds(sample, track, fromMatroska) {
  const units = fromMatroska ? sample.pts : sample.dts + (sample.compositionOffset || 0);
  return Number(units || 0) / (track.timescale || 1);
}

async function defaultLoadDecoder(codec) {
  if (AC3_CODECS.has(codec)) return import("@audio/decode-eac3");
  const { openFfmpegDecoder } = await import("./ffmpegDecoders.js");
  return { decoder: () => openFfmpegDecoder(DTS_CODECS.has(codec) ? "dts" : "truehd") };
}

function nextDequeue(encoder) {
  return new Promise((resolve) => {
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      encoder.removeEventListener?.("dequeue", done);
      resolve();
    };
    encoder.addEventListener?.("dequeue", done);
    // Older engines have no dequeue event.
    timer = setTimeout(done, 20);
  });
}

/**
 * @param {object} track Demuxed track, see isTranscodeCandidate.
 * @param {{ container: string }} demuxer
 * @param {object} [options] Test seams.
 */
export async function createTranscodingWriter(
  track,
  { container },
  {
    loadDecoder = defaultLoadDecoder,
    AudioEncoderCtor = globalThis.AudioEncoder,
    AudioDataCtor = globalThis.AudioData,
    format = null
  } = {}
) {
  if (typeof AudioEncoderCtor !== "function" || typeof AudioDataCtor !== "function") {
    throw new Error("WebCodecs audio encoding unavailable");
  }
  const target = format || (await transcodeOutput()) || OUTPUTS[0];
  const fromMatroska = container !== "mp4";
  const decoderModule = await loadDecoder(track.codec);
  let decoder = await decoderModule.decoder();
  let freshDecoderNeeded = false;
  let failure = null;
  let epoch = 0;
  let ready = [];
  let readyDuration = 0;
  let sequence = 1;
  let anchorMicros = null;
  let sentFrames = 0;
  let lastEnd = 0;
  let packets = 0;
  let held = [];
  let heldFrames = 0;
  let heldRate = 0;
  let resample = null;
  // Where the picture starts: sound that begins later gets silence in front.
  let startsAt = null;
  let unreadableFrom = null;
  let closed = false;

  const handleChunk = (chunkEpoch) => (chunk) => {
    if (chunkEpoch !== epoch || closed) return;
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    if (target.lateUnits !== null) {
      const dts = Math.round(((anchorMicros || 0) * TRANSCODE_SAMPLE_RATE) / 1e6) - target.lateUnits + packets * target.frameUnits;
      packets += 1;
      if (dts < 0) return;
      ready.push({ data, dts, duration: target.frameUnits, compositionOffset: 0, sync: true });
      readyDuration += target.frameUnits;
      return;
    }
    let dts = Math.round((chunk.timestamp * TRANSCODE_SAMPLE_RATE) / 1e6);
    const duration =
      chunk.duration > 0
        ? Math.max(1, Math.round((chunk.duration * TRANSCODE_SAMPLE_RATE) / 1e6))
        : target.frameUnits;
    // Keep decode times strictly increasing and close small rounding gaps.
    if (ready.length || lastEnd) {
      if (dts < lastEnd || dts - lastEnd <= 2) dts = lastEnd;
    }
    if (dts < 0) return;
    lastEnd = dts + duration;
    ready.push({ data, dts, duration, compositionOffset: 0, sync: true });
    readyDuration += duration;
  };

  let encoder = null;
  const openEncoder = () => {
    const chunkEpoch = epoch;
    encoder = new AudioEncoderCtor({
      output: handleChunk(chunkEpoch),
      error: (error) => {
        if (chunkEpoch === epoch) failure = error || new Error("Audio encoder failed");
      }
    });
    encoder.configure({ ...target.config });
  };
  openEncoder();

  const emit = (force = false) => {
    if (!ready.length || (!force && readyDuration < FRAGMENT_UNITS)) return [];
    const samples = ready;
    ready = [];
    readyDuration = 0;
    return [
      {
        bytes: createMediaSegment({
          sequenceNumber: sequence++,
          baseMediaDecodeTime: samples[0].dts,
          samples
        }),
        firstDts: samples[0].dts,
        lastDts: samples[samples.length - 1].dts,
        timescale: TRANSCODE_SAMPLE_RATE
      }
    ];
  };

  const encodeSample = (sample) => {
    const frames = track.codec === "ec-3" ? independentFrames(sample.data) : sample.data;
    const decoded = decoder.decode(frames);
    const time = sampleSeconds(sample, track, fromMatroska);
    if (!decoded.channelData.length || !decoded.channelData[0].length) {
      if (anchorMicros !== null) fillTo(time);
      else if (unreadableFrom === null || time < unreadableFrom) unreadableFrom = time;
      else if (time - unreadableFrom > UNREADABLE_SECONDS) throw new Error("The sound of this file can't be read");
      return;
    }
    if (anchorMicros === null) {
      const late = startsAt !== null && time - startsAt > 0.5 && time - startsAt < LONGEST_GAP_SECONDS;
      anchorMicros = Math.max(0, Math.round((late ? startsAt : time) * 1e6));
      sentFrames = 0;
    }
    const roles = AC3_CODECS.has(track.codec) ? channelRoles(frames) : decoded.roles;
    if (heldRate !== decoded.sampleRate) {
      encodeHeld();
      heldRate = decoded.sampleRate;
      resample = createResampler(heldRate);
    }
    // A piece that is missing or could not be read leaves silence, so that what
    // follows stays with the picture.
    fillTo(time);
    const stereo = downmixToStereo(decoded.channelData, roles);
    held.push(stereo);
    heldFrames += stereo[0].length;
    if (heldFrames >= ENCODE_UNITS) encodeHeld();
  };

  const fillTo = (time) => {
    let missing = time - anchorMicros / 1e6 - sentFrames / TRANSCODE_SAMPLE_RATE - (heldRate ? heldFrames / heldRate : 0);
    if (!(missing > GAP_SECONDS) || missing > LONGEST_GAP_SECONDS || !heldRate) return;
    while (missing > 0) {
      const quiet = new Float32Array(Math.round(Math.min(1, missing) * heldRate));
      missing -= 1;
      if (!quiet.length) return;
      held.push([quiet, quiet]);
      heldFrames += quiet.length;
      encodeHeld();
    }
  };

  const encodeHeld = () => {
    if (!heldFrames) return;
    const sides = [new Float32Array(heldFrames), new Float32Array(heldFrames)];
    let position = 0;
    for (const stereo of held) {
      sides.forEach((side, index) => side.set(stereo[index], position));
      position += stereo[0].length;
    }
    held = [];
    heldFrames = 0;
    const made = resample(sides);
    const numberOfFrames = made[0].length;
    if (!numberOfFrames) return;
    const planar = new Float32Array(numberOfFrames * 2);
    made.forEach((side, index) => planar.set(side, index * numberOfFrames));
    const audioData = new AudioDataCtor({
      format: "f32-planar",
      sampleRate: TRANSCODE_SAMPLE_RATE,
      numberOfFrames,
      numberOfChannels: 2,
      timestamp: anchorMicros + Math.round((sentFrames * 1e6) / TRANSCODE_SAMPLE_RATE),
      data: planar
    });
    sentFrames += numberOfFrames;
    try {
      encoder.encode(audioData);
    } finally {
      audioData.close?.();
    }
  };

  const freshDecoder = async (myEpoch) => {
    if (!freshDecoderNeeded) return true;
    freshDecoderNeeded = false;
    const next = await decoderModule.decoder();
    if (myEpoch !== epoch || closed) {
      next.free();
      return false;
    }
    decoder.free();
    decoder = next;
    return true;
  };

  return {
    mime: target.mime,
    init: createInitSegment({
      kind: "audio",
      timescale: TRANSCODE_SAMPLE_RATE,
      sampleEntry: target.sampleEntry(),
      language: /^[a-z]{3}$/.test(track.language || "") ? track.language : "und"
    }),
    timescale: TRANSCODE_SAMPLE_RATE,
    track,
    transcoding: true,
    presentationShift: 0,
    shiftKnown: true,
    get stats() {
      return { sentFrames, errors: decoder?.errors || 0 };
    },
    reset({ startTime = null } = {}) {
      // Called when playback restarts elsewhere (seek, start). Outputs still
      // queued for the old position are dropped with the encoder's state.
      epoch += 1;
      ready = [];
      readyDuration = 0;
      anchorMicros = null;
      sentFrames = 0;
      lastEnd = 0;
      packets = 0;
      held = [];
      heldFrames = 0;
      heldRate = 0;
      resample = null;
      startsAt = startTime;
      unreadableFrom = null;
      failure = null;
      freshDecoderNeeded = true;
      if (closed) return;
      try {
        encoder.close();
      } catch (_) {
        // Already closed after an error.
      }
      openEncoder();
    },
    async push(samples) {
      const myEpoch = epoch;
      if (!(await freshDecoder(myEpoch))) return [];
      if (myEpoch !== epoch || closed) return [];
      for (const sample of samples) encodeSample(sample);
      while (encoder.encodeQueueSize > 0 && myEpoch === epoch && !failure && !closed) {
        await nextDequeue(encoder);
      }
      if (myEpoch !== epoch || closed) return [];
      if (failure) throw failure;
      return emit();
    },
    async flush() {
      const myEpoch = epoch;
      if (closed) return [];
      encodeHeld();
      await encoder.flush();
      if (myEpoch !== epoch || closed) return [];
      if (failure) throw failure;
      return emit(true);
    },
    close() {
      if (closed) return;
      closed = true;
      epoch += 1;
      try {
        encoder.close();
      } catch (_) {
        // Already closed.
      }
      decoder.free();
    }
  };
}
