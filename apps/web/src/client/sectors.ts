import type { SectorShare } from "./api-response";

export const UNCLASSIFIED_LABEL = "未分類";

/** A ratio such as "93.68" as hundredths of a percent. Ratios have exactly two decimals. */
export function toHundredths(ratio: string): number {
  return Number(ratio.replace(".", ""));
}

/** Hundredths of a percent as text with two decimals, without rounding: 9368 -> "93.68". */
export function formatPercent(hundredths: number): string {
  return `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`;
}

export function sectorLabel(sector: SectorShare): string {
  return sector.name ?? UNCLASSIFIED_LABEL;
}
