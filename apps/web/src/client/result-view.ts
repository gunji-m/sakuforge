/**
 * Turns a result into the figures the screen shows, already formatted (docs/design.md 2.1, #354).
 * The parts of the screen lay these out and do not format or choose by themselves.
 *
 * Pure functions: nothing here reads the clock. `Intl` and `Date` are used only to format a time
 * that is passed in. Amounts stay strings and ratios stay whole hundredths of a percent, as in
 * `format.ts` and `sectors.ts`.
 *
 * The form of a sentence is not written here: this file may not read `messages.ts`. The words
 * that go with a value (the dash for a missing value, "その他", "%") are written here and nowhere
 * else, next to the decision whether to show them (docs/design.md 2.1, the table of places, #355).
 * The colours come from `sectors.ts` and are handed on as values: the parts that only draw read
 * neither file.
 */
import type {
  Aggregation,
  Finding,
  Inspection,
  SectorComposition,
  StockMasterAttribution,
} from "./api-response";
import { formatYen, isSameFormattedYen } from "./format";
import { barRows, formatPercent, OTHER_COLOR, summarizeDonut } from "./sectors";

/** What stands in the place of a value that cannot be shown. */
export const MISSING = "—";
/** The name of the legend row that sums the held sectors beyond the coloured ones. */
export const OTHER_LABEL = "その他";
const PERCENT_SIGN = "%";

/**
 * The date of the stock master ("2026-09-30") as the year as written and the month as a number.
 * The sentence is put together by the caller (`asOfMonthEnd` in `messages.ts`). A value of another
 * form is not refused here: a missing year is "", a missing month is 0, and a month that is not a
 * number is NaN.
 */
export interface AsOfParts {
  readonly year: string;
  readonly month: number;
}

export function asOfParts(asOf: string): AsOfParts {
  const [year = "", month = ""] = asOf.split("-");
  return { year, month: Number(month) };
}

/** The time of an import (ISO 8601) in Japanese, in the time zone of the browser. */
export function formatSavedAt(savedAt: string): string {
  return new Intl.DateTimeFormat("ja-JP", { dateStyle: "long", timeStyle: "short" }).format(
    new Date(savedAt),
  );
}

/**
 * The expected dividend of a year. One amount when both ends round to the same whole yen, and the
 * two ends otherwise. An end that cannot be formatted is the dash; such ends are never "the
 * same", so a single amount is always a formatted amount.
 */
export type DividendView =
  | { readonly kind: "single"; readonly amount: string }
  | { readonly kind: "range"; readonly lower: string; readonly upper: string };

export function dividendView(annualDividend: Aggregation["annualDividend"]): DividendView {
  const { lower, upper } = annualDividend;
  const amount = formatYen(lower);
  if (amount !== null && isSameFormattedYen(lower, upper)) return { kind: "single", amount };
  return { kind: "range", lower: amount ?? MISSING, upper: formatYen(upper) ?? MISSING };
}

/** One line of a findings list: the message of a code and the rows it applies to. */
export interface FindingGroup {
  readonly code: string;
  readonly message: string;
  readonly rows: readonly number[];
}

/**
 * One group per code, in the order the codes first appear. The message is the one of the first
 * finding of the code. Rows keep their order, and a row is listed once per code.
 */
export function groupFindings(findings: readonly Finding[]): readonly FindingGroup[] {
  const groups = new Map<string, { message: string; rows: number[] }>();
  for (const { code, message, row } of findings) {
    const group = groups.get(code) ?? { message, rows: [] };
    if (row !== undefined && !group.rows.includes(row)) group.rows.push(row);
    groups.set(code, group);
  }
  return [...groups].map(([code, { message, rows }]) => ({ code, message, rows }));
}

/** How many findings the API left out of its answer. */
export function omittedFindingCount(
  inspection: Pick<Inspection, "totalCount" | "returnedCount">,
): number {
  return inspection.totalCount - inspection.returnedCount;
}

/** How many stock codes a notice lists. */
export function unknownCodeCount(codes: readonly string[]): number {
  return codes.length;
}

/** A coloured part of the donut. `hundredths` stays a whole number: the arc is drawn from it. */
export interface DonutSegmentView {
  readonly key: string;
  readonly label: string;
  readonly hundredths: number;
  readonly color: string;
  /** Two decimals, without the sign. */
  readonly percent: string;
}

/** A line of the legend of the donut. */
export interface LegendRowView {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  /**
   * The ratio with two decimals, then its sign. The pieces are apart and the part puts the list
   * into an element as it is: joined into one string the browser would draw one piece of text
   * where it drew two (`sourceLine` in `messages.ts`, #353).
   */
  readonly percent: readonly string[];
}

export interface DonutView {
  /** The largest held rows, at most one per colour. */
  readonly segments: readonly DonutSegmentView[];
  /** The held rows beyond the coloured ones, summed. Null when there are none, or they sum to 0. */
  readonly other: { readonly hundredths: number; readonly percent: string } | null;
  /** One line per coloured part, then the line of the rest when there is one (`other`). */
  readonly legend: readonly LegendRowView[];
  /** The legend in words, for those who do not see the figure. */
  readonly description: string;
  /** The colour of the ring under the coloured parts; the rest shows through in it. */
  readonly ground: string;
  readonly heldCount: number;
  readonly totalCount: number;
}

export interface BarRowView {
  readonly key: string;
  readonly label: string;
  readonly held: boolean;
  /** Two decimals. The dash for a sector without holdings, which shows no figure. */
  readonly percent: string;
  /** Bar length relative to the largest row, 0 to 100. */
  readonly width: number;
}

export interface BarsView {
  readonly rows: readonly BarRowView[];
  /** The index of the first row without holdings, or -1 when every row is held. */
  readonly firstUnheld: number;
  /** The rows from the first one without holdings to the end; 0 when every row is held. */
  readonly unheldCount: number;
}

export interface CompositionView {
  readonly status: SectorComposition["status"];
  readonly donut: DonutView;
  readonly bars: BarsView;
}

function donutView(composition: SectorComposition): DonutView {
  const summary = summarizeDonut(composition);
  const { otherHundredths, heldCount, totalCount } = summary;
  const segments = summary.segments.map((segment) => ({
    ...segment,
    percent: formatPercent(segment.hundredths),
  }));
  const other =
    otherHundredths > 0
      ? { hundredths: otherHundredths, percent: formatPercent(otherHundredths) }
      : null;
  const rows = [
    ...segments,
    ...(other !== null
      ? [{ key: "other", label: OTHER_LABEL, percent: other.percent, color: OTHER_COLOR }]
      : []),
  ];
  return {
    segments,
    other,
    legend: rows.map(({ key, label, color, percent }) => ({
      key,
      label,
      color,
      percent: [percent, PERCENT_SIGN],
    })),
    description: rows.map(({ label, percent }) => `${label} ${percent}${PERCENT_SIGN}`).join("、"),
    ground: OTHER_COLOR,
    heldCount,
    totalCount,
  };
}

function barsView(composition: SectorComposition): BarsView {
  const rows = barRows(composition).map(({ key, label, held, percent, width }) => ({
    key,
    label,
    held,
    percent: held ? percent : MISSING,
    width,
  }));
  const firstUnheld = rows.findIndex((row) => !row.held);
  return {
    rows,
    firstUnheld,
    unheldCount: firstUnheld === -1 ? 0 : rows.length - firstUnheld,
  };
}

export function compositionView(composition: SectorComposition): CompositionView {
  return {
    status: composition.status,
    donut: donutView(composition),
    bars: barsView(composition),
  };
}

/** Both axes; the part that holds the choice (`dashboard.tsx`) hands one of them on. */
export interface SectorsView {
  readonly sector17: CompositionView;
  readonly sector33: CompositionView;
}

export type SectorAxis = keyof SectorsView;

/** What `resultView` reads of a shown result (`ShownResult` in `screen-state.ts` has this form). */
export interface ResultFigures {
  readonly aggregation: Aggregation;
  readonly stockMaster: StockMasterAttribution;
  readonly rowsScanned: number;
  readonly unknownCount: number;
  /** When the browser imported it, ISO 8601 in UTC. */
  readonly savedAt: string;
}

export interface ResultView {
  /** The time of the import, formatted. */
  readonly savedAt: string;
  readonly asOf: AsOfParts;
  /** Whole yen with thousands grouped. The dash when the amount cannot be formatted. */
  readonly totalAssetValue: string;
  readonly annualDividend: DividendView;
  readonly rowsScanned: number;
  readonly unknownCount: number;
  readonly sectors: SectorsView;
}

export function resultView(result: ResultFigures): ResultView {
  const { aggregation } = result;
  return {
    savedAt: formatSavedAt(result.savedAt),
    asOf: asOfParts(result.stockMaster.asOf),
    totalAssetValue: formatYen(aggregation.totalAssetValue) ?? MISSING,
    annualDividend: dividendView(aggregation.annualDividend),
    rowsScanned: result.rowsScanned,
    unknownCount: result.unknownCount,
    sectors: {
      sector17: compositionView(aggregation.sector17),
      sector33: compositionView(aggregation.sector33),
    },
  };
}
