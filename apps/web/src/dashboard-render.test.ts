/**
 * Draws the whole Dashboard in each state and compares the HTML with the expected files in
 * `__snapshots__/` (#359, the decision in #349). The aim is to see that moving code between the
 * screen's files (#350 to #355) does not change what the screen puts out: texts, figures,
 * attributes, arc lengths and colours.
 *
 * The expected files do not show where a text of an element is split into several text nodes
 * (a text and an expression side by side in JSX). Joining them into one string leaves the text
 * as it is and still changes the width of a line in a browser by a part of a pixel (#353). The
 * tests at the end of this file see the splits, in the marks `renderToString` puts between them.
 *
 * What it does not see: anything after a click, effects (the stored results are read in an
 * effect, so the guide for unreadable stored data never appears here), and the style sheet. It
 * draws the Dashboard only: the screens outside it (`render-failed.tsx`, `app/not-found.tsx`) are
 * not drawn. Those are compared in a browser for each pull request that moves code.
 *
 * The expected files need the owner's approval (`.github/approval-paths`). Do not edit them by
 * hand: they are compared to the last line break. To update them after an intended change, run
 * `pnpm exec vitest run -u apps/web/src/dashboard-render.test.ts` and read the difference. With
 * `CI` set, a missing expected file fails instead of being written.
 *
 * The `id` of the file input is a value of `useId`, which depends on where the hook is called in
 * the tree of components and on the version of React. When only that value changes, check that
 * the `for` of the label carries the same value, and update the expected files.
 */
import { existsSync, readdirSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { type InspectResponse, parseInspectResponse } from "./client/api-response";
import { Dashboard } from "./client/dashboard";
import { MESSAGES } from "./client/messages";
import { SOURCE_URL } from "./client/navigation";
import { INITIAL_STATE, reduce, type State } from "./client/screen-state";
import { saveResult } from "./client/storage";
import {
  aggregated,
  aggregatedNotComputable,
  aggregatedWithManySectors,
  aggregatedWithSingleDividend,
  aggregatedWithUnknownCodes,
  inspectionFailed,
  inspectionFailedWithManyFindings,
  stockMaster,
  unformattableAmounts,
} from "./client/test-data";

// The header shows the time of the import in the local time zone. It is fixed before anything
// reads the clock, so that the expected files do not depend on the machine. This works only in
// the forks pool (the default): in a worker thread `process.env` is a copy and the time zone does
// not change. The first test below fails in that case.
const shownState = vi.hoisted(() => {
  process.env.TZ = "Asia/Tokyo";
  return { current: undefined as unknown };
});

// Only INITIAL_STATE is replaced: the Dashboard starts from the state under test, and everything
// else in the module, `reduce` included, is the real one.
vi.mock("./client/screen-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./client/screen-state")>();
  return {
    ...actual,
    get INITIAL_STATE(): State {
      return (shownState.current as State | undefined) ?? actual.INITIAL_STATE;
    },
  };
});

afterEach(() => {
  shownState.current = undefined;
});

// `react-dom` ships no types and `@types/react-dom` is not a dependency, so the module is read
// through a path the compiler does not resolve and is given the one type used here.
const { renderToStaticMarkup, renderToString } = (await import("react-dom/server" as string)) as {
  renderToStaticMarkup: (element: ReactElement) => string;
  renderToString: (element: ReactElement) => string;
};

/** 15:30 UTC is 0:30 on the next day in Tokyo, so a wrong time zone changes the date too. */
const SAVED_AT = "2026-11-12T15:30:00.000Z";

function response(body: unknown): InspectResponse {
  const parsed = parseInspectResponse(body);
  if (parsed === null) throw new Error("合成テストデータが不正です");
  return parsed;
}

/** The state after the API answered, as the Dashboard dispatches it. */
function finished(state: State, answer: InspectResponse, saveOk = true): State {
  const outcome = { kind: "response", response: answer } as const;
  if (answer.result !== "aggregated") return reduce(state, { type: "finished", outcome });
  // The time of an import is not a parameter of storage.ts (#350): the clock is set for the call.
  vi.useFakeTimers({ toFake: ["Date"] });
  let entry: ReturnType<typeof saveResult>["entry"];
  try {
    vi.setSystemTime(new Date(SAVED_AT));
    entry = saveResult(answer, {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    }).entry;
  } finally {
    vi.useRealTimers();
  }
  const saved = { entry, ok: saveOk };
  return reduce(state, { type: "finished", outcome, saved });
}

/** An answer with amounts the screen cannot format; the reader of responses would refuse them. */
function withUnformattableAmounts(): InspectResponse {
  const answer = response(aggregated());
  if (answer.result !== "aggregated") throw new Error("合成テストデータが不正です");
  return { ...answer, aggregation: { ...answer.aggregation, ...unformattableAmounts } };
}

/** The body with another date of the stock master. The shared one has a month of two digits. */
function asOf(body: Record<string, unknown>, date: string): Record<string, unknown> {
  return { ...body, stockMaster: { ...stockMaster, asOf: date } };
}

// Nothing is set yet, so this INITIAL_STATE is the real one.
const EMPTY = reduce(INITIAL_STATE, { type: "restored", stored: null });
const SHOWN = finished(EMPTY, response(aggregated()));

/**
 * The states to draw, by the name of the expected file. `undefined` leaves the real
 * INITIAL_STATE in place. Every other state is reached with the real `reduce`.
 */
const STATES: Readonly<Record<string, State | undefined>> = {
  initial: undefined,
  empty: EMPTY,
  "result-dividend-range": SHOWN,
  "result-dividend-single": finished(EMPTY, response(aggregatedWithSingleDividend())),
  "result-many-sectors-other": finished(EMPTY, response(aggregatedWithManySectors())),
  "result-unknown-codes": finished(EMPTY, response(aggregatedWithUnknownCodes())),
  "result-amount-dash": finished(EMPTY, withUnformattableAmounts()),
  "result-not-computable": finished(EMPTY, response(aggregatedNotComputable())),
  // The bar list has no line about unknown stock codes when there is no composition to show.
  "result-not-computable-unknown-codes": finished(
    EMPTY,
    response({
      ...aggregatedNotComputable(),
      inspection: aggregatedWithUnknownCodes().inspection,
    }),
  ),
  // Months of one digit: January in the notice here, September in the header further down.
  "inspection-failed": finished(
    EMPTY,
    response(asOf(inspectionFailedWithManyFindings(), "2027-01-31")),
  ),
  // Nothing left out and no finding from the stock master: neither of the two last lines.
  "inspection-failed-one-finding": finished(EMPTY, response(inspectionFailed())),
  "notice-message": reduce(EMPTY, { type: "stopped", text: MESSAGES.fileName }),
  "result-storage-failed": finished(EMPTY, response(aggregated()), false),
  // Two notices in the order of `reduce`, with a single unknown stock code.
  "result-two-notices": finished(
    EMPTY,
    response(asOf(aggregatedWithUnknownCodes(["9D9D"]), "2026-09-30")),
    false,
  ),
  "sending-empty": reduce(EMPTY, { type: "started" }),
  "sending-with-result": reduce(SHOWN, { type: "started" }),
};

function render(state: State | undefined): string {
  shownState.current = state;
  return renderToStaticMarkup(createElement(Dashboard));
}

/** One element per line, so that a difference in the expected file points at one element. */
function readable(html: string): string {
  return `${html.replaceAll("><", ">\n<")}\n`;
}

/** The text as React writes it into HTML. */
function escaped(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

function count(html: string, part: string): number {
  return html.split(part).length - 1;
}

function footerOf(html: string): string {
  const start = html.indexOf('<footer class="footer">');
  const end = html.indexOf("</footer>", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

test("タイムゾーンは Asia/Tokyo に固定している（取り込みの時刻の表示が、動かす場所で変わらない）", () => {
  expect(process.env.TZ).toBe("Asia/Tokyo");
  expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("Asia/Tokyo");
  expect(new Date(SAVED_AT).getTimezoneOffset()).toBe(-540);
  expect(new Date(SAVED_AT).getDate()).toBe(13);
});

test.each(Object.keys(STATES))("画面の HTML は期待値のファイルと同じ：%s", async (name) => {
  const html = render(STATES[name]);
  await expect(readable(html)).toMatchFileSnapshot(`./__snapshots__/${name}.html`);
});

// A missing file is caught by the comparison above (with `CI` set); this catches a file left
// behind after a state was renamed or removed. Only `.html` names are looked at, so that files
// git ignores (`.DS_Store`, the backup files of editors) do not fail it on one machine only.
test("期待値のファイルに、描く状態に無い余りが無い", () => {
  const directory = new URL("./__snapshots__/", import.meta.url);
  const files = existsSync(directory) ? readdirSync(directory) : [];
  const expected = Object.keys(STATES).map((name) => `${name}.html`);
  const left = files.filter((file) => file.endsWith(".html") && !expected.includes(file));
  expect(left).toEqual([]);
});

test.each(Object.keys(STATES))(
  "免責、サーバーのログの説明、連絡先、ソースの場所は、noscript の外にどの状態でもある：%s",
  (name) => {
    const html = render(STATES[name]);
    const noScript = `<noscript><p class="notice notice-title">${escaped(MESSAGES.noScript)}</p></noscript>`;
    expect(count(html, "<noscript>")).toBe(1);
    expect(count(html, noScript)).toBe(1);
    const footer = footerOf(html.replace(noScript, ""));
    expect(footer).not.toContain("noscript");
    for (const line of [
      escaped(MESSAGES.disclaimer),
      `<p>${escaped(MESSAGES.serverLogs)}</p>`,
      `<p>${escaped(MESSAGES.contact)}</p>`,
      `<a href="${escaped(SOURCE_URL)}">${escaped(MESSAGES.sourceCode)}</a>`,
    ]) {
      expect(count(footer, line), line).toBe(1);
    }
  },
);

test.each(Object.keys(STATES))(
  "保存の注記は、結果があるときだけフッターに出る。最初の描画には入らない：%s",
  (name) => {
    const state = STATES[name];
    const html = render(state);
    const note = escaped(MESSAGES.storageNote);
    const hasResult = state !== undefined && state.result !== null;
    expect(count(footerOf(html), note)).toBe(hasResult ? 1 : 0);
    // Without a result the note is part of the empty guide, which the first render leaves out.
    const inGuide = state?.loaded === true && state.result === null;
    expect(count(html, note)).toBe(hasResult || inGuide ? 1 : 0);
    expect(count(html, escaped(MESSAGES.emptyHeading))).toBe(inGuide ? 1 : 0);
  },
);

test("描く状態は、名前のとおりの状態になっている", () => {
  expect(INITIAL_STATE).toEqual({
    loaded: false,
    result: null,
    sending: false,
    imported: false,
    notices: [],
    lastNoticeId: 0,
  });
  expect(EMPTY).toMatchObject({ loaded: true, result: null, sending: false, notices: [] });
  for (const name of Object.keys(STATES).filter((key) => key.startsWith("result-"))) {
    expect(STATES[name]?.result, name).not.toBeNull();
  }
  expect(STATES["result-unknown-codes"]?.notices.map(({ kind }) => kind)).toEqual([
    "unknown_codes",
  ]);
  expect(STATES["result-storage-failed"]?.notices).toEqual([
    { kind: "message", text: MESSAGES.storageFailed, id: 1 },
  ]);
  expect(STATES["result-two-notices"]?.notices.map(({ kind }) => kind)).toEqual([
    "unknown_codes",
    "message",
  ]);
  expect(STATES["result-two-notices"]?.result).toMatchObject({
    unknownCount: 1,
    stockMaster: { asOf: "2026-09-30" },
  });
  expect(STATES["result-not-computable-unknown-codes"]?.result).toMatchObject({
    unknownCount: 3,
    aggregation: { sector17: { status: "not_computable" }, sector33: { status: "not_computable" } },
  });
  expect(STATES["inspection-failed"]?.notices).toMatchObject([
    {
      kind: "inspection_failed",
      omitted: 1,
      stockMaster: { source: "合成データ", asOf: "2027-01-31" },
    },
  ]);
  expect(STATES["inspection-failed"]?.result).toBeNull();
  expect(STATES["inspection-failed-one-finding"]?.notices).toMatchObject([
    { kind: "inspection_failed", omitted: 0, stockMaster: null },
  ]);
  expect(STATES["inspection-failed-one-finding"]?.result).toBeNull();
  expect(STATES["sending-empty"]).toMatchObject({ sending: true, result: null });
  expect(STATES["sending-with-result"]?.sending).toBe(true);
  expect(STATES["sending-with-result"]?.result).not.toBeNull();
});

// A disabled input loses the focus, and it does not come back when the import ends (#221). That
// the focus stays is seen in a browser only; `client/dashboard.test.ts` keeps the code of it.
test("送信中のファイルの input は disabled にせず、aria-disabled で伝える", () => {
  const input = (name: string) => render(STATES[name]).match(/<input [^>]*>/)?.[0];
  for (const name of ["sending-empty", "sending-with-result"]) {
    expect(input(name), name).toMatch(/ aria-disabled="true"/);
    expect(input(name), name).not.toMatch(/ disabled=/);
  }
  for (const name of ["empty", "result-dividend-range"]) {
    expect(input(name), name).toMatch(/^<input /);
    expect(input(name), name).not.toMatch(/disabled/);
  }
});

// ---------------------------------------------------------------------------------------------
// Where the texts are split (#353, #354)
// ---------------------------------------------------------------------------------------------

/** What `renderToString` puts between two text nodes that follow each other in one element. */
const SPLIT = "<!-- -->";

function renderWithSplits(state: State | undefined): string {
  shownState.current = state;
  return renderToString(createElement(Dashboard));
}

/** The texts of the elements that hold more than one text node, in the order of the page. */
function splitTexts(html: string): string[] {
  return [...html.matchAll(/>([^<>]*(?:<!-- -->[^<>]*)+)</g)].map(([, text = ""]) => text);
}

// The marks are the only difference: without them the HTML is the one of the expected files.
test.each(Object.keys(STATES))("文字の区切りの印を除くと、期待値と同じ HTML になる：%s", (name) => {
  expect(renderWithSplits(STATES[name]).replaceAll(SPLIT, "")).toBe(render(STATES[name]));
});

// The number of splits in each state, as on main before #354. A text and an expression that are
// joined into one string, or one string that is taken apart, change the number. The footer has
// one in every state (`footer.test.ts` looks at its lines).
const SPLIT_COUNTS: Readonly<Record<string, number>> = {
  initial: 1,
  empty: 1,
  "result-dividend-range": 14,
  "result-dividend-single": 13,
  "result-many-sectors-other": 36,
  "result-unknown-codes": 16,
  "result-amount-dash": 12,
  "result-not-computable": 8,
  "result-not-computable-unknown-codes": 10,
  "inspection-failed": 9,
  "inspection-failed-one-finding": 3,
  "notice-message": 1,
  "result-storage-failed": 14,
  "result-two-notices": 16,
  "sending-empty": 1,
  "sending-with-result": 14,
};

test.each(Object.keys(STATES))("文字の区切りの数は、状態ごとに決まった数のまま：%s", (name) => {
  expect(Object.keys(SPLIT_COUNTS).sort()).toEqual(Object.keys(STATES).sort());
  expect(count(renderWithSplits(STATES[name]), SPLIT)).toBe(SPLIT_COUNTS[name]);
});

const FOOTER_SPLIT = `${escaped(MESSAGES.disclaimer)}${SPLIT} `;
const HEADER_SPLIT = `2026年11月13日 0:30${SPLIT} 取り込み ・ 出典：${SPLIT}合成データ${SPLIT}（${SPLIT}2026年10月末時点${SPLIT}）`;

test("数字の入る行の文字の区切りは、位置も変わらない（配当が範囲、未分類あり）", () => {
  expect(splitTexts(renderWithSplits(STATES["result-dividend-range"]))).toEqual([
    HEADER_SPLIT,
    `保有株数 × 現在値の合計（${SPLIT}3${SPLIT} 行）`,
    ` 〜 ${SPLIT}5,011`,
    // The list of the chart, then the list of every sector (the sector without holdings too).
    `93.68${SPLIT}%`,
    `6.32${SPLIT}%`,
    `93.68${SPLIT}%`,
    `6.32${SPLIT}%`,
    `0.00${SPLIT}%`,
    FOOTER_SPLIT,
  ]);
});

test("配当が 1 値のときは「〜」の区切りが無く、「その他」の行も構成比と「%」に分かれる", () => {
  const single = splitTexts(renderWithSplits(STATES["result-dividend-single"]));
  expect(single).toHaveLength(8);
  expect(single.filter((text) => text.includes("〜"))).toEqual([]);
  const html = renderWithSplits(STATES["result-many-sectors-other"]);
  expect(html).toContain(`<span class="history-percent">6.00${SPLIT}%</span>`);
  expect(html).toContain(`保有株数 × 現在値の合計（${SPLIT}14${SPLIT} 行）`);
  // Eight coloured rows and the rest in the chart's list, then every sector of the 17 axis.
  expect(splitTexts(html).filter((text) => text.endsWith(`${SPLIT}%`))).toHaveLength(9 + 18);
});

test("お知らせの帯の文字の区切りは、位置も変わらない（未知コードの件数、所見の行、出典）", () => {
  expect(renderWithSplits(STATES["result-unknown-codes"])).toContain(
    `<summary>該当する証券コード（${SPLIT}3${SPLIT} 件）</summary>`,
  );
  expect(splitTexts(renderWithSplits(STATES["inspection-failed"]))).toEqual([
    `（${SPLIT}2、7${SPLIT} 行目）`,
    `（${SPLIT}4、12${SPLIT} 行目）`,
    `出典：${SPLIT}合成データ${SPLIT}（${SPLIT}2027年1月末時点${SPLIT}）`,
    FOOTER_SPLIT,
  ]);
});
