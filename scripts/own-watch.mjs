import { appendFile, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const minute = 60_000;
const jobName = "Check web client";
const stateSteps = { up: "Record healthy", down: "Record outage" };

async function probe({ url, release, timeout, request }) {
  try {
    const signal = AbortSignal.timeout(timeout);
    const get = (path) => request(new URL(path, url), {
      signal, redirect: "error", cache: "no-store",
    });
    const health = async () => {
      const response = await get("/api/external-return/health");
      return response.ok && (await response.json()).ok === true;
    };
    const pageOrVersion = async () => {
      const response = await get(release ? "/version.txt" : "/");
      if (release && response.ok) {
        return (await response.text()).trim() === release.head_sha.slice(0, 7);
      }
      await response.body?.cancel();
      return response.ok;
    };
    const results = await Promise.allSettled([health(), pageOrVersion()]);
    return results.every(({ status, value }) => status === "fulfilled" && value);
  } catch {
    return false;
  }
}

export async function check({
  url, release, latestRelease, request = fetch,
  interval = minute, releaseWindow = 25 * minute, timeout = 10_000,
}) {
  const deadline = performance.now() + releaseWindow;
  const superseded = async () => release && (await latestRelease())?.id !== release.id;
  for (let attempt = 1; ; attempt++) {
    const started = performance.now();
    if (await superseded()) return "superseded";
    const remaining = Math.floor(deadline - performance.now());
    const probeTimeout = release && releaseWindow > 0
      ? Math.max(1, Math.min(timeout, remaining))
      : timeout;
    const healthy = await probe({ url, release, timeout: probeTimeout, request });
    if (!release) {
      if (healthy || attempt === 3) return healthy ? "up" : "down";
      await delay(Math.max(0, started + interval - performance.now()));
      continue;
    }
    const finalStart = deadline - timeout;
    if (healthy || started >= finalStart || performance.now() >= deadline) {
      if (await superseded()) return "superseded";
      if (healthy) return "up";
      // The page may be fine and only the new version missing: no outage.
      return (await probe({ url, timeout, request })) ? "missing" : "down";
    }
    const next = Math.min(started + interval, finalStart);
    await delay(Math.max(0, next - performance.now()));
  }
}

export function notification(before, after) {
  if (after === "missing") return "Nuvio web: the new version did not arrive. The previous one still runs.";
  if (before !== "down" && after === "down") return "Nuvio web is down.";
  if (before === "down" && after === "up") return "Nuvio web is back.";
}

export async function report(url, message) {
  if (!message) return;
  try {
    const response = await fetch(url, {
      method: "POST",
      body: message,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (response.ok) return;
  } catch {
    // Fetch errors can contain the private URL.
  }
  throw new Error("Alert delivery failed.");
}

export async function previousState(api, currentRunId) {
  for (let page = 1; ; page++) {
    const { workflow_runs: runs } = await api(
      `/workflows/own-watch.yml/runs?branch=main&status=completed&per_page=30&page=${page}`,
    );
    for (const run of runs) {
      if (String(run.id) === currentRunId) continue;
      const { jobs } = await api(`/runs/${run.id}/jobs`);
      const steps = jobs.find(({ name }) => name === jobName)?.steps ?? [];
      for (const [state, name] of Object.entries(stateSteps)) {
        if (steps.some((step) => step.name === name && step.conclusion === "success")) return state;
      }
    }
    if (runs.length < 30) return null;
  }
}

async function main(env) {
  if (!env.WATCH_URL || !env.ALERT_URL) {
    console.log("Monitor skipped. Configure both WATCH_URL and ALERT_URL.");
    return;
  }
  const api = async (path) => {
    const response = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions${path}`, {
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("GitHub Actions API request failed.");
    return response.json();
  };
  const release = env.GITHUB_EVENT_NAME === "workflow_run"
    ? JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8")).workflow_run
    : null;
  const latestRelease = async () => {
    const { workflow_runs: runs } = await api(
      `/workflows/${release.workflow_id}/runs?branch=custom%2Fsetup&status=success&exclude_pull_requests=true&per_page=10`,
    );
    return runs.find(({ event }) => event === "push" || event === "workflow_dispatch");
  };

  const state = await check({ url: env.WATCH_URL, release, latestRelease });
  const before = state === "superseded" ? null : await previousState(api, env.GITHUB_RUN_ID);
  if (state === "superseded" || (release && (await latestRelease())?.id !== release.id)) {
    console.log("Skipped verification because a newer release succeeded.");
    return;
  }
  await report(env.ALERT_URL, notification(before, state));
  await appendFile(env.GITHUB_OUTPUT, `state=${state === "missing" ? "up" : state}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(() => {
    console.error("The monitor could not finish or deliver its alert.");
    process.exitCode = 1;
  });
}
