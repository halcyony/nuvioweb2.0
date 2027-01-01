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
  return {
    get errors() {
      return errors;
    },
    decode(data) {
      const frames = [];
      for (const unit of name === "truehd" ? splitAccessUnits(data) : [data]) {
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
      return frames.length ? joinFrames(frames) : { channelData: [], sampleRate: 0 };
    },
    free() {
      if (open) api.close(ctx);
      open = false;
    }
  };
}
