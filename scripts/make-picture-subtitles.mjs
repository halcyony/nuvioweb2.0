import { writeFileSync } from "node:fs";
// Writes a small .sup with made-up Blu-ray subtitles for the browser tests:
// white boxes with a dark edge at the bottom (0.5 to 2.5 s), and at the top and
// the bottom (3 to 5 s). node scripts/make-picture-subtitles.mjs out.sup
const u16 = (n) => [n >> 8, n & 255], u32 = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const seg = (time, type, data) => [0x50, 0x47, ...u32(Math.round(time * 90000)), 0, 0, 0, 0, type, ...u16(data.length), ...data];
const run = (color, n) => color === 0 ? (n < 64 ? [0, n] : [0, 0x40 | (n >> 8), n & 255]) : n < 64 ? [0, 0x80 | n, color] : [0, 0xc0 | (n >> 8), n & 255, color];
const picture = (w, h) => Array.from({ length: h }, (_, y) => y < 4 || y >= h - 4 ? [...run(2, w), 0, 0] : [...run(2, 4), ...run(1, w - 8), ...run(2, 4), 0, 0]).flat();
const screen = (time, n, parts) => {
  const pcs = [...u16(1920), ...u16(1080), 0x10, ...u16(n), parts.length ? 0x80 : 0, 0, 0, parts.length, ...parts.flatMap(({ x, y }, i) => [...u16(i), i, 0, ...u16(x), ...u16(y)])];
  const out = [...seg(time, 0x16, pcs), ...seg(time, 0x17, [parts.length, ...parts.flatMap(({ x, y, w, h }, i) => [i, ...u16(x), ...u16(y), ...u16(w), ...u16(h)])])];
  if (parts.length) {
    out.push(...seg(time, 0x14, [0, 0, 1, 235, 128, 128, 255, 2, 60, 128, 128, 255]));
    parts.forEach(({ w, h }, i) => { const data = picture(w, h); out.push(...seg(time, 0x15, [...u16(i), 0, 0xc0, 0, ...u16(data.length + 4), ...u16(w), ...u16(h), ...data])); });
  }
  return [...out, ...seg(time, 0x80, [])];
};
writeFileSync(process.argv[2], Uint8Array.from([
  // ffmpeg counts from the first one.
  ...screen(0, 9, []),
  ...screen(0.5, 0, [{ x: 660, y: 960, w: 600, h: 60 }]), ...screen(2.5, 1, []),
  ...screen(3, 2, [{ x: 760, y: 40, w: 400, h: 60 }, { x: 560, y: 960, w: 800, h: 60 }]), ...screen(5, 3, [])]));
