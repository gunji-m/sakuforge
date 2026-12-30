/**
 * The sentences of the comparison (docs/design.md 6.8): they are made from the values `history.ts`
 * has already formatted, and they state facts only.
 */
import { expect, test } from "vitest";
import { dividendDifference, movedSectors, totalChange } from "./messages";

const DATE = "11月27日";

test.each([
  [
    { diff: "+464,244", rate: "+4.9", direction: "increase" },
    "11月27日から 464,244円（+4.9%）増えました。",
  ],
  [
    { diff: "-1,000", rate: "-0.5", direction: "decrease" },
    "11月27日から 1,000円（-0.5%）減りました。",
  ],
  // The rate cannot be made when the earlier total was 0: the sentence goes without it.
  [{ diff: "+1,000", rate: null, direction: "increase" }, "11月27日から 1,000円増えました。"],
  [{ diff: "0", rate: "0.0", direction: "same" }, "11月27日から変わっていません。"],
])("評価額の変化の文：%j", (change, sentence) => {
  expect(totalChange(DATE, change)).toBe(sentence);
});

test("評価額の差を出せないときは、文を出さない", () => {
  expect(totalChange(DATE, { diff: "—", rate: null, direction: "unknown" })).toBeNull();
});

test("割合が動いた業種の文は、片方だけなら片方だけ、無ければ出さない", () => {
  const up = { key: "1", label: "機械", diff: "+1.00" };
  const down = { key: "2", label: "銀行", diff: "-1.00" };
  expect(movedSectors(up, down)).toBe("割合がいちばん増えたのは機械、減ったのは銀行です。");
  expect(movedSectors(up, null)).toBe("割合がいちばん増えたのは機械です。");
  expect(movedSectors(null, down)).toBe("割合がいちばん減ったのは銀行です。");
  expect(movedSectors(null, null)).toBeNull();
});

test("配当の差の文：1 値、範囲、差が 0、出せないとき", () => {
  expect(dividendDifference(DATE, { kind: "single", diff: "+14,250", direction: "increase" })).toBe(
    "11月27日から +14,250円",
  );
  expect(dividendDifference(DATE, { kind: "single", diff: "-500", direction: "decrease" })).toBe(
    "11月27日から -500円",
  );
  expect(dividendDifference(DATE, { kind: "single", diff: "0", direction: "same" })).toBe(
    "11月27日から 変わりなし",
  );
  expect(dividendDifference(DATE, { kind: "range", lower: "+14,250", upper: "+20,250" })).toBe(
    "11月27日から 下限 +14,250円、上限 +20,250円",
  );
  expect(dividendDifference(DATE, { kind: "missing" })).toBeNull();
});
