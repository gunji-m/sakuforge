/**
 * The two figures of a shown result (docs/design.md 2.1, #355): the total and the expected
 * dividend of a year. A part that only draws: every value comes formatted in the bundle
 * `result-view.ts` makes, the dash for an amount that could not be formatted included, and is
 * put out as it is.
 *
 * The file has no `"use client"`: it uses no hook and no browser API, so it is drawn wherever the
 * part that imports it is drawn (today `dashboard.tsx`).
 */
import type { ResultView } from "./result-view";

/** An amount as `result-view.ts` wrote it, with its unit. */
function Yen({ amount }: { readonly amount: string }) {
  return (
    <>
      {amount}
      <span className="figure-unit">円</span>
    </>
  );
}

export function Figures({ figures }: { readonly figures: ResultView }) {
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
