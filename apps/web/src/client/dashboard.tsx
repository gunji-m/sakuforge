"use client";

import { type ChangeEvent, useEffect, useId, useReducer, useRef, useState } from "react";
import type { Finding } from "./api-response";
import { Footer } from "./footer";
import { asOfMonthEnd, importedLine, MESSAGES, omittedFindings, sourceLine } from "./messages";
import { precheckFile } from "./precheck";
import {
  type AsOfParts,
  asOfParts,
  groupFindings,
  type ResultView,
  resultView,
  unknownCodeCount,
} from "./result-view";
import { INITIAL_STATE, type Notice, reduce } from "./screen-state";
import { SectorCharts } from "./sector-charts";
import { clearResults, hasStoredData, loadLatestResult, saveResult } from "./storage";
import { submitCsv } from "./submit";

function asOfText({ year, month }: AsOfParts): string {
  return asOfMonthEnd(year, month);
}

/** An amount as `result-view.ts` formatted it; null is an amount that could not be formatted. */
function Yen({ amount }: { readonly amount: string | null }) {
  return (
    <>
      {amount ?? "—"}
      <span className="figure-unit">円</span>
    </>
  );
}

function FindingsList({ findings }: { readonly findings: readonly Finding[] }) {
  // One line per code: the fixed message, then the rows it applies to.
  return (
    <ul className="notice-list">
      {groupFindings(findings).map(({ code, message, rows }) => (
        <li key={code}>
          {message}
          {rows.length > 0 && <span className="notice-rows">（{rows.join("、")} 行目）</span>}
        </li>
      ))}
    </ul>
  );
}

function NoticeBand({
  notice,
  onClose,
}: {
  readonly notice: Notice;
  readonly onClose: () => void;
}) {
  return (
    <section className="notice" role={notice.kind === "unknown_codes" ? "status" : "alert"}>
      <div className="notice-body">
        {notice.kind === "message" && <p className="notice-title">{notice.text}</p>}
        {notice.kind === "inspection_failed" && (
          <>
            <p className="notice-title">{MESSAGES.inspectionFailed}</p>
            <FindingsList findings={notice.findings} />
            {notice.omitted > 0 && <p className="notice-rows">{omittedFindings(notice.omitted)}</p>}
            {notice.stockMaster !== null && (
              <p className="notice-rows">
                {sourceLine(
                  notice.stockMaster.source,
                  asOfText(asOfParts(notice.stockMaster.asOf)),
                )}
              </p>
            )}
          </>
        )}
        {notice.kind === "unknown_codes" && (
          <>
            <p className="notice-title">{notice.text}</p>
            <details>
              <summary>該当する証券コード（{unknownCodeCount(notice.codes)} 件）</summary>
              <p className="notice-codes">{notice.codes.join("、")}</p>
            </details>
          </>
        )}
      </div>
      <button type="button" className="notice-close" aria-label="閉じる" onClick={onClose}>
        ×
      </button>
    </section>
  );
}

function Figures({ figures }: { readonly figures: ResultView }) {
  const { totalAssetValue, annualDividend, rowsScanned } = figures;
  return (
    <section className="figures" aria-label="集計結果">
      <div className="card">
        <h2>評価額の合計</h2>
        <p className="figure-value">
          <Yen amount={totalAssetValue} />
        </p>
        <p className="figure-note">保有株数 × 現在値の合計（{rowsScanned} 行）</p>
      </div>
      <div className="card">
        <h2>年間配当見込み（税引前）</h2>
        <p className="figure-value">
          <Yen
            amount={annualDividend.kind === "single" ? annualDividend.amount : annualDividend.lower}
          />
          {annualDividend.kind === "range" && (
            <>
              {" 〜 "}
              <Yen amount={annualDividend.upper} />
            </>
          )}
        </p>
        <p className="figure-note">保有株数 × 予想1株配当の合計</p>
      </div>
    </section>
  );
}

export function Dashboard() {
  const [state, dispatch] = useReducer(reduce, INITIAL_STATE);
  const inputId = useId();
  const sendingRef = useRef(false);
  // Whether the browser keeps anything, including data this version cannot show.
  const [stored, setStored] = useState(false);

  // Stored results exist only in the browser, so they are read after the first render.
  useEffect(() => {
    dispatch({ type: "restored", stored: loadLatestResult() });
    setStored(hasStoredData());
  }, []);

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
        dispatch({ type: "finished", outcome, saved: saveResult(outcome.response) });
        setStored(hasStoredData());
      } else {
        dispatch({ type: "finished", outcome });
      }
    } finally {
      sendingRef.current = false;
    }
  }

  function onClear() {
    const outcome = clearResults();
    if (outcome === "cancelled") return;
    dispatch({ type: "cleared", ok: outcome === "cleared" });
    setStored(hasStoredData());
  }

  const { loaded, result, sending, notices } = state;
  const figures = result === null ? null : resultView(result);
  const chooser = (
    <>
      <input
        id={inputId}
        className="file-input"
        type="file"
        accept=".csv,text/csv"
        disabled={sending}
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
        {sending && (
          <p className="sending" role="status">
            {MESSAGES.sending}
          </p>
        )}
        {notices.map((notice, index) => (
          <NoticeBand
            // biome-ignore lint/suspicious/noArrayIndexKey: notices have no identity beyond their position
            key={index}
            notice={notice}
            onClose={() => dispatch({ type: "notice_closed", index })}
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
        {figures !== null && (
          <>
            <Figures figures={figures} />
            <SectorCharts sectors={figures.sectors} unknownCount={figures.unknownCount} />
          </>
        )}
      </main>
      <Footer showStorageNote={result !== null} />
    </div>
  );
}
