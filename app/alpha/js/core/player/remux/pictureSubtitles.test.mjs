import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { createMemorySource } from "./byteSource.js";
import { openMatroska } from "./mkvDemuxer.js";
import {
  collectPictureSubtitles, createPictureSubtitleReader, listPictureSubtitleTracks, parseScreenChange, placePictureParts, unpackPicture
} from "./pictureSubtitles.js";

const u16 = (value) => [value >> 8, value & 255];
const segment = (type, data) => [type, ...u16(data.length), ...data];
const composition = ({ state = 0x80, palette = 0, parts = [] }) =>
  segment(0x16, [...u16(1920), ...u16(1080), 0x10, 0, 1, state, 0, palette, parts.length, ...parts.flat()]);
const part = (object, x, y, crop = null) => [...u16(object), 0, crop ? 0x80 : 0, ...u16(x), ...u16(y), ...(crop || []).flatMap(u16)];
const colors = (id, ...entries) => segment(0x14, [id, 0, ...entries.flat()]);
const WHITE = [235, 128, 128, 255];
const BLACK = [16, 128, 128, 255];
const object = (id, width, height, runs) => segment(0x15, [...u16(id), 0, 0xc0, 0, ...u16(runs.length + 4), ...u16(width), ...u16(height), ...runs]);
const END = segment(0x80, []);
const two = [1, 1, 0, 0, 2, 2, 0, 0]; // a row of color 1, a row of color 2
const track = (more = {}) => ({ number: 5, kind: "subtitle", codecId: "S_HDMV/PGS", compressionAlgorithm: null, ...more });
const reader = (blocks, more) => {
  const pictures = collectPictureSubtitles({ tracks: [track(more)] });
  for (const [time, ...bytes] of blocks) pictures.add(5, time, Uint8Array.from(bytes.flat()));
  return createPictureSubtitleReader(pictures, 5);
};
const pixel = ({ rgba }, index) => [...rgba.subarray(index * 4, index * 4 + 4)];

test("runs of every length unpack, and a damaged one stays inside its row", () => {
  // 3 of color 0, 2 of color 7; 70 of color 9 (long form); 70 of color 0
  const runs = [Uint8Array.from([0, 3, 7, 7, 0, 0]), Uint8Array.from([0, 0xc0, 70, 9, 0, 0, 0, 0x40, 70, 0, 0, 5])];
  const pixels = unpackPicture({ width: 70, height: 4, runs });
  assert.deepEqual([...pixels.subarray(0, 6)], [0, 0, 0, 7, 7, 0]);
  assert.ok(pixels.subarray(70, 140).every((value) => value === 9));
  assert.ok(pixels.subarray(140, 210).every((value) => value === 0));
  assert.equal(pixels[210], 5);
  assert.deepEqual([...unpackPicture({ width: 2, height: 2, runs: [Uint8Array.from([0, 0x8a, 3, 0, 0])] })], [3, 3, 0, 0]);
});

test("a line shows from its block to the next, in its colors", async () => {
  const at = reader([
    [10, composition({ parts: [part(1, 100, 900)] }), colors(0, [1, ...WHITE], [2, ...BLACK]), object(1, 2, 2, two), END],
    [12, composition({ state: 0 }), END]
  ]).at;
  assert.deepEqual((await at(9)).parts, []);
  const shown = await at(10.5);
  assert.deepEqual([shown.width, shown.height, shown.parts.length], [1920, 1080, 1]);
  assert.deepEqual([shown.parts[0].x, shown.parts[0].y], [100, 900]);
  assert.ok(pixel(shown.parts[0], 0).every((value) => value >= 254));
  assert.deepEqual(pixel(shown.parts[0], 2), [0, 0, 0, 255]);
  assert.equal(await at(11), shown, "nothing is drawn again while it stays");
  assert.deepEqual((await at(12)).parts, []);
  assert.deepEqual((await at(10.5)).parts.length, 1);
});

test("a change that reuses an earlier picture, new colors, a crop and a packed track", async () => {
  const first = [composition({ parts: [part(1, 0, 0)] }), colors(0, [1, ...WHITE], [2, ...BLACK]), object(1, 2, 2, two), END].flat();
  const second = [composition({ state: 0, parts: [part(1, 5, 5, [1, 1, 1, 1])] }), colors(0, [2, ...WHITE]), END].flat();
  for (const compressionAlgorithm of [null, 0]) {
    const pack = (bytes) => compressionAlgorithm === 0 ? [...deflateSync(Uint8Array.from(bytes))] : bytes;
    const { parts } = await reader([[1, pack(first)], [2, pack(second)]], { compressionAlgorithm }).at(2.5);
    assert.deepEqual([parts.length, parts[0].width, parts[0].height], [1, 1, 1]);
    assert.ok(pixel(parts[0], 0).every((value) => value >= 254));
  }
});

test("a line whose end was never read goes away by itself", async () => {
  const at = reader([[10, composition({ parts: [part(1, 0, 0)] }), colors(0, [1, ...WHITE]), object(1, 2, 2, two), END]]).at;
  assert.equal((await at(29)).parts.length, 1);
  assert.equal((await at(31)).parts.length, 0);
  const line = (time) => [time, composition({ parts: [part(1, 0, 0)] }), colors(0, [1, ...WHITE]), object(1, 2, 2, two), END];
  const end = (time) => [time, composition({ state: 0 }), END];
  const long = reader([line(10), end(40)]).at;
  assert.deepEqual([(await long(31)).parts.length, (await long(40)).parts.length], [1, 0], "a long caption with a known end stays");
  // The end of another line, or another line, read after a jump.
  assert.equal((await reader([line(10), end(900)]).at(31)).parts.length, 0);
  assert.equal((await reader([line(10), line(40)]).at(31)).parts.length, 0);
});

test("what cannot be read shows nothing", async () => {
  assert.equal(parseScreenChange(Uint8Array.from([0x16, 0xff, 0xff, 1])), null);
  assert.equal(parseScreenChange(Uint8Array.from(END)), null);
  assert.deepEqual((await reader([[1, [0x16, 0xff, 0xff, 1]]]).at(1.5)).parts, []);
  assert.deepEqual((await reader([[1, composition({ state: 0, parts: [part(9, 0, 0)] }), END]]).at(1.5)).parts, []);
});

test("blocks stay in order, are kept once, and the oldest go when there are too many", () => {
  const pictures = collectPictureSubtitles({ tracks: [track(), track({ number: 6 }), track({ number: 7, codecId: "S_VOBSUB" })] }, { keepBytes: 30 });
  assert.equal(pictures.has(7), false);
  const ten = new Uint8Array(10);
  for (const time of [3, 1, 2, 2]) pictures.add(5, time, ten);
  assert.deepEqual(pictures.blocks(5).map(({ time }) => time), [1, 2, 3]);
  pictures.add(6, 9, ten);
  assert.deepEqual([pictures.blocks(5).map(({ time }) => time), pictures.blocks(6).length], [[1, 2], 1]);
});

test("the film's reader collects them on the way, and only when asked", async () => {
  const file = new Uint8Array(readFileSync(new URL("../../../../../../tests/fixtures/media/multi-audio/picture-subtitles.mkv", import.meta.url)));
  const demuxer = await openMatroska(createMemorySource(file));
  assert.deepEqual(listPictureSubtitleTracks(demuxer).map(({ language, codec }) => [language, codec]), [["spa", "pgs"], ["eng", "pgs"]]);
  const wanted = demuxer.tracks.filter(({ kind }) => kind !== "subtitle").map(({ id }) => id);
  const readAll = async () => {
    let samples = 0;
    for await (const batch of demuxer.createReader({ trackIds: wanted })) samples += batch.reduce((sum, { samples: list }) => sum + list.length, 0);
    return samples;
  };
  const plain = await readAll();
  demuxer.pictures = collectPictureSubtitles(demuxer);
  assert.equal(await readAll(), plain);
  const [, english] = listPictureSubtitleTracks(demuxer);
  assert.deepEqual(demuxer.pictures.blocks(english.id).map(({ time }) => time), [0, 0.5, 2.5, 3, 5]);
  const { parts } = await createPictureSubtitleReader(demuxer.pictures, english.id).at(3.2);
  assert.deepEqual(parts.map(({ x, y, width, height }) => [x, y, width, height]), [[760, 40, 400, 60], [560, 960, 800, 60]]);
});

test("parts keep their place on a large screen, grow on a small one, and stay in view", () => {
  const screen = { width: 1920, height: 1080, parts: [{ x: 560, y: 960, width: 800, height: 60 }, { x: 760, y: 40, width: 400, height: 60 }] };
  const large = placePictureParts(screen, { boxWidth: 1920, boxHeight: 1080, videoWidth: 3840, videoHeight: 2160 });
  assert.deepEqual(large[0], { left: 560, top: 960, width: 800, height: 60 });
  assert.deepEqual(large[1], { left: 760, top: 40, width: 400, height: 60 });
  // A film without its black bars in a box with them.
  const wide = placePictureParts(screen, { boxWidth: 1920, boxHeight: 1080, videoWidth: 3840, videoHeight: 1600 });
  assert.deepEqual(wide[0], large[0]);
  // The same where the box ends at the picture: moved up into it.
  const cut = placePictureParts(screen, { boxWidth: 1920, boxHeight: 800, videoWidth: 3840, videoHeight: 1600 });
  assert.equal(cut[0].top + cut[0].height, 800 - 16);
  const phone = placePictureParts(screen, { boxWidth: 390, boxHeight: 219, videoWidth: 3840, videoHeight: 2160 });
  assert.ok(phone[0].width > 800 * (390 / 1920) * 1.7, "larger than on the disc");
  for (const { left, top, width, height } of phone) assert.ok(left >= 0 && top >= 0 && left + width <= 390 && top + height <= 219);
  assert.deepEqual(placePictureParts({ width: 0, height: 0, parts: [] }, { boxWidth: 1, boxHeight: 1 }), []);
});
