"use client";

import { Fragment, useState } from "react";
import type { ColumnView, HistoryView, SectorRowView } from "./history";

/** The height of the drawing in pixels; the list of sectors is as tall (`.history-names`). */
const CHART_HEIGHT = 360;
/** The room above the tallest bar for its amount. */
const LABEL_ROOM = 30;
const PLOT_HEIGHT = CHART_HEIGHT - LABEL_ROOM;
/** A part shorter than this cannot hold its ratio inside, so the ratio stands above it. */
const MIN_PART_FOR_TEXT = 18;
/** The share of a slot a bar takes, so that a ribbon has room between two bars. */
const BAR_SHARE = 0.5;
/** Up to this many days, two neighbouring amounts fit side by side even on a phone. */
const MAX_ROOMY_DAYS = 4;

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function percentage(value: number): string {
  return `${round(value)}%`;
}

interface PartBox {
  readonly top: number;
  readonly bottom: number;
}

/** The pixel box of each part of a bar, by key. The stack runs from the bottom up. */
function boxesOf(column: ColumnView): Map<string, PartBox> {
  const boxes = new Map<string, PartBox>();
  if (!column.hasBar) return boxes;
  const barHeight = (column.height / 100) * PLOT_HEIGHT;
  let below = 0;
  for (const part of column.stack) {
    const height = (part.hundredths / 10000) * barHeight;
    boxes.set(part.key, {
      bottom: round(CHART_HEIGHT - below),
      top: round(CHART_HEIGHT - below - height),
    });
    below += height;
  }
  return boxes;
}

function Swatch({ color }: { readonly color: string }) {
  return (
    <svg className="history-swatch" viewBox="0 0 10 10" aria-hidden="true">
      <rect width="10" height="10" fill={color} />
    </svg>
  );
}

/** A day that wraps only after 年 and 月, for the narrow slots on a phone. */
function DayLabel({ text }: { readonly text: string }) {
  return (text.match(/[^年月日]+[年月日]/g) ?? [text]).map((part) => (
    <span key={part} className="history-day-part">
      {part}
    </span>
  ));
}

function diffClass(diff: string | null): string {
  if (diff === null) return "history-diff";
  if (diff.startsWith("+")) return "history-diff history-up";
  if (diff.startsWith("-")) return "history-diff history-down";
  return "history-diff";
}

function Plot({
  chart,
  active,
}: {
  readonly chart: HistoryView;
  readonly active: SectorRowView | null;
}) {
  const { columns, compareDay } = chart;
  const count = columns.length;
  const slot = 100 / count;
  const barWidth = count === 1 ? 100 : slot * BAR_SHARE;
  const centerOf = (index: number) => (count === 1 ? 50 : slot * (index + 0.5));
  const comparedIndex = columns.findIndex((column) => column.day === compareDay);
  const boxes = columns.map(boxesOf);
  const label = columns.map((column) => `${column.dateLabel} ${column.assetLabel}`).join("、");

  return (
    <svg
      className="history-plot"
      width="100%"
      height={CHART_HEIGHT}
      role="img"
      aria-label={`取り込んだ日ごとの評価額と業種の割合。${label}`}
    >
      {columns.slice(0, -1).map((column, index) => {
        const next = columns[index + 1];
        const from = boxes[index];
        const to = boxes[index + 1];
        if (next === undefined || from === undefined || to === undefined) return null;
        const x0 = centerOf(index) + barWidth / 2;
        const x1 = centerOf(index + 1) - barWidth / 2;
        return (
          <svg
            key={`${column.day}-${next.day}`}
            x={percentage(x0)}
            y="0"
            width={percentage(x1 - x0)}
            height={CHART_HEIGHT}
            viewBox={`0 0 100 ${CHART_HEIGHT}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {column.stack.map((part) => {
              const a = from.get(part.key);
              const b = to.get(part.key);
              if (a === undefined || b === undefined) return null;
              if (a.top === a.bottom && b.top === b.bottom) return null;
              const classes = ["history-ribbon"];
              if (index < comparedIndex) classes.push("history-old");
              if (active?.key === part.key) classes.push("history-on");
              return (
                <path
                  key={part.key}
                  className={classes.join(" ")}
                  fill={part.color}
                  d={`M0,${a.top}C50,${a.top} 50,${b.top} 100,${b.top}L100,${b.bottom}C50,${b.bottom} 50,${a.bottom} 0,${a.bottom}Z`}
                />
              );
            })}
          </svg>
        );
      })}
      {columns.map((column, index) => {
        const own = boxes[index];
        if (!column.hasBar || own === undefined) return null;
        const center = centerOf(index);
        const left = percentage(center - barWidth / 2);
        const old = index < comparedIndex;
        const top = Math.min(...[...own.values()].map((box) => box.top));
        const showTotal = column.isCurrent || index === comparedIndex;
        // Beside the bar of today, the amount ends at the edge of its own bar: on a phone two
        // amounts in the middle of neighbouring bars would overlap.
        const besideCurrent = count > MAX_ROOMY_DAYS && index === count - 2;
        return (
          <Fragment key={column.day}>
            {column.stack.map((part) => {
              const box = own.get(part.key);
              if (box === undefined || box.top === box.bottom) return null;
              const classes = ["history-part"];
              if (old) classes.push("history-old");
              if (active?.key === part.key) classes.push("history-on");
              return (
                <rect
                  key={part.key}
                  className={classes.join(" ")}
                  x={left}
                  y={box.top}
                  width={percentage(barWidth)}
                  height={round(box.bottom - box.top)}
                  fill={part.color}
                />
              );
            })}
            {showTotal && (
              <text
                className="history-total"
                x={percentage(besideCurrent ? center + barWidth / 2 : center)}
                y={round(top - 8)}
                textAnchor={besideCurrent ? "end" : "middle"}
              >
                {column.assetLabel}
              </text>
            )}
          </Fragment>
        );
      })}
      {active !== null &&
        columns.map((column, index) => {
          const box = boxes[index]?.get(active.key);
          const value = active.byDay[index];
          if (box === undefined || value === undefined) return null;
          const inside = box.bottom - box.top >= MIN_PART_FOR_TEXT;
          return (
            <text
              key={column.day}
              className="history-share"
              x={percentage(centerOf(index))}
              y={round(inside ? (box.top + box.bottom) / 2 + 5 : box.top - 6)}
              textAnchor="middle"
            >
              {value}%
            </text>
          );
        })}
    </svg>
  );
}

export function HistoryChart({
  chart,
  onCompareDayChange,
}: {
  /** The bundle `historyView` makes (`history.ts`), drawn as it is. */
  readonly chart: HistoryView;
  /** Tells the part that keeps the day compared with, which day was chosen. */
  readonly onCompareDayChange: (day: string) => void;
}) {
  // The sector that is picked, and the one the mouse is over. Nothing else is kept here.
  const [picked, setPicked] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  const current = chart.columns[chart.columns.length - 1];
  // Without a bar for today there is nothing to compare: the screen says so in its own words.
  if (!chart.computable || current === undefined || !current.hasBar) return null;

  const activeKey = hovered ?? picked;
  const active = chart.legend.find((row) => row.key === activeKey) ?? null;
  const choosable = new Set(chart.choices.map((choice) => choice.day));
  const hasDiff = chart.compareDay !== null;

  return (
    <div className={active === null ? "history" : "history history-picking"}>
      <div className="history-figure">
        <Plot chart={chart} active={active} />
        <ul className="history-days">
          {chart.columns.map((column) => (
            <li key={column.day}>
              {choosable.has(column.day) ? (
                <button
                  type="button"
                  className="history-day"
                  aria-pressed={column.day === chart.compareDay}
                  onClick={() => onCompareDayChange(column.day)}
                >
                  <DayLabel text={column.dateLabel} />
                </button>
              ) : (
                <span className="history-day history-day-now" aria-current="date">
                  <DayLabel text={column.dateLabel} />
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
      <ul className="history-names">
        {chart.legend.map((row) => (
          <li key={row.key}>
            <button
              type="button"
              className="history-name"
              aria-pressed={picked === row.key}
              onClick={() => setPicked(picked === row.key ? null : row.key)}
              onMouseEnter={() => setHovered(row.key)}
              onMouseLeave={() => setHovered(null)}
            >
              <Swatch color={row.color} />
              <span className="history-label">
                {row.label}
                {hasDiff && row.tag !== null && <span className="history-tag">{row.tag}</span>}
              </span>
              <span className="history-percent">{row.percent}%</span>
              {hasDiff && <span className={diffClass(row.diff)}>{row.diff}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
