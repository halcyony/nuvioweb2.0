import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { check, notification, previousState, report } from "../scripts/own-watch.mjs";

test("the monitor checks real HTTP responses from a local server", async (t) => {
  let home = 200;
  let health = true;
  let version = "1234567";
  let slow = false;
  const messages = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/") res.writeHead(home).end();
    if (req.url === "/version.txt") res.end(version + "\n");
    if (req.url === "/api/external-return/health") {
      if (slow) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.flushHeaders();
        return;
      }
      res.end(JSON.stringify({ ok: health }));
    }
    if (req.url === "/alert") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      messages.push(Buffer.concat(chunks).toString());
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const checkPage = (options = {}) => check({ url, interval: 0, ...options });
  const send = (before, after) => report(url + "/alert", notification(before, after));
  const release = { id: 7, head_sha: "123456789" };
  const releaseCheck = {
    release,
    latestRelease: async () => release,
    releaseWindow: 0,
  };

  assert.equal(await checkPage(), "up");
  assert.equal(await checkPage(releaseCheck), "up");
  home = 503;
  assert.equal(await checkPage(), "down");
  await send(null, "down");
  await send("down", "down");
  home = 200;
  health = false;
  assert.equal(await checkPage(), "down");
  health = true;
  version = "abcdef0";
  assert.equal(await checkPage(releaseCheck), "missing");
  home = 503;
  assert.equal(await checkPage(releaseCheck), "down");
  home = 200;
  assert.equal(await checkPage(), "up");
  await send("down", "up");
  await send("up", "up");
  assert.equal(messages.length, 2);
  assert.match(messages[0], /is down/);
  assert.match(messages[1], /is back/);

  slow = true;
  assert.equal(await checkPage({ timeout: 50 }), "down");
  slow = false;
  assert.equal(await checkPage(), "up");
});

test("hourly checks try three times and stop as soon as the page recovers", async () => {
  let attempts = 0;
  const options = {
    url: "http://localhost",
    interval: 0,
    request: async (url) => {
      if (new URL(url).pathname !== "/") return Response.json({ ok: true });
      attempts++;
      return new Response(null, { status: 503 });
    },
  };
  assert.equal(await check(options), "down");
  assert.equal(attempts, 3);
  attempts = 0;
  const down = options.request;
  options.request = (url) => attempts < 2 || new URL(url).pathname !== "/"
    ? down(url)
    : Promise.resolve(new Response());
  assert.equal(await check(options), "up");
  assert.equal(attempts, 2);
});

test("a deployment can arrive on a later poll, and a newer release supersedes it", async () => {
  const release = { id: 7, head_sha: "123456789" };
  let versionReads = 0;
  const options = {
    url: "http://localhost",
    release,
    interval: 0,
    releaseWindow: 1_000,
    timeout: 100,
    latestRelease: async () => release,
    request: async (url) => new URL(url).pathname === "/version.txt"
      ? new Response(++versionReads === 2 ? "1234567" : "abcdef0")
      : Response.json({ ok: true }),
  };
  assert.equal(await check(options), "up");
  assert.equal(versionReads, 2);
  let releaseReads = 0;
  options.latestRelease = async () => ++releaseReads === 1 ? release : { id: 8 };
  assert.equal(await check(options), "superseded");
  assert.equal(versionReads, 3);
});

test("skipped and failed checks without a state marker preserve the last reported state", async () => {
  const api = async (path) => {
    if (path.includes("/runs?")) return { workflow_runs: [{ id: 3 }, { id: 2 }, { id: 1 }] };
    const steps = path.includes("/1/")
      ? [{ name: "Record outage", conclusion: "success" }]
      : [{ name: "Record healthy", conclusion: "skipped" }];
    return { jobs: [{ name: "Check web client", steps }] };
  };
  assert.equal(await previousState(api, "4"), "down");
});

test("a version that did not arrive is told once and never called recovered", () => {
  assert.match(notification("up", "missing"), /did not arrive/);
  // Recorded as up, so the next hourly check has nothing to report.
  assert.equal(notification("up", "up"), undefined);
});
