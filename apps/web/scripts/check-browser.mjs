// @ts-check
/**
 * Runs after `next build` in CI (docs/design.md 7.2, #406). It opens the built app in the Chrome
 * already installed on the machine and uses it as a person does: chooses a CSV, reads the result,
 * sees a failure, and clears the stored results. The unit tests draw each part to HTML and never
 * press anything, so a handler wired to the wrong part passed all of them.
 *
 * It looks at what is on the page, what is stored, and where the focus is. It does not compare
 * pictures. The numbers themselves are checked by the tests of `packages/core`.
 *
 * Synthetic CSV only. Output is fixed words only: never the page's text or exception text.
 * No dependencies: Node's standard library, and Chrome driven over its DevTools protocol.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MESSAGES } from "../src/client/messages.ts";
import { stop, withBuiltApp } from "./built-app.mjs";

/** `CHROME_PATH` wins; the others are where the CI runner and common Linux packages put it. */
const CHROME_PATHS = [
  process.env.CHROME_PATH,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];
const CHROME_READY_TIMEOUT_MS = 20_000;
/** How long one thing may take to appear on the page. */
const STEP_TIMEOUT_MS = 5_000;
const POLL_MS = 25;

const STORAGE_KEY = "sakuforge.results";
const HEADINGS = [
  ...Array(7).fill("銘柄"),
  ..."預り区分,保有株数,取得単価,現在値,現在値,評価損益,評価損益(%),買付金額,評価額".split(","),
  ..."前日終値,前日比,前日比(%),評価額前日比,予想PER(倍),実績PBR(倍)".split(","),
  ..."予想配当利回り(%),予想EPS,実績BPS,予想1株配当".split(","),
];

/**
 * A CSV of made-up holdings. The codes are in the synthetic stock master or in none.
 * @param {{ code: string, count: string, price: string }[]} holdings
 * @returns {string}
 */
function syntheticCsv(holdings) {
  const rows = holdings.map(({ code, count, price }) => {
    const cells = ["合成銘柄", "--", "--", "--", code, "--", "--", "合成区分"];
    cells.push(...Array(18).fill("1"));
    cells[8] = count;
    cells[10] = price;
    return cells.join(",");
  });
  return [HEADINGS.join(","), ...rows].join("\n");
}

const FILES = {
  // 9D9D is in no stock master, so the notice about unknown codes appears too.
  "first.csv": syntheticCsv([
    { code: "9A9A", count: "100", price: "1200" },
    { code: "9D9D", count: "5", price: "100" },
  ]),
  "second.csv": syntheticCsv([{ code: "9A9A", count: "7", price: "300" }]),
  "broken.csv": syntheticCsv([{ code: "9A9A", count: "x", price: "300" }]),
  "wrong-name.txt": syntheticCsv([{ code: "9A9A", count: "7", price: "300" }]),
};

/** A step that did not come true. The word is one of the fixed words of this file. */
class StepFailed extends Error {
  /** @param {string} word */
  constructor(word) {
    super(word);
    this.word = word;
  }
}

/**
 * One page of Chrome over the DevTools protocol.
 * @param {string} url The WebSocket address of the page.
 */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((done, reject) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", () => reject(new Error("no connection")), { once: true });
  });
  let lastId = 0;
  /** @type {Map<number, { done: (result: any) => void, reject: (error: Error) => void }>} */
  const waiting = new Map();
  /** @type {Map<string, (params: any) => void>} */
  const listeners = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.id === undefined) {
      listeners.get(message.method)?.(message.params);
      return;
    }
    const waiter = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error === undefined) waiter?.done(message.result);
    else waiter?.reject(new Error("command refused"));
  });
  socket.addEventListener("close", () => {
    for (const { reject } of waiting.values()) reject(new Error("connection closed"));
    waiting.clear();
  });

  /**
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @returns {Promise<any>}
   */
  function send(method, params = {}) {
    lastId += 1;
    const id = lastId;
    return new Promise((done, reject) => {
      waiting.set(id, { done, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /**
   * Runs a function in the page. It is sent as text, so it can use only its arguments.
   * @template {unknown[]} A
   * @template R
   * @param {(...args: A) => R} fn
   * @param {A} args
   * @returns {Promise<Awaited<R>>}
   */
  async function run(fn, ...args) {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails !== undefined) throw new Error("page threw");
    return result.value;
  }

  return {
    send,
    run,
    /** @param {string} method @param {(params: any) => void} listener */
    on: (method, listener) => listeners.set(method, listener),
    close: () => socket.close(),
  };
}

/** @typedef {Awaited<ReturnType<typeof connect>>} Page */

/**
 * Starts Chrome and gives its first page to `use`.
 * @param {string} chrome
 * @param {string} work A directory of this run, for the profile.
 * @param {(page: Page) => Promise<string[]>} use
 * @returns {Promise<string[]>}
 */
async function withChrome(chrome, work, use) {
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${join(work, "profile")}`,
      "--no-first-run",
      "--disable-background-networking",
      // Chrome refuses to start as root with its sandbox. It opens only the app of this build.
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const kill = () => child.kill("SIGKILL");
  process.once("exit", kill);
  try {
    /** @type {string | null} */
    const browserUrl = await new Promise((done) => {
      const giveUp = setTimeout(() => done(null), CHROME_READY_TIMEOUT_MS);
      let text = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (part) => {
        // Read to the end, so that Chrome never waits for a full pipe, but keep only the start.
        if (text.length < 65_536) text += part;
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(text);
        if (match?.[1] === undefined) return;
        clearTimeout(giveUp);
        done(match[1]);
      });
      child.once("error", () => done(null));
      child.once("exit", () => done(null));
    });
    if (browserUrl === null) return ["browser_not_ready"];
    const response = await fetch(`http://${new URL(browserUrl).host}/json/list`);
    /** @type {{ type: string, webSocketDebuggerUrl: string }[]} */
    const targets = await response.json();
    const target = targets.find(({ type }) => type === "page");
    if (target === undefined) return ["browser_not_ready"];
    const page = await connect(target.webSocketDebuggerUrl);
    try {
      return await use(page);
    } finally {
      page.close();
    }
  } finally {
    process.off("exit", kill);
    await stop(child);
  }
}

/** What the page shows, as one value to compare. Runs in the page. */
function readPage() {
  const text = (/** @type {string} */ selector) =>
    document.querySelector(selector)?.textContent ?? null;
  const active = document.activeElement;
  return {
    empty: document.querySelector(".empty") !== null,
    leftover: document.querySelector(".leftover") !== null,
    sending: text(".sending") !== null,
    inputDisabled: document.querySelector(".file-input")?.getAttribute("aria-disabled") === "true",
    announcement: text(".announcement"),
    total: text(".figures")?.match(/[0-9,]+円/)?.[0] ?? null,
    alert: text('.notice[role="alert"] .notice-title'),
    statuses: document.querySelectorAll('.notice[role="status"]').length,
    axis: text('.toggle [aria-pressed="true"]'),
    focusOnInput: active?.matches(".file-input") ?? false,
  };
}

/**
 * The steps, in the order a person takes them. Each waits until the page is as expected.
 * @param {Page} page
 * @param {string} origin
 * @param {string} work Where the CSV files of this run are.
 * @returns {Promise<string[]>}
 */
async function runSteps(page, origin, work) {
  const seen = { errors: 0, requests: 0, dialogs: 0, acceptDialog: true };
  /** @type {"pass" | "hold" | "fail"} */
  let network = "pass";
  /** @type {string | null} */
  let held = null;
  page.on("Runtime.exceptionThrown", () => {
    seen.errors += 1;
  });
  // Errors of the browser itself: a script or a style the policy blocked, a file not found. The
  // request that is made to fail below is one too, so what is about the API is left to the steps.
  page.on("Log.entryAdded", ({ entry }) => {
    if (entry.level === "error" && !entry.url?.endsWith("/api/inspect")) seen.errors += 1;
  });
  page.on("Runtime.consoleAPICalled", ({ type }) => {
    if (type === "error") seen.errors += 1;
  });
  page.on("Page.javascriptDialogOpening", () => {
    seen.dialogs += 1;
    page.send("Page.handleJavaScriptDialog", { accept: seen.acceptDialog }).catch(() => {});
  });
  page.on("Fetch.requestPaused", ({ requestId }) => {
    seen.requests += 1;
    if (network === "hold") held = requestId;
    else if (network === "fail") {
      page.send("Fetch.failRequest", { requestId, errorReason: "ConnectionReset" }).catch(() => {});
    } else page.send("Fetch.continueRequest", { requestId }).catch(() => {});
  });
  for (const domain of ["Runtime", "Log", "Page", "DOM"]) await page.send(`${domain}.enable`);
  // The page counts as the window in use, whatever else is on the machine: `:focus` needs it.
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/inspect" }] });

  /**
   * @param {string} word The word to report when it does not come true.
   * @param {Partial<ReturnType<typeof readPage>>} expected
   */
  async function expectPage(word, expected) {
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    for (;;) {
      const actual = await page.run(readPage).catch(() => null);
      const entries = /** @type {[keyof ReturnType<typeof readPage>, unknown][]} */ (
        Object.entries(expected)
      );
      if (actual !== null && entries.every(([key, value]) => actual[key] === value)) return;
      if (Date.now() > deadline) throw new StepFailed(word);
      await new Promise((done) => setTimeout(done, POLL_MS));
    }
  }

  /**
   * @param {string} word The word to report when it does not come true.
   * @param {() => boolean} isTrue
   */
  async function until(word, isTrue) {
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    while (!isTrue()) {
      if (Date.now() > deadline) throw new StepFailed(word);
      await new Promise((done) => setTimeout(done, POLL_MS));
    }
  }

  /** @param {keyof typeof FILES} name */
  async function choose(name) {
    // The keyboard goes to the input first, as it does when a person picks the file with it.
    await page.run(() => document.querySelector(/** @type {"input"} */ (".file-input"))?.focus());
    const { root } = await page.send("DOM.getDocument");
    const { nodeId } = await page.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: ".file-input",
    });
    await page.send("DOM.setFileInputFiles", { nodeId, files: [join(work, name)] });
  }

  /**
   * Moves the focus to a button and presses Enter, as a real key.
   * @param {string} selector
   * @param {string} [label] The text of the button, when the selector finds more than one.
   */
  async function press(selector, label) {
    const found = await page.run(
      (css, text) => {
        const buttons = [...document.querySelectorAll(/** @type {"button"} */ (css))];
        const button = buttons.find(
          (candidate) => text === null || candidate.textContent?.trim() === text,
        );
        button?.focus();
        return button !== undefined && button === document.activeElement;
      },
      selector,
      label ?? null,
    );
    if (!found) throw new StepFailed("button_not_found");
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  }

  const storedResults = () =>
    page.run((key) => {
      const text = localStorage.getItem(key);
      return text === null ? 0 : JSON.parse(text).length;
    }, STORAGE_KEY);
  const clearButton = "保存した結果を消す";
  const FIRST = "120,500円";
  const SECOND = "2,100円";

  await page.send("Page.navigate", { url: `${origin}/` });
  await expectPage("empty_not_shown", { empty: true, total: null, announcement: "" });

  // The first import, held on the way to see the screen while it is sending.
  network = "hold";
  await choose("first.csv");
  await expectPage("sending_not_shown", { sending: true, inputDisabled: true, empty: true });
  await until("request_not_sent", () => held !== null);
  // Another file while one is on the way is dropped: one request, and the first result comes.
  await choose("second.csv");
  await expectPage("sending_not_shown", { sending: true });
  network = "pass";
  await page.send("Fetch.continueRequest", { requestId: held });
  await expectPage("result_not_shown", { total: FIRST, empty: false, sending: false });
  if (seen.requests !== 1) throw new StepFailed("second_request_sent");
  await expectPage("unknown_codes_not_shown", { statuses: 1, alert: null });
  await expectPage("import_not_announced", { announcement: MESSAGES.imported });
  await expectPage("focus_lost_after_import", { focusOnInput: true });

  await press(".toggle button", "33 業種");
  await expectPage("axis_not_changed", { axis: "33 業種" });
  await press(".notice-close");
  await expectPage("notice_not_closed", { statuses: 0, total: FIRST });

  // What fails leaves the result on the page, says so, and is not announced as an import.
  await choose("broken.csv");
  await expectPage("findings_not_shown", {
    alert: MESSAGES.inspectionFailed,
    total: FIRST,
    announcement: "",
  });
  await choose("wrong-name.txt");
  await expectPage("file_name_not_refused", {
    alert: MESSAGES.fileName,
    total: FIRST,
    sending: false,
  });
  network = "fail";
  await choose("second.csv");
  await expectPage("network_failure_not_shown", {
    alert: MESSAGES.network,
    total: FIRST,
    sending: false,
  });
  network = "pass";
  if ((await storedResults()) !== 1) throw new StepFailed("failure_stored");

  await choose("second.csv");
  await expectPage("second_result_not_shown", {
    total: SECOND,
    alert: null,
    announcement: MESSAGES.imported,
    axis: "33 業種",
  });
  await page.send("Page.reload");
  await expectPage("result_not_restored", { total: SECOND, announcement: "", axis: "17 業種" });

  seen.acceptDialog = false;
  await press(".header button", clearButton);
  await until("clear_not_confirmed", () => seen.dialogs === 1);
  // Nothing should change here, so give a wrong change the time to be drawn before looking.
  await page.run(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await expectPage("result_lost_on_cancel", { total: SECOND, alert: null, focusOnInput: false });
  if ((await storedResults()) === 0) throw new StepFailed("result_lost_on_cancel");
  seen.acceptDialog = true;
  await press(".header button", clearButton);
  await expectPage("result_not_cleared", { empty: true, total: null, leftover: false });
  await expectPage("focus_lost_after_clear", { focusOnInput: true });
  if ((await storedResults()) !== 0) throw new StepFailed("stored_result_not_cleared");

  // Something kept by another version: it cannot be shown, and can still be cleared.
  await page.run((key) => localStorage.setItem(key, '[{"schemaVersion":0}]'), STORAGE_KEY);
  await page.send("Page.reload");
  await expectPage("leftover_not_shown", { empty: true, leftover: true });
  await press(".leftover button", clearButton);
  await expectPage("leftover_not_cleared", { empty: true, leftover: false });
  await expectPage("focus_lost_after_leftover", { focusOnInput: true });

  return seen.errors === 0 ? [] : ["browser_error_reported"];
}

/**
 * @param {string} root The directory of `apps/web`.
 * @returns {Promise<string[]>} The problems; empty when every step came true.
 */
async function checkBrowser(root) {
  const chrome = CHROME_PATHS.find((path) => path !== undefined && existsSync(path));
  if (chrome === undefined) return ["browser_missing"];
  const work = mkdtempSync(join(tmpdir(), "sakuforge-browser-"));
  try {
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(work, name), text);
    return await withBuiltApp(root, (origin) =>
      withChrome(chrome, work, async (page) => {
        try {
          return await runSteps(page, origin, work);
        } catch (error) {
          return [error instanceof StepFailed ? error.word : "browser_failed"];
        }
      }),
    );
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let problems;
  try {
    problems = await checkBrowser(root);
  } catch {
    // Never print exception text or a stack trace.
    problems = ["unexpected"];
  }
  if (problems.length > 0) {
    // biome-ignore lint/suspicious/noConsole: CI log of fixed problem words only; never the page's text or exception text.
    console.error(`browser check failed: ${problems.join(", ")}`);
    // Ends here, not when nothing is left to wait for: after `timed_out`, a Chrome that stopped
    // answering would keep this process alive until CI gives up (#412). `withChrome` kills it on exit.
    process.exit(1);
  }
  // biome-ignore lint/suspicious/noConsole: CI log of a fixed status line only.
  console.log("browser check passed");
}

await main();
