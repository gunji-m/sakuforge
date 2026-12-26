/**
 * `sector-charts.tsx` draws the donut and the bars of the composition on one axis (docs/design.md
 * 2.1). Since #355 it is handed the composition of the chosen axis, the two sentences as texts or
 * null, and the axis itself; the choice is kept in `dashboard.tsx`. These tests draw the part
 * directly: what the bundles carry comes out as it is (the dash, "その他", "%" and the colours
 * included), and the texts are split where they were before.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { expect, test, vi } from "vitest";
import { parseInspectResponse } from "./api-response";
import { MESSAGES, unknownIncluded } from "./messages";
import { type CompositionView, type ResultView, resultView, type SectorAxis } from "./result-view";
import { type ChartNotes, chartNotes } from "./screen-state";
import { SectorCharts } from "./sector-charts";
import {
  aggregated,
  aggregatedNotComputable,
  aggregatedWithManySectors,
  aggregatedWithUnknownCodes,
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

/** The bundle of a synthetic answer, with the count of unknown stock codes it reports. */
function view(body: unknown): ResultView {
  const parsed = parseInspectResponse(body);
  if (parsed === null || parsed.result !== "aggregated") {
    throw new Error("合成テストデータが不正です");
  }
  const { stockCodeMatch } = parsed.inspection;
  return resultView({
    aggregation: parsed.aggregation,
    stockMaster: parsed.stockMaster,
    rowsScanned: parsed.inspection.rowsScanned,
    unknownCount: stockCodeMatch.status === "checked" ? stockCodeMatch.unknownCount : 0,
    savedAt: "2026-11-12T15:30:00.000Z",
  });
}

/** The part with its props written out, so that the types see each one. */
function charts(props: Parameters<typeof SectorCharts>[0]): ReactElement {
  return createElement(SectorCharts, props);
}

const NO_NOTES: ChartNotes = { notComputable: null, unknownIncluded: null };

/** The charts as `dashboard.tsx` draws them for a bundle and an axis. */
function drawn(figures: ResultView, axis: SectorAxis): ReactElement {
  const composition = figures.sectors[axis];
  return charts({
    composition,
    notes: chartNotes(composition.status, figures.unknownCount),
    axis,
    onAxisChange: () => {},
  });
}

function html(composition: CompositionView, notes = NO_NOTES, axis: SectorAxis = "sector17") {
  return renderToStaticMarkup(charts({ composition, notes, axis, onAxisChange: () => {} }));
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** As `../dashboard-render.test.ts` writes its expected files: one element per line. */
function readable(text: string): string {
  return text.replaceAll("><", ">\n<");
}

/** The charts in an expected file of the whole screen. */
function expectedCharts(name: string): string {
  const file = read(`src/__snapshots__/${name}.html`);
  const start = file.indexOf('<section class="charts"');
  const end = file.indexOf("</section>", start) + "</section>".length;
  expect(start).toBeGreaterThan(-1);
  return file.slice(start, end);
}

const SHOWN = view(aggregated());
const MANY = view(aggregatedWithManySectors());
const UNKNOWN = view(aggregatedWithUnknownCodes());
const NOT_COMPUTABLE = view(aggregatedNotComputable());

test("17 業種で描いた部品は、画面全体の期待値のファイルの同じ部分と同じ（軸を移す前の HTML）", () => {
  expect(readable(renderToStaticMarkup(drawn(SHOWN, "sector17")))).toBe(
    expectedCharts("result-dividend-range"),
  );
  expect(readable(renderToStaticMarkup(drawn(MANY, "sector17")))).toBe(
    expectedCharts("result-many-sectors-other"),
  );
  expect(readable(renderToStaticMarkup(drawn(UNKNOWN, "sector17")))).toBe(
    expectedCharts("result-unknown-codes"),
  );
  expect(readable(renderToStaticMarkup(drawn(NOT_COMPUTABLE, "sector17")))).toBe(
    expectedCharts("result-not-computable"),
  );
  const both = view({
    ...aggregatedNotComputable(),
    inspection: aggregatedWithUnknownCodes().inspection,
  });
  expect(both.unknownCount).toBe(3);
  expect(readable(renderToStaticMarkup(drawn(both, "sector17")))).toBe(
    expectedCharts("result-not-computable-unknown-codes"),
  );
});

test("渡した軸のボタンだけが押された状態になり、33 業種のときだけ横棒が 2 列になる", () => {
  const on17 = html(MANY.sectors.sector17, NO_NOTES, "sector17");
  expect(on17).toContain(
    '<button type="button" class="toggle-option" aria-pressed="true">17 業種</button><button type="button" class="toggle-option" aria-pressed="false">33 業種</button>',
  );
  expect(on17).toContain('<ul class="bars">');
  const on33 = html(MANY.sectors.sector33, NO_NOTES, "sector33");
  expect(on33).toContain(
    '<button type="button" class="toggle-option" aria-pressed="false">17 業種</button><button type="button" class="toggle-option" aria-pressed="true">33 業種</button>',
  );
  expect(on33).toContain('<ul class="bars bars-two">');
  // The part draws the composition it is handed, on either axis: the two differ in the data.
  expect(on17).toContain(">業種 / 17</text>");
  expect(on33).toContain(">業種 / 33</text>");
  expect(count(on17, '<li class="bar-row')).toBe(18);
  expect(count(on33, '<li class="bar-row')).toBe(33);
  // The axis only marks the button and the columns; it does not pick the figures.
  const mixed = html(MANY.sectors.sector17, NO_NOTES, "sector33");
  expect(mixed).toContain(">業種 / 17</text>");
  expect(mixed).toContain('<ul class="bars bars-two">');
});

test("軸のボタンを押すと、渡した関数がその軸で呼ばれる。描くだけでは呼ばれない", () => {
  const onAxisChange = vi.fn();
  const props = { composition: SHOWN.sectors.sector17, notes: NO_NOTES, axis: "sector17" } as const;
  renderToStaticMarkup(charts({ ...props, onAxisChange }));
  expect(onAxisChange).not.toHaveBeenCalled();
  // `SectorCharts` itself uses no hook (the fold is kept by the list of bars inside it), so it
  // can be called as a function to reach the handlers of the buttons.
  const handlers: (() => void)[] = [];
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }
    if (typeof node !== "object" || node === null || !("props" in node)) return;
    const { className, onClick, children } = (node as ReactElement<Record<string, unknown>>).props;
    if (className === "toggle-option") handlers.push(onClick as () => void);
    collect(children);
  };
  collect(SectorCharts({ ...props, onAxisChange }));
  expect(handlers).toHaveLength(2);
  handlers[1]?.();
  expect(onAxisChange.mock.calls).toEqual([["sector33"]]);
  handlers[0]?.();
  expect(onAxisChange.mock.calls).toEqual([["sector33"], ["sector17"]]);
});

test("2 つの文は、束の文字がそのまま出て、null のときは出ない", () => {
  const computed = SHOWN.sectors.sector17;
  const none = html(computed);
  expect(none).not.toContain('<p class="figure-note">');
  const withUnknown = html(computed, { notComputable: null, unknownIncluded: "合成の文A" });
  expect(withUnknown).toBe(
    none.replace('<ul class="bars">', '<p class="figure-note">合成の文A</p><ul class="bars">'),
  );
  // In the place of the donut there is the sentence, and no figure and no bars.
  const empty = NOT_COMPUTABLE.sectors.sector17;
  const notComputable = html(empty, { notComputable: "合成の文B", unknownIncluded: null });
  expect(notComputable).toContain(
    '<div class="card donut"><h2>業種構成</h2><p class="figure-note">合成の文B</p></div>',
  );
  expect(notComputable).not.toMatch(/<svg|<ul|bar-row|legend/);
  expect(count(notComputable, '<p class="figure-note">')).toBe(1);
  // The part reads no fixed text of its own: the two of the screen come through the bundle only.
  expect(none).not.toContain(MESSAGES.notComputable);
  expect(notComputable).not.toContain(MESSAGES.notComputable);
  expect(withUnknown).not.toContain(unknownIncluded(3).slice(0, 8));
});

test("文と図は、計算できたかの同じ値で分かれる（chartNotes と部品の組み合わせ）", () => {
  for (const figures of [SHOWN, MANY, UNKNOWN, NOT_COMPUTABLE]) {
    for (const axis of ["sector17", "sector33"] as const) {
      const composition = figures.sectors[axis];
      const text = renderToStaticMarkup(drawn(figures, axis));
      const computed = composition.status === "computed";
      expect(count(text, MESSAGES.notComputable)).toBe(computed ? 0 : 1);
      expect(count(text, '<svg class="donut-figure"')).toBe(computed ? 1 : 0);
      expect(count(text, '<ul class="bars')).toBe(computed ? 1 : 0);
      expect(count(text, 'class="toggle-option"')).toBe(computed ? 2 : 0);
      expect(count(text, "持っていない業種は点線")).toBe(computed ? 1 : 0);
      const unknown = computed && figures.unknownCount > 0;
      expect(count(text, "銘柄マスターに無い証券コード")).toBe(unknown ? 1 : 0);
    }
  }
  expect(renderToStaticMarkup(drawn(UNKNOWN, "sector17"))).toContain(
    `<p class="figure-note">${unknownIncluded(3)}</p>`,
  );
});

test("構成を計算できないとき、横棒のカードは見出しだけになる（軸の切替と注記を出さない。#266）", () => {
  // Both axes: the axis chosen before the import is kept, and either one may be the chosen one.
  for (const axis of ["sector17", "sector33"] as const) {
    const text = renderToStaticMarkup(drawn(NOT_COMPUTABLE, axis));
    expect(text).toContain(
      '<div class="card-outline bars-card"><div class="bars-head"><h2>業種別の構成比、%</h2></div></div></section>',
    );
    expect(text).not.toContain("<button");
  }
});

test("「—」「その他」「%」と色は、束の値がそのまま出る（部品は持たない）", () => {
  const { donut, bars } = MANY.sectors.sector17;
  // Other texts and colours in the bundle come out in their places.
  const changed: CompositionView = {
    status: "computed",
    donut: {
      ...donut,
      ground: "#010203",
      description: "合成の説明",
      legend: donut.legend.map((row) => ({
        ...row,
        label: `${row.label}＊`,
        color: "#040506",
        percent: ["合成", "‰"],
      })),
    },
    bars: {
      ...bars,
      rows: bars.rows.map((row) => ({ ...row, percent: row.held ? "合成" : "合成の欠け" })),
    },
  };
  const text = html(changed);
  expect(text).toContain(
    '<svg class="donut-figure" viewBox="0 0 320 320" role="img" aria-label="合成の説明">',
  );
  expect(text).toContain(
    '<circle cx="160" cy="160" r="112" fill="none" stroke="#010203" stroke-width="44"></circle>',
  );
  expect(count(text, '<rect width="10" height="10" fill="#040506"></rect>')).toBe(8);
  expect(count(text, "<span>合成‰</span>")).toBe(8);
  expect(text).toContain("その他＊</span>");
  expect(count(text, '<span class="bar-value">合成</span>')).toBe(10);
  expect(count(text, '<span class="bar-value">合成の欠け</span>')).toBe(8);
  expect(text).not.toMatch(/—|%<\/span>|#d9dee3/);
  // With the bundle of the numbers' side, the same places carry the dash, "その他" and "%".
  const real = html(MANY.sectors.sector17);
  expect(count(real, '<span class="bar-value">—</span>')).toBe(8);
  expect(real).toContain("その他</span><span>6.00%</span>");
  expect(count(real, "%</span>")).toBe(8);
  expect(count(real, 'stroke="#d9dee3"')).toBe(1);
  expect(count(real, 'fill="#d9dee3"')).toBe(1);
});

test("文字のつなぎ目の印は、構成比と「%」のあいだ、業種の数の前、保有の無い業種の件数の前後にある", () => {
  const text = renderToString(drawn(SHOWN, "sector17"));
  expect(text.replaceAll("<!-- -->", "")).toBe(renderToStaticMarkup(drawn(SHOWN, "sector17")));
  expect(text).toContain("<span>93.68<!-- -->%</span>");
  expect(text).toContain("<span>6.32<!-- -->%</span>");
  expect(text).toContain("業種 / <!-- -->2</text>");
  expect(text).toContain("保有の無い業種（<!-- -->1<!-- --> 件）");
  // The figures of the bars and the dash are one text each.
  expect(text).toContain('<span class="bar-value">93.68</span>');
  expect(text).toContain('<span class="bar-value">—</span>');
  expect(count(text, "<!-- -->")).toBe(5);
});

test("折りたたみは閉じた状態で描かれる（開閉の状態は sector-charts.tsx の中にある）", () => {
  const text = html(SHOWN.sectors.sector17);
  expect(text).toContain(
    '<button type="button" class="bar-unheld-toggle" aria-expanded="false">保有の無い業種（1 件）</button>',
  );
  expect(text).not.toContain("bars-open");
});

test("軸の状態は dashboard.tsx の、結果があるときだけ描かれる部品にあり、sector-charts.tsx の状態は折りたたみだけ", () => {
  const part = code(read("src/client/sector-charts.tsx"));
  expect(part.match(/\buse[A-Z]\w*\(/g)).toEqual(["useState("]);
  expect(part.match(/.*\buseState\b.*/g)?.map((line) => line.trim())).toEqual([
    'import { Fragment, useState } from "react";',
    "const [open, setOpen] = useState(false);",
  ]);
  expect(part).not.toMatch(/\bsetAxis\b|\bsectors\[/);
  // The list of bars is drawn without a key, in one place: its fold lives as long as a computed
  // composition is shown, across a change of the axis, as before #355.
  expect(part.match(/<Bars\b[^>]*>/g)).toEqual([
    '<Bars bars={composition.bars} twoColumns={axis === "sector33"} />',
  ]);
  // No other key in the file: a key on the card or on the list would close the fold when the
  // axis changes.
  expect(part.match(/\bkey=\{[^}]*\}/g)).toEqual([
    "key={key}",
    "key={key}",
    "key={key}",
    "key={option.axis}",
  ]);
  // The button of the fold turns the state over, and nothing else sets it.
  expect(part.match(/\bsetOpen\b[^;\n]*/g)).toEqual([
    "setOpen] = useState(false)",
    "setOpen(!open)}",
  ]);
  expect(part).toContain("onClick={() => setOpen(!open)}");

  const dashboard = code(read("src/client/dashboard.tsx")).replace(/\s+/g, " ");
  // The whole of `Result`: nothing in it puts the axis back (no effect, no other state), and the
  // sentences are made from the status of the same composition the charts are handed.
  expect(dashboard).toContain(
    [
      "function Result({ figures }: { readonly figures: ResultView }) {",
      'const [axis, setAxis] = useState<SectorAxis>("sector17");',
      "const composition = figures.sectors[axis];",
      "return ( <> <Figures figures={figures} />",
      "<SectorCharts composition={composition} notes={chartNotes(composition.status, figures.unknownCount)} axis={axis} onAxisChange={setAxis} />",
      "</> ); } export function Dashboard() {",
    ].join(" "),
  );
  // The two effects of the file, whole: one reads the stored results after the first render, the
  // other moves the focus when the part that had it is gone (#221, #406). Neither touches the axis.
  expect(dashboard.match(/\buseEffect\(/g)).toHaveLength(2);
  expect(
    dashboard.match(/\buseEffect\(.*?\}(?:, \[[^\]]*\])?\);(?= (?:\/\/|const|async|useEffect))/g),
  ).toEqual([
    [
      'useEffect(() => { dispatch({ type: "restored", stored: loadLatestResult() });',
      "setStored(hasStoredData()); }, []);",
    ].join(" "),
    [
      "useEffect(() => { const page = focusedPageRef.current; focusedPageRef.current = null;",
      'if (page === null || page.matches(":focus-within")) return;',
      'page.querySelector<HTMLInputElement>(".file-input")?.focus(); });',
    ].join(" "),
  ]);
  expect(dashboard.match(/\bsetAxis\b/g)).toHaveLength(2);
  // `Result` is drawn exactly while there is a result, in one place and without a key, so the
  // axis is kept by another import and starts again at 17 sectors after the results are cleared.
  expect(dashboard.match(/<Result\b[^>]*>/g)).toEqual(["<Result figures={figures} />"]);
  expect(dashboard).toContain("{figures !== null && <Result figures={figures} />}");
  expect(dashboard).toContain("const figures = result === null ? null : resultView(result);");
  expect(dashboard.match(/\bkey=\{[^}]*\}/g)).toEqual(["key={notice.id}"]);
  expect(dashboard.match(/\buseState\b[^;]*;/g)).toEqual([
    'useState, } from "react";',
    'useState<SectorAxis>("sector17");',
    "useState(false);",
  ]);
});

// The file input is not disabled while an import is sent (#221), so these lines alone keep it to
// one request at a time (docs/design.md 6.5), and leave a focus that went somewhere else alone.
// A drawing without a browser runs none of them, so they are compared as they are written.
test("dashboard.tsx は、送信中のクリックと 2 件目のファイルを受け付けず、input にあったフォーカスだけを移す", () => {
  const dashboard = code(read("src/client/dashboard.tsx")).replace(/\s+/g, " ");
  const start = dashboard.indexOf("async function onFileChange(");
  const onFileChange = dashboard.slice(start, dashboard.indexOf("function onClear(", start));
  // The check comes before the mark, and the mark before the only request of the file.
  const steps = [
    "if (file === undefined || sendingRef.current) return;",
    "sendingRef.current = true;",
    "const outcome = await submitCsv(file);",
    "} finally { sendingRef.current = false; } }",
  ].map((step) => onFileChange.indexOf(step));
  expect(steps).not.toContain(-1);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
  expect(dashboard.match(/\bsubmitCsv\(/g)).toHaveLength(1);
  expect(dashboard.match(/\bsendingRef\.current = \w+/g)).toEqual([
    "sendingRef.current = true",
    "sendingRef.current = false",
  ]);
  expect(dashboard).toContain(
    "onClick={(event) => { if (sendingRef.current) event.preventDefault(); }} onChange={onFileChange} />",
  );
  expect(onFileChange).toContain(
    'focusedPageRef.current = input.matches(":focus") ? input.closest(".page") : null; dispatch(',
  );
});
