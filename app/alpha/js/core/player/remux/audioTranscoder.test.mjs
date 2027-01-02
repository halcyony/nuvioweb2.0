import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { decoder as createDecoder } from "@audio/decode-eac3";

import {
  canTranscodeInThisBrowser,
  findTranscodeOutput,
  channelRoles,
  createTranscodingWriter,
  downmixToStereo,
  independentFrames,
  createResampler,
  isTranscodeCandidate
} from "./audioTranscoder.js";
import { createMemorySource } from "./byteSource.js";
import { fourcc, readU32 } from "./bytes.js";
import { dtsSpeakers, splitAccessUnits, trueHdSpeakers } from "./ffmpegDecoders.js";
import { openMatroska } from "./mkvDemuxer.js";
import { openMp4 } from "./mp4Demuxer.js";
import { describeRemuxSource } from "./remuxAudio.js";

// Original CC0 fixtures, see tests/fixtures/media/multi-audio/README.md.
const fixture = (name) =>
  readFileSync(
    new URL(`../../../../../../tests/fixtures/media/multi-audio/${name}`, import.meta.url)
  );

async function trackSamples(demuxer, track) {
  const out = [];
  for await (const batch of demuxer.createReader({ trackIds: [track.id], startTime: 0 })) {
    for (const { samples } of batch) out.push(...samples);
  }
  return out;
}

async function openTrack(name, codec) {
  const bytes = fixture(name);
  const demuxer = name.endsWith(".mp4")
    ? await openMp4(createMemorySource(bytes))
    : await openMatroska(createMemorySource(bytes));
  if (demuxer.resolveFrameDependentTracks) await demuxer.resolveFrameDependentTracks();
  const track = demuxer.tracks.find((entry) => entry.kind === "audio" && entry.codec === codec);
  return { demuxer, track, samples: await trackSamples(demuxer, track) };
}

/** Signal power at `hz` (Goertzel), for telling the test tones apart. */
function power(signal, hz, rate = 48000) {
  const coefficient = 2 * Math.cos((2 * Math.PI * hz) / rate);
  let previous = 0;
  let beforePrevious = 0;
  for (const value of signal) {
    const current = value + coefficient * previous - beforePrevious;
    beforePrevious = previous;
    previous = current;
  }
  return (
    (previous * previous +
      beforePrevious * beforePrevious -
      coefficient * previous * beforePrevious) /
    signal.length
  );
}

function rms(signal) {
  let sum = 0;
  for (const value of signal) sum += value * value;
  return Math.sqrt(sum / (signal.length || 1));
}

function eac3Frame({ strmtyp = 0, substreamId = 0, words = 8 } = {}) {
  const frame = new Uint8Array(words * 2);
  frame[0] = 0x0b;
  frame[1] = 0x77;
  frame[2] = (strmtyp << 6) | (substreamId << 3) | (((words - 1) >> 8) & 7);
  frame[3] = (words - 1) & 0xff;
  frame[5] = 16 << 3; // bsid 16: E-AC-3
  return frame;
}

test("only AC-3, E-AC-3, DTS and TrueHD tracks that can be read are conversion candidates", () => {
  assert.equal(isTranscodeCandidate({ kind: "audio", codec: "ac-3" }), true);
  assert.equal(
    isTranscodeCandidate({ kind: "audio", codec: "ec-3", unsupportedReason: "codec-header" }),
    true
  );
  assert.equal(
    isTranscodeCandidate({ kind: "audio", codec: "ec-3", unsupportedReason: "encrypted" }),
    false
  );
  assert.equal(isTranscodeCandidate({ kind: "audio", codec: "dtsc", unsupportedReason: "codec" }), true);
  assert.equal(isTranscodeCandidate({ kind: "audio", codec: "mlpa" }), true);
  assert.equal(isTranscodeCandidate({ kind: "audio", codec: "a_ms/acm" }), false);
  assert.equal(isTranscodeCandidate({ kind: "video", codec: "ac-3" }), false);
});

test("E-AC-3 access units keep only independent substream 0", () => {
  const independent = eac3Frame({ strmtyp: 0 });
  const dependent = eac3Frame({ strmtyp: 1, words: 12 });
  const otherProgram = eac3Frame({ strmtyp: 0, substreamId: 1 });
  const unit = new Uint8Array([...independent, ...dependent, ...otherProgram]);
  assert.deepEqual(Array.from(independentFrames(unit)), Array.from(independent));
  // Garbage or a truncated unit is passed on as it is.
  const truncated = unit.subarray(0, unit.length - 3);
  assert.equal(independentFrames(truncated), truncated);
  const ac3 = Uint8Array.from([0x0b, 0x77, 0, 0, 0, 8 << 3, 0, 0]);
  assert.equal(independentFrames(ac3), ac3);
});

test("channel roles follow the frame's coding mode", async () => {
  const stereo = await openTrack("multi-audio.mkv", "ac-3");
  assert.deepEqual(channelRoles(stereo.samples[0].data), ["L", "R"]);
  const surround = await openTrack("eac3-surround.mkv", "ec-3");
  assert.deepEqual(channelRoles(surround.samples[0].data), ["L", "R", "C", "LFE", "SL", "SR"]);
  assert.equal(channelRoles(new Uint8Array(8)), null);
});

test("downmix follows the Web Audio speaker rules and never clips", () => {
  const one = (value) => Float32Array.of(value);
  const [left, right] = downmixToStereo(
    [one(0.2), one(0.1), one(0.5), one(1), one(0.3), one(0.4)],
    ["L", "R", "C", "LFE", "SL", "SR"]
  );
  assert.ok(Math.abs(left[0] - (0.2 + Math.SQRT1_2 * (0.5 + 0.3))) < 1e-6);
  assert.ok(Math.abs(right[0] - (0.1 + Math.SQRT1_2 * (0.5 + 0.4))) < 1e-6);
  const [mono] = downmixToStereo([one(0.25)], ["C"]);
  assert.equal(mono[0], 0.25);
  const [loud] = downmixToStereo([one(1), one(1), one(1), one(0), one(1), one(1)]);
  assert.equal(loud[0], 1);
  // Roles that don't match the decoded count fall back to a guess by count.
  const [guessed] = downmixToStereo([one(0), one(0), one(0.5)], ["L", "R"]);
  assert.ok(Math.abs(guessed[0] - 0.5 * Math.SQRT1_2) < 1e-6);
});

/** `signal(n)` at `rate`, resampled in pieces of uneven size. */
function resampled(rate, seconds, signal) {
  const resample = createResampler(rate);
  const out = [];
  let at = 0;
  while (at < rate * seconds) {
    const length = Math.min(1024 + ((at * 7) % 90), rate * seconds - at);
    const side = Float32Array.from({ length }, (_, index) => signal(at + index));
    out.push(...resample([side, side])[0]);
    at += length;
  }
  return Float32Array.from(out);
}
const decibels = (ratio) => 10 * Math.log10(ratio);

test("resampling to 48 kHz keeps the length, the level and the tone, and leaves 48 kHz alone", () => {
  const input = new Float32Array(441);
  assert.equal(createResampler(48000)([input, input])[0], input);
  for (const rate of [32000, 44100, 88200, 96000, 192000]) {
    const hz = 10000;
    const out = resampled(rate, 0.5, (n) => 0.5 * Math.sin((2 * Math.PI * hz * n) / rate));
    assert.ok(Math.abs(out.length - 24000) <= 1, `${rate}: ${out.length}`);
    // Without the first moment, a whole number of waves long.
    const part = out.slice(2400, 2400 + 19200);
    const expected = 0.5 / Math.SQRT2;
    assert.ok(Math.abs(20 * Math.log10(rms(part) / expected)) < 0.5, `${rate}: level`);
    // What is left once the tone itself is taken out.
    let sin = 0;
    let cos = 0;
    part.forEach((value, n) => { sin += value * Math.sin((2 * Math.PI * hz * n) / 48000); cos += value * Math.cos((2 * Math.PI * hz * n) / 48000); });
    const rest = part.map((value, n) => value - (2 / part.length) * (sin * Math.sin((2 * Math.PI * hz * n) / 48000) + cos * Math.cos((2 * Math.PI * hz * n) / 48000)));
    assert.ok(20 * Math.log10(rms(rest) / rms(part)) < -60, `${rate}: distortion`);
  }
  // 30 kHz nobody hears must not come back as 18 kHz.
  const high = resampled(96000, 0.2, (n) => 0.5 * Math.sin((2 * Math.PI * 30000 * n) / 96000)).slice(480, 9000);
  assert.ok(decibels((rms(high) ** 2) / 0.125) < -60);
});

test("the bundled decoder turns the fixtures' AC-3 and 5.1 E-AC-3 into the right tones", async () => {
  // One decoder per stream: a decoder carries each frame's tail into the next.
  const decoder = await createDecoder();
  const surroundDecoder = await createDecoder();
  try {
    const stereo = await openTrack("multi-audio.mkv", "ac-3");
    const decoded = decoder.decode(stereo.samples[10].data);
    assert.equal(decoded.sampleRate, 48000);
    assert.equal(decoded.channelData.length, 2);
    assert.ok(power(decoded.channelData[0], 660) > 100 * power(decoded.channelData[0], 440));

    const surround = await openTrack("eac3-surround.mkv", "ec-3");
    const frame = independentFrames(surround.samples[10].data);
    const channels = surroundDecoder.decode(frame).channelData;
    assert.equal(channels.length, 6);
    assert.ok(rms(channels[2]) > 0.2, "centre carries the tone");
    assert.ok(
      rms(channels[0]) < 0.01 && rms(channels[4]) < 0.01,
      "front left and surrounds are silent"
    );
    const [left, right] = downmixToStereo(channels, channelRoles(frame));
    for (const side of [left, right]) {
      assert.ok(Math.abs(rms(side) - rms(channels[2]) * Math.SQRT1_2) < 0.02);
      assert.ok(power(side, 550) > 100 * power(side, 440));
    }
  } finally {
    decoder.free();
    surroundDecoder.free();
  }
});

// Stand-ins for WebCodecs, which Node lacks: the encoder cuts its input into
// 20 ms packets and reports them asynchronously, as browsers do.
class FakeAudioData {
  constructor(init) {
    Object.assign(this, init);
    this.closed = false;
  }

  close() {
    this.closed = true;
  }
}

function fakeEncoderClass(log) {
  return class FakeEncoder extends EventTarget {
    constructor({ output, error }) {
      super();
      this.output = output;
      this.error = error;
      this.pending = 0;
      this.frames = 0;
      this.firstTimestamp = null;
      this.state = "unconfigured";
      log.encoders.push(this);
    }

    get encodeQueueSize() {
      return this.pending;
    }

    configure(config) {
      log.configs.push(config);
      this.state = "configured";
    }

    encode(data) {
      if (this.state !== "configured") throw new Error("not configured");
      log.inputs.push({
        format: data.format,
        sampleRate: data.sampleRate,
        channels: data.numberOfChannels,
        frames: data.numberOfFrames,
        timestamp: data.timestamp
      });
      this.pending += 1;
      setTimeout(() => {
        if (this.state !== "configured") return;
        if (this.firstTimestamp === null) this.firstTimestamp = data.timestamp;
        this.frames += data.numberOfFrames;
        this.drain(false);
        this.pending -= 1;
        this.dispatchEvent(new Event("dequeue"));
      }, 0);
    }

    drain(all) {
      this.sent ||= 0;
      while (this.frames - this.sent >= 960 || (all && this.frames > this.sent)) {
        const timestamp = this.firstTimestamp + Math.round((this.sent * 1e6) / 48000);
        this.sent += 960;
        const bytes = Uint8Array.of(0xfc, this.sent & 0xff);
        this.output({
          byteLength: bytes.length,
          timestamp,
          duration: 20000,
          copyTo: (target) => target.set(bytes)
        });
      }
    }

    async flush() {
      await new Promise((resolve) => setTimeout(resolve, 5));
      this.drain(true);
    }

    close() {
      this.state = "closed";
    }
  };
}

function segmentTimes(segment) {
  // moof > traf > tfdt carries the base decode time (version 1, 64-bit).
  const bytes = segment.bytes;
  let cursor = 8;
  while (cursor < bytes.length) {
    const size = readU32(bytes, cursor);
    if (fourcc(bytes, cursor + 4) === "tfdt") return readU32(bytes, cursor + 16);
    cursor += ["moof", "traf"].includes(fourcc(bytes, cursor + 4)) ? 8 : size;
  }
  return null;
}

test("the converting writer feeds stereo 48 kHz PCM to an Opus encoder and writes fMP4", async () => {
  const log = { encoders: [], configs: [], inputs: [] };
  const { demuxer, track, samples } = await openTrack("multi-audio.mp4", "ac-3");
  const writer = await createTranscodingWriter(track, demuxer, {
    AudioEncoderCtor: fakeEncoderClass(log),
    AudioDataCtor: FakeAudioData
  });
  assert.equal(writer.mime, 'audio/mp4; codecs="opus"');
  assert.equal(writer.transcoding, true);
  const initText = Buffer.from(writer.init).toString("latin1");
  assert.ok(initText.includes("Opus") && initText.includes("dOps"));
  assert.deepEqual(log.configs[0], {
    codec: "opus",
    sampleRate: 48000,
    numberOfChannels: 2,
    bitrate: 160000
  });

  const segments = [];
  for (let index = 0; index < samples.length; index += 20) {
    segments.push(...(await writer.push(samples.slice(index, index + 20))));
  }
  segments.push(...(await writer.flush()));
  assert.ok(
    log.inputs.every(
      (input) => input.format === "f32-planar" && input.sampleRate === 48000 && input.channels === 2
    )
  );
  for (let index = 1; index < log.inputs.length; index += 1) {
    const previous = log.inputs[index - 1];
    assert.equal(
      log.inputs[index].timestamp,
      previous.timestamp + Math.round((previous.frames * 1e6) / 48000)
    );
  }
  const totalFrames = log.inputs.reduce((sum, input) => sum + input.frames, 0);
  assert.ok(
    Math.abs(totalFrames / 48000 - 6) < 0.1,
    `about 6 s of audio, got ${totalFrames / 48000}`
  );
  assert.ok(segments.length >= 5);
  const starts = segments.map(segmentTimes);
  for (let index = 1; index < starts.length; index += 1)
    assert.ok(starts[index] > starts[index - 1]);
  writer.close();
  assert.equal(log.encoders.at(-1).state, "closed");
});

test("reset drops output for the old position and restarts at the next sample", async () => {
  const log = { encoders: [], configs: [], inputs: [] };
  const { demuxer, track, samples } = await openTrack("eac3-surround.mkv", "ec-3");
  const writer = await createTranscodingWriter(track, demuxer, {
    AudioEncoderCtor: fakeEncoderClass(log),
    AudioDataCtor: FakeAudioData
  });
  const first = writer.push(samples.slice(0, 40));
  writer.reset();
  assert.deepEqual(await first, [], "a push from before the reset returns nothing");
  assert.equal(log.encoders.length, 2);
  assert.equal(log.encoders[0].state, "closed");
  const later = samples.filter((sample) => sample.pts / track.timescale >= 3);
  const segments = [...(await writer.push(later)), ...(await writer.flush())];
  const resumed = log.inputs.find((input, index) => index > 0 && input.timestamp >= 2.9e6);
  assert.ok(resumed, "encoding restarted near 3 s");
  assert.ok(segments.length && segmentTimes(segments[0]) >= Math.round(2.9 * 48000));
  writer.close();
});

test("conversion is offered only with Opus encoding and Opus in MSE", async () => {
  const supported = {
    AudioData: FakeAudioData,
    AudioEncoder: { isConfigSupported: async (config) => ({ supported: config.codec === "opus" }) },
    MediaSource: { isTypeSupported: (mime) => mime.includes("opus") }
  };
  assert.equal(await canTranscodeInThisBrowser(supported), true);
  assert.equal(await canTranscodeInThisBrowser({ ...supported, AudioEncoder: undefined }), false);
  assert.equal(
    await canTranscodeInThisBrowser({
      ...supported,
      MediaSource: { isTypeSupported: () => false }
    }),
    false
  );
  assert.equal(
    await canTranscodeInThisBrowser({
      ...supported,
      AudioEncoder: { isConfigSupported: async () => ({ supported: false }) }
    }),
    false
  );
});

test("where Media Source takes no Opus, as on iPhone, the sound becomes AAC", async () => {
  const safari = {
    AudioData: FakeAudioData,
    AudioEncoder: { isConfigSupported: async (config) => ({ supported: ["opus", "mp4a.40.2"].includes(config.codec) }) },
    ManagedMediaSource: { isTypeSupported: (mime) => mime.includes("mp4a.40.2") }
  };
  assert.equal(await canTranscodeInThisBrowser(safari), true);
  const format = await findTranscodeOutput(safari);
  const log = { encoders: [], configs: [], inputs: [] };
  const { demuxer, track, samples } = await openTrack("eac3-surround.mkv", "ec-3");
  const writer = await createTranscodingWriter(track, demuxer, { AudioEncoderCtor: fakeEncoderClass(log), AudioDataCtor: FakeAudioData, format });
  assert.equal(writer.mime, 'audio/mp4; codecs="mp4a.40.2"');
  assert.equal(log.configs[0].codec, "mp4a.40.2");
  const init = Buffer.from(writer.init).toString("latin1");
  assert.ok(init.includes("mp4a") && init.includes("esds") && init.includes("\x05\x80\x80\x80\x02\x11\x90") || init.includes("\x05\x02\x11\x90"));
  const later = samples.filter((sample) => sample.pts / track.timescale >= 3);
  const [segment] = await writer.push(later.slice(0, 60));
  // Apple's encoder is 2112 samples late: the packets start that much earlier.
  const begins = Math.round((later[0].pts / track.timescale) * 48000);
  assert.ok(Math.abs(segment.firstDts - (begins - 2112)) <= 1);
  assert.equal((segment.lastDts - segment.firstDts) % 1024, 0);
  writer.close();
});

test("describeRemuxSource marks AC-3/E-AC-3 as converted when MSE rejects them", async (t) => {
  globalThis.MediaSource = { isTypeSupported: (mime) => !/ac-3|ec-3/.test(mime) };
  t.after(() => delete globalThis.MediaSource);
  const converting = await describeRemuxSource(createMemorySource(fixture("multi-audio.mkv")), {
    canTranscode: async () => true
  });
  assert.deepEqual(
    converting.audioTracks.map((track) => [track.playable, track.converted]),
    [
      [true, false],
      [true, false],
      [true, true]
    ]
  );
  assert.equal(converting.audioTracks[2].track.transcode, true);
  const surround = await describeRemuxSource(createMemorySource(fixture("eac3-surround.mkv")), {
    canTranscode: async () => true
  });
  assert.deepEqual(
    surround.audioTracks.map((track) => track.codec),
    ["mp4a.40.2", "ec-3"]
  );
  assert.equal(surround.audioTracks[1].converted, true);
  const plain = await describeRemuxSource(createMemorySource(fixture("multi-audio.mkv")), {
    canTranscode: async () => false
  });
  assert.deepEqual(
    plain.audioTracks.map((track) => track.playable),
    [true, true, false]
  );
});

test("describeRemuxSource converts an AC-3 first track, even when it's the only one", async (t) => {
  globalThis.MediaSource = { isTypeSupported: (mime) => !/ac-3|ec-3/.test(mime) };
  t.after(() => delete globalThis.MediaSource);
  const first = await describeRemuxSource(createMemorySource(fixture("ac3-first.mp4")), {
    canTranscode: async () => true
  });
  assert.equal(first.nativeNeedsConversion, true);
  assert.deepEqual(
    first.audioTracks.map((track) => [track.codec, track.converted]),
    [
      ["ac-3", true],
      ["mp4a.40.2", false]
    ]
  );
  const only = await describeRemuxSource(createMemorySource(fixture("ac3-only.mkv")), {
    canTranscode: async () => true
  });
  assert.equal(only.nativeNeedsConversion, true);
  assert.equal(only.audioTracks.length, 1);
  const multi = await describeRemuxSource(createMemorySource(fixture("multi-audio.mkv")), {
    canTranscode: async () => true
  });
  assert.equal(multi.nativeNeedsConversion, false);
  // Without conversion a single track has nothing to offer.
  await assert.rejects(
    describeRemuxSource(createMemorySource(fixture("ac3-only.mkv")), { canTranscode: async () => false }),
    (error) => error.reason === "single-audio"
  );
  const unconverted = await describeRemuxSource(createMemorySource(fixture("ac3-first.mp4")), {
    canTranscode: async () => false
  });
  assert.equal(unconverted.nativeNeedsConversion, false);
});

for (const [name, codec, hz] of [["TrueHD", "mlpa", 550], ["DTS", "dtsc", 770]]) {
  test(`${name} 5.1 is decoded with its centre in both sides, in order and without gaps`, async () => {
    const log = { encoders: [], configs: [], inputs: [] };
    const sides = [[], []];
    class RecordedAudioData extends FakeAudioData {
      constructor(options) {
        super(options);
        const frames = options.numberOfFrames;
        sides[0].push(...options.data.subarray(0, frames));
        sides[1].push(...options.data.subarray(frames, frames * 2));
      }
    }
    const { demuxer, track, samples } = await openTrack("dts-truehd.mkv", codec);
    const writer = await createTranscodingWriter(track, demuxer, {
      AudioEncoderCtor: fakeEncoderClass(log),
      AudioDataCtor: RecordedAudioData
    });
    for (let index = 0; index < samples.length; index += 50) await writer.push(samples.slice(index, index + 50));
    await writer.flush();
    assert.ok(Math.abs(sides[0].length / 48000 - 6) < 0.03, `${sides[0].length / 48000} s`);
    for (const side of sides) {
      const middle = side.slice(48000, 96000);
      assert.ok(rms(middle) > 0.1);
      assert.ok(power(middle, hz) > 100 * power(middle, hz === 550 ? 770 : 550));
    }
    // TrueHD comes as 7,200 packets; the encoder gets sensible pieces.
    assert.ok(log.inputs.length < 700 && log.inputs.slice(0, -1).every((input) => input.frames >= 512));
    log.inputs.reduce((end, input) => {
      if (end !== null) assert.ok(Math.abs(input.timestamp - end) <= 50, `${input.timestamp} after ${end}`);
      return input.timestamp + (input.frames * 1e6) / 48000;
    }, null);

    // After a seek the first sound sits at its own place in the film.
    writer.reset();
    log.inputs.length = 0;
    const late = samples.filter((sample) => sample.pts >= 3000);
    await writer.push(late.slice(0, 400));
    assert.ok(log.inputs[0].timestamp >= 2_990_000 && log.inputs[0].timestamp < 3_150_000, `${log.inputs[0].timestamp}`);
    assert.equal(writer.stats.errors < 200, true);
    writer.close();
  });
}

test("a TrueHD block with several access units is taken apart, a broken one is left whole", () => {
  const unit = (words) => Uint8Array.from({ length: words * 2 }, (_, index) => (index === 1 ? words : 0));
  const block = new Uint8Array([...unit(6), ...unit(9)]);
  assert.deepEqual(splitAccessUnits(block).map((part) => part.length), [12, 18]);
  assert.deepEqual(splitAccessUnits(block.subarray(0, 25)).map((part) => part.length), [25]);
});

test("7.1 sound keeps both pairs of back channels", () => {
  const silent = () => new Float32Array(4);
  const loud = (index) => Array.from({ length: 8 }, (_, channel) => (channel === index ? new Float32Array(4).fill(1) : silent()));
  for (const [channel, side] of [[4, 0], [6, 0], [5, 1], [7, 1]]) {
    const mixed = downmixToStereo(loud(channel), null);
    assert.ok(mixed[side][0] > 0.1 && mixed[1 - side][0] === 0, `channel ${channel}`);
  }
});

test("44.1 kHz sound in tiny pieces keeps its length, so it stays with the picture", async () => {
  const log = { encoders: [], configs: [], inputs: [] };
  const decoder = { decode: () => ({ channelData: [new Float32Array(40).fill(0.5), new Float32Array(40).fill(0.5)], sampleRate: 44100 }), free() {}, errors: 0 };
  const writer = await createTranscodingWriter({ kind: "audio", codec: "mlpa", timescale: 1000 }, { container: "matroska" }, {
    loadDecoder: async () => ({ decoder: async () => decoder }),
    AudioEncoderCtor: fakeEncoderClass(log),
    AudioDataCtor: FakeAudioData
  });
  const samples = Array.from({ length: 4410 }, (_, index) => ({ pts: Math.round((index * 40) / 44.1), data: new Uint8Array(8) }));
  await writer.push(samples);
  await writer.flush();
  const frames = log.inputs.reduce((sum, input) => sum + input.frames, 0);
  assert.ok(Math.abs(frames - 4 * 48000) <= 1);
  writer.close();
});

/** A writer over a made-up decoder; `decode(sample data)` gives a level, or null when it can't be read. */
async function madeUpWriter(log) {
  const decoder = {
    errors: 0, free() {},
    decode: (data) => data[0] === 255 ? { channelData: [], sampleRate: 48000 } : { channelData: [new Float32Array(480).fill(data[0] / 100), new Float32Array(480).fill(data[0] / 100)], sampleRate: 48000, roles: ["L", "R"] }
  };
  return createTranscodingWriter({ kind: "audio", codec: "dtsc", timescale: 1000 }, { container: "matroska" }, {
    loadDecoder: async () => ({ decoder: async () => decoder }), AudioEncoderCtor: fakeEncoderClass(log), AudioDataCtor: FakeAudioData
  });
}
const piece = (ms, level = 50) => ({ pts: ms, data: Uint8Array.of(level) });
const pieces = (from, to, level) => Array.from({ length: (to - from) / 10 }, (_, index) => piece(from + index * 10, level));
const sentUntil = (log, from = 0) => from + log.inputs.reduce((sum, input) => sum + input.frames, 0) / 48000;

test("a gap or unreadable pieces leave silence, so the sound stays with the picture", async () => {
  for (const samples of [
    [...pieces(0, 1000), ...pieces(4000, 5000)],
    [...pieces(0, 1000), ...pieces(1000, 4000, 255), ...pieces(4000, 5000)],
    // One in fifty.
    Array.from({ length: 500 }, (_, index) => piece(index * 10, index % 50 === 7 ? 255 : 50))
  ]) {
    const log = { encoders: [], configs: [], inputs: [] };
    const writer = await madeUpWriter(log);
    await writer.push(samples);
    await writer.flush();
    assert.ok(Math.abs(sentUntil(log) - 5) < 0.031, String(sentUntil(log)));
    writer.close();
  }
});

test("sound that begins long after the picture gets silence in front", async () => {
  const log = { encoders: [], configs: [], inputs: [] };
  const writer = await madeUpWriter(log);
  writer.reset({ startTime: 0 });
  log.inputs.length = 0;
  await writer.push(pieces(15000, 16000));
  const segments = await writer.flush();
  assert.ok(segments.length);
  assert.equal(log.inputs[0].timestamp, 0);
  assert.ok(Math.abs(sentUntil(log) - 16) < 0.031);
  writer.close();
});

test("sound of which nothing can be read is a fault, not a long wait", async () => {
  const log = { encoders: [], configs: [], inputs: [] };
  const writer = await madeUpWriter(log);
  await writer.push(pieces(0, 2000, 255));
  await assert.rejects(writer.push(pieces(2000, 4000, 255)), /can't be read/);
  writer.close();
});

test("DTS and TrueHD say which speaker each channel is, so 3.1 is not taken for surround", async () => {
  const sixth = ["L", "R", "C", "LFE", "SL", "SR"];
  const dts = await openTrack("dts-truehd.mkv", "dtsc");
  assert.deepEqual(dtsSpeakers(dts.samples[0].data), sixth);
  const truehd = await openTrack("dts-truehd.mkv", "mlpa");
  assert.deepEqual(trueHdSpeakers(truehd.samples[0].data, 6), sixth);
  assert.equal(trueHdSpeakers(truehd.samples[1].data, 6), null);

  const bits = (length, ...fields) => {
    const bytes = new Uint8Array(length);
    for (const [at, count, value] of fields) {
      for (let bit = 0; bit < count; bit += 1) if (Math.floor(value / 2 ** (count - 1 - bit)) % 2) bytes[(at + bit) >> 3] |= 128 >> ((at + bit) & 7);
    }
    return bytes;
  };
  assert.deepEqual(trueHdSpeakers(bits(16, [32, 32, 0xf8726fba], [83, 13, 0b111]), 4), ["L", "R", "C", "LFE"]);
  assert.deepEqual(trueHdSpeakers(bits(16, [32, 32, 0xf8726fba], [83, 13, 0b1001111]), 8), [...sixth, "SL", "SR"]);
  assert.deepEqual(dtsSpeakers(bits(16, [0, 32, 0x7ffe8001], [60, 6, 5], [85, 2, 2])), ["L", "R", "C", "LFE"]);
  const [left, right] = downmixToStereo([0, 0, 1, 1].map((value) => new Float32Array(4).fill(value)), ["L", "R", "C", "LFE"]);
  assert.ok(Math.abs(left[0] - Math.SQRT1_2) < 1e-6 && left[0] === right[0]);
});
