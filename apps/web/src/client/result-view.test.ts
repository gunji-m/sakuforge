/**
 * `result-view.ts` turns a result into the figures the screen shows (docs/design.md 2.1, #354).
 * The tests give it synthetic results and read the bundle. The end of the file reads the sources
 * of the screen: the parts no longer call the formatters, and `Intl` is used by the number files
 * only.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import type { Aggregation, Finding, SectorComposition, SectorShare } from "./api-response";
import { asOfMonthEnd } from "./messages";
import {
  asOfParts,
  compositionView,
  dividendView,
  formatSavedAt,
  groupFindings,
  omittedFindingCount,
  type ResultFigures,
  resultView,
  unknownCodeCount,
} from "./result-view";
import type { ShownResult } from "./screen-state";
import { OTHER_COLOR, SECTOR_COLORS } from "./sectors";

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

test.each(["1e5", "", "-1", "1,000", "NaN"])(
  "評価額の合計が整形できない %j のときは null になる",
  (amount) => {
    expect(resultView(result({ totalAssetValue: amount })).totalAssetValue).toBeNull();
  },
);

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
  ["-1", "5011", null, "5,011"],
  ["4011", "1e3", "4,011", null],
  ["", "", null, null],
  ["-1", "-1", null, null],
  ["NaN", "NaN", null, null],
])(
  "配当の %j と %j に整形できない値があれば、同じ文字でも範囲になり、その端は null になる",
  (lower, upper, low, high) => {
    expect(dividendView({ lower, upper })).toEqual({ kind: "range", lower: low, upper: high });
  },
);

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
// Sector compositions
// ---------------------------------------------------------------------------------------------

test("色の数までの保有のある行は、色と整数の構成比と小数 2 桁の文字を持ち、「その他」は無い", () => {
  const view = compositionView(
    computed(held("3", "60.00"), held(null, "25.00"), held("12", "15.00"), unheld("2")),
  );
  expect(view.status).toBe("computed");
  expect(view.donut).toEqual({
    segments: [
      { key: "3", label: "合成業種3", hundredths: 6000, color: SECTOR_COLORS[0], percent: "60.00" },
      {
        key: "unclassified",
        label: "未分類",
        hundredths: 2500,
        color: SECTOR_COLORS[1],
        percent: "25.00",
      },
      {
        key: "12",
        label: "合成業種12",
        hundredths: 1500,
        color: SECTOR_COLORS[2],
        percent: "15.00",
      },
    ],
    other: null,
    heldCount: 2,
    totalCount: 3,
  });
});

test("色の数ちょうどの保有では「その他」を出さず、1 つ超えると出す", () => {
  const seven = Array.from({ length: 7 }, (_, index) => held(String(index + 1), "10.00"));
  expect(compositionView(computed(...seven, held(null, "30.00"))).donut.other).toEqual({
    hundredths: 3000,
    percent: "30.00",
  });
  expect(compositionView(computed(...seven)).donut.other).toBeNull();
  expect(compositionView(computed(...seven, unheld("8"))).donut.other).toBeNull();
});

test("色の数を超えた保有のある行は、「その他」に足し合わせ、上位 7 件の分け方は変えない", () => {
  const sectors = Array.from({ length: 10 }, (_, index) => held(String(index + 1), "10.00"));
  const { donut } = compositionView(computed(...sectors, unheld("11")));
  expect(donut.segments).toHaveLength(SECTOR_COLORS.length);
  expect(donut.segments.map(({ color }) => color)).toEqual([...SECTOR_COLORS]);
  expect(donut.segments.every(({ color }) => color !== OTHER_COLOR)).toBe(true);
  expect(donut.segments.map(({ key }) => key)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  expect(donut.other).toEqual({ hundredths: 3000, percent: "30.00" });
  expect(donut.heldCount).toBe(10);
  expect(donut.totalCount).toBe(11);
});

test("色の数を超えた保有の合計が 0 なら、「その他」を出さない", () => {
  const seven = Array.from({ length: 7 }, (_, index) => held(String(index + 1), "10.00"));
  const { donut } = compositionView(computed(...seven, held("8", "0.00"), held("9", "0.00")));
  expect(donut.other).toBeNull();
  expect(donut.heldCount).toBe(9);
});

test("「その他」を出す境目は、色の数を超えた保有の合計が 0 か 1（0.01%）か", () => {
  const seven = [
    held("1", "39.99"),
    ...Array.from({ length: 6 }, (_, index) => held(String(index + 2), "10.00")),
  ];
  const { donut } = compositionView(computed(...seven, held("8", "0.01")));
  expect(donut.segments.map(({ key }) => key)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  expect(donut.other).toEqual({ hundredths: 1, percent: "0.01" });
  expect(compositionView(computed(...seven, held("8", "0.00"))).donut.other).toBeNull();
});

test("構成比は 0〜10000 の整数のまま持ち、文字は丸めずに作る。合計は 100.00 のまま", () => {
  const { donut, bars } = compositionView(computed(held("1", "75.95"), held(null, "24.05")));
  expect(donut.segments.map(({ hundredths }) => hundredths)).toEqual([7595, 2405]);
  expect(donut.segments.every(({ hundredths }) => Number.isInteger(hundredths))).toBe(true);
  expect(donut.segments.map(({ percent }) => percent)).toEqual(["75.95", "24.05"]);
  expect(donut.segments.reduce((total, { hundredths }) => total + hundredths, 0)).toBe(10000);
  expect(bars.rows.map(({ percent }) => percent)).toEqual(["75.95", "24.05"]);
});

test("横棒は応答の順で、保有の無い業種は構成比を持たない（null）。保有のある 0.00 は文字を持つ", () => {
  const { bars } = compositionView(
    computed(held("1", "80.00"), held(null, "20.00"), held("5", "0.00"), unheld("2"), unheld("4")),
  );
  expect(bars.rows).toEqual([
    { key: "1", label: "合成業種1", held: true, percent: "80.00", width: 100 },
    { key: "unclassified", label: "未分類", held: true, percent: "20.00", width: 25 },
    { key: "5", label: "合成業種5", held: true, percent: "0.00", width: 0 },
    { key: "2", label: "合成業種2", held: false, percent: null, width: 0 },
    { key: "4", label: "合成業種4", held: false, percent: null, width: 0 },
  ]);
  expect(bars.firstUnheld).toBe(3);
  expect(bars.unheldCount).toBe(2);
});

test.each([
  [[held("1", "100.00")], -1, 0],
  [[held("1", "100.00"), unheld("2")], 1, 1],
  [[unheld("1"), unheld("2"), unheld("3")], 0, 3],
  [[], -1, 0],
])(
  "保有の無い業種の件数は、初めの保有の無い行から終わりまでの行の数：%#",
  (sectors, first, count) => {
    const { bars } = compositionView(computed(...sectors));
    expect(bars.firstUnheld).toBe(first);
    expect(bars.unheldCount).toBe(count);
  },
);

test("保有の無い行の後ろに保有のある行が来ても、件数はこれまでと同じ数え方（終わりまでの行の数）", () => {
  // The API never orders rows like this; the count is the one the screen showed before #354.
  const { bars } = compositionView(computed(held("1", "60.00"), unheld("2"), held("3", "40.00")));
  expect(bars.firstUnheld).toBe(1);
  expect(bars.unheldCount).toBe(2);
  expect(bars.rows.map(({ percent }) => percent)).toEqual(["60.00", null, "40.00"]);
});

test("計算不可の構成は、状態を残し、空のドーナツと空の横棒になる", () => {
  expect(compositionView(NOT_COMPUTABLE)).toEqual({
    status: "not_computable",
    donut: { segments: [], other: null, heldCount: 0, totalCount: 0 },
    bars: { rows: [], firstUnheld: -1, unheldCount: 0 },
  });
});

// ---------------------------------------------------------------------------------------------
// The whole bundle
// ---------------------------------------------------------------------------------------------

test("結果の束は、17 業種と 33 業種の両方を持つ（軸で選ぶのは描く側）", () => {
  const shown = result();
  const view = resultView(shown);
  expect(view.sectors.sector17).toEqual(compositionView(shown.aggregation.sector17));
  expect(view.sectors.sector33).toEqual(compositionView(shown.aggregation.sector33));
  expect(view.sectors.sector17.bars.rows.map(({ key }) => key)).toEqual(["1", "unclassified", "2"]);
  expect(view.sectors.sector33.bars.rows.map(({ key }) => key)).toEqual(["5"]);
  expect(Object.keys(view.sectors)).toEqual(["sector17", "sector33"]);
});

test("結果の束は、整形の済んだ値を持ち、件数はそのまま持つ", () => {
  expect(resultView(result())).toEqual({
    savedAt: "2026年11月13日 0:30",
    asOf: { year: "2026", month: 10 },
    totalAssetValue: "128,100",
    annualDividend: { kind: "range", lower: "4,011", upper: "5,011" },
    rowsScanned: 3,
    unknownCount: 2,
    sectors: {
      sector17: {
        status: "computed",
        donut: {
          segments: [
            {
              key: "1",
              label: "合成業種1",
              hundredths: 9368,
              color: SECTOR_COLORS[0],
              percent: "93.68",
            },
            {
              key: "unclassified",
              label: "未分類",
              hundredths: 632,
              color: SECTOR_COLORS[1],
              percent: "6.32",
            },
          ],
          other: null,
          heldCount: 1,
          totalCount: 2,
        },
        bars: {
          rows: [
            { key: "1", label: "合成業種1", held: true, percent: "93.68", width: 100 },
            { key: "unclassified", label: "未分類", held: true, percent: "6.32", width: 6.7 },
            { key: "2", label: "合成業種2", held: false, percent: null, width: 0 },
          ],
          firstUnheld: 2,
          unheldCount: 1,
        },
      },
      sector33: {
        status: "computed",
        donut: {
          segments: [
            {
              key: "5",
              label: "合成業種5",
              hundredths: 10000,
              color: SECTOR_COLORS[0],
              percent: "100.00",
            },
          ],
          other: null,
          heldCount: 1,
          totalCount: 1,
        },
        bars: {
          rows: [{ key: "5", label: "合成業種5", held: true, percent: "100.00", width: 100 }],
          firstUnheld: -1,
          unheldCount: 0,
        },
      },
    },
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
  expect(view.sectors.sector17.status).toBe("not_computable");
  expect(view.sectors.sector33.status).toBe("not_computable");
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

test("dashboard.tsx と sector-charts.tsx は、format と sectors の関数を import しない", () => {
  const dashboard = imports("src/client/dashboard.tsx");
  expect(dashboard.filter((line) => /"\.\/(format|sectors)"/.test(line))).toEqual([]);
  expect(dashboard.filter((line) => line.includes('"./result-view"'))).toHaveLength(1);
  const charts = imports("src/client/sector-charts.tsx");
  // The colour of the ground of the donut stays until #355; no function comes with it.
  expect(charts.filter((line) => /"\.\/(format|sectors)"/.test(line))).toEqual([
    'import { OTHER_COLOR } from "./sectors";',
  ]);
  // The part that only draws reads the types of the bundle, not its functions.
  expect(charts.filter((line) => line.includes('"./result-view"'))).toEqual([
    'import type { BarsView, DonutView, SectorsView } from "./result-view";',
  ]);
  for (const path of ["src/client/dashboard.tsx", "src/client/sector-charts.tsx"]) {
    expect(code(read(path)), path).not.toMatch(
      /\b(formatYen|isSameFormattedYen|formatPercent|summarizeDonut|barRows|toHundredths)\b/,
    );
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
  expect(files).toContain("src/client/sector-charts.tsx");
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
