"use client";

import {
  type ChangeEvent,
  type MouseEvent,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
} from "react";
import { Footer } from "./footer";
import { historyView } from "./history";
import { Comparison } from "./history-chart";
import { asOfMonthEnd, importedLine, MESSAGES } from "./messages";
import { NoticeBand } from "./notice-band";
import { precheckFile } from "./precheck";
import { type AsOfParts, type ResultView, resultView, type SectorAxis } from "./result-view";
import {
  chartNotes,
  comparisonTexts,
  INITIAL_STATE,
  noticeView,
  reduce,
  type ShownResult,
} from "./screen-state";
import { clearResults, hasStoredData, loadResults, type StoredResult, saveResult } from "./storage";
import { submitCsv } from "./submit";

function asOfText({ year, month }: AsOfParts): string {
  return asOfMonthEnd(year, month);
}

/**
 * The figures and the comparison chart of a shown result. It is drawn only while a result is
 * shown, so the chosen axis lives as long as a result does: another import keeps it, and clearing
 * the stored results puts it back to the 17 sectors. The day compared with belongs to one import:
 * it is kept with the time of that import, so another import starts again at the day before.
 */
export function Result({
  figures,
  result,
  past,
}: {
  readonly figures: ResultView;
  readonly result: ShownResult;
  readonly past: readonly StoredResult[];
}) {
  const [axis, setAxis] = useState<SectorAxis>("sector17");
  const [chosen, setChosen] = useState<{ readonly savedAt: string; readonly day: string } | null>(
    null,
  );
  const chart = historyView({
    current: { savedAt: result.savedAt, aggregation: result.aggregation },
    past,
    compareDay: chosen?.savedAt === result.savedAt ? chosen.day : null,
    axis,
  });
  return (
    <Comparison
      figures={figures}
      chart={chart}
      texts={comparisonTexts(chart)}
      notes={chartNotes(chart.computable, figures.unknownCount)}
      axis={axis}
      onAxisChange={setAxis}
      onCompareDayChange={(day) => setChosen({ savedAt: result.savedAt, day })}
    />
  );
}

export function Dashboard() {
  const [state, dispatch] = useReducer(reduce, INITIAL_STATE);
  const inputId = useId();
  const sendingRef = useRef(false);
  // The page element when the part that had the focus is about to go away, or null.
  const focusedPageRef = useRef<Element | null>(null);
  // Whether the browser keeps anything, including data this version cannot show.
  const [stored, setStored] = useState(false);
  // The results the browser keeps, newest first, which the comparison chart sets beside the shown one.
  const [past, setPast] = useState<readonly StoredResult[]>([]);

  // Stored results exist only in the browser, so they are read after the first render.
  useEffect(() => {
    const all = loadResults();
    dispatch({ type: "restored", stored: all[0] ?? null });
    setPast(all);
    setStored(hasStoredData());
  }, []);

  // The first result replaces the empty guide, and the focused file input with it; clearing the
  // stored results takes the pressed button away. The file input then on the page takes the focus
  // over, unless it has gone somewhere else (docs/design.md 6.6). It runs after every render, so
  // that a page kept for one render never moves the focus in a later one.
  useEffect(() => {
    const page = focusedPageRef.current;
    focusedPageRef.current = null;
    if (page === null || page.matches(":focus-within")) return;
    page.querySelector<HTMLInputElement>(".file-input")?.focus();
  });

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    // Allow choosing the same file again after fixing it.
    input.value = "";
    if (file === undefined || sendingRef.current) return;
    const check = precheckFile(file.name, file.size);
    if (check !== "ok") {
      const text = check === "file_name" ? MESSAGES.fileName : MESSAGES.tooLarge;
      dispatch({ type: "stopped", text });
      return;
    }
    sendingRef.current = true;
    dispatch({ type: "started" });
    try {
      const outcome = await submitCsv(file);
      if (outcome.kind === "response" && outcome.response.result === "aggregated") {
        focusedPageRef.current = input.matches(":focus") ? input.closest(".page") : null;
        dispatch({ type: "finished", outcome, saved: saveResult(outcome.response) });
        setPast(loadResults());
        setStored(hasStoredData());
      } else {
        dispatch({ type: "finished", outcome });
      }
    } finally {
      sendingRef.current = false;
    }
  }

  function onClear(event: MouseEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    const outcome = clearResults();
    if (outcome === "cancelled") return;
    focusedPageRef.current = button.matches(":focus") ? button.closest(".page") : null;
    dispatch({ type: "cleared", ok: outcome === "cleared" });
    setPast(loadResults());
    setStored(hasStoredData());
  }

  const { loaded, result, sending, notices } = state;
  const figures = result === null ? null : resultView(result);
  // The input keeps the focus while sending, so it is not disabled: a click, the label's and the
  // keyboard's included, opens no file dialog, and `onFileChange` drops a file that still arrives.
  const chooser = (
    <>
      <input
        id={inputId}
        className="file-input"
        type="file"
        accept=".csv,text/csv"
        aria-disabled={sending || undefined}
        onClick={(event) => {
          if (sendingRef.current) event.preventDefault();
        }}
        onChange={onFileChange}
      />
      <label htmlFor={inputId} className="button button-primary" aria-disabled={sending}>
        {result === null ? "CSV を選ぶ" : "CSV を取り込む"}
      </label>
    </>
  );

  return (
    <div className="page">
      <header className="header">
        <div className="header-title">
          <h1 className="brand">SakuForge</h1>
          {result !== null && figures !== null && (
            <span className="meta">
              {importedLine(figures.savedAt, result.stockMaster.source, asOfText(figures.asOf))}
            </span>
          )}
        </div>
        {result !== null && (
          <div className="actions">
            <button type="button" className="button" disabled={sending} onClick={onClear}>
              保存した結果を消す
            </button>
            {chooser}
          </div>
        )}
      </header>
      <main className="main">
        {/* Shown only when JavaScript does not run, where nothing else on the page can work. */}
        <noscript>
          <p className="notice notice-title">{MESSAGES.noScript}</p>
        </noscript>
        {/* Always on the page and empty until an import gives a result: a screen reader reads what
            changes in it. The figures show the same to the eye, so it is not drawn (#406). */}
        <p className="announcement" role="status">
          {state.imported && MESSAGES.imported}
        </p>
        {sending && (
          <p className="sending" role="status">
            {MESSAGES.sending}
          </p>
        )}
        {notices.map((notice) => (
          <NoticeBand
            key={notice.id}
            notice={noticeView(notice)}
            onClose={({ detail }) =>
              dispatch({ type: "notice_closed", id: notice.id, clicks: detail })
            }
          />
        ))}
        {loaded && result === null && (
          <section className="card empty">
            <h2>{MESSAGES.emptyHeading}</h2>
            <p>{MESSAGES.emptyGuide}</p>
            <p className="figure-note">{MESSAGES.csvCondition}</p>
            <p className="figure-note">{MESSAGES.storageNote}</p>
            {chooser}
            {stored && (
              <p className="leftover">
                {MESSAGES.leftover}
                <button type="button" className="button" disabled={sending} onClick={onClear}>
                  保存した結果を消す
                </button>
              </p>
            )}
          </section>
        )}
        {figures !== null && result !== null && (
          <Result figures={figures} result={result} past={past} />
        )}
      </main>
      <Footer showStorageNote={result !== null} />
    </div>
  );
}
