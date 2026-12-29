/**
 * `history.ts` compares the result on the screen with the results the browser kept
 * (docs/domain-rules.md 11, docs/design.md 6.8, #447). The tests give it synthetic results and read
 * the bundle. The first block has one test for each row of the table of section 11.
 */
import { expect, test, vi } from "vitest";
import type { Aggregation, SectorComposition, SectorShare } from "./api-response";
import {
  HISTORY_COLORS,
  HISTORY_OTHER_COLOR,
  type HistoryEntry,
  type HistoryView,
  historyView,
  MAX_PAST_DAYS,
} from "./history";

// Days are the local days of the browser. The zone is fixed before anything reads a date.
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

function aggregation(changes: Partial<Aggregation> = {}): Aggregation {
  const sectors = computed(held("1", "60.00"), held("2", "40.00"), unheld("3"));
  return {
    totalAssetValue: "100000",
    annualDividend: { lower: "1000", upper: "2000" },
    sector17: sectors,
    sector33: sectors,
    ...changes,
  };
}

/** An import at noon in Japan on the day (`2026-12-10`), or at the time written in full. */
function entry(when: string, changes: Partial<Aggregation> = {}): HistoryEntry {
  const savedAt = when.length === 10 ? `${when}T03:00:00.000Z` : when;
  return { savedAt, aggregation: aggregation(changes) };
}

const CURRENT = entry("2026-12-10");

function view(
  past: readonly HistoryEntry[],
  options: {
    current?: HistoryEntry;
    compareDay?: string | null | undefined;
    axis?: "sector17" | "sector33";
  } = {},
): HistoryView {
  return historyView({
    current: options.current ?? CURRENT,
    past,
    compareDay: options.compareDay,
    axis: options.axis ?? "sector17",
  });
}

function rows(result: HistoryView) {
  return result.allSectors.map(({ key, percent, diff, tag }) => ({ key, percent, diff, tag }));
}

// ---------------------------------------------------------------------------------------------
// The table of docs/domain-rules.md 11
// ---------------------------------------------------------------------------------------------

test("11 日時：使うのは取り込み日時だけで、取り込みの無い日の値は作らない", () => {
  const result = view([entry("2026-12-01"), entry("2026-12-07")]);
  expect(result.columns.map(({ day }) => day)).toEqual(["2026-12-01", "2026-12-07", "2026-12-10"]);
  expect(result.columns.map(({ dateLabel }) => dateLabel)).toEqual([
    "12月1日",
    "12月7日",
    "12月10日",
  ]);
  // The day is the local day of the time of the import, not the day in UTC.
  const lateEvening = view([entry("2026-12-08T16:30:00.000Z")]);
  expect(lateEvening.columns[0]?.day).toBe("2026-12-09");
});

test("11 1日に複数の取り込み：その日の最後の1件を使い、今回と同じ日の過去は使わない", () => {
  const result = view(
    [
      entry("2026-12-08T01:00:00.000Z", { totalAssetValue: "50000" }),
      entry("2026-12-08T05:00:00.000Z", { totalAssetValue: "70000" }),
      entry("2026-12-08T02:00:00.000Z", { totalAssetValue: "60000" }),
      // The same day as the current one, in Japan, though not in UTC.
      entry("2026-12-09T20:00:00.000Z", { totalAssetValue: "90000" }),
      // A day after the current one.
      entry("2026-12-12", { totalAssetValue: "95000" }),
    ],
    { current: entry("2026-12-10T04:00:00.000Z") },
  );
  expect(result.columns.map(({ day, assetValue }) => [day, assetValue])).toEqual([
    ["2026-12-08", "70,000"],
    ["2026-12-10", "100,000"],
  ]);
  expect(result.comparison?.assetValue.diff).toBe("+30,000");
});

test("11 金額の差：円に丸めて表示している値どうしを引く（今回 − 過去）", () => {
  const diff = (now: string, before: string) =>
    view([entry("2026-12-09", { totalAssetValue: before })], {
      current: entry("2026-12-10", { totalAssetValue: now }),
    }).comparison?.assetValue;
  expect(diff("1000.5", "1000.4")).toMatchObject({ diff: "+1", direction: "increase" });
  expect(diff("1000.4", "1000.5")).toMatchObject({ diff: "-1", direction: "decrease" });
  expect(diff("1000.4", "1000.1")).toMatchObject({ diff: "0", rate: "0.0", direction: "same" });
  expect(diff("1500000", "1000000")).toMatchObject({ diff: "+500,000", direction: "increase" });
});

test("11 評価額の増減率：絶対値で小数第1位に四捨五入（half up）し、符号を付ける。過去が0なら出さない", () => {
  const rate = (now: string, before: string) =>
    view([entry("2026-12-09", { totalAssetValue: before })], {
      current: entry("2026-12-10", { totalAssetValue: now }),
    }).comparison?.assetValue.rate;
  expect(rate("2001", "2000")).toBe("+0.1"); // 0.05 -> 0.1
  expect(rate("1999", "2000")).toBe("-0.1");
  expect(rate("2000", "2001")).toBe("-0.0"); // 0.04998 -> 0.0, the sign is the sign of the change
  expect(rate("9810000", "9350000")).toBe("+4.9"); // 4.9197
  expect(rate("1000", "2000")).toBe("-50.0");
  expect(rate("500", "0")).toBe("—");
  expect(rate("0", "0")).toBe("—");
});

test("11 年間配当見込みの差：下限どうし、上限どうしを引き、同じなら1つだけ出す。増減率は出さない", () => {
  const dividend = (now: [string, string], before: [string, string]) =>
    view([entry("2026-12-09", { annualDividend: { lower: before[0], upper: before[1] } })], {
      current: entry("2026-12-10", { annualDividend: { lower: now[0], upper: now[1] } }),
    }).comparison?.dividend;
  expect(dividend(["5000", "6000"], ["4000", "5000"])).toEqual({
    kind: "single",
    diff: "+1,000",
    direction: "increase",
  });
  expect(dividend(["5000", "7000"], ["4000", "5000"])).toEqual({
    kind: "range",
    lower: "+1,000",
    upper: "+2,000",
  });
  expect(dividend(["4000", "5000"], ["4000", "5000"])).toEqual({
    kind: "single",
    diff: "0",
    direction: "same",
  });
  expect(dividend(["3000", "5000"], ["4000", "4000"])).toEqual({
    kind: "range",
    lower: "-1,000",
    upper: "+1,000",
  });
  // The two ends are compared after rounding to the yen the screen shows.
  expect(dividend(["4000.4", "5000.6"], ["3999.6", "5000.5"])).toEqual({
    kind: "single",
    diff: "0",
    direction: "same",
  });
  expect(Object.keys(dividend(["1", "2"], ["1", "1"]) ?? {})).not.toContain("rate");
});

test("11 構成比の差：小数2桁の構成比どうしを業種コードで引き、未分類は未分類どうしで比べる", () => {
  const before = computed(held("1", "50.00"), held("2", "30.00"), held(null, "20.00"));
  const now = computed(held("1", "45.50"), held("2", "30.00"), held(null, "24.50"));
  const result = view([entry("2026-12-09", { sector17: before })], {
    current: entry("2026-12-10", { sector17: now }),
  });
  expect(rows(result)).toEqual([
    { key: "1", percent: "45.50", diff: "-4.50", tag: null },
    { key: "2", percent: "30.00", diff: "0.00", tag: null },
    { key: "unclassified", percent: "24.50", diff: "+4.50", tag: null },
  ]);
  // The two axes are compared on their own.
  const other = view([entry("2026-12-09")], { axis: "sector33" });
  expect(other.allSectors.length).toBe(3);
});

test("11 構成比の差：丸めのため、差の合計が0にならないことがある", () => {
  const before = computed(held("1", "33.33"), held("2", "33.33"), held("3", "33.34"));
  const now = computed(held("1", "33.34"), held("2", "33.34"), held("3", "33.34"));
  const result = view([entry("2026-12-09", { sector17: before })], {
    current: entry("2026-12-10", { sector17: now }),
  });
  expect(result.allSectors.map(({ diff }) => diff)).toEqual(["+0.01", "+0.01", "0.00"]);
});

test("11 片方だけにある業種：保有の有無は held で見る。過去に無ければ「新規」、今回に無ければ「なくなった」", () => {
  const before = computed(held("1", "70.00"), held("2", "30.00"), unheld("3"), held("4", "0.00"));
  const now = computed(held("1", "60.00"), held("3", "0.00"), held("4", "40.00"), unheld("2"));
  const result = view([entry("2026-12-09", { sector17: before })], {
    current: entry("2026-12-10", { sector17: now }),
  });
  expect(rows(result)).toEqual([
    { key: "1", percent: "60.00", diff: "-10.00", tag: null },
    // Held now with 0.00, not held before.
    { key: "3", percent: "0.00", diff: "0.00", tag: "新規" },
    { key: "4", percent: "40.00", diff: "+40.00", tag: null },
    // Held before, not held now.
    { key: "2", percent: "0.00", diff: "-30.00", tag: "なくなった" },
  ]);
});

test("11 いちばん増えた・減った業種：差で選び、未分類を含め、同じ差なら業種コードの昇順、未分類は最後", () => {
  const moved = (before: SectorComposition, now: SectorComposition) => {
    const result = view([entry("2026-12-09", { sector17: before })], {
      current: entry("2026-12-10", { sector17: now }),
    }).comparison;
    return [result?.mostIncreased?.key ?? null, result?.mostDecreased?.key ?? null];
  };
  expect(
    moved(
      computed(held("1", "50.00"), held("2", "30.00"), held(null, "20.00")),
      computed(held("1", "30.00"), held("2", "30.00"), held(null, "40.00")),
    ),
  ).toEqual(["unclassified", "1"]);
  // Tied: the smaller code, as a number (2 before 10), and the unclassified one last.
  expect(
    moved(
      computed(held("10", "20.00"), held("2", "20.00"), held(null, "20.00"), held("4", "40.00")),
      computed(held("10", "30.00"), held("2", "30.00"), held(null, "30.00"), held("4", "10.00")),
    ),
  ).toEqual(["2", "4"]);
  expect(
    moved(
      computed(held("1", "50.00"), held(null, "50.00")),
      computed(held("1", "40.00"), held(null, "60.00")),
    ),
  ).toEqual(["unclassified", "1"]);
  expect(
    moved(
      computed(held("5", "20.00"), held(null, "20.00"), held("1", "60.00")),
      computed(held("5", "30.00"), held(null, "30.00"), held("1", "40.00")),
    ),
  ).toEqual(["5", "1"]);
  // A side without a sector that moved is left out.
  const same = computed(held("1", "50.00"), held("2", "50.00"));
  expect(moved(same, same)).toEqual([null, null]);
  expect(
    moved(
      computed(held("1", "50.00"), held("2", "50.00")),
      computed(held("1", "60.00"), held("2", "40.00")),
    ),
  ).toEqual(["1", "2"]);
  expect(
    moved(computed(held("1", "100.00")), computed(held("1", "100.00"), held("2", "0.00"))),
  ).toEqual([null, null]);
});

test("11 計算不可：どちらかの構成が計算不可なら構成比の差を出さない。金額の差は出す", () => {
  const past = entry("2026-12-09", { totalAssetValue: "0", sector17: NOT_COMPUTABLE });
  const result = view([past]);
  expect(result.comparison?.assetValue).toEqual({
    diff: "+100,000",
    rate: "—",
    direction: "increase",
  });
  expect(result.legend.map(({ diff }) => diff)).toEqual(["—", "—"]);
  expect(result.allSectors.map(({ diff, tag }) => [diff, tag])).toEqual([
    ["—", null],
    ["—", null],
    ["—", null],
  ]);
  expect(result.comparison?.mostIncreased).toBeNull();
  expect(result.comparison?.mostDecreased).toBeNull();
  // The day without a composition has no bar and shows the dash in the ratios.
  expect(result.columns[0]).toMatchObject({ hasBar: false, height: 0, stack: [], assetValue: "0" });
  expect(result.legend[0]?.byDay).toEqual(["—", "60.00"]);

  // The current one cannot be computed: no chart, and the amounts are still compared.
  const now = entry("2026-12-10", { totalAssetValue: "0", sector17: NOT_COMPUTABLE });
  const noChart = view([entry("2026-12-09")], { current: now });
  expect(noChart.computable).toBe(false);
  expect(noChart.legend).toEqual([]);
  expect(noChart.allSectors).toEqual([]);
  expect(noChart.columns.map(({ hasBar }) => hasBar)).toEqual([false, false]);
  expect(noChart.comparison?.assetValue).toMatchObject({ diff: "-100,000", rate: "-100.0" });
});

test("11 業種の分類と配当予想：それぞれの取り込みのときの値をそのまま使う", () => {
  // The same sector has another name in the older result; the name of the current one is shown.
  const before: SectorComposition = computed({
    code: "1",
    name: "旧名称",
    ratio: "100.00",
    held: true,
  });
  const now: SectorComposition = computed({
    code: "1",
    name: "新名称",
    ratio: "100.00",
    held: true,
  });
  const result = view([entry("2026-12-09", { sector17: before })], {
    current: entry("2026-12-10", { sector17: now }),
  });
  expect(result.allSectors.map(({ label }) => label)).toEqual(["新名称"]);
  // The result of a day is read as it was saved: its own ratios, not the ones of the current one.
  expect(result.columns[0]?.stack.map(({ hundredths }) => hundredths)).toEqual([10000]);
});

test("11 損益との違い・銘柄ごとの差：損益や銘柄ごとの値は束に入れない", () => {
  const keys = (value: object): string[] =>
    Object.entries(value).flatMap(([key, inner]) =>
      inner !== null && typeof inner === "object" && !Array.isArray(inner)
        ? [key, ...keys(inner)]
        : [key],
    );
  const found = keys(view([entry("2026-12-09")]));
  for (const name of ["profit", "loss", "gain", "holdings", "stocks", "stock"]) {
    expect(found).not.toContain(name);
  }
});

test("11 計算：金額は BigInt で計算し、Number.MAX_SAFE_INTEGER を超えても桁が落ちない", () => {
  const big = "12345678901234567890";
  const result = view([entry("2026-12-09", { totalAssetValue: "12345678901234567000" })], {
    current: entry("2026-12-10", { totalAssetValue: big }),
  });
  expect(result.comparison?.assetValue.diff).toBe("+890");
  expect(result.columns.map(({ assetValue }) => assetValue)).toEqual([
    "12,345,678,901,234,567,000",
    "12,345,678,901,234,567,890",
  ]);
  const beyond = view([entry("2026-12-09", { totalAssetValue: "9007199254740993" })], {
    current: entry("2026-12-10", { totalAssetValue: "9007199254740995" }),
  });
  expect(beyond.comparison?.assetValue.diff).toBe("+2");
  expect(beyond.comparison?.assetValue.rate).toBe("+0.0");
  // The dividend is computed the same way.
  const dividend = view(
    [
      entry("2026-12-09", {
        annualDividend: { lower: "9007199254740993", upper: "9007199254740993" },
      }),
    ],
    {
      current: entry("2026-12-10", {
        annualDividend: { lower: "9007199254740995", upper: "9007199254740995" },
      }),
    },
  );
  expect(dividend.comparison?.dividend).toEqual({
    kind: "single",
    diff: "+2",
    direction: "increase",
  });
});

// ---------------------------------------------------------------------------------------------
// Days, colours, and the other cases of the Issue
// ---------------------------------------------------------------------------------------------

test("過去の保存分が0件のとき：今回の1日分だけで、差は出さない", () => {
  const result = view([]);
  expect(result.columns.map(({ day, isCurrent }) => [day, isCurrent])).toEqual([
    ["2026-12-10", true],
  ]);
  expect(result.comparison).toBeNull();
  expect(result.compareDay).toBeNull();
  expect(result.choices).toEqual([]);
  expect(result.legend.map(({ diff, tag }) => [diff, tag])).toEqual([
    [null, null],
    [null, null],
  ]);
  expect(result.allSectors.every(({ diff }) => diff === null)).toBe(true);
  expect(result.columns[0]).toMatchObject({ hasBar: true, height: 100 });
  // The entry that is the current one itself is not a day to compare with.
  expect(view([CURRENT]).comparison).toBeNull();
});

test("過去の保存分が1件のとき：その日と比べる", () => {
  const result = view([entry("2026-12-09")]);
  expect(result.columns.map(({ day }) => day)).toEqual(["2026-12-09", "2026-12-10"]);
  expect(result.choices).toEqual([{ day: "2026-12-09", dateLabel: "12月9日" }]);
  expect(result.compareDay).toBe("2026-12-09");
  expect(result.comparison).toMatchObject({ day: "2026-12-09", dateLabel: "12月9日" });
});

test("過去の保存分が8日分より多いとき：新しい方から7日分を、古い順に並べる", () => {
  const past = Array.from({ length: 12 }, (_, index) =>
    entry(`2026-11-${String(index + 10).padStart(2, "0")}`),
  );
  const result = view([...past].reverse());
  expect(MAX_PAST_DAYS).toBe(7);
  expect(result.columns.map(({ day }) => day)).toEqual([
    "2026-11-15",
    "2026-11-16",
    "2026-11-17",
    "2026-11-18",
    "2026-11-19",
    "2026-11-20",
    "2026-11-21",
    "2026-12-10",
  ]);
  expect(result.choices.map(({ day }) => day)).toEqual([
    "2026-11-21",
    "2026-11-20",
    "2026-11-19",
    "2026-11-18",
    "2026-11-17",
    "2026-11-16",
    "2026-11-15",
  ]);
  // The first day to compare with is the one before the current one, not the oldest.
  expect(result.compareDay).toBe("2026-11-21");
});

test("年をまたぐとき：今回と違う年の日付には年を付ける", () => {
  const result = view([entry("2025-12-30"), entry("2026-01-02")], {
    current: entry("2026-01-05"),
  });
  expect(result.columns.map(({ dateLabel }) => dateLabel)).toEqual([
    "2025年12月30日",
    "1月2日",
    "1月5日",
  ]);
  expect(result.choices.map(({ dateLabel }) => dateLabel)).toEqual(["1月2日", "2025年12月30日"]);
  expect(result.comparison?.dateLabel).toBe("1月2日");
  expect(view([entry("2025-12-30")], { current: entry("2026-01-05") }).comparison?.dateLabel).toBe(
    "2025年12月30日",
  );
});

test("比べる日：選んだ日と比べ、選べない日は1つ前の日にする", () => {
  const past = [entry("2026-12-01", { totalAssetValue: "50000" }), entry("2026-12-09")];
  expect(view(past, { compareDay: "2026-12-01" }).comparison).toMatchObject({
    day: "2026-12-01",
    assetValue: { diff: "+50,000", rate: "+100.0" },
  });
  for (const compareDay of [undefined, null, "2026-12-05", "not a day", "2026-12-10"]) {
    expect(view(past, { compareDay }).compareDay, String(compareDay)).toBe("2026-12-09");
  }
});

test("比べる日を変えても、業種の色と並びが変わらない", () => {
  const now = computed(
    ...Array.from({ length: 10 }, (_, index) =>
      held(String(index + 1), index === 9 ? "5.00" : "15.00"),
    ),
    unheld("11"),
  );
  const older = computed(held("10", "50.00"), held("9", "30.00"), held("11", "20.00"));
  const oldest = computed(held("1", "100.00"));
  const past = [
    entry("2026-12-01", { sector17: oldest }),
    entry("2026-12-05", { sector17: older }),
    entry("2026-12-09", { sector17: computed(held("2", "100.00")) }),
  ];
  const current = entry("2026-12-10", { sector17: now });
  const views = ["2026-12-01", "2026-12-05", "2026-12-09"].map((compareDay) =>
    view(past, { current, compareDay }),
  );
  const shape = (result: HistoryView) => ({
    legend: result.legend.map(({ key, label, color, percent }) => ({ key, label, color, percent })),
    all: result.allSectors.map(({ key, color, percent }) => ({ key, color, percent })),
    bars: result.columns.map(({ stack }) => stack.map(({ key, color }) => [key, color])),
  });
  expect(shape(views[1] as HistoryView)).toEqual(shape(views[0] as HistoryView));
  expect(shape(views[2] as HistoryView)).toEqual(shape(views[0] as HistoryView));
  // The colours go to the eight largest sectors of the current result, from the top.
  expect(views[0]?.legend.map(({ key, color }) => [key, color])).toEqual([
    ["1", HISTORY_COLORS[0]],
    ["2", HISTORY_COLORS[1]],
    ["3", HISTORY_COLORS[2]],
    ["4", HISTORY_COLORS[3]],
    ["5", HISTORY_COLORS[4]],
    ["6", HISTORY_COLORS[5]],
    ["7", HISTORY_COLORS[6]],
    ["8", HISTORY_COLORS[7]],
    ["other", HISTORY_OTHER_COLOR],
  ]);
  expect(HISTORY_COLORS).toEqual([
    "#257de0",
    "#f47230",
    "#00b894",
    "#f2a600",
    "#ee7fac",
    "#008a17",
    "#6a4ce2",
    "#ec4647",
  ]);
  expect(HISTORY_OTHER_COLOR).toBe("#aab4be");
  // The rest are summed in the row of "その他", and the sectors beyond keep the grey in the list.
  expect(views[0]?.legend.at(-1)).toMatchObject({ label: "その他", percent: "20.00" });
  expect(views[0]?.allSectors.slice(8).map(({ color }) => color)).toEqual([
    HISTORY_OTHER_COLOR,
    HISTORY_OTHER_COLOR,
    HISTORY_OTHER_COLOR,
  ]);
  // A sector that is large only on an older day is grey there, because it has no colour now.
  expect(views[1]?.columns[1]?.stack.at(-1)).toMatchObject({
    key: "other",
    // Sectors 9, 10 and 11 hold 30.00, 50.00 and 20.00 there, and none has a colour now.
    hundredths: 3000 + 5000 + 2000,
  });
});

test("今は8業種以内でも、過去の日に色の無い業種があれば、凡例に「その他」の行を出す", () => {
  const past = [
    entry("2026-12-08", { sector17: computed(held("1", "70.00"), held("2", "30.00")) }),
    entry("2026-12-09", { sector17: computed(held("1", "100.00")) }),
  ];
  const current = entry("2026-12-10", { sector17: computed(held("1", "100.00"), unheld("2")) });
  for (const [compareDay, diff] of [
    ["2026-12-08", "-30.00"],
    ["2026-12-09", "0.00"],
  ] as const) {
    const result = view(past, { current, compareDay });
    expect(result.legend.map(({ key }) => key)).toEqual(["1", "other"]);
    expect(result.legend.at(-1)).toMatchObject({
      label: "その他",
      percent: "0.00",
      diff,
      byDay: ["30.00", "0.00", "0.00"],
    });
    // Every bar has the same parts as the legend, so each part drawn has a name beside it.
    for (const { stack } of result.columns) {
      expect(stack.map(({ key }) => key)).toEqual(["1", "other"]);
    }
  }
});

test("新しい業種・なくなった業種・未分類を、業種コードで対応させる", () => {
  const before = computed(held("1", "60.00"), held(null, "40.00"));
  const now = computed(held("1", "50.00"), held("2", "50.00"));
  const result = view([entry("2026-12-09", { sector17: before })], {
    current: entry("2026-12-10", { sector17: now }),
  });
  expect(rows(result)).toEqual([
    { key: "1", percent: "50.00", diff: "-10.00", tag: null },
    { key: "2", percent: "50.00", diff: "+50.00", tag: "新規" },
    // A sector that only the older result lists, after the sectors of the current one.
    { key: "unclassified", percent: "0.00", diff: "-40.00", tag: "なくなった" },
  ]);
  expect(result.allSectors.at(-1)?.label).toBe("未分類");
  expect(result.comparison?.mostIncreased).toEqual({
    key: "2",
    label: "合成業種2",
    diff: "+50.00",
  });
  expect(result.comparison?.mostDecreased).toEqual({
    key: "unclassified",
    label: "未分類",
    diff: "-40.00",
  });
});

test("評価額の合計が0の日：日付だけを出し、棒は描かない", () => {
  const result = view([entry("2026-12-09", { totalAssetValue: "0", sector17: NOT_COMPUTABLE })]);
  expect(result.columns[0]).toMatchObject({
    day: "2026-12-09",
    dateLabel: "12月9日",
    hasBar: false,
    height: 0,
    stack: [],
  });
  expect(result.columns[1]).toMatchObject({ hasBar: true, height: 100 });
});

test("棒の高さは、いちばん高い日を100とした割合で、積み上げは並びの順に並ぶ", () => {
  const result = view([entry("2026-12-09", { totalAssetValue: "25000" })]);
  expect(result.columns.map(({ height }) => height)).toEqual([25, 100]);
  expect(result.columns[1]?.stack).toEqual([
    { key: "1", color: HISTORY_COLORS[0], hundredths: 6000 },
    { key: "2", color: HISTORY_COLORS[1], hundredths: 4000 },
  ]);
  const wide = view([entry("2026-12-09", { totalAssetValue: "12345678901234567890" })]);
  expect(wide.columns.map(({ height }) => height)).toEqual([100, 0]);
});

test("棒の上の金額：1万円以上は万円に四捨五入し、それより小さければ円", () => {
  const label = (total: string) =>
    view([entry("2026-12-09", { totalAssetValue: total })]).columns[0]?.assetLabel;
  expect(label("9999")).toBe("9,999円");
  expect(label("9999.4")).toBe("9,999円");
  expect(label("10000")).toBe("1万円");
  expect(label("14999")).toBe("1万円");
  expect(label("15000")).toBe("2万円");
  expect(label("123456789")).toBe("12,346万円");
  expect(label("0")).toBe("0円");
});

test("日ごとの構成比は、日の並びと同じ順に、構成を計算できない日は「—」で入る", () => {
  const result = view([
    entry("2026-12-08", { sector17: computed(held("2", "100.00")) }),
    entry("2026-12-09", { totalAssetValue: "0", sector17: NOT_COMPUTABLE }),
  ]);
  expect(result.legend.map(({ key, byDay }) => [key, byDay])).toEqual([
    ["1", ["0.00", "—", "60.00"]],
    ["2", ["100.00", "—", "40.00"]],
  ]);
  expect(result.allSectors.at(-1)?.byDay).toEqual(["0.00", "—", "0.00"]);
});

test("17業種と33業種は別々に比べる", () => {
  const s17 = computed(held("1", "100.00"));
  const s33 = computed(held("0050", "70.00"), held("0100", "30.00"));
  const past17 = computed(held("1", "100.00"));
  const past33 = computed(held("0050", "40.00"), held("0100", "60.00"));
  const past = [entry("2026-12-09", { sector17: past17, sector33: past33 })];
  const current = entry("2026-12-10", { sector17: s17, sector33: s33 });
  expect(rows(view(past, { current, axis: "sector17" }))).toEqual([
    { key: "1", percent: "100.00", diff: "0.00", tag: null },
  ]);
  expect(rows(view(past, { current, axis: "sector33" }))).toEqual([
    { key: "0050", percent: "70.00", diff: "+30.00", tag: null },
    { key: "0100", percent: "30.00", diff: "-30.00", tag: null },
  ]);
});

test("取り込み日時が読めない保存分は、並べずに飛ばす", () => {
  const broken: HistoryEntry = { savedAt: "not a time", aggregation: aggregation() };
  const result = view([broken, entry("2026-12-09")]);
  expect(result.columns.map(({ day }) => day)).toEqual(["2026-12-09", "2026-12-10"]);
});
