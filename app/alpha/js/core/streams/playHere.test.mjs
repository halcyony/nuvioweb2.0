import test from "node:test";
import assert from "node:assert/strict";
import { isAnotherTitle, findNextCopy, bestStartingSource, chooseSourceToPlayHere, wasNotDelivered, otherSourcesToTry } from "./playHere.js";

const source = (id, title) => ({ id, url: `https://files.example/${id}`, title });
const good = { container: "matroska", switchable: true, video: { codec: "avc1", playable: true }, audio: [{ codec: "ec-3", playable: true }] };
const badSound = { ...good, audio: [{ codec: "dtsc", playable: false, convertible: false }] };
const badPicture = { ...good, video: { codec: "vc1", playable: false } };

const dts = source("dts", "Film 1080p BluRay DTS");
const web4k = source("web4k", "Film 2160p WEB-DL DDP5.1");
const web = source("web", "Film 1080p WEB-DL DDP5.1");
const truehd = source("thd", "Film 1080p BluRay TrueHD 7.1");
const plain = source("plain", "Film 1080p");
const low = source("low", "Film 720p WEB-DL AAC");

test("others: same picture size first, with TrueHD at the end and five at most", () => {
  assert.deepEqual(
    otherSourcesToTry(dts, [truehd, dts, web4k, plain, low, web]).map((s) => s.id),
    ["web", "plain", "low", "web4k", "thd"]
  );
});

test("a source that plays is used as tapped, with a single look", async () => {
  const looked = [];
  const result = await chooseSourceToPlayHere({ selected: web, streams: [web, plain], probe: async (url) => (looked.push(url), good) });
  assert.equal(result.stream, web);
  assert.equal(looked.length, 1);
});

test("sound that can't play: the next source that does", async () => {
  const reports = { dts: badSound, web: badPicture, plain: good };
  const result = await chooseSourceToPlayHere({ selected: dts, streams: [dts, plain, web], probe: async (url) => reports[url.split("/").pop()] });
  assert.equal(result.stream, plain);
  assert.equal(result.switched, true);
});

test("nothing plays: the tapped source comes back with 'no'", async () => {
  const result = await chooseSourceToPlayHere({ selected: dts, streams: [dts, web, plain, low, web4k], probe: async () => badSound });
  assert.deepEqual([result.stream, result.verdict], [dts, "no"]);
});

test("a source that can't be checked is still played", async () => {
  const cors = async () => { throw Object.assign(new Error("cors"), { reason: "cors" }); };
  assert.equal((await chooseSourceToPlayHere({ selected: web, streams: [plain], probe: cors })).verdict, "unknown");
  const never = () => new Promise(() => {});
  assert.equal((await chooseSourceToPlayHere({ selected: web, probe: never, timeoutMs: 20 })).verdict, "slow");
});

test("a dead link (404) moves on to another source", async () => {
  const probe = async (url) => {
    if (url.endsWith("web")) throw Object.assign(new Error("404"), { reason: "http" });
    return good;
  };
  assert.equal((await chooseSourceToPlayHere({ selected: web, streams: [web, plain], probe })).stream, plain);
});

test("pressing Play starts 1080p with sound that plays; 4K or DTS only when nothing else", () => {
  assert.equal(bestStartingSource([web4k, truehd, dts, low, plain, web]), web);
  assert.equal(bestStartingSource([web4k, low]), low);
  assert.equal(bestStartingSource([dts, web4k]), web4k);
  assert.equal(bestStartingSource([dts]), dts);
  assert.equal(bestStartingSource([]), null);
});

test("usenet first; a link the page may not read counts as not playable where it must read", async () => {
  const rd = source("rd", "1080p [RD] Meteor DD+");
  const nzb = source("nzb", "FHD ⁽ⁿᶻᵇ⁾ DD+");
  assert.equal(bestStartingSource([rd, nzb]), nzb);
  const probe = async (url) => {
    if (url.endsWith("rd")) throw Object.assign(new Error("cors"), { reason: "cors" });
    return good;
  };
  assert.equal((await chooseSourceToPlayHere({ selected: rd, streams: [rd, nzb], probe, mustRead: true })).stream, nzb);
  assert.equal((await chooseSourceToPlayHere({ selected: rd, streams: [rd, nzb], probe })).verdict, "unknown");
});

test("a loose match for another title never starts by itself", async () => {
  const { isAnotherTitle } = await import("./playHere.js");
  const file = (filename) => ({ behaviorHints: {}, raw: { behaviorHints: { filename } } });
  const episode = file("Harry.Potter.S01E01.2160p.AMZN.WEB-DL.mkv");
  assert.equal(isAnotherTitle(episode, { itemType: "movie" }), true);
  assert.equal(isAnotherTitle(file("Harry.Potter.2001.1080p.mkv"), { itemType: "movie" }), false);
  assert.equal(isAnotherTitle(episode, { itemType: "series", season: 1, episode: 1 }), false);
  assert.equal(isAnotherTitle(episode, { itemType: "series", season: 1, episode: 2 }), true);
  assert.equal(isAnotherTitle(file("Show.S01E01-E02.1080p.mkv"), { itemType: "series", season: 1, episode: 2 }), false);
  assert.equal(isAnotherTitle(file("Show.Complete.Season.1.mkv"), { itemType: "series", season: 1, episode: 2 }), false);
});

test("says why nothing plays: a format this browser lacks is not a failed download", async () => {
  const film = { name: "1080p (nzb)", title: "DTS", url: "https://files.example/a.mkv" };
  const silent = async () => ({ video: { codec: "avc1", playable: true }, audio: [{ codec: "dtsc", channels: 6 }] });
  const { reasons } = await chooseSourceToPlayHere({ selected: film, probe: silent });
  assert.match(reasons[0], /^no-sound: .*DTS/);
  assert.equal(wasNotDelivered(reasons), false);
  const refused = async () => { throw Object.assign(new Error("HTTP 500"), { reason: "http" }); };
  assert.equal(wasNotDelivered((await chooseSourceToPlayHere({ selected: film, probe: refused })).reasons), true);
});

test("a copy that broke gives way to the next usenet copy that can be read, inside the limit", async () => {
  const nzb = (id, title = "Film 1080p WEB-DL AAC (nzb)") => ({ id, url: `https://files.example/${id}`, title });
  const probe = async (url) => {
    if (url.endsWith("dead")) throw Object.assign(new Error("HTTP 500"), { reason: "http" });
    return url.endsWith("silent") ? badSound : good;
  };
  const failed = nzb("a");
  const streams = [failed, { ...web, id: "rd" }, nzb("dead"), nzb("silent"), nzb("b")];
  const noted = [];
  const found = await findNextCopy({ failed, streams, probe, onFailed: (stream, kind) => noted.push([stream.id, kind]) });
  assert.deepEqual([found.stream.id, found.tried, noted], ["b", 3, [["silent", "format"]]]);
  assert.deepEqual(await findNextCopy({ failed, streams, probe, left: 2 }), { stream: null, tried: 2 });
});

for (const codec of ["DTS", "TrueHD"]) {
  test(`a ${codec} label ranks the copy last but its AAC can still win`, async () => {
    const failed = source("failed", "Film 1080p Usenet");
    const risky = source("risky", `Film 1080p Usenet ${codec} AAC`);
    const regular = source("regular", "Film 720p Usenet AAC");
    const looked = [];
    const found = await findNextCopy({ failed, streams: [risky, regular], probe: async (url) => {
      looked.push(url);
      return url === risky.url ? good : badSound;
    } });
    assert.deepEqual(looked, [regular.url, risky.url]);
    assert.equal(found.stream, risky);
  });
}

test("an unreachable usenet copy is a delivery failure even when the browser reports CORS", async () => {
  const selected = source("unreachable", "Film Usenet AAC");
  const probe = async () => { throw Object.assign(new TypeError("Failed to fetch"), { reason: "cors" }); };
  const choice = await chooseSourceToPlayHere({ selected, probe, mustRead: true });
  assert.equal(wasNotDelivered(choice.reasons, { includeCors: true }), true);
  assert.equal(wasNotDelivered(choice.reasons), false);
});

test("an expired recovery cancels its pending probe and skips the next copy", async () => {
  const controller = new AbortController();
  let pending;
  const failed = source("failed", "Film Usenet");
  const found = findNextCopy({
    failed,
    streams: [source("waiting", "Film Usenet"), source("next", "Film Usenet")],
    signal: controller.signal,
    probe: (_url, { signal }) => { pending = signal; return new Promise(() => {}); }
  });
  controller.abort();
  assert.equal(pending.aborted, true);
  assert.deepEqual(await found, { stream: null, tried: 1 });
});

test("a file name is read for its episodes, not for other numbers in it", () => {
  const other = (name, season, episode) => isAnotherTitle({ name: "nzb", title: name }, { itemType: "series", season, episode });
  assert.equal(other("Show.S05E04.51.GB.1080p", 5, 5), true);
  assert.equal(other("Show.S05E04.51.GB.1080p", 5, 4), false);
  assert.equal(other("Show.S05E04-1080p", 5, 5), true);
  assert.equal(other("Show.S05E04-05.1080p", 5, 5), false);
  assert.equal(other("Show.S01E01-2.1080p.mkv", 1, 2), false);
  assert.equal(other("Show.S05E04E05.1080p", 5, 5), false);
  assert.equal(other("Show S05E04 - S05E05 720p", 5, 5), false);
  assert.equal(other("Show S05E04 - S05E05 720p", 5, 6), true);
  assert.equal(other("One.Piece.S21E1086.1080p", 1, 1086), false);
  assert.equal(other("One.Piece.S21E1085.1080p", 21, 1086), true);
});
