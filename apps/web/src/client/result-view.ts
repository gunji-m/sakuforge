/**
 * Turns a result into the figures the screen shows, already formatted (docs/design.md 2.1, #354).
 * The parts of the screen lay these out and do not format or choose by themselves.
 *
 * Pure functions: nothing here reads the clock. `Intl` and `Date` are used only to format a time
 * that is passed in. Amounts stay strings and ratios stay whole hundredths of a percent, as in
 * `format.ts` and `sectors.ts`.
 *
 * The form of a sentence is not written here: this file may not read `messages.ts`. The words
 * that go with a value (the dash for a missing value, "その他", "%") belong in this bundle
 * (docs/design.md 2.1, the table of places). They are not here yet: until #355 they stay in the
 * parts, and the bundle says only whether to show them (null or not).
 */
import type {
  Aggregation,
  Finding,
  Inspection,
  SectorComposition,
  StockMasterAttribution,
} from "./api-response";
import { formatYen, isSameFormattedYen } from "./format";
import { barRows, formatPercent, summarizeDonut } from "./sectors";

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
 * two ends otherwise. An end is null when it cannot be formatted; such ends are never "the same",
 * so a single amount is always a text.
 */
export type DividendView =
  | { readonly kind: "single"; readonly amount: string }
  | { readonly kind: "range"; readonly lower: string | null; readonly upper: string | null };

export function dividendView(annualDividend: Aggregation["annualDividend"]): DividendView {
  const { lower, upper } = annualDividend;
  const amount = formatYen(lower);
  if (amount !== null && isSameFormattedYen(lower, upper)) return { kind: "single", amount };
  return { kind: "range", lower: amount, upper: formatYen(upper) };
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

export interface DonutView {
  /** The largest held rows, at most one per colour. */
  readonly segments: readonly DonutSegmentView[];
  /** The held rows beyond the coloured ones, summed. Null when there are none, or they sum to 0. */
  readonly other: { readonly hundredths: number; readonly percent: string } | null;
  readonly heldCount: number;
  readonly totalCount: number;
}

export interface BarRowView {
  readonly key: string;
  readonly label: string;
  readonly held: boolean;
  /** Two decimals. Null for a sector without holdings, which shows no figure. */
  readonly percent: string | null;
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
  const { segments, otherHundredths, heldCount, totalCount } = summarizeDonut(composition);
  return {
    segments: segments.map((segment) => ({
      ...segment,
      percent: formatPercent(segment.hundredths),
    })),
    other:
      otherHundredths > 0
        ? { hundredths: otherHundredths, percent: formatPercent(otherHundredths) }
        : null,
    heldCount,
    totalCount,
  };
}

function barsView(composition: SectorComposition): BarsView {
  const rows = barRows(composition).map(({ key, label, held, percent, width }) => ({
    key,
    label,
    held,
    percent: held ? percent : null,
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

/** Both axes; the part that draws them picks one. */
export interface SectorsView {
  readonly sector17: CompositionView;
  readonly sector33: CompositionView;
}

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
  /** Whole yen with thousands grouped. Null when the amount cannot be formatted. */
  readonly totalAssetValue: string | null;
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
    totalAssetValue: formatYen(aggregation.totalAssetValue),
    annualDividend: dividendView(aggregation.annualDividend),
    rowsScanned: result.rowsScanned,
    unknownCount: result.unknownCount,
    sectors: {
      sector17: compositionView(aggregation.sector17),
      sector33: compositionView(aggregation.sector33),
    },
  };
}
