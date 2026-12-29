/**
 * Compares the result on the screen with the results the browser kept, and makes the figures the
 * comparison chart draws, already formatted (docs/domain-rules.md 11, docs/design.md 6.8, #447).
 *
 * Pure functions: nothing here reads the clock. `Date` is used only to read the local day of a time
 * that is passed in. Amounts are computed as `BigInt` from the yen the screen shows, and ratios as
 * whole hundredths of a percent; no amount is ever a `number`.
 *
 * The form of a sentence is not written here: this file may not read `messages.ts`. The words that
 * go with a value (the dash, "その他", "新規", "なくなった", the unit of an amount label) are written
 * here, next to the decision whether to show them, as in `result-view.ts`.
 */
import type { Aggregation, SectorComposition, SectorShare } from "./api-response";
import { formatYen } from "./format";
import { MISSING, OTHER_LABEL, type SectorAxis } from "./result-view";
import { formatPercent, sectorLabel, toHundredths } from "./sectors";

/** The most days that stand beside the current one (docs/design.md 6.8). */
export const MAX_PAST_DAYS = 7;
/** The most sectors that get a colour of their own; the rest share `HISTORY_OTHER_COLOR`. */
export const MAX_COLORED_SECTORS = 8;
/** From the top: the colour of the largest sector now, then the next, and so on. */
export const HISTORY_COLORS = [
  "#257de0",
  "#f47230",
  "#00b894",
  "#f2a600",
  "#ee7fac",
  "#008a17",
  "#6a4ce2",
  "#ec4647",
] as const;
export const HISTORY_OTHER_COLOR = "#aab4be";

/** The word for a sector that is held now and was not held on the day compared. */
const NEW_LABEL = "新規";
/** The word for a sector that was held on the day compared and is not held now. */
const GONE_LABEL = "なくなった";
const MAN_YEN = "万円";
const YEN = "円";
const UNCLASSIFIED_KEY = "unclassified";
const OTHER_KEY = "other";

/** What this file reads of a result: the shown one, and each one the browser kept, have this form. */
export interface HistoryEntry {
  /** When the browser imported it, ISO 8601 in UTC. */
  readonly savedAt: string;
  readonly aggregation: Aggregation;
}

export interface HistoryInput {
  /** The result on the screen. */
  readonly current: HistoryEntry;
  /** The results kept, in any order. The one that is `current` itself may be among them. */
  readonly past: readonly HistoryEntry[];
  /** The day to compare with, as `day` of a column (`YYYY-MM-DD`). The day before when unknown. */
  readonly compareDay?: string | null | undefined;
  readonly axis: SectorAxis;
}

export type Direction = "increase" | "decrease" | "same" | "unknown";

/** One row of a list of sectors: one per colour in `legend`, one per sector in `allSectors`. */
export interface SectorRowView {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  /** The ratio now, two decimals without the sign. The dash when the composition is not computable. */
  readonly percent: string;
  /**
   * The difference in points, with its sign (`+1.23`, `-0.50`, `0.00`). The dash when either
   * composition is not computable. `null` when there is no day to compare with.
   */
  readonly diff: string | null;
  /** The word for a sector that appeared or went away, or `null`. */
  readonly tag: string | null;
  /** The ratio on each day of `columns`, in the same order; the dash for a day without a figure. */
  readonly byDay: readonly string[];
}

export interface StackPartView {
  readonly key: string;
  readonly color: string;
  /** Whole hundredths of a percent; the part is drawn from it. */
  readonly hundredths: number;
}

export interface ColumnView {
  /** The local day, `YYYY-MM-DD`. The key of a choice and of `compareDay`. */
  readonly day: string;
  /** The day for people: "11月27日", with the year when it is not the year of the current one. */
  readonly dateLabel: string;
  readonly isCurrent: boolean;
  /** Whole yen with thousands grouped. The dash when it cannot be formatted. */
  readonly assetValue: string;
  /** The amount above the bar: in 万円 from 10,000 yen on, in yen below. The dash as above. */
  readonly assetLabel: string;
  /** The bar's height, 0 to 100, relative to the tallest day. 0 when no bar is drawn. */
  readonly height: number;
  /** Whether a bar is drawn: the composition could be computed and the total is not 0. */
  readonly hasBar: boolean;
  /** One part per row of `legend`, bottom to top; empty when no bar is drawn. */
  readonly stack: readonly StackPartView[];
}

export interface DifferenceView {
  /** The difference of the whole yen shown, with its sign (`+464,244`, `-1,000`, `0`). */
  readonly diff: string;
  /** The rate, one decimal with its sign (`+4.9`). The dash when the earlier value is 0. */
  readonly rate: string;
  readonly direction: Direction;
}

export type DividendChange =
  | { readonly kind: "single"; readonly diff: string; readonly direction: Direction }
  | {
      readonly kind: "range";
      readonly lower: string;
      readonly upper: string;
    }
  | { readonly kind: "missing" };

export interface MovedSectorView {
  readonly key: string;
  readonly label: string;
  /** In points, with its sign. */
  readonly diff: string;
}

export interface ComparisonView {
  readonly day: string;
  readonly dateLabel: string;
  readonly assetValue: DifferenceView;
  readonly dividend: DividendChange;
  /** `null` when a composition could not be computed, or no sector grew. */
  readonly mostIncreased: MovedSectorView | null;
  /** `null` when a composition could not be computed, or no sector shrank. */
  readonly mostDecreased: MovedSectorView | null;
}

export interface HistoryView {
  /** Oldest on the left; the current day is last. At most `MAX_PAST_DAYS` + 1. */
  readonly columns: readonly ColumnView[];
  /** The days that can be chosen to compare with, newest first. Empty on the first import. */
  readonly choices: readonly { readonly day: string; readonly dateLabel: string }[];
  /** The day compared with, or `null` when there is none. */
  readonly compareDay: string | null;
  /** `null` on the first import. */
  readonly comparison: ComparisonView | null;
  /** Whether the composition of the current result could be computed (the chart is drawn). */
  readonly computable: boolean;
  /** The coloured sectors in the order of colours, then the rest; fixed by the current result. */
  readonly legend: readonly SectorRowView[];
  /** Every sector of the axis, the ones without holdings too, in the order of the current result. */
  readonly allSectors: readonly SectorRowView[];
}

// ---------------------------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------------------------

interface Day {
  readonly day: string;
  readonly year: number;
  readonly month: number;
  readonly date: number;
  readonly time: number;
}

function toDay(savedAt: string): Day | null {
  const moment = new Date(savedAt);
  const time = moment.getTime();
  if (Number.isNaN(time)) return null;
  const year = moment.getFullYear();
  const month = moment.getMonth() + 1;
  const date = moment.getDate();
  const pad = (value: number, width: number) => String(value).padStart(width, "0");
  return { day: `${pad(year, 4)}-${pad(month, 2)}-${pad(date, 2)}`, year, month, date, time };
}

function dateLabel(day: Day, currentYear: number): string {
  const monthDate = `${day.month}月${day.date}日`;
  return day.year === currentYear ? monthDate : `${day.year}年${monthDate}`;
}

interface DayEntry {
  readonly day: Day;
  readonly entry: HistoryEntry;
}

/**
 * The entries that stand beside the current one: before the day of the current one, the last
 * import of each day, the newest `MAX_PAST_DAYS` days, newest first (docs/domain-rules.md 11).
 */
function pastDays(current: Day, past: readonly HistoryEntry[]): DayEntry[] {
  const lastOfDay = new Map<string, DayEntry>();
  for (const entry of past) {
    const day = toDay(entry.savedAt);
    if (day === null || day.day >= current.day) continue;
    const kept = lastOfDay.get(day.day);
    if (kept === undefined || day.time > kept.day.time) lastOfDay.set(day.day, { day, entry });
  }
  return [...lastOfDay.values()]
    .sort((a, b) => (a.day.day < b.day.day ? 1 : a.day.day > b.day.day ? -1 : 0))
    .slice(0, MAX_PAST_DAYS);
}

// ---------------------------------------------------------------------------------------------
// Amounts, as BigInt of the yen the screen shows
// ---------------------------------------------------------------------------------------------

/** The whole yen as the screen rounds it, or null when the amount cannot be formatted. */
function shownYen(amount: string): bigint | null {
  const text = formatYen(amount);
  return text === null ? null : BigInt(text.replaceAll(",", ""));
}

function group(digits: bigint): string {
  return digits.toString().replace(/\B(?=([0-9]{3})+$)/g, ",");
}

function signed(value: bigint, text: string): string {
  return value > BigInt(0) ? `+${text}` : value < BigInt(0) ? `-${text}` : text;
}

function directionOf(value: bigint): Direction {
  return value > BigInt(0) ? "increase" : value < BigInt(0) ? "decrease" : "same";
}

function abs(value: bigint): bigint {
  return value < BigInt(0) ? -value : value;
}

function signedYen(value: bigint): string {
  return signed(value, group(abs(value)));
}

/** The amount above a bar: whole 万円 (half up) from 10,000 yen, yen below. */
function assetLabel(yen: bigint | null): string {
  if (yen === null) return MISSING;
  const man = BigInt(10000);
  if (yen < man) return `${group(yen)}${YEN}`;
  return `${group((yen + man / BigInt(2)) / man)}${MAN_YEN}`;
}

/** The rate of a change, one decimal, half up on the absolute value. */
function changeRate(diff: bigint, earlier: bigint): string {
  if (earlier === BigInt(0)) return MISSING;
  const tenths = (abs(diff) * BigInt(2000) + earlier) / (earlier * BigInt(2));
  const text = `${tenths / BigInt(10)}.${tenths % BigInt(10)}`;
  return signed(diff, text);
}

function assetDifference(current: string, earlier: string): DifferenceView {
  const now = shownYen(current);
  const before = shownYen(earlier);
  if (now === null || before === null)
    return { diff: MISSING, rate: MISSING, direction: "unknown" };
  const diff = now - before;
  return { diff: signedYen(diff), rate: changeRate(diff, before), direction: directionOf(diff) };
}

function dividendChange(current: Aggregation, earlier: Aggregation): DividendChange {
  const diffOf = (now: string, before: string): bigint | null => {
    const [a, b] = [shownYen(now), shownYen(before)];
    return a === null || b === null ? null : a - b;
  };
  const lower = diffOf(current.annualDividend.lower, earlier.annualDividend.lower);
  const upper = diffOf(current.annualDividend.upper, earlier.annualDividend.upper);
  if (lower === null || upper === null) return { kind: "missing" };
  if (lower === upper) {
    return { kind: "single", diff: signedYen(lower), direction: directionOf(lower) };
  }
  return { kind: "range", lower: signedYen(lower), upper: signedYen(upper) };
}

// ---------------------------------------------------------------------------------------------
// Sectors
// ---------------------------------------------------------------------------------------------

function keyOf(sector: SectorShare): string {
  return sector.code ?? UNCLASSIFIED_KEY;
}

/** Codes as numbers, then the unclassified one last (docs/domain-rules.md 11). */
function compareKeys(a: string, b: string): number {
  if (a === b) return 0;
  if (a === UNCLASSIFIED_KEY) return 1;
  if (b === UNCLASSIFIED_KEY) return -1;
  const bare = (code: string) => code.replace(/^0+(?=[0-9])/, "");
  const [x, y] = [bare(a), bare(b)];
  if (x.length !== y.length) return x.length - y.length;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** The ratios of a composition by sector, or null when it could not be computed. */
function ratios(composition: SectorComposition): Map<string, SectorShare> | null {
  if (composition.status !== "computed") return null;
  return new Map(composition.sectors.map((sector) => [keyOf(sector), sector]));
}

function signedPoints(hundredths: number): string {
  const text = formatPercent(Math.abs(hundredths));
  return hundredths > 0 ? `+${text}` : hundredths < 0 ? `-${text}` : text;
}

/** The sectors that get a colour: the largest held ones now, in the order of the API. */
function coloredKeys(current: SectorComposition): string[] {
  if (current.status !== "computed") return [];
  return current.sectors
    .filter((sector) => sector.held)
    .slice(0, MAX_COLORED_SECTORS)
    .map(keyOf);
}

function percentOf(share: SectorShare | undefined): string {
  return formatPercent(share === undefined ? 0 : toHundredths(share.ratio));
}

function hundredthsOf(share: SectorShare | undefined): number {
  return share === undefined ? 0 : toHundredths(share.ratio);
}

/** The sum of the held ratios of the sectors that have no colour. */
function otherHundredths(bySector: Map<string, SectorShare>, colored: readonly string[]): number {
  let sum = 0;
  for (const [key, share] of bySector) {
    if (share.held && !colored.includes(key)) sum += toHundredths(share.ratio);
  }
  return sum;
}

function onAxis(aggregation: Aggregation, axis: SectorAxis): SectorComposition {
  return axis === "sector17" ? aggregation.sector17 : aggregation.sector33;
}

// ---------------------------------------------------------------------------------------------
// The bundle
// ---------------------------------------------------------------------------------------------

const EMPTY_VIEW: Pick<HistoryView, "legend" | "allSectors"> = { legend: [], allSectors: [] };

export function historyView(input: HistoryInput): HistoryView {
  const { current, axis } = input;
  const today = toDay(current.savedAt);
  const earlier = today === null ? [] : pastDays(today, input.past);
  const chosen =
    earlier.find((candidate) => candidate.day.day === input.compareDay) ?? earlier[0] ?? null;

  const days: readonly DayEntry[] = [
    ...[...earlier].reverse(),
    ...(today === null ? [] : [{ day: today, entry: current }]),
  ];
  const currentComposition = onAxis(current.aggregation, axis);
  const currentBySector = ratios(currentComposition);
  const colored = coloredKeys(currentComposition);
  // Null for a day whose composition could not be computed.
  const compositions = days.map(({ entry }) => ratios(onAxis(entry.aggregation, axis)));

  // "その他" stands in the legend and in every bar when any day shown needs it: a sector sold since
  // is grey on the older days, and a grey part must have a name beside it. The day compared does
  // not matter, so the rows stay the same when it changes.
  const hasOther = [currentBySector, ...compositions].some(
    (bySector) => bySector !== null && otherHundredths(bySector, colored) > 0,
  );

  const totals = days.map(({ entry }) => shownYen(entry.aggregation.totalAssetValue));
  const tallest = totals.reduce<bigint>(
    (most, total, index) =>
      total !== null && compositions[index] != null && total > most ? total : most,
    BigInt(0),
  );

  const currentYear = today?.year ?? 0;
  const colorOf = (key: string) => HISTORY_COLORS[colored.indexOf(key)] ?? HISTORY_OTHER_COLOR;
  const hasColors = currentBySector !== null;

  const columns: ColumnView[] = days.map(({ day, entry }, index) => {
    const total = totals[index] ?? null;
    const bySector = compositions[index] ?? null;
    const hasBar = hasColors && bySector !== null && total !== null && total > BigInt(0);
    const height =
      hasBar && tallest > BigInt(0) ? Number((total * BigInt(1000)) / tallest) / 10 : 0;
    const otherSum = bySector === null ? 0 : otherHundredths(bySector, colored);
    const stack: StackPartView[] =
      hasBar && bySector !== null
        ? [
            ...colored.map((key) => ({
              key,
              color: colorOf(key),
              hundredths: hundredthsOf(bySector.get(key)),
            })),
            ...(hasOther
              ? [{ key: OTHER_KEY, color: HISTORY_OTHER_COLOR, hundredths: otherSum }]
              : []),
          ]
        : [];
    return {
      day: day.day,
      dateLabel: dateLabel(day, currentYear),
      isCurrent: entry === current,
      assetValue: total === null ? MISSING : group(total),
      assetLabel: assetLabel(total),
      height,
      hasBar,
      stack,
    };
  });

  const compared = chosen;
  const comparedBySector =
    compared === null ? null : ratios(onAxis(compared.entry.aggregation, axis));
  const hasDiff = compared !== null;

  /** The ratio of one sector, or of all the sectors without a colour, on each day of `columns`. */
  const byDay = (key: string): string[] =>
    compositions.map((bySector) => {
      if (bySector === null) return MISSING;
      if (key === OTHER_KEY) return formatPercent(otherHundredths(bySector, colored));
      return percentOf(bySector.get(key));
    });

  const legend: SectorRowView[] = [];
  const allSectors: SectorRowView[] = [];
  type Moved = { readonly key: string; readonly moved: number; readonly entry: MovedSectorView };
  let up: Moved | null = null;
  let down: Moved | null = null;

  if (currentBySector !== null) {
    const diffText = (now: number, before: number): string | null => {
      if (!hasDiff) return null;
      return comparedBySector === null ? MISSING : signedPoints(now - before);
    };
    const tagOf = (nowHeld: boolean, beforeHeld: boolean): string | null => {
      if (!hasDiff || comparedBySector === null) return null;
      return nowHeld && !beforeHeld ? NEW_LABEL : !nowHeld && beforeHeld ? GONE_LABEL : null;
    };

    for (const key of colored) {
      const now = currentBySector.get(key);
      const before = comparedBySector?.get(key);
      legend.push({
        key,
        label: now === undefined ? "" : sectorLabel(now),
        color: colorOf(key),
        percent: percentOf(now),
        diff: diffText(hundredthsOf(now), hundredthsOf(before)),
        tag: tagOf(now?.held === true, before?.held === true),
        byDay: byDay(key),
      });
    }
    const otherNow = otherHundredths(currentBySector, colored);
    const otherBefore = comparedBySector === null ? 0 : otherHundredths(comparedBySector, colored);
    if (hasOther) {
      legend.push({
        key: OTHER_KEY,
        label: OTHER_LABEL,
        color: HISTORY_OTHER_COLOR,
        percent: formatPercent(otherNow),
        diff: diffText(otherNow, otherBefore),
        tag: null,
        byDay: byDay(OTHER_KEY),
      });
    }

    const keys = [
      ...currentBySector.keys(),
      ...[...(comparedBySector?.keys() ?? [])]
        .filter((key) => !currentBySector.has(key))
        .sort(compareKeys),
    ];
    for (const key of keys) {
      const now = currentBySector.get(key);
      const before = comparedBySector?.get(key);
      const shown = now ?? before;
      if (shown === undefined) continue;
      allSectors.push({
        key,
        label: sectorLabel(shown),
        color: colorOf(key),
        percent: percentOf(now),
        diff: diffText(hundredthsOf(now), hundredthsOf(before)),
        tag: tagOf(now?.held === true, before?.held === true),
        byDay: byDay(key),
      });
      if (comparedBySector !== null) {
        const moved = hundredthsOf(now) - hundredthsOf(before);
        const entry = { key, label: sectorLabel(shown), diff: signedPoints(moved) };
        // The larger change wins; the same change goes to the smaller code, unclassified last.
        const beats = (best: Moved | null, size: number, bestSize: number) =>
          best === null || size > bestSize || (size === bestSize && compareKeys(key, best.key) < 0);
        if (moved > 0 && beats(up, moved, up?.moved ?? 0)) up = { key, moved, entry };
        if (moved < 0 && beats(down, -moved, -(down?.moved ?? 0))) down = { key, moved, entry };
      }
    }
  }
  const mostIncreased: MovedSectorView | null = up?.entry ?? null;
  const mostDecreased: MovedSectorView | null = down?.entry ?? null;

  const comparison: ComparisonView | null =
    compared === null
      ? null
      : {
          day: compared.day.day,
          dateLabel: dateLabel(compared.day, currentYear),
          assetValue: assetDifference(
            current.aggregation.totalAssetValue,
            compared.entry.aggregation.totalAssetValue,
          ),
          dividend: dividendChange(current.aggregation, compared.entry.aggregation),
          mostIncreased,
          mostDecreased,
        };

  return {
    columns,
    choices: earlier.map(({ day }) => ({ day: day.day, dateLabel: dateLabel(day, currentYear) })),
    compareDay: compared?.day.day ?? null,
    comparison,
    computable: hasColors,
    ...(hasColors ? { legend, allSectors } : EMPTY_VIEW),
  };
}
