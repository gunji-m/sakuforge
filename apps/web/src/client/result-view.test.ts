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

/** What the bundle carries in the place of a value that cannot be shown (#355). */
const DASH = "—";

test.each(["1e5", "", "-1", "1,000", "NaN"])(
  "評価額の合計が整形できない %j のときは「—」になる（null ではなく、出す文字そのもの）",
  (amount) => {
    expect(resultView(result({ totalAssetValue: amount })).totalAssetValue).toBe(DASH);
  },
);

test("「—」は U+2014 の 1 文字で、整形できた金額がこの文字になることは無い", () => {
  expect(DASH).toBe("\u2014");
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
    legend: [
      { key: "3", label: "合成業種3", color: SECTOR_COLORS[0], percent: ["60.00", "%"] },
      { key: "unclassified", label: "未分類", color: SECTOR_COLORS[1], percent: ["25.00", "%"] },
      { key: "12", label: "合成業種12", color: SECTOR_COLORS[2], percent: ["15.00", "%"] },
    ],
    description: "合成業種3 60.00%、未分類 25.00%、合成業種12 15.00%",
    ground: OTHER_COLOR,
    heldCount: 2,
    totalCount: 3,
  });
});

test("凡例は、色の付いた行の順のままで、「その他」を出すときだけ最後に 1 行増える", () => {
  const seven = Array.from({ length: 7 }, (_, index) => held(String(index + 1), "10.00"));
  const without = compositionView(computed(...seven)).donut;
  expect(without.legend.map(({ key }) => key)).toEqual(without.segments.map(({ key }) => key));
  expect(without.legend.map(({ label }) => label)).not.toContain("その他");
  expect(without.description).not.toContain("その他");

  const withOther = compositionView(computed(...seven, held(null, "30.00"))).donut;
  expect(withOther.legend).toHaveLength(8);
  expect(withOther.legend.slice(0, 7)).toEqual(without.legend);
  expect(withOther.legend[7]).toEqual({
    key: "other",
    label: "その他",
    color: OTHER_COLOR,
    percent: ["30.00", "%"],
  });
  expect(withOther.description).toBe(`${without.description}、その他 30.00%`);
  // The line is there exactly when `other` is: the same decision, taken once.
  for (const sectors of [
    seven,
    [...seven, unheld("8")],
    [...seven, held("8", "0.00")],
    [...seven, held("8", "0.01")],
    [...seven, held("8", "5.00"), held("9", "5.00")],
  ]) {
    const { other, legend, segments } = compositionView(computed(...sectors)).donut;
    expect(legend).toHaveLength(segments.length + (other === null ? 0 : 1));
    expect(legend.filter(({ key }) => key === "other")).toHaveLength(other === null ? 0 : 1);
    if (other !== null) expect(legend.at(-1)?.percent).toEqual([other.percent, "%"]);
  }
});

test("凡例の構成比は、数字と「%」の 2 つの文字に分かれ、1 つの文字列につながない", () => {
  const { legend, segments, description } = compositionView(
    computed(held("1", "75.95"), held(null, "24.05")),
  ).donut;
  expect(legend.map(({ percent }) => percent)).toEqual([
    ["75.95", "%"],
    ["24.05", "%"],
  ]);
  for (const [index, row] of legend.entries()) {
    expect(row.percent).toHaveLength(2);
    expect(row.percent[0]).toBe(segments[index]?.percent);
    expect(row.color).toBe(segments[index]?.color);
    expect(row.label).toBe(segments[index]?.label);
  }
  // The words for those who do not see the figure are one text, as before #355.
  expect(description).toBe(
    legend.map(({ label, percent }) => `${label} ${percent.join("")}`).join("、"),
  );
  expect(description).toBe("合成業種1 75.95%、未分類 24.05%");
});

test("下地の輪の色は、色の付かない分（その他）と同じ色で、上位の行の色には無い", () => {
  const { ground, segments } = compositionView(computed(held("1", "100.00"))).donut;
  expect(ground).toBe(OTHER_COLOR);
  expect(segments.map(({ color }) => color)).not.toContain(ground);
  expect([...SECTOR_COLORS] as string[]).not.toContain(OTHER_COLOR);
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

test("横棒は応答の順で、保有の無い業種は構成比の代わりに「—」を持つ。保有のある 0.00 は文字を持つ", () => {
  const { bars } = compositionView(
    computed(held("1", "80.00"), held(null, "20.00"), held("5", "0.00"), unheld("2"), unheld("4")),
  );
  expect(bars.rows).toEqual([
    { key: "1", label: "合成業種1", held: true, percent: "80.00", width: 100 },
    { key: "unclassified", label: "未分類", held: true, percent: "20.00", width: 25 },
    { key: "5", label: "合成業種5", held: true, percent: "0.00", width: 0 },
    { key: "2", label: "合成業種2", held: false, percent: DASH, width: 0 },
    { key: "4", label: "合成業種4", held: false, percent: DASH, width: 0 },
  ]);
  // The dash stands exactly on the rows without holdings.
  expect(bars.rows.map(({ held: has, percent }) => has === (percent !== DASH))).toEqual(
    bars.rows.map(() => true),
  );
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
  expect(bars.rows.map(({ percent }) => percent)).toEqual(["60.00", DASH, "40.00"]);
});

test("計算不可の構成は、状態を残し、空のドーナツと空の横棒になる", () => {
  expect(compositionView(NOT_COMPUTABLE)).toEqual({
    status: "not_computable",
    donut: {
      segments: [],
      other: null,
      legend: [],
      description: "",
      ground: OTHER_COLOR,
      heldCount: 0,
      totalCount: 0,
    },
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
          legend: [
            { key: "1", label: "合成業種1", color: SECTOR_COLORS[0], percent: ["93.68", "%"] },
            {
              key: "unclassified",
              label: "未分類",
              color: SECTOR_COLORS[1],
              percent: ["6.32", "%"],
            },
          ],
          description: "合成業種1 93.68%、未分類 6.32%",
          ground: OTHER_COLOR,
          heldCount: 1,
          totalCount: 2,
        },
        bars: {
          rows: [
            { key: "1", label: "合成業種1", held: true, percent: "93.68", width: 100 },
            { key: "unclassified", label: "未分類", held: true, percent: "6.32", width: 6.7 },
            { key: "2", label: "合成業種2", held: false, percent: DASH, width: 0 },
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
          legend: [
            { key: "5", label: "合成業種5", color: SECTOR_COLORS[0], percent: ["100.00", "%"] },
          ],
          description: "合成業種5 100.00%",
          ground: OTHER_COLOR,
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

/** `dashboard.tsx` and the parts that only draw (docs/design.md 2.1). */
const PARTS = [
  "src/client/dashboard.tsx",
  "src/client/sector-charts.tsx",
  "src/client/figures.tsx",
  "src/client/notice-band.tsx",
];

test("dashboard.tsx と見た目だけの部品は、format と sectors を import しない", () => {
  const dashboard = imports("src/client/dashboard.tsx");
  expect(dashboard.filter((line) => /"\.\/(format|sectors)"/.test(line))).toEqual([]);
  // Of the bundle, `dashboard.tsx` reads the one function that makes it, and types.
  expect(dashboard.filter((line) => line.includes('"./result-view"'))).toEqual([
    'import { type AsOfParts, type ResultView, resultView, type SectorAxis } from "./result-view";',
  ]);
  const charts = imports("src/client/sector-charts.tsx");
  // The colour of the ground of the donut comes in the bundle since #355.
  expect(charts.filter((line) => /"\.\/(format|sectors|messages)"/.test(line))).toEqual([]);
  // The parts that only draw read types, not functions: of the bundle and of the texts.
  expect(charts).toEqual([
    'import { Fragment, useState } from "react";',
    'import type { BarsView, CompositionView, DonutView, SectorAxis } from "./result-view";',
    'import type { ChartNotes } from "./screen-state";',
  ]);
  expect(imports("src/client/figures.tsx")).toEqual([
    'import type { ResultView } from "./result-view";',
  ]);
  expect(imports("src/client/notice-band.tsx")).toEqual([
    'import type { FindingLine, NoticeView } from "./screen-state";',
  ]);
  for (const path of PARTS) {
    expect(code(read(path)), path).not.toMatch(
      /\b(formatYen|isSameFormattedYen|formatPercent|summarizeDonut|barRows|toHundredths)\b/,
    );
    expect(code(read(path)), path).not.toMatch(/\b(OTHER_COLOR|SECTOR_COLORS)\b|#[0-9a-f]{6}\b/);
  }
});

test("見た目だけの部品は、束を作る関数を呼ばず、数えも、つなぎも、選び直しもしない", () => {
  for (const path of PARTS.slice(1)) {
    const text = code(read(path));
    expect(text, path).not.toMatch(
      /\b(groupFindings|unknownCodeCount|asOfParts|omittedFindingCount|resultView|compositionView)\b/,
    );
    expect(text, path).not.toMatch(/\b(noticeView|chartNotes|MESSAGES)\b/);
    expect(text, path).not.toMatch(/\.(join|length|filter|reduce|sort|slice|split)\b/);
    expect(text, path).not.toMatch(/\?\?|\btoLocaleString\b|\bNumber\b|\bString\b/);
  }
  // `dashboard.tsx` hands the values on; it takes nothing apart and joins nothing either.
  expect(code(read("src/client/dashboard.tsx"))).not.toMatch(
    /\b(groupFindings|unknownCodeCount|asOfParts|omittedFindingCount)\b|\.(join|length)\b/,
  );
});

test("値に付く「—」「その他」「%」は、result-view.ts にだけ書いてある（部品には無い）", () => {
  const numbers = code(read("src/client/result-view.ts"));
  expect(numbers.match(/"—"|"その他"|"%"/g)).toEqual(['"—"', '"その他"', '"%"']);
  for (const path of PARTS) {
    const text = code(read(path));
    expect(text, path).not.toContain("—");
    expect(text, path).not.toContain("その他");
  }
  // The one "%" left in a part is in a heading, which stays in the JSX (#349).
  expect(code(read("src/client/sector-charts.tsx")).match(/.*%.*/g)).toEqual([
    "          <h2>業種別の構成比、%</h2>",
  ]);
  for (const path of PARTS.filter((part) => part !== "src/client/sector-charts.tsx")) {
    expect(code(read(path)), path).not.toContain("%");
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
  expect(files).toContain("src/client/figures.tsx");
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
