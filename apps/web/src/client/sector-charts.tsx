"use client";

import { Fragment, useState } from "react";
import type { BarsView, CompositionView, DonutView, SectorAxis } from "./result-view";
import type { ChartNotes } from "./screen-state";

const AXES: readonly { readonly axis: SectorAxis; readonly label: string }[] = [
  { axis: "sector17", label: "17 業種" },
  { axis: "sector33", label: "33 業種" },
];

const RADIUS = 112;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

// Colours and lengths are SVG attributes, not inline styles, so a strict style policy can apply.
function Swatch({ color }: { readonly color: string }) {
  return (
    <svg className="swatch" viewBox="0 0 10 10" aria-hidden="true">
      <rect width="10" height="10" fill={color} />
    </svg>
  );
}

function Donut({ donut }: { readonly donut: DonutView }) {
  let offset = 0;
  const arcs = donut.segments.map((segment) => {
    const length = (segment.hundredths / 10000) * CIRCUMFERENCE;
    const arc = { ...segment, length, offset };
    offset += length;
    return arc;
  });
  return (
    <div className="card donut">
      <h2>業種構成</h2>
      <svg className="donut-figure" viewBox="0 0 320 320" role="img" aria-label={donut.description}>
        <circle cx="160" cy="160" r={RADIUS} fill="none" stroke={donut.ground} strokeWidth="44" />
        {arcs.map(({ key, color, length, offset: start }) => (
          <circle
            key={key}
            cx="160"
            cy="160"
            r={RADIUS}
            fill="none"
            stroke={color}
            strokeWidth="44"
            strokeDasharray={`${length} ${CIRCUMFERENCE}`}
            strokeDashoffset={-start}
            transform="rotate(-90 160 160)"
          />
        ))}
        <text x="160" y="160" textAnchor="middle" className="donut-count">
          {donut.heldCount}
        </text>
        <text x="160" y="188" textAnchor="middle" className="donut-total">
          業種 / {donut.totalCount}
        </text>
      </svg>
      <ul className="legend">
        {donut.legend.map(({ key, label, percent, color }) => (
          <li key={key}>
            <span className="legend-label">
              <Swatch color={color} />
              {label}
            </span>
            <span>{percent}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Bars({ bars, twoColumns }: { readonly bars: BarsView; readonly twoColumns: boolean }) {
  const { rows, firstUnheld, unheldCount } = bars;
  const [open, setOpen] = useState(false);
  return (
    <ul className={`bars${twoColumns ? " bars-two" : ""}${open ? " bars-open" : ""}`}>
      {rows.map(({ key, label, held, percent, width }, index) => (
        <Fragment key={key}>
          {!held && index === firstUnheld && (
            // Shown on narrow screens only, where the rows below are folded into a list of names.
            <li className="bar-unheld-head">
              <button
                type="button"
                className="bar-unheld-toggle"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                保有の無い業種（{unheldCount} 件）
              </button>
            </li>
          )}
          <li className={held ? "bar-row" : "bar-row bar-row-unheld"}>
            <span className="bar-label">{label}</span>
            <svg
              className="bar-track"
              viewBox="0 0 100 10"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {held ? (
                <>
                  <rect width="100" height="10" className="bar-ground" />
                  <rect width={width} height="10" className="bar-fill" />
                </>
              ) : (
                <line x1="0" y1="5" x2="100" y2="5" className="bar-unheld" />
              )}
            </svg>
            <span className="bar-value">{percent}</span>
          </li>
        </Fragment>
      ))}
    </ul>
  );
}

export function SectorCharts({
  composition,
  notes,
  axis,
  onAxisChange,
}: {
  /** The composition on the chosen axis, already formatted (`result-view.ts`). */
  readonly composition: CompositionView;
  /** The sentences by the charts, each a text or null (`chartNotes` in `screen-state.ts`). */
  readonly notes: ChartNotes;
  /** The chosen axis. The choice is kept by the part that draws this one (`dashboard.tsx`). */
  readonly axis: SectorAxis;
  readonly onAxisChange: (axis: SectorAxis) => void;
}) {
  return (
    <section className="charts" aria-label="業種の構成">
      {composition.status === "computed" ? (
        <Donut donut={composition.donut} />
      ) : (
        <div className="card donut">
          <h2>業種構成</h2>
          <p className="figure-note">{notes.notComputable}</p>
        </div>
      )}
      <div className="card-outline bars-card">
        <div className="bars-head">
          <h2>業種別の構成比、%</h2>
          {/* Both axes share one total, so when one cannot be computed the other cannot either. */}
          {composition.status === "computed" && (
            <div className="bars-tools">
              <span className="figure-note bars-note">持っていない業種は点線</span>
              <div className="toggle">
                {AXES.map((option) => (
                  <button
                    key={option.axis}
                    type="button"
                    className="toggle-option"
                    aria-pressed={axis === option.axis}
                    onClick={() => onAxisChange(option.axis)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {notes.unknownIncluded !== null && <p className="figure-note">{notes.unknownIncluded}</p>}
        {composition.status === "computed" && (
          <Bars bars={composition.bars} twoColumns={axis === "sector33"} />
        )}
      </div>
    </section>
  );
}
