// @ts-check
/**
 * Starts the built app with `next start` on a free local port for the checks that run after
 * `next build` in CI (`check-built-page.mjs`, `check-browser.mjs`), and stops it afterwards.
 *
 * It returns fixed words only: never the server's output or exception text.
 * No dependencies: Node's standard library only.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { resolve } from "node:path";

const HOST = "127.0.0.1";
const READY_TIMEOUT_MS = 30_000;
const TOTAL_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 5_000;
/** How long to wait for a forced stop before giving up on the child. */
const STOP_FORCED_WAIT_MS = 2_000;

const TIMED_OUT = Symbol("timed out");

/** @returns {Promise<number>} A port that was free a moment ago. */
function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === "object") resolvePort(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

/**
 * Waits until the server answers anything at all.
 * @param {string} origin
 * @param {() => boolean} exited
 * @returns {Promise<boolean>}
 */
async function waitUntilReady(origin, exited) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited()) return false;
    try {
      const response = await fetch(`${origin}/icon.svg`, {
        redirect: "manual",
        signal: AbortSignal.timeout(1_000),
      });
      await response.body?.cancel().catch(() => {});
      return true;
    } catch {
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  return false;
}

/**
 * Stops a program these scripts started: asks first, then forces.
 * @param {import("node:child_process").ChildProcess} child
 * @returns {Promise<void>}
 */
export function stop(child) {
  return new Promise((done) => {
    // No pid means it never started, so no exit will come.
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      done();
      return;
    }
    /** @type {NodeJS.Timeout | undefined} */
    let giveUp;
    const force = setTimeout(() => {
      child.kill("SIGKILL");
      // Do not wait forever for an exit that does not come.
      giveUp = setTimeout(done, STOP_FORCED_WAIT_MS);
    }, STOP_GRACE_MS);
    child.once("exit", () => {
      clearTimeout(force);
      clearTimeout(giveUp);
      done();
    });
    child.kill("SIGTERM");
  });
}

/**
 * Runs `check` against the built app and adds the problems of the server itself.
 * @param {string} root The directory of `apps/web`.
 * @param {(origin: string) => Promise<string[]>} check
 * @returns {Promise<string[]>} The problems; empty when every check passed.
 */
export async function withBuiltApp(root, check) {
  if (!existsSync(resolve(root, ".next/BUILD_ID"))) return ["build_missing"];
  const next = createRequire(resolve(root, "package.json")).resolve("next/dist/bin/next");
  const port = await freePort();
  const origin = `http://${HOST}:${port}`;
  // The server's own output is dropped, so that this script prints fixed words only.
  const child = spawn(process.execPath, [next, "start", "--hostname", HOST, "--port", `${port}`], {
    cwd: root,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
    stdio: "ignore",
  });
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  child.once("error", () => {
    exited = true;
  });
  const onSignal = () => {
    child.kill("SIGKILL");
    process.exit(1);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  /** @type {NodeJS.Timeout | undefined} */
  let watchdog;
  try {
    const run = async () => {
      if (!(await waitUntilReady(origin, () => exited))) return ["server_not_ready"];
      const problems = await check(origin);
      // If the server died on the way, the answers may not have come from this build.
      return exited ? [...problems, "server_stopped"] : problems;
    };
    const timedOut = new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(TIMED_OUT), TOTAL_TIMEOUT_MS);
    });
    return await Promise.race([timedOut, run()]);
  } catch (error) {
    // Never print exception text: only the fixed word.
    return [error === TIMED_OUT ? "timed_out" : "request_failed"];
  } finally {
    clearTimeout(watchdog);
    await stop(child);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
