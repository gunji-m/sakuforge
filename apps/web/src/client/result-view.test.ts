/**
 * `result-view.ts` turns a result into the figures the screen shows (docs/design.md 2.1, #354).
 * The tests give it synthetic results and read the bundle. The end of the file reads the sources
 * of the screen: the parts do not call the formatters, the words that go with a value are written
 * in `result-view.ts` only (#355), and `Intl` is used by the number files only.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import type { Aggregation, Finding, SectorComposition, SectorShare } from "./api-response";
import { asOfMonthEnd } from "./messages";
import {
  asOfParts,
  dividendView,
  formatSavedAt,
  groupFindings,
  omittedFindingCount,
  type ResultFigures,
  resultView,
  unknownCodeCount,
} from "./result-view";
import type { ShownResult } from "./screen-state";

// The time of an import is shown in the local time zone. It is fixed before anything reads the
// clock, as in `../dashboard-render.test.ts`; the first test fails if that did not work.
vi.hoisted(() => {
  process.env.TZ = "Asia/Tokyo";
});

function held(code: string | null, ratio: string): SectorShare {
  return code === null
    ? { code: null, name: null, ratio, held: true }
    : { code, name: `合成業種${code}`, ratio, held: true };
}

function unheld(code: string): SectorShare {
  return { code, name: `合成業種${code}`, ratio: "0.00", held: false };
}

function computed(...sectors: SectorShare[]): SectorComposition {
  return { status: "computed", sectors };
}

const NOT_COMPUTABLE: SectorComposition = { status: "not_computable", sectors: [] };

function result(changes: Partial<Aggregation> = {}): ShownResult {
  return {
    aggregation: {
      totalAssetValue: "128100",
      annualDividend: { lower: "4011", upper: "5011" },
      sector17: computed(held("1", "93.68"), held(null, "6.32"), unheld("2")),
      sector33: computed(held("5", "100.00")),
      ...changes,
    },
    stockMaster: { source: "合成データ", asOf: "2026-10-31" },
    rowsScanned: 3,
    unknownCount: 2,
    savedAt: "2026-11-12T15:30:00.000Z",
  };
}

test("タイムゾーンは Asia/Tokyo に固定している", () => {
  expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("Asia/Tokyo");
});

// ---------------------------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------------------------

test.each([
  ["128100", "128,100"],
  ["0", "0"],
  ["9876543.5", "9,876,544"],
  ["123456789012345678901234.12345678", "123,456,789,012,345,678,901,234"],
])("評価額の合計 %s は、円に丸めて桁を区切った文字になる", (amount, expected) => {
  expect(resultView(result({ totalAssetValue: amount })).totalAssetValue).toBe(expected);
});

/** What the bundle carries in the place of a value that cannot be shown (#355). */
const DASH = "—";

test.each(["1e5", "", "-1", "1,000", "NaN"])(
  "評価額の合計が整形できない %j のときは「—」になる（null ではなく、出す文字そのもの）",
  (amount) => {
    expect(resultView(result({ totalAssetValue: amount })).totalAssetValue).toBe(DASH);
  },
);

test("「—」は U+2014 の 1 文字で、整形できた金額がこの文字になることは無い", () => {
  expect(DASH).toBe("—");
  expect([...DASH]).toHaveLength(1);
  for (const amount of ["0", "128100", "9876543.5", "0.4"]) {
    expect(resultView(result({ totalAssetValue: amount })).totalAssetValue).toMatch(/^[0-9,]+$/);
  }
});

test.each([
  ["4011", "4011", "4,011"],
  ["4011", "4011.4", "4,011"],
  ["39.5", "40.49999999", "40"],
  ["999.5", "1000.4", "1,000"],
  ["0", "0", "0"],
])("配当の下限 %s と上限 %s が円に丸めて同じなら、1 つの値になる", (lower, upper, amount) => {
  expect(dividendView({ lower, upper })).toEqual({ kind: "single", amount });
});

test.each([
  ["4011", "5011", "4,011", "5,011"],
  ["123456", "234567.49", "123,456", "234,567"],
  ["40.4", "40.5", "40", "41"],
  ["999.4", "999.5", "999", "1,000"],
])("配当の下限 %s と上限 %s が円に丸めて違えば、範囲になる", (lower, upper, low, high) => {
  expect(dividendView({ lower, upper })).toEqual({ kind: "range", lower: low, upper: high });
});

test.each([
  ["-1", "5011", DASH, "5,011"],
  ["4011", "1e3", "4,011", DASH],
  ["", "", DASH, DASH],
  ["-1", "-1", DASH, DASH],
  ["NaN", "NaN", DASH, DASH],
])(
  "配当の %j と %j に整形できない値があれば、同じ文字でも範囲になり、その端は「—」になる",
  (lower, upper, low, high) => {
    expect(dividendView({ lower, upper })).toEqual({ kind: "range", lower: low, upper: high });
  },
);

test("配当が 1 値になるのは整形できたときだけで、1 値の金額が「—」になることは無い", () => {
  for (const [lower, upper] of [
    ["-1", "-1"],
    ["", ""],
    ["1e3", "1e3"],
  ] as const) {
    expect(dividendView({ lower, upper }).kind).toBe("range");
  }
  const single = dividendView({ lower: "4011", upper: "4011.4" });
  expect(single).toEqual({ kind: "single", amount: "4,011" });
});

test("金額は文字のまま扱う（number にすると失う桁を保つ）", () => {
  const view = resultView(
    result({
      totalAssetValue: "99999999999999999999.99999999",
      annualDividend: { lower: "9007199254740993", upper: "9007199254740995" },
    }),
  );
  expect(view.totalAssetValue).toBe("100,000,000,000,000,000,000");
  expect(view.annualDividend).toEqual({
    kind: "range",
    lower: "9,007,199,254,740,993",
    upper: "9,007,199,254,740,995",
  });
});

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

test.each([
  ["2026-09-30", "2026", 9, "2026年9月末時点"],
  ["2027-01-31", "2027", 1, "2027年1月末時点"],
  ["2026-10-31", "2026", 10, "2026年10月末時点"],
  ["2026-12-31", "2026", 12, "2026年12月末時点"],
])("基準日 %s を年と月に分ける（月は 0 で埋めない数）", (asOf, year, month, sentence) => {
  expect(asOfParts(asOf)).toEqual({ year, month });
  expect(asOfMonthEnd(asOfParts(asOf).year, asOfParts(asOf).month)).toBe(sentence);
});

test.each([
  ["", "", 0, "年0月末時点"],
  ["2026", "2026", 0, "2026年0月末時点"],
  ["2026-", "2026", 0, "2026年0月末時点"],
  ["2026-xx-31", "2026", Number.NaN, "2026年NaN月末時点"],
  ["2026/09/30", "2026/09/30", 0, "2026/09/30年0月末時点"],
  ["-09-30", "", 9, "年9月末時点"],
  ["2026-9", "2026", 9, "2026年9月末時点"],
  ["2026- 09 -30", "2026", 9, "2026年9月末時点"],
  ["2026-1.5-01", "2026", 1.5, "2026年1.5月末時点"],
])("形の崩れた基準日 %j も断らず、これまでと同じ値にする", (asOf, year, month, sentence) => {
  const parts = asOfParts(asOf);
  expect(parts).toEqual({ year, month });
  expect(asOfMonthEnd(parts.year, parts.month)).toBe(sentence);
  // What `dashboard.tsx` did before the split moved here (#354).
  const [oldYear = "", oldMonth = ""] = asOf.split("-");
  expect(asOfMonthEnd(parts.year, parts.month)).toBe(asOfMonthEnd(oldYear, Number(oldMonth)));
});

test.each([
  // 15:30 UTC is 0:30 on the next day in Tokyo, so a wrong time zone changes the date too.
  ["2026-11-12T15:30:00.000Z", "2026年11月13日 0:30"],
  ["2026-01-01T00:05:00.000Z", "2026年1月1日 9:05"],
  ["2026-12-31T14:59:59.999Z", "2026年12月31日 23:59"],
  ["2026-12-31T15:00:00.000Z", "2027年1月1日 0:00"],
])(
  "取り込み日時 %s は、その場所の時刻で、日本語の長い日付と短い時刻になる",
  (savedAt, expected) => {
    expect(formatSavedAt(savedAt)).toBe(expected);
    expect(resultView({ ...result(), savedAt }).savedAt).toBe(expected);
  },
);

test("取り込み日時として読めない値は、これまでと同じく例外になる", () => {
  expect(() => formatSavedAt("合成の日時")).toThrow(RangeError);
});

// ---------------------------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------------------------

function finding(code: string, message: string, row?: number): Finding {
  return row === undefined
    ? { code, severity: "error", message }
    : { code, severity: "error", message, row };
}

test("所見は code ごとに 1 つにまとめ、初めに出た順に並べる（並べ替えない）", () => {
  const groups = groupFindings([
    finding("b_code", "合成の文言 B", 9),
    finding("a_code", "合成の文言 A", 4),
    finding("b_code", "合成の文言 B", 2),
    finding("c_code", "合成の文言 C"),
    finding("a_code", "合成の文言 A", 12),
  ]);
  expect(groups).toEqual([
    { code: "b_code", message: "合成の文言 B", rows: [9, 2] },
    { code: "a_code", message: "合成の文言 A", rows: [4, 12] },
    { code: "c_code", message: "合成の文言 C", rows: [] },
  ]);
});

test("同じ code の同じ行は 1 回だけ載せ、文言は初めの所見のものにする", () => {
  expect(
    groupFindings([
      finding("a_code", "合成の文言（初め）", 7),
      finding("a_code", "合成の文言（画面に出ない）", 7),
      finding("a_code", "合成の文言（画面に出ない）", 3),
      finding("a_code", "合成の文言（画面に出ない）"),
    ]),
  ).toEqual([{ code: "a_code", message: "合成の文言（初め）", rows: [7, 3] }]);
});

test("別の code の同じ行は、それぞれに載せる。行 0 も行として数える", () => {
  expect(groupFindings([finding("a_code", "A", 0), finding("b_code", "B", 0)])).toEqual([
    { code: "a_code", message: "A", rows: [0] },
    { code: "b_code", message: "B", rows: [0] },
  ]);
});

test("所見が無ければ、まとめも空になる。渡した所見は書き換えない", () => {
  expect(groupFindings([])).toEqual([]);
  const findings = Object.freeze([Object.freeze(finding("a_code", "A", 1))]);
  expect(groupFindings(findings)).toEqual([{ code: "a_code", message: "A", rows: [1] }]);
});

test.each([
  [1, 1, 0],
  [8, 7, 1],
  [250, 200, 50],
  [0, 0, 0],
])(
  "所見が全部で %s 件、返ったのが %s 件なら、省いたのは %s 件",
  (totalCount, returnedCount, omitted) => {
    expect(omittedFindingCount({ totalCount, returnedCount })).toBe(omitted);
  },
);

test.each([
  [[], 0],
  [["9D9D"], 1],
  [["9D9D", "9E9E", "9F9F"], 3],
  // The list is counted as it is: the reader of responses has already checked it.
  [["9D9D", "9D9D"], 2],
])("未知コード %j の件数は %s", (codes, count) => {
  expect(unknownCodeCount(codes)).toBe(count);
});

// ---------------------------------------------------------------------------------------------
// The whole bundle
// ---------------------------------------------------------------------------------------------

test("結果の束は、整形の済んだ値を持ち、件数はそのまま持つ。業種の構成は持たない（history.ts が作る）", () => {
  expect(resultView(result())).toEqual({
    savedAt: "2026年11月13日 0:30",
    asOf: { year: "2026", month: 10 },
    totalAssetValue: "128,100",
    annualDividend: { kind: "range", lower: "4,011", upper: "5,011" },
    rowsScanned: 3,
    unknownCount: 2,
  });
});

test("計算不可の結果でも、金額と日付の束は作る", () => {
  const view = resultView(
    result({
      totalAssetValue: "0",
      annualDividend: { lower: "0", upper: "0" },
      sector17: NOT_COMPUTABLE,
      sector33: NOT_COMPUTABLE,
    }),
  );
  expect(view.totalAssetValue).toBe("0");
  expect(view.annualDividend).toEqual({ kind: "single", amount: "0" });
});

test("画面が持つ結果（ShownResult）は、そのまま束の入力になる。入力は書き換えない", () => {
  const shown: ShownResult = result();
  const input: ResultFigures = shown;
  const before = JSON.stringify(input);
  expect(resultView(input)).toEqual(resultView(shown));
  expect(JSON.stringify(input)).toBe(before);
});

// ---------------------------------------------------------------------------------------------
// The sources of the screen
// ---------------------------------------------------------------------------------------------

const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function read(path: string): string {
  return readFileSync(join(WEB_ROOT, path), "utf8");
}

/** The source without its comments, so that a word in a comment is not read as code. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** The import statements of a file, each on one line. */
function imports(path: string): string[] {
  return (code(read(path)).match(/^import\s[\s\S]*?;$/gm) ?? []).map((line) =>
    line.replace(/\s+/g, " "),
  );
}

/** `dashboard.tsx` and the parts that only draw (docs/design.md 2.1). */
const PARTS = [
  "src/client/dashboard.tsx",
  "src/client/history-chart.tsx",
  "src/client/notice-band.tsx",
];

test("dashboard.tsx と見た目だけの部品は、format と sectors を import しない", () => {
  const dashboard = imports("src/client/dashboard.tsx");
  expect(dashboard.filter((line) => /"\.\/(format|sectors)"/.test(line))).toEqual([]);
  // Of the bundle, `dashboard.tsx` reads the one function that makes it, and types.
  expect(dashboard.filter((line) => line.includes('"./result-view"'))).toEqual([
    'import { type AsOfParts, type ResultView, resultView, type SectorAxis } from "./result-view";',
  ]);
  const chart = imports("src/client/history-chart.tsx");
  expect(
    chart.filter((line) => /"\.\/(format|sectors|messages|history)"/.test(line)).sort(),
  ).toEqual(['import type { ColumnView, HistoryView, SectorRowView } from "./history";']);
  // The parts that only draw read types, not functions: of the bundles and of the texts.
  expect(chart).toEqual([
    'import { Fragment, useState } from "react";',
    'import type { ColumnView, HistoryView, SectorRowView } from "./history";',
    'import type { ResultView, SectorAxis } from "./result-view";',
    'import type { ChartNotes, ComparisonTexts } from "./screen-state";',
  ]);
  expect(imports("src/client/notice-band.tsx")).toEqual([
    'import type { FindingLine, NoticeView } from "./screen-state";',
  ]);
  for (const path of PARTS) {
    expect(code(read(path)), path).not.toMatch(
      /\b(formatYen|isSameFormattedYen|formatPercent|toHundredths)\b/,
    );
  }
});

test("見た目だけの部品は、束を作る関数を呼ばず、文を作らず、選び直しもしない", () => {
  for (const path of PARTS.slice(1)) {
    const text = code(read(path));
    expect(text, path).not.toMatch(
      /\b(groupFindings|unknownCodeCount|asOfParts|omittedFindingCount|resultView|historyView)\b/,
    );
    expect(text, path).not.toMatch(/\b(noticeView|chartNotes|comparisonTexts|MESSAGES)\b/);
    expect(text, path).not.toMatch(/\btoLocaleString\b|\bNumber\b|\bString\b/);
  }
  // `dashboard.tsx` hands the values on; it takes nothing apart and joins nothing either.
  expect(code(read("src/client/dashboard.tsx"))).not.toMatch(
    /\b(groupFindings|unknownCodeCount|asOfParts|omittedFindingCount)\b|\.(join|length)\b/,
  );
});

test("値に付く「—」「その他」は、数字の側にだけ書いてある（部品には無い）", () => {
  const numbers = code(read("src/client/result-view.ts"));
  expect(numbers.match(/"—"|"その他"/g)).toEqual(['"—"', '"その他"']);
  for (const path of PARTS) {
    const text = code(read(path));
    expect(text, path).not.toContain("—");
    expect(text, path).not.toContain("その他");
  }
});

test("screen-state.ts は、省いた所見の件数を自分で引き算しない", () => {
  const text = code(read("src/client/screen-state.ts"));
  expect(text).toContain("omitted: omittedFindingCount(response.inspection),");
  expect(text).not.toMatch(/\b(totalCount|returnedCount)\b/);
});

test("Intl を使う行は、apps/web と packages/core のテスト以外では数字の側の 3 ファイルだけにある", () => {
  const under = (directory: string): string[] =>
    readdirSync(join(WEB_ROOT, directory)).flatMap((name) => {
      const path = `${directory}/${name}`;
      return statSync(join(WEB_ROOT, path)).isDirectory() ? under(path) : [path];
    });
  const atRoot = readdirSync(WEB_ROOT).filter(
    (name) => /\.(ts|tsx|mjs|js)$/.test(name) && statSync(join(WEB_ROOT, name)).isFile(),
  );
  const files = [
    ...under("src"),
    ...under("app"),
    ...under("scripts"),
    ...atRoot,
    ...under("../../packages/core/src"),
  ].filter((path) => /\.(ts|tsx|mjs|js)$/.test(path) && !/\.test\.tsx?$/.test(path));
  expect(files).toContain("src/client/dashboard.tsx");
  expect(files).toContain("src/client/history-chart.tsx");
  expect(files).toContain("src/client/notice-band.tsx");
  expect(files).toContain("src/client/storage.ts");
  expect(files).toContain("app/page.tsx");
  expect(files.some((path) => path.startsWith("../../packages/core/src/"))).toBe(true);
  const numberFiles = [
    "src/client/format.ts",
    "src/client/result-view.ts",
    "src/client/sectors.ts",
  ];
  const found = files.filter((path) => /\bIntl\b/.test(code(read(path)))).sort();
  expect(found.filter((path) => !numberFiles.includes(path))).toEqual([]);
  // Today one of the three uses it: the time of an import.
  expect(found).toEqual(["src/client/result-view.ts"]);
});
