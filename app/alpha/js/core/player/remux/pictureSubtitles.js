// Picture subtitles inside a Matroska file (PGS, the kind on Blu-rays).
//
// They lie between the pictures and the sound, so a film that plays through
// this reader passes them anyway: nothing extra is downloaded. What was read
// lately is kept for every such track, packed as it is in the file, and only
// the line on screen is turned into a picture.

const CODEC = "S_HDMV/PGS";
// About a minute of a film with thirty languages.
const KEEP_BYTES = 24e6;
// The end of a line is a block of its own. When that one was never read, as
// after a jump, the line must not stay for ever.
const LONGEST_LINE_SECONDS = 20;
// A caption may stay longer when its end is known. An end much later was read
// after a jump and belongs to another line.
const LONGEST_KNOWN_LINE_SECONDS = 60;
const SEGMENT = { palette: 0x14, object: 0x15, composition: 0x16 };
const NORMAL_STATE = 0x00;

const isPictureTrack = (track) =>
  track.kind === "subtitle" && track.codecId === CODEC && (track.compressionAlgorithm == null || [0, 3].includes(track.compressionAlgorithm));

export function listPictureSubtitleTracks(demuxer) {
  return (demuxer?.tracks || []).filter(isPictureTrack).map((track) => ({
    id: track.number,
    label: track.name || "",
    language: track.language === "und" ? "" : track.language || "",
    codec: "pgs",
    forced: Boolean(track.forced),
    isDefault: Boolean(track.isDefault)
  }));
}

/** Keeps the picture subtitle blocks the reader passes; see `demuxer.pictures`. */
export function collectPictureSubtitles(demuxer, { keepBytes = KEEP_BYTES } = {}) {
  const tracks = new Map(demuxer.tracks.filter(isPictureTrack).map((track) => [track.number, { track, blocks: [] }]));
  const arrivals = [];
  let held = 0;
  return {
    has: (number) => tracks.has(number),
    add(number, time, frame) {
      const { blocks } = tracks.get(number);
      let at = blocks.length;
      while (at > 0 && blocks[at - 1].time > time) at -= 1;
      // Read again after a jump back.
      if (blocks[at - 1]?.time === time) return;
      const block = { time, data: frame.slice() };
      blocks.splice(at, 0, block);
      arrivals.push([blocks, block]);
      held += block.data.length;
      while (held > keepBytes && arrivals.length > 1) {
        const [list, oldest] = arrivals.shift();
        list.splice(list.indexOf(oldest), 1);
        held -= oldest.data.length;
      }
    },
    blocks: (number) => tracks.get(number)?.blocks || [],
    track: (number) => tracks.get(number)?.track
  };
}

const u16 = (bytes, at) => (bytes[at] << 8) | bytes[at + 1];

/** One block holds the segments of one change of the screen. */
export function parseScreenChange(bytes) {
  const change = { width: 0, height: 0, state: NORMAL_STATE, paletteId: 0, parts: [], palettes: new Map(), objects: new Map() };
  let found = false;
  for (let at = 0; at + 3 <= bytes.length; ) {
    const type = bytes[at];
    const start = at + 3;
    const end = start + u16(bytes, at + 1);
    if (end > bytes.length) return null;
    at = end;
    if (type === SEGMENT.composition && end - start >= 11) {
      found = true;
      change.width = u16(bytes, start);
      change.height = u16(bytes, start + 2);
      change.state = bytes[start + 7];
      change.paletteId = bytes[start + 9];
      let cursor = start + 11;
      for (let count = bytes[start + 10]; count > 0 && cursor + 8 <= end; count -= 1) {
        const part = { object: u16(bytes, cursor), x: u16(bytes, cursor + 4), y: u16(bytes, cursor + 6), crop: null };
        const cropped = bytes[cursor + 3] & 0x80;
        cursor += 8;
        if (cropped && cursor + 8 <= end) {
          part.crop = { x: u16(bytes, cursor), y: u16(bytes, cursor + 2), width: u16(bytes, cursor + 4), height: u16(bytes, cursor + 6) };
          cursor += 8;
        }
        change.parts.push(part);
      }
    } else if (type === SEGMENT.palette && end - start >= 2) {
      const entries = [];
      for (let cursor = start + 2; cursor + 5 <= end; cursor += 5) entries.push(bytes.subarray(cursor, cursor + 5));
      change.palettes.set(bytes[start], entries);
    } else if (type === SEGMENT.object && end - start >= 4) {
      const id = u16(bytes, start);
      if (bytes[start + 3] & 0x80) {
        if (end - start < 11) continue;
        change.objects.set(id, { width: u16(bytes, start + 7), height: u16(bytes, start + 9), runs: [bytes.subarray(start + 11, end)] });
      } else {
        // A large picture goes on in the next segment.
        change.objects.get(id)?.runs.push(bytes.subarray(start + 4, end));
      }
    }
  }
  return found ? change : null;
}

/** A picture's pixels as numbers of palette entries. */
export function unpackPicture({ width, height, runs }) {
  const pixels = new Uint8Array(width * height);
  const length = runs.reduce((sum, run) => sum + run.length, 0);
  const data = new Uint8Array(length);
  let filled = 0;
  for (const run of runs) {
    data.set(run, filled);
    filled += run.length;
  }
  let at = 0;
  let row = 0;
  let x = 0;
  while (at < length && row < height) {
    const color = data[at++];
    if (color) {
      if (x < width) pixels[row * width + x] = color;
      x += 1;
      continue;
    }
    const flags = data[at++];
    if (!flags) {
      row += 1;
      x = 0;
      continue;
    }
    let count = flags & 0x3f;
    if (flags & 0x40) count = (count << 8) | data[at++];
    const filling = flags & 0x80 ? data[at++] : 0;
    if (filling) pixels.fill(filling, row * width + Math.min(x, width), row * width + Math.min(x + count, width));
    x += count;
  }
  return pixels;
}

function colorsOf(entries, highDefinition) {
  const colors = new Uint8ClampedArray(256 * 4);
  const [redCr, greenCb, greenCr, blueCb] = highDefinition ? [1.793, 0.213, 0.533, 2.112] : [1.596, 0.392, 0.813, 2.017];
  for (const [id, y, cr, cb, alpha] of entries) {
    const light = 1.164 * (y - 16);
    colors[id * 4] = light + redCr * (cr - 128);
    colors[id * 4 + 1] = light - greenCb * (cb - 128) - greenCr * (cr - 128);
    colors[id * 4 + 2] = light + blueCb * (cb - 128);
    colors[id * 4 + 3] = alpha;
  }
  return colors;
}

async function inflate(bytes) {
  if (typeof DecompressionStream !== "function") throw new Error("Packed picture subtitles need DecompressionStream");
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Shows one track. `at(seconds)` resolves the screen at that time:
 * { key, width, height, parts: [{ x, y, width, height, rgba }] }, with no parts
 * when nothing is said, or the same object as before when nothing changed.
 */
export function createPictureSubtitleReader(pictures, number) {
  const track = pictures.track(number);
  if (!track) throw new Error("Not a picture subtitle track");
  const nothing = { key: "", width: 0, height: 0, parts: [] };
  let shown = nothing;
  const opened = new WeakMap();

  const open = async (block) => {
    if (!opened.has(block)) {
      let data = block.data;
      if (track.compressionAlgorithm === 0) data = await inflate(data);
      if (track.headerStrip?.length) {
        const whole = new Uint8Array(track.headerStrip.length + data.length);
        whole.set(track.headerStrip);
        whole.set(data, track.headerStrip.length);
        data = whole;
      }
      opened.set(block, parseScreenChange(data));
    }
    return opened.get(block);
  };

  return {
    async at(seconds) {
      const blocks = pictures.blocks(number);
      let last = blocks.length - 1;
      while (last >= 0 && blocks[last].time > seconds) last -= 1;
      const block = blocks[last];
      if (!block) return (shown = nothing);
      if (seconds - block.time > LONGEST_LINE_SECONDS) {
        const next = blocks[last + 1];
        const ends = next && next.time - block.time <= LONGEST_KNOWN_LINE_SECONDS && !(await open(next))?.parts.length;
        if (!ends) return (shown = nothing);
      }
      const key = String(block.time);
      if (shown.key === key) return shown;
      const change = await open(block);
      if (!change?.parts.length) return (shown = { ...nothing, key });
      // A change may use pictures and colors sent before it, back to the last
      // one that started afresh.
      const needed = [change];
      for (let index = last - 1; needed[0].state === NORMAL_STATE && index >= 0; index -= 1) {
        const earlier = await open(blocks[index]);
        if (earlier) needed.unshift(earlier);
      }
      const objects = new Map();
      const palettes = new Map();
      for (const { objects: some, palettes: colors } of needed) {
        some.forEach((object, id) => objects.set(id, object));
        colors.forEach((entries, id) => palettes.set(id, [...(palettes.get(id) || []), ...entries]));
      }
      const colors = colorsOf(palettes.get(change.paletteId) || [], change.height > 576);
      const parts = [];
      for (const part of change.parts) {
        const object = objects.get(part.object);
        if (!object?.width || !object.height) continue;
        const pixels = unpackPicture(object);
        const crop = part.crop || { x: 0, y: 0, width: object.width, height: object.height };
        const width = Math.min(crop.width, object.width - crop.x);
        const height = Math.min(crop.height, object.height - crop.y);
        if (width <= 0 || height <= 0) continue;
        const rgba = new Uint8ClampedArray(width * height * 4);
        const words = new Uint32Array(rgba.buffer);
        const table = new Uint32Array(colors.buffer);
        for (let y = 0; y < height; y += 1) {
          const from = (crop.y + y) * object.width + crop.x;
          for (let x = 0; x < width; x += 1) words[y * width + x] = table[pixels[from + x]];
        }
        parts.push({ x: part.x, y: part.y, width, height, rgba });
      }
      return (shown = { key, width: change.width, height: change.height, parts });
    }
  };
}

/**
 * Where each part goes, in the units of the box the film is shown in. A part
 * keeps its place on the picture; on a small screen it grows, away from the
 * nearest edge, and it never leaves the box.
 */
export function placePictureParts(screen, { boxWidth, boxHeight, videoWidth, videoHeight, fit = "contain", size = 1 }) {
  if (!screen.width || !screen.height || !(boxWidth > 0) || !(boxHeight > 0)) return [];
  const aspect = videoWidth > 0 && videoHeight > 0 ? videoWidth / videoHeight : screen.width / screen.height;
  const contained = Math.min(boxWidth, boxHeight * aspect);
  const filmWidth = fit === "contain" ? contained : fit === "fill" ? boxWidth : Math.max(boxWidth, boxHeight * aspect);
  // The black bars of the disc may have been cut off the film: what was drawn
  // on them still belongs to the same middle.
  const scale = filmWidth / screen.width;
  const left = (boxWidth - filmWidth) / 2;
  const top = (boxHeight - screen.height * scale) / 2;
  const grow = size * Math.min(1.8, Math.max(1, 420 / (filmWidth / aspect)));
  const margin = Math.min(boxWidth, boxHeight) * 0.02;
  return screen.parts.map((part) => {
    const larger = Math.min(grow, (boxWidth - 2 * margin) / (part.width * scale));
    const width = part.width * scale * larger;
    const height = part.height * scale * larger;
    const middle = left + (part.x + part.width / 2) * scale;
    const low = part.y + part.height / 2 > screen.height / 2;
    const y = low ? top + (part.y + part.height) * scale - height : top + part.y * scale;
    return {
      left: Math.min(Math.max(margin, middle - width / 2), boxWidth - margin - width),
      top: Math.min(Math.max(margin, y), boxHeight - margin - height),
      width,
      height
    };
  });
}
