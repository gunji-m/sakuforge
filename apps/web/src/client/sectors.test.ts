import { expect, test } from "vitest";
import type { SectorShare } from "./api-response";
import { formatPercent, sectorLabel, toHundredths } from "./sectors";

test.each([
  ["0.00", 0],
  ["0.08", 8],
  ["6.25", 625],
  ["93.68", 9368],
  ["100.00", 10000],
])("構成比 %s を 100 分の 1 % の整数にする", (ratio, expected) => {
  expect(toHundredths(ratio)).toBe(expected);
});

test.each([
  [0, "0.00"],
  [5, "0.05"],
  [625, "6.25"],
  [7595, "75.95"],
  [2405, "24.05"],
  [9368, "93.68"],
  [10000, "100.00"],
])("%s を小数 2 桁の % にする（丸めない）", (hundredths, expected) => {
  expect(formatPercent(hundredths)).toBe(expected);
});

test("境目の構成比も丸めず、合計を 100.00 に保つ", () => {
  expect(formatPercent(toHundredths("75.95") + toHundredths("24.05"))).toBe("100.00");
});

test("業種名が無い行は「未分類」と呼ぶ", () => {
  const named: SectorShare = { code: "1", name: "合成業種1", ratio: "10.00", held: true };
  const unclassified: SectorShare = { code: null, name: null, ratio: "10.00", held: true };
  expect(sectorLabel(named)).toBe("合成業種1");
  expect(sectorLabel(unclassified)).toBe("未分類");
});
