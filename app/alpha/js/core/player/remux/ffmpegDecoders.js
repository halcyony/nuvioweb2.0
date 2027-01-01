// DTS and TrueHD, decoded with FFmpeg as WebAssembly. Same shape as the AC-3
// decoder of audioTranscoder.js: decode(frame) gives { channelData, sampleRate }.
// Both are about a megabyte and come only when a film needs them.

const NO_TIME = 0n;
// AVSampleFormat: [one plane per channel, reader, full scale]
const FORMATS = {
  1: [false, Int16Array, 32768],
  2: [false, Int32Array, 2147483648],
  3: [false, Float32Array, 1],
  6: [true, Int16Array, 32768],
  7: [true, Int32Array, 2147483648],
  8: [true, Float32Array, 1]
};

const ready = new Map();

async function loadModule(name) {
  const { default: createModule } = name === "dts" ? await import("./vendor/dts.js") : await import("./vendor/truehd.js");
  const module = await createModule();
  const call = (symbol, result, ...args) => module.cwrap(symbol, result, args);
  const number = "number";
  const api = {
    memory: () => module.HEAPU8,
    open: call("init_decoder", number),
    packet: call("configure_decode_packet", number, number, number),
    format: call("get_decoded_format", number, number),
    plane: call("get_decoded_plane_ptr", number, number, number),
    channels: call("get_decoded_channels", number, number),
    sampleRate: call("get_decoded_sample_rate", number, number),
    samples: call("get_decoded_sample_count", number, number),
    close: call("close_decoder", null, number)
  };
  if (name === "dts") {
    // One frame in, one frame out.
    const decode = call("decode_packet", number, number, number);
    return { ...api, send: (ctx) => decode(ctx, NO_TIME), receive: null };
  }
  const send = call("send_decode_packet", number, number, number);
  return { ...api, send: (ctx) => send(ctx, NO_TIME), receive: call("receive_decoded_frame", number, number) };
}

function moduleFor(name) {
  if (!ready.has(name)) {
    const loading = loadModule(name);
    ready.set(name, loading);
    loading.catch(() => ready.delete(name));
  }
  return ready.get(name);
}

/** TrueHD access units in a block: the first twelve bits after the check nibble say how long each is. */
export function splitAccessUnits(data) {
  const units = [];
  let position = 0;
  while (position + 4 <= data.length) {
    const size = (((data[position] & 0x0f) << 8) | data[position + 1]) * 2;
    if (size < 4 || position + size > data.length) break;
    units.push(data.subarray(position, position + size));
    position += size;
  }
  return units.length && position === data.length ? units : [data];
}

const bitsAt = (bytes, from, count) => {
  let value = 0;
  for (let bit = from; bit < from + count; bit += 1) value = value * 2 + ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1);
  return value;
};

// Which speaker each decoded channel is, in FFmpeg's order. The number alone
// doesn't say: four channels are front, centre and bass, or front and back.
const DTS_ARRANGEMENTS = [["C"], ["L", "R"], ["L", "R"], ["L", "R"], ["L", "R"], ["L", "R", "C"], ["L", "R", "S"], ["L", "R", "C", "S"], ["L", "R", "SL", "SR"], ["L", "R", "C", "SL", "SR"]];

/** Speakers of a DTS core frame, or null. */
export function dtsSpeakers(frame) {
  if (frame.length < 12 || bitsAt(frame, 0, 32) !== 0x7ffe8001) return null;
  const roles = DTS_ARRANGEMENTS[bitsAt(frame, 60, 6)];
  if (!roles) return null;
  const bass = bitsAt(frame, 85, 2);
  if (!bass) return roles;
  const front = roles.includes("C") ? (roles.length === 1 ? 1 : 3) : 2;
  return [...roles.slice(0, front), "LFE", ...roles.slice(front)];
}

// Bit by bit: [place in FFmpeg's order, role], one or two speakers each.
const TRUEHD_SPEAKERS = [
  [[0, "L"], [1, "R"]], [[2, "C"]], [[3, "LFE"]], [[9, "SL"], [10, "SR"]], [[12, "SL"], [14, "SR"]], [[6, "L"], [7, "R"]],
  [[4, "SL"], [5, "SR"]], [[8, "S"]], [[11, "S"]], [[33, "SL"], [34, "SR"]], [[31, "L"], [32, "R"]], [[13, "S"]], [[35, "LFE"]]
];

/** Speakers of the TrueHD stream whose header opens this unit, when it has `channels` of them, or null. */
export function trueHdSpeakers(unit, channels) {
  if (unit.length < 12 || bitsAt(unit, 32, 32) !== 0xf8726fba) return null;
  for (const mask of [bitsAt(unit, 64 + 19, 13), bitsAt(unit, 64 + 12, 5)]) {
    const speakers = TRUEHD_SPEAKERS.filter((_, bit) => (mask >> bit) & 1).flat();
    if (speakers.length === channels) return speakers.sort((a, b) => a[0] - b[0]).map(([, role]) => role);
  }
  return null;
}

function readFrame(api, ctx) {
  const format = FORMATS[api.format(ctx)];
  if (!format) throw new Error(`Unknown sample format ${api.format(ctx)}`);
  const [planar, Reader, scale] = format;
  const channels = api.channels(ctx);
  const samples = api.samples(ctx);
  const { buffer } = api.memory();
  const channelData = [];
  const whole = planar ? null : new Reader(buffer, api.plane(ctx, 0), samples * channels);
  for (let channel = 0; channel < channels; channel += 1) {
    const input = planar ? new Reader(buffer, api.plane(ctx, channel), samples) : whole;
    const out = new Float32Array(samples);
    const step = planar ? 1 : channels;
    for (let index = 0, at = planar ? 0 : channel; index < samples; index += 1, at += step) out[index] = input[at] / scale;
    channelData.push(out);
  }
  return { channelData, sampleRate: api.sampleRate(ctx) };
}

function joinFrames(frames) {
  if (frames.length === 1) return frames[0];
  const [{ channelData, sampleRate }] = frames;
  const same = frames.filter((frame) => frame.channelData.length === channelData.length && frame.sampleRate === sampleRate);
  const length = same.reduce((sum, frame) => sum + frame.channelData[0].length, 0);
  return {
    sampleRate,
    channelData: channelData.map((_, channel) => {
      const out = new Float32Array(length);
      let position = 0;
      for (const frame of same) {
        out.set(frame.channelData[channel], position);
        position += frame.channelData[channel].length;
      }
      return out;
    })
  };
}

/** @param {"dts"|"truehd"} name */
export async function openFfmpegDecoder(name) {
  const api = await moduleFor(name);
  const ctx = api.open();
  if (!ctx) throw new Error(`The ${name} decoder did not open`);
  let errors = 0;
  let open = true;
  let roles = null;
  return {
    get errors() {
      return errors;
    },
    decode(data) {
      const frames = [];
      const units = name === "truehd" ? splitAccessUnits(data) : [data];
      for (const unit of units) {
        const at = api.packet(ctx, unit.length);
        if (!at) throw new Error("Out of memory");
        api.memory().set(unit, at);
        // A damaged frame, or one before the first complete header, gives nothing.
        if (api.send(ctx) < 0) {
          errors += 1;
          continue;
        }
        if (!api.receive) {
          if (api.samples(ctx) > 0) frames.push(readFrame(api, ctx));
          continue;
        }
        while (api.receive(ctx) > 0) frames.push(readFrame(api, ctx));
      }
      if (!frames.length) return { channelData: [], sampleRate: 0 };
      const sound = joinFrames(frames);
      const channels = sound.channelData.length;
      // Only some TrueHD units open with a header; it holds until the next one.
      for (const unit of units) roles = (name === "dts" ? dtsSpeakers(unit) : trueHdSpeakers(unit, channels)) || roles;
      return { ...sound, roles: roles?.length === channels ? roles : null };
    },
    free() {
      if (open) api.close(ctx);
      open = false;
    }
  };
}
