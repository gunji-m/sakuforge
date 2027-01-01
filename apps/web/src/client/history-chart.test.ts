/**
 * `history-chart.tsx` draws the bundle of `history.ts` as it is (docs/design.md 6.8, #448). The
 * tests give it bundles made from synthetic results and read the markup it renders: the days, the
 * ribbons, the list of sectors with its names and ratios, and the attributes that carry the state.
 * The two choices (a sector, a day) need a browser to click; here the first render is read, and
 * the sources are read for what must not be in them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { expect, test, vi } from "vitest";
import type { Aggregation, SectorComposition, SectorShare } from "./api-response";
import { type HistoryEntry, historyView } from "./history";
import { HistoryChart, Plot } from "./history-chart";

// Days are the local days of the browser. The zone is fixed before anything reads a date.
vi.hoisted(() => {
  process.env.TZ = "Asia/Tokyo";
});

const { renderToStaticMarkup } = (await import("react-dom/server" as string)) as {
  renderToStaticMarkup: (element: ReactElement) => string;
};

const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function held(code: string | null, ratio: string): SectorShare {
  return code === null
    ? { code: null, name: null, ratio, held: true }
    : { code, name: `合成業種${code}`, ratio, held: true };
}

function computed(...sectors: SectorShare[]): SectorComposition {
  return { status: "computed", sectors };
}

function aggregation(
  total: string,
  sectors: SectorComposition = computed(held("1", "60.00"), held("2", "40.00")),
): Aggregation {
  return {
    totalAssetValue: total,
    annualDividend: { lower: "1000", upper: "2000" },
    sector17: sectors,
    sector33: sectors,
  };
}

function entry(day: string, total: string, sectors?: SectorComposition): HistoryEntry {
  return { savedAt: `${day}T03:00:00.000Z`, aggregation: aggregation(total, sectors) };
}

/** Held sectors, `count` of them with the same ratio but the last, which takes the rest. */
function manySectors(count: number): SectorComposition {
  const each = Math.floor(10000 / count);
  const ratio = (hundredths: number) =>
    `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`;
  return computed(
    ...Array.from({ length: count }, (_, index) =>
      held(String(index + 1), ratio(index === count - 1 ? 10000 - each * (count - 1) : each)),
    ),
  );
}

function render(current: HistoryEntry, past: readonly HistoryEntry[], compareDay?: string): string {
  const view = historyView({ current, past, compareDay, axis: "sector17" });
  return renderToStaticMarkup(
    createElement(HistoryChart, { chart: view, onCompareDayChange: () => undefined }),
  );
}

const CURRENT = entry("2026-12-10", "200000");
const PAST = [entry("2026-11-27", "100000"), entry("2026-11-05", "150000")];

function count(markup: string, pattern: RegExp): number {
  return (markup.match(pattern) ?? []).length;
}

/** The button of a day, whose 月 and 日 are apart so that it can wrap between them. */
function pressedDay(pressed: "true" | "false", ...parts: string[]): RegExp {
  const label = parts.map((part) => `<span class="history-day-part">${part}</span>`).join("");
  return new RegExp(`aria-pressed="${pressed}"[^>]*>${label}</button>`);
}

test("過去の日があるとき：日ごとの棒と、棒の間の帯と、日付のボタンが出る", () => {
  const markup = render(CURRENT, PAST);
  // Three days: three bars of two parts each, two ribbons of two sectors each.
  expect(count(markup, /class="history-part[ "]/g)).toBe(6);
  expect(count(markup, /class="history-ribbon[ "]/g)).toBe(4);
  // The ribbons are in nested svgs that stretch, so that the text beside them does not.
  expect(count(markup, /preserveAspectRatio="none"/g)).toBe(2);
  // The days that can be chosen are buttons; the current day is not.
  expect(count(markup, /class="history-day"/g)).toBe(2);
  expect(markup).toContain('class="history-day history-day-now" aria-current="date"');
  expect(markup).toContain("11月5日");
  expect(markup).toContain("11月27日");
  expect(markup).toContain("12月10日");
  // The day compared with (the day before) is pressed; the other is not.
  expect(markup).toMatch(pressedDay("true", "11月", "27日"));
  expect(markup).toMatch(pressedDay("false", "11月", "5日"));
  // The amounts stand above the day compared with and the current one only.
  expect(markup).toContain(">10万円<");
  expect(markup).toContain(">20万円<");
  expect(markup).not.toContain(">15万円<");
});

test("比べる日を選び直すと、その日のボタンが押された状態になり、それより前の棒と帯は薄くなる", () => {
  const markup = render(CURRENT, PAST, "2026-11-05");
  expect(markup).toMatch(pressedDay("true", "11月", "5日"));
  expect(markup).toMatch(pressedDay("false", "11月", "27日"));
  expect(markup).not.toContain("history-old");
  const later = render(CURRENT, PAST, "2026-11-27");
  // The oldest bar and the ribbon from it are drawn faint.
  expect(count(later, /history-part history-old/g)).toBe(2);
  expect(count(later, /history-ribbon history-old/g)).toBe(2);
});

test("業種の一覧：すべての色の業種に、名前と構成比が文字で出て、選ぶボタンになる", () => {
  const markup = render(CURRENT, PAST);
  expect(count(markup, /class="history-name"/g)).toBe(2);
  expect(markup).toContain("合成業種1");
  expect(markup).toContain("60.00%");
  expect(markup).toContain("合成業種2");
  expect(markup).toContain("40.00%");
  expect(count(markup, /class="history-name" aria-pressed="false"/g)).toBe(2);
  // Every colour of the bars is in the list as a swatch.
  for (const color of ["#257de0", "#f47230"]) expect(markup).toContain(color);
  // The difference stands beside each name when there is a day to compare with.
  expect(count(markup, /class="history-diff"/g)).toBe(2);
  expect(markup).toContain("0.00");
});

test("新しい業種の「新規」は業種名の側に付き、構成比と差の欄の幅を変えない", () => {
  const before = computed(held("1", "100.00"));
  const markup = render(CURRENT, [entry("2026-11-27", "100000", before)]);
  expect(markup).toContain(
    '<span class="history-label">合成業種2<span class="history-tag">新規</span></span>',
  );
  expect(markup).toContain('<span class="history-diff history-up">+40.00</span>');
});

test("日数が多いとき：今回の隣の日の金額は、棒の右端にそろえて今回の金額と離す", () => {
  const past = ["2026-11-27", "2026-11-20", "2026-11-13", "2026-11-06"].map((day) =>
    entry(day, "100000"),
  );
  expect(render(CURRENT, past)).toMatch(/text-anchor="end">10万円</);
  // With few days there is room, and beside another day there is nothing to stand clear of.
  expect(render(CURRENT, past.slice(0, 2))).toMatch(/text-anchor="middle">10万円</);
  expect(render(CURRENT, past, "2026-11-13")).toMatch(/text-anchor="middle">10万円</);
});

test("初回：1日分の棒を幅いっぱいに出し、日付は選べず、差も出さない", () => {
  const markup = render(CURRENT, []);
  expect(count(markup, /class="history-part[ "]/g)).toBe(2);
  expect(markup).toContain('width="100%"');
  expect(markup).not.toContain("history-ribbon");
  expect(markup).not.toContain('class="history-day"');
  expect(markup).toContain('aria-current="date"');
  expect(markup).not.toContain("history-diff");
  expect(markup).toContain("合成業種1");
  expect(markup).toContain("20万円");
});

test("構成を計算できない日を含むとき：その日は日付だけで、棒も帯もつながない", () => {
  const notComputable: SectorComposition = { status: "not_computable", sectors: [] };
  const markup = render(CURRENT, [
    entry("2026-11-27", "100000"),
    entry("2026-11-05", "150000", notComputable),
  ]);
  expect(markup).toContain("11月5日");
  // Two bars (current and 11/27) and the one ribbon between them.
  expect(count(markup, /class="history-part[ "]/g)).toBe(4);
  expect(count(markup, /class="history-ribbon[ "]/g)).toBe(2);
  expect(count(markup, /preserveAspectRatio="none"/g)).toBe(2);
});

test("今回の構成を計算できないとき：何も描かない", () => {
  const notComputable: SectorComposition = { status: "not_computable", sectors: [] };
  expect(render(entry("2026-12-10", "0", notComputable), PAST)).toBe("");
  expect(render(entry("2026-12-10", "0"), PAST)).toBe("");
});

test("9業種以上あるとき：色は8業種までで、残りは「その他」の1行にまとまる", () => {
  const current = entry("2026-12-10", "200000", manySectors(12));
  const markup = render(current, [entry("2026-11-27", "100000", manySectors(12))]);
  // Eight coloured sectors and the grey rest: nine rows, nine parts in each of the two bars.
  expect(count(markup, /class="history-name"/g)).toBe(9);
  expect(count(markup, /class="history-part[ "]/g)).toBe(18);
  expect(markup).toContain("その他");
  expect(markup).toContain("#aab4be");
  expect(markup).not.toContain("合成業種9");
  expect(markup).not.toContain("合成業種12");
});

test("棒と帯は、横を割合（%）、縦を画素で指定し、style 属性を使わない", () => {
  const markup = render(CURRENT, PAST);
  expect(markup).not.toContain("style=");
  expect(markup).toMatch(/<rect class="history-part"[^>]* x="[0-9.]+%" y="[0-9.]+"/);
  expect(markup).toMatch(/<svg x="[0-9.]+%" y="0" width="[0-9.]+%" height="308"/);
  const source = readFileSync(join(WEB_ROOT, "src/client/history-chart.tsx"), "utf8");
  expect(source).not.toMatch(/\bstyle=/);
});

test("動きは、prefers-reduced-motion で止める。フォーカスは見える", () => {
  const css = readFileSync(join(WEB_ROOT, "app/globals.css"), "utf8");
  const reduced = css.slice(
    css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .history-part"),
  );
  expect(reduced).toMatch(/\.history-part,[\s\S]*\.history-ribbon,[\s\S]*transition: none;/);
  expect(css).toMatch(
    /\.history-day:focus-visible,\s*\.history-name:focus-visible\s*\{\s*outline: 2px solid/,
  );
});

/** The y of each amount and each ratio drawn, by the x they stand at. */
function labelYs(markup: string, className: string): Map<string, number> {
  const found = new Map<string, number>();
  const pattern = new RegExp(
    `<text class="${className}" x="([0-9.]+%)" y="(-?[0-9.]+)"[^>]*>`,
    "g",
  );
  for (const match of markup.matchAll(pattern)) {
    found.set(match[1] as string, Number(match[2]));
  }
  return found;
}

function pickedMarkup(
  current: HistoryEntry,
  past: readonly HistoryEntry[],
  key: string,
  compareDay: string,
): string {
  const view = historyView({ current, past, compareDay, axis: "sector17" });
  const active = view.legend.find((row) => row.key === key) ?? null;
  expect(active).not.toBeNull();
  return renderToStaticMarkup(createElement(Plot, { chart: view, active }));
}

/** A ratio is 14px tall and an amount 15px: their baselines must be at least this far apart. */
const CLEAR = 15;

function expectClear(markup: string): void {
  const totals = labelYs(markup, "history-total");
  const shares = labelYs(markup, "history-share");
  expect(totals.size).toBe(2);
  expect(shares.size).toBe(2);
  for (const [x, total] of totals) {
    const share = shares.get(x);
    expect(share).toBeDefined();
    expect((share as number) - total).toBeGreaterThanOrEqual(CLEAR);
    // The amount stays inside the drawing.
    expect(total).toBeGreaterThanOrEqual(15);
  }
}

function withUnclassified(ratio: string, other: string): SectorComposition {
  return computed(held("1", other), { code: null, name: null, ratio, held: true });
}

test("業種を選ぶ：一番上の小さな区分の構成比と評価額が重ならない（#462）", () => {
  const sectors = withUnclassified("5.00", "95.00");
  expectClear(
    pickedMarkup(
      entry("2026-12-10", "200000", sectors),
      [entry("2026-11-27", "100000", sectors)],
      "unclassified",
      "2026-11-27",
    ),
  );
});

test("業種を選ぶ：構成比0.00%の業種でも、構成比と評価額が重ならない（#462）", () => {
  const sectors = withUnclassified("0.00", "100.00");
  expectClear(
    pickedMarkup(
      entry("2026-12-10", "200000", sectors),
      [entry("2026-11-27", "100000", sectors)],
      "unclassified",
      "2026-11-27",
    ),
  );
});

test("業種を選ぶ：一番上の薄い区分のすぐ下の業種でも、構成比と評価額が重ならない（#462）", () => {
  const sectors = computed(held("1", "94.00"), held("2", "5.00"), held(null, "1.00"));
  const markup = pickedMarkup(
    entry("2026-12-10", "200000", sectors),
    [entry("2026-11-27", "180000", sectors)],
    "2",
    "2026-11-27",
  );
  expectClear(markup);
});

test("業種を選ばない：評価額が、図の上端で切れない（#462）", () => {
  const totals = labelYs(render(CURRENT, PAST, "2026-11-27"), "history-total");
  expect(totals.size).toBe(2);
  for (const y of totals.values()) expect(y).toBeGreaterThanOrEqual(15);
});
