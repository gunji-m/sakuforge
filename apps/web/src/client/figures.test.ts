/**
 * `figures.tsx` draws the two figures of a shown result (docs/design.md 2.1, #355). These tests
 * draw the part directly: what the bundle carries comes out as it is, the dash included, the part
 * formats and chooses nothing, and the texts are split where they were before the part was taken
 * out of `dashboard.tsx`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { expect, test } from "vitest";
import { parseInspectResponse } from "./api-response";
import { Figures } from "./figures";
import { type ResultFigures, type ResultView, resultView } from "./result-view";
import {
  aggregated,
  aggregatedWithManySectors,
  aggregatedWithSingleDividend,
  unformattableAmounts,
} from "./test-data";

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

/** The result of a synthetic answer, as the screen holds it. */
function shown(body: unknown): ResultFigures {
  const parsed = parseInspectResponse(body);
  if (parsed === null || parsed.result !== "aggregated") {
    throw new Error("合成テストデータが不正です");
  }
  return {
    aggregation: parsed.aggregation,
    stockMaster: parsed.stockMaster,
    rowsScanned: parsed.inspection.rowsScanned,
    unknownCount: 0,
    savedAt: "2026-11-12T15:30:00.000Z",
  };
}

const RANGE = resultView(shown(aggregated()));
const SINGLE = resultView(shown(aggregatedWithSingleDividend()));

/** The part with its props written out, so that the types see each one. */
function figures(props: Parameters<typeof Figures>[0]): ReactElement {
  return createElement(Figures, props);
}

function html(view: ResultView): string {
  return renderToStaticMarkup(figures({ figures: view }));
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** As `../dashboard-render.test.ts` writes its expected files: one element per line. */
function readable(text: string): string {
  return text.replaceAll("><", ">\n<");
}

/** The figures in an expected file of the whole screen. */
function expectedFigures(name: string): string {
  const file = read(`src/__snapshots__/${name}.html`);
  const start = file.indexOf('<section class="figures"');
  const end = file.indexOf("</section>", start) + "</section>".length;
  expect(start).toBeGreaterThan(-1);
  return file.slice(start, end);
}

const UNIT = '<span class="figure-unit">円</span>';

test("配当が範囲のときの HTML は、評価額の合計と、下限 〜 上限の 2 枚", () => {
  expect(html(RANGE)).toBe(
    [
      '<section class="figures" aria-label="集計結果">',
      '<div class="card"><h2>評価額の合計</h2>',
      `<p class="figure-value">128,100${UNIT}</p>`,
      '<p class="figure-note">保有株数 × 現在値の合計（3 行）</p></div>',
      '<div class="card"><h2>年間配当見込み（税引前）</h2>',
      `<p class="figure-value">4,011${UNIT} 〜 5,011${UNIT}</p>`,
      '<p class="figure-note">保有株数 × 予想1株配当の合計</p></div>',
      "</section>",
    ].join(""),
  );
});

test("配当が 1 値のときは、「〜」も 2 つ目の金額も出ない", () => {
  expect(SINGLE.annualDividend).toEqual({ kind: "single", amount: "4,011" });
  const single = html(SINGLE);
  expect(single).toContain(`<p class="figure-value">4,011${UNIT}</p>`);
  expect(single).not.toContain("〜");
  expect(count(single, UNIT)).toBe(2);
  expect(count(html(RANGE), UNIT)).toBe(3);
  // Nothing else differs between the two.
  expect(single).toBe(html(RANGE).replace(` 〜 5,011${UNIT}`, ""));
});

test("束の値は、そのまま出る（部品は整形も、選び直しもしない）", () => {
  // Values no formatter would write: they come out letter for letter.
  const view: ResultView = {
    ...RANGE,
    totalAssetValue: "合成の金額A",
    annualDividend: { kind: "range", lower: "1e5", upper: "0012345.678" },
    rowsScanned: 1234567,
  };
  const range = html(view);
  expect(range).toContain(`<p class="figure-value">合成の金額A${UNIT}</p>`);
  expect(range).toContain(`<p class="figure-value">1e5${UNIT} 〜 0012345.678${UNIT}</p>`);
  expect(range).toContain("保有株数 × 現在値の合計（1234567 行）");
  // Two ends that are the same text stay a range: the bundle decides, not the part.
  const same: ResultView = {
    ...RANGE,
    annualDividend: { kind: "range", lower: "7", upper: "7" },
  };
  expect(html(same)).toContain(`<p class="figure-value">7${UNIT} 〜 7${UNIT}</p>`);
  const single: ResultView = { ...RANGE, annualDividend: { kind: "single", amount: "合成B" } };
  expect(html(single)).toContain(`<p class="figure-value">合成B${UNIT}</p>`);
});

test("整形できない金額の「—」は、束の文字がそのまま出る。部品は「—」を持たない", () => {
  const body = shown(aggregated());
  const view = resultView({
    ...body,
    aggregation: { ...body.aggregation, ...unformattableAmounts },
  });
  expect(view.totalAssetValue).toBe("—");
  expect(view.annualDividend).toEqual({ kind: "range", lower: "—", upper: "5,011" });
  const dash = html(view);
  expect(dash).toContain(`<p class="figure-value">—${UNIT}</p>`);
  expect(dash).toContain(`<p class="figure-value">—${UNIT} 〜 5,011${UNIT}</p>`);
  expect(count(dash, "—")).toBe(2);
  // Another text in the place of the dash comes out in its place: the part adds none of its own.
  const other = html({
    ...view,
    totalAssetValue: "合成の欠け",
    annualDividend: { kind: "range", lower: "合成の欠け", upper: "5,011" },
  });
  expect(other).toBe(dash.replaceAll("—", "合成の欠け"));
  expect(code(read("src/client/figures.tsx"))).not.toContain("—");
});

test("文字のつなぎ目の印は、行数の前後と、「 〜 」と上限のあいだにあり、金額は 1 つの文字のまま", () => {
  const range = renderToString(figures({ figures: RANGE }));
  expect(range.replaceAll("<!-- -->", "")).toBe(html(RANGE));
  expect(count(range, "<!-- -->")).toBe(3);
  expect(range).toContain("保有株数 × 現在値の合計（<!-- -->3<!-- --> 行）");
  expect(range).toContain(`4,011${UNIT} 〜 <!-- -->5,011${UNIT}`);
  expect(range).toContain(`<p class="figure-value">128,100${UNIT}</p>`);
  const single = renderToString(figures({ figures: SINGLE }));
  expect(count(single, "<!-- -->")).toBe(2);
  expect(single).toContain(`<p class="figure-value">4,011${UNIT}</p>`);
});

test("描いた部品は、画面全体の期待値のファイルの同じ部分と同じ（切り出す前の HTML）", () => {
  expect(readable(html(RANGE))).toBe(expectedFigures("result-dividend-range"));
  expect(readable(html(SINGLE))).toBe(expectedFigures("result-dividend-single"));
  expect(readable(html(resultView(shown(aggregatedWithManySectors()))))).toBe(
    expectedFigures("result-many-sectors-other"),
  );
  const body = shown(aggregated());
  const dash = resultView({
    ...body,
    aggregation: { ...body.aggregation, ...unformattableAmounts },
  });
  expect(readable(html(dash))).toBe(expectedFigures("result-amount-dash"));
});

test("受け取るのは束 1 つで、金額は文字。null も数も受け取らない", () => {
  // The lines below must not compile; `pnpm typecheck` fails if one of them starts to.
  // @ts-expect-error the bundle is required
  figures({});
  // @ts-expect-error an amount is a text, the dash included, never null
  figures({ figures: { ...RANGE, totalAssetValue: null } });
  // @ts-expect-error an amount stays a string end to end
  figures({ figures: { ...RANGE, totalAssetValue: 128100 } });
  figures({
    // @ts-expect-error an end of the range is a text too
    figures: { ...RANGE, annualDividend: { kind: "range", lower: null, upper: "1" } },
  });
  // @ts-expect-error no way to hand in another text
  figures({ figures: RANGE, unit: "x" });
  // What slips past the types is not drawn.
  const props = { figures: RANGE, unit: "x", children: "x", className: "x" };
  expect(renderToStaticMarkup(figures(props as { figures: ResultView }))).toBe(html(RANGE));
});

test("figures.tsx が読み込むのは束の型だけで、hook も、ブラウザの API も、リンクも書かない", () => {
  const source = read("src/client/figures.tsx");
  const text = code(source);
  expect(text.match(/^import\s[\s\S]*?;$/gm)).toEqual([
    'import type { ResultView } from "./result-view";',
  ]);
  expect(text).not.toMatch(/\bimport\s*\(|\brequire\b/);
  expect(text).not.toMatch(/\buse[A-Z]\w*\(|<a[\s>]|href|https?:/);
  expect(text).not.toMatch(/\b(window|document|fetch|localStorage|Intl|Date|Number)\b/);
  expect(source).not.toMatch(/^\s*["']use client["']/m);
  // The parts are functions of this file; only `Figures` is handed out.
  expect(text.match(/^export .*$/gm)).toEqual([
    "export function Figures({ figures }: { readonly figures: ResultView }) {",
  ]);
  // `dashboard.tsx` draws it once, with the bundle as it is.
  const dashboard = code(read("src/client/dashboard.tsx"));
  expect(dashboard).toContain('import { Figures } from "./figures";');
  expect(dashboard.match(/<Figures\b[^>]*>/g)).toEqual(["<Figures figures={figures} />"]);
  expect(dashboard).not.toMatch(/\bfunction (Figures|Yen)\b|figure-unit|figure-value/);
});
