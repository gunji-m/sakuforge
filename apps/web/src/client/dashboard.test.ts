/**
 * `dashboard.tsx` puts the shown result beside the results the browser kept and hands the
 * comparison chart its bundle (docs/design.md 6.8, #449). The first part draws `Result` with
 * synthetic results: with earlier imports, on the first import, when the total is 0, with unknown
 * stock codes, and when the shown result is not kept. The rest reads the source for what a
 * drawing cannot show: the state of the axis and of the day, the effects, the focus, and the one
 * request at a time.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { expect, test, vi } from "vitest";
import type { Aggregation, SectorComposition, SectorShare } from "./api-response";
import { Result } from "./dashboard";
import { MESSAGES, unknownIncluded } from "./messages";
import { resultView } from "./result-view";
import type { ShownResult } from "./screen-state";
import type { StoredResult } from "./storage";

// Days are the local days of the browser. The zone is fixed before anything reads a date.
vi.hoisted(() => {
  process.env.TZ = "Asia/Tokyo";
});

const { renderToStaticMarkup } = (await import("react-dom/server" as string)) as {
  renderToStaticMarkup: (element: ReactElement) => string;
};

const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function read(path: string): string {
  return readFileSync(join(WEB_ROOT, path), "utf8");
}

/** The source without its comments, so that a word in a comment is not read as code. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function held(code: string, ratio: string): SectorShare {
  return { code, name: `合成業種${code}`, ratio, held: true };
}

const TWO: SectorComposition = {
  status: "computed",
  sectors: [held("1", "60.00"), held("2", "40.00")],
};
const NOT_COMPUTABLE: SectorComposition = { status: "not_computable", sectors: [] };

function aggregation(
  total: string,
  sectors: SectorComposition = TWO,
  dividend = { lower: "1000", upper: "2000" },
): Aggregation {
  return {
    totalAssetValue: total,
    annualDividend: dividend,
    sector17: sectors,
    sector33: sectors,
  };
}

function shown(day: string, aggregated: Aggregation, unknownCount = 0): ShownResult {
  return {
    aggregation: aggregated,
    stockMaster: { source: "合成データ", asOf: "2026-10-31" },
    rowsScanned: 3,
    unknownCount,
    savedAt: `${day}T03:00:00.000Z`,
  };
}

function stored(day: string, aggregated: Aggregation): StoredResult {
  const { stockMaster, savedAt } = shown(day, aggregated);
  return {
    schemaVersion: 1,
    savedAt,
    aggregation: aggregated,
    stockMaster,
    summary: { rowsScanned: 3, unknownCount: 0 },
  } as StoredResult;
}

function draw(result: ShownResult, past: readonly StoredResult[] = []): string {
  return renderToStaticMarkup(createElement(Result, { figures: resultView(result), result, past }));
}

const NOW = shown("2026-12-10", aggregation("200000", TWO, { lower: "3000", upper: "5000" }));
const BEFORE = stored("2026-11-27", aggregation("100000"));
const OLDER = stored("2026-11-05", aggregation("150000"));

test("過去の取り込みがあるとき：変化の文と配当の差と、損益ではない注を出す", () => {
  const html = draw(NOW, [BEFORE, OLDER]);
  expect(html).toContain("11月27日から 100,000円（+100.0%）増えました。");
  expect(html).toContain("11月27日から 下限 +2,000円、上限 +3,000円");
  expect(html).toContain(MESSAGES.compareNote);
  expect(html).toContain("売買で増減した分も含みます。損益ではありません。");
  expect(html).not.toContain(MESSAGES.firstImport);
  // The chart is drawn, with the day before pressed.
  expect(html).toContain('class="history-plot"');
  expect(html).toContain(MESSAGES.allSectors);
  expect(html).toContain(MESSAGES.allSectorsNote);
});

test("過去の取り込みがあるとき：評価額が減ったときは「減りました」、同じときは「変わっていません」", () => {
  expect(draw(shown("2026-12-10", aggregation("50000")), [BEFORE])).toContain(
    "11月27日から 50,000円（-50.0%）減りました。",
  );
  expect(draw(shown("2026-12-10", aggregation("100000")), [BEFORE])).toContain(
    "11月27日から変わっていません。",
  );
});

test("初回：変化の文の代わりに案内を出し、差も注も出さない", () => {
  const html = draw(NOW);
  expect(html).toContain(MESSAGES.firstImport);
  expect(html).not.toContain(MESSAGES.compareNote);
  expect(html).not.toContain("history-diff");
  expect(html).toContain('class="history-plot"');
});

test("保存したものが表示中の結果だけ（同じ日）のときは、初回と同じ", () => {
  const html = draw(NOW, [stored("2026-12-10", NOW.aggregation)]);
  expect(html).toContain(MESSAGES.firstImport);
  expect(html).not.toContain(MESSAGES.compareNote);
});

test("評価額の合計が 0 のとき：図を出さず、構成を計算できない文を出す。比べているときは注も出す", () => {
  const zero = shown("2026-12-10", aggregation("0", NOT_COMPUTABLE, { lower: "0", upper: "0" }));
  const first = draw(zero);
  expect(first).toContain(MESSAGES.notComputable);
  expect(first).not.toContain("history-plot");
  expect(first).not.toContain("toggle-option");
  expect(first).not.toContain("history-all");
  const compared = draw(zero, [BEFORE]);
  expect(compared).toContain(MESSAGES.notComputable);
  expect(compared).not.toContain("history-plot");
  expect(compared).toContain("11月27日から 100,000円（-100.0%）減りました。");
  // The meaning of the difference stays; the guide to choose a day goes with the days.
  expect(compared).toContain(MESSAGES.compareNoteWithoutChart);
  expect(compared).not.toContain("日付を選ぶと");
});

test("未知の証券コードがあるとき：件数だけの文を図の上に出す", () => {
  const html = draw(shown("2026-12-10", aggregation("200000"), 3), [BEFORE]);
  expect(html).toContain(unknownIncluded(3));
  expect(draw(NOW)).not.toContain("銘柄マスターに無い証券コード");
});

test("保有の無い業種は、「すべての業種を見る」の中だけに出る", () => {
  const withUnheld: SectorComposition = {
    status: "computed",
    sectors: [...TWO.sectors, { code: "3", name: "合成業種3", ratio: "0.00", held: false }],
  };
  const html = draw(shown("2026-12-10", aggregation("200000", withUnheld)));
  const [chart = "", all = ""] = html.split('<details class="history-all">');
  expect(chart).not.toContain("合成業種3");
  expect(all).toContain("合成業種3");
});

test("構成の変化の文は、増えた業種と減った業種の名前を出す", () => {
  const before = stored(
    "2026-11-27",
    aggregation("100000", {
      status: "computed",
      sectors: [held("1", "80.00"), held("2", "20.00")],
    }),
  );
  expect(draw(NOW, [before])).toContain(
    "割合がいちばん増えたのは合成業種2、減ったのは合成業種1です。",
  );
});

// ---------------------------------------------------------------------------------------------
// The source of dashboard.tsx
// ---------------------------------------------------------------------------------------------

test("軸と比べる日の状態は、結果があるときだけ描かれる部品（Result）にある。取り込み直すと比べる日は戻る", () => {
  const dashboard = code(read("src/client/dashboard.tsx")).replace(/\s+/g, " ");
  expect(dashboard).toContain('const [axis, setAxis] = useState<SectorAxis>("sector17");');
  // The day is kept with the time of the import it was chosen on: another import does not match.
  expect(dashboard).toContain(
    "compareDay: chosen?.savedAt === result.savedAt ? chosen.day : null,",
  );
  expect(dashboard).toContain("setChosen({ savedAt: result.savedAt, day })");
  // `Result` is drawn exactly while there is a result, in one place and without a key, so the
  // axis is kept by another import and starts again at 17 sectors after the results are cleared.
  expect(dashboard.match(/<Result\b[^>]*>/g)).toEqual([
    "<Result figures={figures} result={result} past={past} />",
  ]);
  expect(dashboard).toContain("{figures !== null && result !== null && (");
  expect(dashboard).toContain("const figures = result === null ? null : resultView(result);");
  expect(dashboard.match(/\bkey=\{[^}]*\}/g)).toEqual(["key={notice.id}"]);
  expect(dashboard.match(/\bsetAxis\b/g)).toHaveLength(2);
});

test("保存してある結果は、開いたとき・取り込んだとき・消したときに読み直す", () => {
  const dashboard = code(read("src/client/dashboard.tsx")).replace(/\s+/g, " ");
  expect(dashboard.match(/\bsetPast\(/g)).toHaveLength(3);
  expect(dashboard.match(/\bsetPast\(loadResults\(\)\);/g)).toHaveLength(2);
  expect(dashboard).toContain(
    'const all = loadResults(); dispatch({ type: "restored", stored: all[0] ?? null }); setPast(all); setStored(hasStoredData());',
  );
  // The reading comes after the saving, so the import just kept is among the results read.
  const onFileChange = dashboard.slice(dashboard.indexOf("async function onFileChange("));
  expect(onFileChange.indexOf("saved: saveResult(outcome.response)")).toBeGreaterThan(-1);
  expect(onFileChange.indexOf("setPast(loadResults());")).toBeGreaterThan(
    onFileChange.indexOf("saved: saveResult(outcome.response)"),
  );
  // The clearing goes first: what is kept is read after it.
  const onClear = dashboard.slice(dashboard.indexOf("function onClear("));
  expect(onClear.indexOf("clearResults()")).toBeLessThan(
    onClear.indexOf("setPast(loadResults());"),
  );
});

test("effect は 2 つだけ：保存した結果を読むものと、フォーカスを移すもの。どちらも軸にも比べる日にも触れない", () => {
  const dashboard = code(read("src/client/dashboard.tsx")).replace(/\s+/g, " ");
  expect(dashboard.match(/\buseEffect\(/g)).toHaveLength(2);
  expect(
    dashboard.match(/\buseEffect\(.*?\}(?:, \[[^\]]*\])?\);(?= (?:\/\/|const|async|useEffect))/g),
  ).toEqual([
    [
      "useEffect(() => { const all = loadResults();",
      'dispatch({ type: "restored", stored: all[0] ?? null }); setPast(all);',
      "setStored(hasStoredData()); }, []);",
    ].join(" "),
    [
      "useEffect(() => { const page = focusedPageRef.current; focusedPageRef.current = null;",
      'if (page === null || page.matches(":focus-within")) return;',
      'page.querySelector<HTMLInputElement>(".file-input")?.focus(); });',
    ].join(" "),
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
