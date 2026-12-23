/**
 * The band of one notice (docs/design.md 2.1 and 6.5, #355). A part that only draws: the texts
 * come in the bundle `screen-state.ts` makes (`NoticeView`), each a text or null, and are put out
 * as they are. The band reads no message, counts nothing and joins nothing. Only the headings are
 * written here: the words around the count of stock codes and the name of the button.
 *
 * The file has no `"use client"`: it uses no hook and no browser API, so it is drawn wherever the
 * part that imports it is drawn (today `dashboard.tsx`).
 */
import type { FindingLine, NoticeView } from "./screen-state";

function FindingsList({ findings }: { readonly findings: readonly FindingLine[] }) {
  // One line per code: the fixed message, then the rows it applies to.
  return (
    <ul className="notice-list">
      {findings.map(({ code, message, rows }) => (
        <li key={code}>
          {message}
          {rows !== null && <span className="notice-rows">（{rows} 行目）</span>}
        </li>
      ))}
    </ul>
  );
}

export function NoticeBand({
  notice,
  onClose,
}: {
  readonly notice: NoticeView;
  /** Called with the click event as it is; `detail` tells a double click from a single one. */
  readonly onClose: (event: { readonly detail: number }) => void;
}) {
  return (
    <section className="notice" role={notice.kind === "unknown_codes" ? "status" : "alert"}>
      <div className="notice-body">
        {notice.kind === "message" && <p className="notice-title">{notice.text}</p>}
        {notice.kind === "inspection_failed" && (
          <>
            <p className="notice-title">{notice.title}</p>
            <FindingsList findings={notice.findings} />
            {notice.omitted !== null && <p className="notice-rows">{notice.omitted}</p>}
            {notice.source !== null && <p className="notice-rows">{notice.source}</p>}
          </>
        )}
        {notice.kind === "unknown_codes" && (
          <>
            <p className="notice-title">{notice.text}</p>
            <details>
              <summary>該当する証券コード（{notice.count} 件）</summary>
              <p className="notice-codes">{notice.codes}</p>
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
