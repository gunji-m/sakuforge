// @ts-check
/**
 * Runs after `next build` in CI (docs/design.md 7.1, #116). It starts the built app with
 * `next start` on a free local port, fetches the page and a not-found page, and checks what a
 * browser would receive: the status, the common headers, the Content-Security-Policy with its
 * per-response nonce, and that every `script` element in the HTML carries that nonce. A script
 * without the nonce does not run under the policy, so the page would stay blank while the unit
 * tests still pass.
 *
 * The checks are pure functions (`checkPageResponse`, `checkNonceRotation`); the test next to
 * this file feeds them synthetic responses.
 *
 * Output is fixed words only: never the response body, header values or exception text.
 * No dependencies: Node's standard library only.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Headers attached to every response (docs/design.md 7.1). Names are lower case. */
export const EXPECTED_COMMON_HEADERS = [
  { key: "x-content-type-options", value: "nosniff" },
  { key: "referrer-policy", value: "no-referrer" },
  { key: "x-frame-options", value: "DENY" },
  { key: "x-robots-tag", value: "noindex, nofollow" },
];

const HOST = "127.0.0.1";
const READY_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
const TOTAL_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 5_000;
/** The page is a few tens of kilobytes; anything near this is not the page. */
const MAX_HTML_BYTES = 4 * 1024 * 1024;
/** A path no route answers, so the not-found page is rendered. */
const NOT_FOUND_PATH = "/check-built-page-not-found";
/** How long to wait for a forced stop before giving up on the child. */
const STOP_FORCED_WAIT_MS = 2_000;

/**
 * What is fetched, and the status each must answer with. Both are needed: the not-found page is
 * rendered by its own route, so only fetching it shows whether that route still gets a nonce.
 */
export const TARGETS = Object.freeze([
  Object.freeze({ label: "page", path: "/", status: 200 }),
  Object.freeze({ label: "not_found", path: NOT_FOUND_PATH, status: 404 }),
]);

const TIMED_OUT = Symbol("timed out");

const NONCE_SOURCE = /^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/;

/**
 * The nonce of the `script-src` directive, or null when the directive is missing, appears more
 * than once (a browser uses the first and ignores the rest), or does not carry exactly one nonce.
 * @param {string} policy
 * @returns {string | null}
 */
export function scriptNonceOf(policy) {
  const directives = policy
    .split(";")
    .map((directive) => directive.trim().split(/\s+/))
    .filter(([name]) => name?.toLowerCase() === "script-src");
  if (directives.length !== 1) return null;
  const nonces = [];
  for (const source of directives[0]?.slice(1) ?? []) {
    const match = NONCE_SOURCE.exec(source);
    if (match?.[1] !== undefined) nonces.push(match[1]);
  }
  return nonces.length === 1 && nonces[0] !== undefined ? nonces[0] : null;
}

/**
 * The index after the end of the comment that starts at `open`, or -1 when it never ends.
 * Follows the HTML rules: `<!-->` and `<!--->` are empty comments, and `--!>` also closes one.
 * @param {string} html
 * @param {number} open The index of `<!--`.
 * @returns {number}
 */
function commentEnd(html, open) {
  const from = open + "<!--".length;
  if (html.startsWith(">", from)) return from + 1;
  if (html.startsWith("->", from)) return from + 2;
  const plain = html.indexOf("-->", from);
  const bang = html.indexOf("--!>", from);
  if (plain === -1 && bang === -1) return -1;
  if (bang === -1 || (plain !== -1 && plain < bang)) return plain + "-->".length;
  return bang + "--!>".length;
}

/**
 * The nonce of every `script` start tag in the HTML, in order; null for a tag without one.
 * It skips comments and the text inside a script, so markup quoted there is not counted.
 * It reads the start tags only and does not build a document, so it is not a full HTML parser:
 * a start tag it cannot read as carrying a nonce is reported as missing.
 * @param {string} html
 * @returns {(string | null)[]}
 */
export function scriptNonces(html) {
  const lower = html.toLowerCase();
  /** @type {(string | null)[]} */
  const nonces = [];
  let at = 0;
  for (;;) {
    const open = lower.indexOf("<", at);
    if (open === -1) break;
    if (lower.startsWith("<!--", open)) {
      const end = commentEnd(lower, open);
      if (end === -1) break;
      at = end;
      continue;
    }
    if (!/^<script[\s/>]/.test(lower.slice(open, open + 8))) {
      at = open + 1;
      continue;
    }
    const tag = readStartTag(html, open + "<script".length);
    nonces.push(tag.nonce);
    if (tag.end === -1) break;
    // Only a space, a slash or `>` after the name ends the script: `</scriptx` is still its text.
    const close = lower.slice(tag.end).search(/<\/script[\s/>]/);
    if (close === -1) break;
    at = tag.end + close + "</script".length;
  }
  return nonces;
}

/**
 * Reads the attributes of a start tag from `from` to its closing `>`, honouring quotes.
 * @param {string} html
 * @param {number} from
 * @returns {{ nonce: string | null, end: number }} `end` is the index after `>`, or -1 when the tag never closes.
 */
function readStartTag(html, from) {
  const attribute =
    /\s*(?:(>)|\/|([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?)/y;
  /** @type {string | null} */
  let nonce = null;
  let seen = false;
  attribute.lastIndex = from;
  for (;;) {
    const at = attribute.lastIndex;
    const match = attribute.exec(html);
    if (match === null || attribute.lastIndex === at) return { nonce: null, end: -1 };
    if (match[1] !== undefined) return { nonce, end: attribute.lastIndex };
    if (match[2]?.toLowerCase() !== "nonce") continue;
    // A browser keeps the first of duplicate attributes.
    if (seen) continue;
    seen = true;
    nonce = match[3] ?? match[4] ?? match[5] ?? null;
  }
}

/**
 * Checks one page response. Returns the problems as fixed words; an empty list means it passed.
 * @param {{ status: number, headers: Record<string, string | undefined>, html: string }} response Header names in lower case.
 * @param {{ status: number }} expected
 * @returns {string[]}
 */
export function checkPageResponse(response, expected) {
  /** @type {string[]} */
  const problems = [];
  if (response.status !== expected.status) problems.push("status_unexpected");

  for (const { key, value } of EXPECTED_COMMON_HEADERS) {
    if (response.headers[key] !== value) problems.push(`header_${key}_unexpected`);
  }

  const policy = response.headers["content-security-policy"];
  /** @type {string | null} */
  let nonce = null;
  if (policy === undefined || policy.trim() === "") {
    problems.push("csp_missing");
  } else {
    // Keywords in a policy are case-insensitive.
    const lowerPolicy = policy.toLowerCase();
    if (lowerPolicy.includes("'unsafe-eval'")) problems.push("csp_unsafe_eval");
    if (lowerPolicy.includes("'unsafe-inline'")) problems.push("csp_unsafe_inline");
    nonce = scriptNonceOf(policy);
    if (nonce === null) problems.push("csp_script_nonce_missing");
  }

  const scripts = scriptNonces(response.html);
  if (scripts.length === 0) problems.push("script_none");
  if (scripts.some((value) => value === null || value === "")) {
    problems.push("script_nonce_missing");
  }
  if (
    nonce !== null &&
    scripts.some((value) => value !== null && value !== "" && value !== nonce)
  ) {
    problems.push("script_nonce_mismatch");
  }
  return problems;
}

/**
 * Checks that two responses did not get the same nonce.
 * @param {(string | undefined)[]} policies The Content-Security-Policy of each response.
 * @returns {string[]}
 */
export function checkNonceRotation(policies) {
  const nonces = policies.map((policy) => (policy === undefined ? null : scriptNonceOf(policy)));
  if (nonces.some((nonce) => nonce === null)) return [];
  return new Set(nonces).size === nonces.length ? [] : ["nonce_reused"];
}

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
 * @param {string} url
 * @returns {Promise<{ status: number, headers: Record<string, string | undefined>, html: string } | null>} null when the body is too large.
 */
async function get(url) {
  const response = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_HTML_BYTES) return null;
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    html: new TextDecoder("utf-8").decode(bytes),
  };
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
 * Stops the server this script started: asks first, then forces.
 * @param {import("node:child_process").ChildProcess} child
 * @returns {Promise<void>}
 */
function stop(child) {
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
 * @param {string} root The directory of `apps/web`.
 * @returns {Promise<string[]>} The problems; empty when every check passed.
 */
export async function checkBuiltPage(root) {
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
    const timedOut = new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(TIMED_OUT), TOTAL_TIMEOUT_MS);
    });
    return await Promise.race([timedOut, runChecks(origin, () => exited)]);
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

/**
 * @param {string} origin
 * @param {() => boolean} exited
 * @returns {Promise<string[]>}
 */
async function runChecks(origin, exited) {
  if (!(await waitUntilReady(origin, exited))) return ["server_not_ready"];
  /** @type {string[]} */
  const problems = [];
  for (const { label, path, status } of TARGETS) {
    // Twice, so that a nonce frozen into a prerendered page or reused across responses is seen.
    const first = await get(`${origin}${path}`);
    const second = await get(`${origin}${path}`);
    if (first === null || second === null) {
      problems.push(`${label}:body_too_large`);
      continue;
    }
    const found = new Set([
      ...checkPageResponse(first, { status }),
      ...checkPageResponse(second, { status }),
      ...checkNonceRotation([
        first.headers["content-security-policy"],
        second.headers["content-security-policy"],
      ]),
    ]);
    for (const problem of found) problems.push(`${label}:${problem}`);
  }
  // If the server died on the way, the answers may not have come from this build.
  if (exited()) problems.push("server_stopped");
  return problems;
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let problems;
  try {
    problems = await checkBuiltPage(root);
  } catch {
    // Never print exception text or a stack trace.
    problems = ["unexpected"];
  }
  if (problems.length > 0) {
    // biome-ignore lint/suspicious/noConsole: CI log of fixed problem words only; never the response body, header values, or exception text.
    console.error(`built page check failed: ${problems.join(", ")}`);
    process.exitCode = 1;
    return;
  }
  // biome-ignore lint/suspicious/noConsole: CI log of a fixed status line only.
  console.log("built page check passed");
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
