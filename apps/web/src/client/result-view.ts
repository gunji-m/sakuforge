/**
 * Turns a result into the figures the screen shows, already formatted (docs/design.md 2.1, #354).
 * The parts of the screen lay these out and do not format or choose by themselves.
 *
 * Pure functions: nothing here reads the clock. `Intl` and `Date` are used only to format a time
 * that is passed in. Amounts stay strings and ratios stay whole hundredths of a percent, as in
 * `format.ts` and `sectors.ts`.
 *
 * The form of a sentence is not written here: this file may not read `messages.ts`. The words
 * that go with a value (the dash for a missing value, "その他") are written here and nowhere
 * else, next to the decision whether to show them (docs/design.md 2.1, the table of places, #355).
 * The composition of the sectors is made by `history.ts` (docs/design.md 6.8).
 */
import type { Aggregation, Finding, Inspection, StockMasterAttribution } from "./api-response";
import { formatYen, isSameFormattedYen } from "./format";

/** What stands in the place of a value that cannot be shown. */
export const MISSING = "—";
/** The name of the row that sums the held sectors beyond the coloured ones. */
export const OTHER_LABEL = "その他";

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

/** The two ways to cut the sectors; the part that holds the choice (`dashboard.tsx`) keeps one. */
export type SectorAxis = "sector17" | "sector33";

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
  };
}
