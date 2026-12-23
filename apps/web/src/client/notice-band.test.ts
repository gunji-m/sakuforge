/**
 * `notice-band.tsx` draws the band of one notice (docs/design.md 2.1 and 6.5, #355). These tests
 * draw the part directly with the bundle `noticeView` makes (`screen-state.ts`): what the bundle
 * carries comes out as it is, a line that is null is not drawn, and the texts are split where
 * they were before the part was taken out of `dashboard.tsx`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { expect, test, vi } from "vitest";
import { parseInspectResponse } from "./api-response";
import { MESSAGES, omittedFindings } from "./messages";
import { NoticeBand } from "./notice-band";
import { type Notice, type NoticeView, noticeView } from "./screen-state";
import { inspectionFailedWithManyFindings } from "./test-data";

// `react-dom` ships no types and `@types/react-dom` is not a dependency, so the module is read
// the same way as in `../dashboard-render.test.ts`.
const { renderToStaticMarkup, renderToString } = (await import("react-dom/server" as string)) as {
  renderToStaticMarkup: (element: ReactElement) => string;
  renderToString: (element: ReactElement) => string;
};

const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function read(path: string): string {
  return readFileSync(join(WEB_ROOT, path), "utf8");
}

/** The source without its comments, so that a word in a comment is not read as code. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** The band with its props written out, so that the types see each one. */
function band(props: Parameters<typeof NoticeBand>[0]): ReactElement {
  return createElement(NoticeBand, props);
}

function html(notice: NoticeView): string {
  return renderToStaticMarkup(band({ notice, onClose: () => {} }));
}

function withSplits(notice: NoticeView): string {
  return renderToString(band({ notice, onClose: () => {} }));
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** As `../dashboard-render.test.ts` writes its expected files: one element per line. */
function readable(text: string): string {
  return text.replaceAll("><", ">\n<");
}

/** The bands in an expected file of the whole screen, in the order of the page. */
function expectedBands(name: string): string[] {
  const file = read(`src/__snapshots__/${name}.html`);
  return [...file.matchAll(/<section class="notice"[\s\S]*?<\/section>/g)].map(([text]) => text);
}

const CLOSE = '<button type="button" class="notice-close" aria-label="閉じる">×</button>';

function wrapped(role: string, body: string): string {
  return `<section class="notice" role="${role}"><div class="notice-body">${body}</div>${CLOSE}</section>`;
}

const FAILED: Extract<NoticeView, { kind: "inspection_failed" }> = {
  kind: "inspection_failed",
  title: "合成の題",
  findings: [
    { code: "a_code", message: "合成の文言 A", rows: "2、7" },
    { code: "b_code", message: "合成の文言 B", rows: null },
  ],
  omitted: "合成の省いた件数の文",
  source: ["合成1", "合成2", "合成3"],
};

const UNKNOWN: Extract<NoticeView, { kind: "unknown_codes" }> = {
  kind: "unknown_codes",
  text: "合成の注意の文言",
  count: 3,
  codes: "9D9D、9E9E、9F9F",
};

test("文言だけの通知は、題の 1 行と閉じるボタンだけの帯になる（role は alert）", () => {
  expect(html({ kind: "message", text: "合成の文言" })).toBe(
    wrapped("alert", '<p class="notice-title">合成の文言</p>'),
  );
});

test("取り込めなかった通知は、題、所見の行、省いた件数の文、出典の行を、束のとおりに出す", () => {
  expect(html(FAILED)).toBe(
    wrapped(
      "alert",
      [
        '<p class="notice-title">合成の題</p>',
        '<ul class="notice-list">',
        '<li>合成の文言 A<span class="notice-rows">（2、7 行目）</span></li>',
        "<li>合成の文言 B</li>",
        "</ul>",
        '<p class="notice-rows">合成の省いた件数の文</p>',
        '<p class="notice-rows">合成1合成2合成3</p>',
      ].join(""),
    ),
  );
});

test("null の行は出ない（所見の行の場所、省いた件数の文、出典の行は、それぞれ別に消える）", () => {
  const full = html(FAILED);
  expect(html({ ...FAILED, omitted: null })).toBe(
    full.replace('<p class="notice-rows">合成の省いた件数の文</p>', ""),
  );
  expect(html({ ...FAILED, source: null })).toBe(
    full.replace('<p class="notice-rows">合成1合成2合成3</p>', ""),
  );
  const bare = html({ ...FAILED, omitted: null, source: null });
  expect(count(bare, '<p class="notice-rows">')).toBe(0);
  expect(count(bare, "<p")).toBe(1);
  // A line of a finding without rows has no brackets and no element for them.
  expect(count(full, '<span class="notice-rows">')).toBe(1);
  expect(count(full, "行目")).toBe(1);
  const noRows = html({
    ...FAILED,
    findings: FAILED.findings.map((line) => ({ ...line, rows: null })),
  });
  expect(noRows).not.toMatch(/<span|行目|（/);
  // No findings at all still leaves the list in place, as before #355.
  expect(html({ ...FAILED, findings: [] })).toContain(
    '<p class="notice-title">合成の題</p><ul class="notice-list"></ul>',
  );
});

test("束の値は、そのまま出る（空の文字も、0 件も、部品は選び直さない）", () => {
  // An empty text is a text, not null: the line is drawn. Only null leaves a line out.
  const empty = html({
    ...FAILED,
    findings: [{ code: "a_code", message: "", rows: "" }],
    omitted: "",
    source: [],
  });
  expect(empty).toContain('<li><span class="notice-rows">（ 行目）</span></li>');
  expect(count(empty, '<p class="notice-rows"></p>')).toBe(2);
  expect(html({ ...UNKNOWN, count: 0, codes: "" })).toContain(
    '<details><summary>該当する証券コード（0 件）</summary><p class="notice-codes"></p></details>',
  );
  // The count is the number of the bundle, whatever the list of codes says.
  expect(html({ ...UNKNOWN, count: 99 })).toContain("該当する証券コード（99 件）");
  // The title of each kind is the text of the bundle, and no fixed text of the screen is added.
  expect(html(FAILED)).not.toContain(MESSAGES.inspectionFailed);
  expect(html({ ...FAILED, title: "<b>合成</b>" })).toContain(
    '<p class="notice-title">&lt;b&gt;合成&lt;/b&gt;</p>',
  );
});

test("未知コードの通知は、注意の文、件数、コードの並びを出し、role は status になる", () => {
  expect(html(UNKNOWN)).toBe(
    wrapped(
      "status",
      [
        '<p class="notice-title">合成の注意の文言</p>',
        "<details><summary>該当する証券コード（3 件）</summary>",
        '<p class="notice-codes">9D9D、9E9E、9F9F</p></details>',
      ].join(""),
    ),
  );
  // The list of codes starts closed: the element carries no `open`.
  expect(html(UNKNOWN)).not.toMatch(/<details[^>]+>/);
});

test("通知の種類ごとに、ほかの種類の行は出ない", () => {
  const message = html({ kind: "message", text: "合成の文言" });
  expect(message).not.toMatch(/<ul|<details|notice-rows|notice-codes/);
  expect(html(FAILED)).not.toMatch(/<details|notice-codes|該当する証券コード/);
  expect(html(UNKNOWN)).not.toMatch(/<ul|notice-rows|notice-list/);
  for (const notice of [{ kind: "message", text: "x" } as const, FAILED, UNKNOWN]) {
    const text = html(notice);
    expect(count(text, '<p class="notice-title">'), notice.kind).toBe(1);
    expect(count(text, CLOSE), notice.kind).toBe(1);
    expect(text.endsWith(`</div>${CLOSE}</section>`), notice.kind).toBe(true);
  }
});

test("文字のつなぎ目の印は、所見の行の前後、出典の文字のあいだ、件数の前後にある", () => {
  const failed = withSplits(FAILED);
  expect(failed.replaceAll("<!-- -->", "")).toBe(html(FAILED));
  expect(failed).toContain('<span class="notice-rows">（<!-- -->2、7<!-- --> 行目）</span>');
  // The pieces of the source line stay apart: one piece of text each, as `sourceLine` returns them.
  expect(failed).toContain('<p class="notice-rows">合成1<!-- -->合成2<!-- -->合成3</p>');
  // The message of a finding, the title and the line about omitted findings are one text each.
  expect(failed).toContain("<li>合成の文言 B</li>");
  expect(failed).toContain('<p class="notice-rows">合成の省いた件数の文</p>');
  expect(count(failed, "<!-- -->")).toBe(4);
  const unknown = withSplits(UNKNOWN);
  expect(unknown).toContain("<summary>該当する証券コード（<!-- -->3<!-- --> 件）</summary>");
  expect(unknown).toContain('<p class="notice-codes">9D9D、9E9E、9F9F</p>');
  expect(count(unknown, "<!-- -->")).toBe(2);
  expect(count(withSplits({ kind: "message", text: "合成の文言" }), "<!-- -->")).toBe(0);
});

test("閉じるボタンを押すと、渡した関数が 1 回呼ばれる。描くだけでは呼ばれない", () => {
  const onClose = vi.fn();
  renderToStaticMarkup(band({ notice: UNKNOWN, onClose }));
  expect(onClose).not.toHaveBeenCalled();
  // The part uses no hook, so it can be called as a function to reach the handler of the button.
  const section = NoticeBand({ notice: UNKNOWN, onClose }) as ReactElement<{
    children: ReactElement<{ onClick?: unknown; className?: string; "aria-label"?: string }>[];
  }>;
  const buttons = section.props.children.filter((element) => element.type === "button");
  expect(buttons).toHaveLength(1);
  expect(buttons[0]?.props.className).toBe("notice-close");
  expect(buttons[0]?.props["aria-label"]).toBe("閉じる");
  // The handler is the function itself: nothing is wrapped around it.
  expect(buttons[0]?.props.onClick).toBe(onClose);
});

// ---------------------------------------------------------------------------------------------
// With the bundle `screen-state.ts` makes
// ---------------------------------------------------------------------------------------------

function findingsOf(body: unknown) {
  const parsed = parseInspectResponse(body);
  if (parsed === null) throw new Error("合成テストデータが不正です");
  return parsed.inspection.findings;
}

const NOTICES = {
  message: { kind: "message", text: MESSAGES.fileName },
  failed: {
    kind: "inspection_failed",
    findings: findingsOf(inspectionFailedWithManyFindings()),
    omitted: 1,
    stockMaster: { source: "合成データ", asOf: "2027-01-31" },
  },
  unknown: { kind: "unknown_codes", text: "合成の注意の文言", codes: ["9D9D", "9E9E", "9F9F"] },
} as const satisfies Record<string, Notice>;

test("状態の通知から作った束で描くと、画面全体の期待値のファイルの帯と同じ（切り出す前の HTML）", () => {
  expect(expectedBands("notice-message")).toEqual([readable(html(noticeView(NOTICES.message)))]);
  expect(expectedBands("inspection-failed")).toEqual([readable(html(noticeView(NOTICES.failed)))]);
  expect(expectedBands("result-unknown-codes")).toEqual([
    readable(html(noticeView(NOTICES.unknown))),
  ]);
  // Two bands in the order of the state: one unknown stock code, then the storage failure.
  expect(expectedBands("result-two-notices")).toEqual([
    readable(html(noticeView({ ...NOTICES.unknown, codes: ["9D9D"] }))),
    readable(html(noticeView({ kind: "message", text: MESSAGES.storageFailed }))),
  ]);
  // Without a result and without a notice there is no band.
  expect(expectedBands("empty")).toEqual([]);
});

test("状態の通知から作った束で描いても、文字のつなぎ目は切り出す前と同じ位置にある", () => {
  const failed = withSplits(noticeView(NOTICES.failed));
  expect(failed).toContain(`<p class="notice-title">${MESSAGES.inspectionFailed}</p>`);
  expect(failed).toContain('<span class="notice-rows">（<!-- -->2、7<!-- --> 行目）</span>');
  expect(failed).toContain('<span class="notice-rows">（<!-- -->4、12<!-- --> 行目）</span>');
  expect(failed).toContain(`<p class="notice-rows">${omittedFindings(1)}</p>`);
  expect(failed).toContain(
    '<p class="notice-rows">出典：<!-- -->合成データ<!-- -->（<!-- -->2027年1月末時点<!-- -->）</p>',
  );
  expect(count(failed, "<!-- -->")).toBe(8);
  expect(withSplits(noticeView(NOTICES.unknown))).toContain(
    "<summary>該当する証券コード（<!-- -->3<!-- --> 件）</summary>",
  );
});

test("受け取るのは束と閉じる関数だけで、状態の通知（Notice）はそのままでは受け取らない", () => {
  const onClose = () => {};
  // The lines below must not compile; `pnpm typecheck` fails if one of them starts to.
  // @ts-expect-error the bundle is required
  band({ onClose });
  // @ts-expect-error the function is required
  band({ notice: UNKNOWN });
  // @ts-expect-error a notice of the state is not the bundle: its codes are a list, not a text
  band({ notice: NOTICES.unknown, onClose });
  // @ts-expect-error nor is a failed inspection: its findings are not grouped
  band({ notice: NOTICES.failed, onClose });
  // @ts-expect-error a line is a text or null, not a number
  band({ notice: { ...FAILED, omitted: 1 }, onClose });
  // @ts-expect-error no way to hand in another text
  band({ notice: UNKNOWN, onClose, label: "x" });
});

test("notice-band.tsx が読み込むのは束の型だけで、hook も、ブラウザの API も、リンクも書かない", () => {
  const source = read("src/client/notice-band.tsx");
  const text = code(source);
  expect(text.match(/^import\s[\s\S]*?;$/gm)).toEqual([
    'import type { FindingLine, NoticeView } from "./screen-state";',
  ]);
  expect(text).not.toMatch(/\bimport\s*\(|\brequire\b/);
  expect(text).not.toMatch(/\buse[A-Z]\w*\(|<a[\s>]|href|https?:/);
  expect(text).not.toMatch(/\b(window|document|fetch|localStorage|Intl|Date|Number)\b/);
  expect(source).not.toMatch(/^\s*["']use client["']/m);
  expect(text.match(/^export .*$/gm)).toEqual(["export function NoticeBand({"]);
  // The one key is the code of a finding: nothing in the band is drawn anew when its texts change
  // (the list of stock codes stays open or closed as the reader left it).
  expect(text.match(/\bkey=\{[^}]*\}/g)).toEqual(["key={code}"]);
  // The two headings are written here (#349); the fixed texts of the screen are not.
  expect(count(text, "該当する証券コード")).toBe(1);
  expect(count(text, 'aria-label="閉じる"')).toBe(1);
  expect(text).not.toContain("MESSAGES");
  // `dashboard.tsx` draws one band per notice, keyed by its number, with the bundle of the notice,
  // and closes by that number, not by the place of the band (#367).
  const dashboard = code(read("src/client/dashboard.tsx"));
  expect(dashboard).toContain('import { NoticeBand } from "./notice-band";');
  expect(dashboard.replace(/\s+/g, " ")).toContain(
    '{notices.map((notice) => ( <NoticeBand key={notice.id} notice={noticeView(notice)} onClose={({ detail }) => dispatch({ type: "notice_closed", id: notice.id, clicks: detail }) } /> ))}',
  );
  expect(dashboard).not.toMatch(
    /\bfunction (NoticeBand|FindingsList)\b|notice-(body|list|rows|codes)/,
  );
  expect(dashboard).not.toMatch(/MESSAGES\.inspectionFailed|omittedFindings/);
});
