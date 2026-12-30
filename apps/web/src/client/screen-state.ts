import type { Aggregation, Finding, InspectResponse, StockMasterAttribution } from "./api-response";
import type { HistoryView } from "./history";
import {
  asOfMonthEnd,
  dividendDifference,
  MESSAGES,
  movedSectors,
  omittedFindings,
  sourceLine,
  totalChange,
  unknownIncluded,
} from "./messages";
import {
  asOfParts,
  groupFindings,
  MISSING,
  omittedFindingCount,
  unknownCodeCount,
} from "./result-view";
import type { SavedResult, StoredResult } from "./storage";
import type { FailureReason, SubmitOutcome } from "./submit";

export interface ShownResult {
  readonly aggregation: Aggregation;
  readonly stockMaster: StockMasterAttribution;
  readonly rowsScanned: number;
  /** Stock codes the stock master did not know when imported; their rows are unclassified. */
  readonly unknownCount: number;
  /** When the browser imported it, ISO 8601 in UTC. */
  readonly savedAt: string;
}

export type Notice =
  | { readonly kind: "message"; readonly text: string }
  | {
      readonly kind: "inspection_failed";
      readonly findings: readonly Finding[];
      readonly omitted: number;
      /** Set when a finding comes from the stock master, which must carry its source and date. */
      readonly stockMaster: StockMasterAttribution | null;
    }
  | { readonly kind: "unknown_codes"; readonly text: string; readonly codes: readonly string[] };

/**
 * A notice on screen with its number (#367). The number is the identity of the notice: the key of
 * its band and what closing it names, so that closing one never reaches the one that moves up.
 */
export type NumberedNotice = Notice & { readonly id: number };

export interface State {
  /** False until the stored results have been read, so the empty guide does not flash. */
  readonly loaded: boolean;
  readonly result: ShownResult | null;
  readonly sending: boolean;
  /** Whether the last thing the user did was an import that gave a result (#406). */
  readonly imported: boolean;
  readonly notices: readonly NumberedNotice[];
  /** The number of the newest notice so far. It only goes up, so no number is used twice. */
  readonly lastNoticeId: number;
}

export type Action =
  | { readonly type: "restored"; readonly stored: StoredResult | null }
  | { readonly type: "started" }
  | { readonly type: "stopped"; readonly text: string }
  | {
      readonly type: "finished";
      readonly outcome: SubmitOutcome;
      /** The entry written for an aggregated response, and whether the browser kept it. */
      readonly saved?: SavedResult;
    }
  | { readonly type: "cleared"; readonly ok: boolean }
  | {
      readonly type: "notice_closed";
      readonly id: number;
      /**
       * Which click of a quick series on the same spot this is (the `detail` of the click event):
       * 1 for a single click, 2 for the second of a double click, 0 from the keyboard.
       */
      readonly clicks: number;
    };

export const INITIAL_STATE: State = {
  loaded: false,
  result: null,
  sending: false,
  imported: false,
  notices: [],
  lastNoticeId: 0,
};

const FAILURE_TEXT = {
  too_large: MESSAGES.tooLarge,
  timeout: MESSAGES.timeout,
  rate_limited: MESSAGES.rateLimited,
  unavailable: MESSAGES.unavailable,
  network: MESSAGES.network,
  invalid: MESSAGES.invalidResponse,
} as const satisfies Record<FailureReason, string>;

function message(text: string): Notice {
  return { kind: "message", text };
}

function shown(stored: StoredResult): ShownResult {
  return {
    aggregation: stored.aggregation,
    stockMaster: stored.stockMaster,
    rowsScanned: stored.summary.rowsScanned,
    unknownCount: stored.summary.unknownCount,
    savedAt: stored.savedAt,
  };
}

function unknownCodesNotice(response: InspectResponse): Notice | null {
  const { stockCodeMatch, findings } = response.inspection;
  const warning = findings.find(({ code }) => code === "stock_code_unknown");
  if (stockCodeMatch.status !== "checked" || stockCodeMatch.unknownCount === 0 || !warning) {
    return null;
  }
  return { kind: "unknown_codes", text: warning.message, codes: stockCodeMatch.unknownCodes };
}

/** Replaces the notices on screen with new ones, each with the next number. */
function withNotices(state: State, notices: readonly Notice[]): State {
  return {
    ...state,
    notices: notices.map((notice, index) => ({ ...notice, id: state.lastNoticeId + index + 1 })),
    lastNoticeId: state.lastNoticeId + notices.length,
  };
}

/** docs/design.md 6.5: a failed import never replaces the result already on screen. */
export function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "restored":
      return {
        ...state,
        loaded: true,
        result: action.stored === null ? null : shown(action.stored),
      };
    case "started":
      return { ...state, sending: true, imported: false, notices: [] };
    case "stopped":
      return withNotices({ ...state, sending: false, imported: false }, [message(action.text)]);
    case "notice_closed":
      // The next band moves up to where the closed one was, with its button under the pointer, so
      // the second click of a double click would close a notice nobody has read (#367).
      if (action.clicks > 1) return state;
      return { ...state, notices: state.notices.filter(({ id }) => id !== action.id) };
    case "cleared":
      return action.ok
        ? { ...state, result: null, imported: false, notices: [] }
        : withNotices(state, [message(MESSAGES.clearFailed)]);
    case "finished": {
      const { outcome, saved } = action;
      if (outcome.kind === "failure") {
        return withNotices({ ...state, sending: false }, [message(FAILURE_TEXT[outcome.reason])]);
      }
      if (outcome.kind === "api_error") {
        return withNotices({ ...state, sending: false }, [message(outcome.error.message)]);
      }
      const { response } = outcome;
      if (response.result === "inspection_failed") {
        const { findings } = response.inspection;
        const usesStockMaster = findings.some(({ code }) => code === "stock_code_unknown");
        const notice: Notice = {
          kind: "inspection_failed",
          findings,
          omitted: omittedFindingCount(response.inspection),
          stockMaster: usesStockMaster ? response.stockMaster : null,
        };
        return withNotices({ ...state, sending: false }, [notice]);
      }
      // A complete result is shown even when the browser could not keep it.
      if (saved === undefined) return { ...state, sending: false };
      const notices: Notice[] = [];
      const unknown = unknownCodesNotice(response);
      if (unknown !== null) notices.push(unknown);
      if (!saved.ok) notices.push(message(MESSAGES.storageFailed));
      return withNotices(
        { ...state, sending: false, imported: true, result: shown(saved.entry) },
        notices,
      );
    }
  }
}

/** One line of the findings of a notice: the fixed message of a code and where it applies. */
export interface FindingLine {
  readonly code: string;
  readonly message: string;
  /** The rows the code applies to, in one text. Null when it names no row. */
  readonly rows: string | null;
}

/**
 * What the band of a notice shows, as texts (docs/design.md 2.1, #355). A line that is not shown
 * is null, so the part that draws the band (`notice-band.tsx`) neither reads `messages.ts` nor
 * counts or joins anything. `source` is the list of pieces `sourceLine` returns, to be put into
 * an element as it is.
 */
export type NoticeView =
  | { readonly kind: "message"; readonly text: string }
  | {
      readonly kind: "inspection_failed";
      readonly title: string;
      readonly findings: readonly FindingLine[];
      /** The line about findings the API left out. Null when it left none out. */
      readonly omitted: string | null;
      /** Where the stock master comes from. Null when no finding comes from it. */
      readonly source: readonly string[] | null;
    }
  | {
      readonly kind: "unknown_codes";
      readonly text: string;
      readonly count: number;
      /** The stock codes in one text. */
      readonly codes: string;
    };

/** The date of the stock master ("2026-09-30") as the screen writes it. */
function asOfText(asOf: string): string {
  const { year, month } = asOfParts(asOf);
  return asOfMonthEnd(year, month);
}

export function noticeView(notice: Notice): NoticeView {
  switch (notice.kind) {
    case "message":
      return { kind: "message", text: notice.text };
    case "inspection_failed": {
      const { stockMaster } = notice;
      return {
        kind: "inspection_failed",
        title: MESSAGES.inspectionFailed,
        findings: groupFindings(notice.findings).map(({ code, message, rows }) => ({
          code,
          message,
          rows: rows.length > 0 ? rows.join("、") : null,
        })),
        omitted: notice.omitted > 0 ? omittedFindings(notice.omitted) : null,
        source:
          stockMaster === null ? null : sourceLine(stockMaster.source, asOfText(stockMaster.asOf)),
      };
    }
    case "unknown_codes":
      return {
        kind: "unknown_codes",
        text: notice.text,
        count: unknownCodeCount(notice.codes),
        codes: notice.codes.join("、"),
      };
  }
}

/**
 * The two sentences by the chart, each a text or null (docs/design.md 6.8). Whether a composition
 * was computed is the value of `HistoryView.computable`; the part that draws the chart splits the
 * figures by the same value.
 */
export interface ChartNotes {
  /** Shown in the place of the chart when the composition could not be computed. */
  readonly notComputable: string | null;
  /** Shown above the chart when the result had stock codes the stock master did not know. */
  readonly unknownIncluded: string | null;
}

export function chartNotes(computable: boolean, unknownCount: number): ChartNotes {
  return {
    notComputable: computable ? null : MESSAGES.notComputable,
    unknownIncluded: computable && unknownCount > 0 ? unknownIncluded(unknownCount) : null,
  };
}

/** The sentences of the comparison, made from the bundle of `history.ts`; null where there is none. */
export interface ComparisonTexts {
  /** The change of the total, or the guide on the first import. */
  readonly total: string | null;
  readonly moved: string | null;
  readonly dividend: string | null;
  /** Under the chart, whenever the shown result is compared with an earlier one. */
  readonly note: string | null;
  readonly allSectors: string;
  readonly allSectorsNote: string;
}

/** Without the chart there is no day to choose, so only the meaning of the difference is said. */
function compareNote(chart: HistoryView): string | null {
  if (chart.comparison === null) return null;
  return chart.computable ? MESSAGES.compareNote : MESSAGES.compareNoteWithoutChart;
}

function totalSentence({
  dateLabel,
  assetValue,
}: NonNullable<HistoryView["comparison"]>): string | null {
  const rate = assetValue.rate === MISSING ? null : assetValue.rate;
  return totalChange(dateLabel, { ...assetValue, rate });
}

export function comparisonTexts(chart: HistoryView): ComparisonTexts {
  const { comparison } = chart;
  return {
    total: comparison === null ? MESSAGES.firstImport : totalSentence(comparison),
    moved:
      comparison === null ? null : movedSectors(comparison.mostIncreased, comparison.mostDecreased),
    dividend:
      comparison === null ? null : dividendDifference(comparison.dateLabel, comparison.dividend),
    note: compareNote(chart),
    allSectors: MESSAGES.allSectors,
    allSectorsNote: MESSAGES.allSectorsNote,
  };
}
