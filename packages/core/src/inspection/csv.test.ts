import { expect, test } from "vitest";
import { findControlCharacter, parseCsv } from "./csv";
import { DEFAULT_INSPECTION_LIMITS } from "./types";

test("同じ行に複数の引用符つきセルがあっても、前のセルの文字が後のセルに混ざらない", () => {
  const result = parseCsv('"a""b",c,"d""e"', DEFAULT_INSPECTION_LIMITS);
  expect(result).toEqual({
    kind: "parsed",
    records: [{ row: 1, cells: ['a"b', "c", 'd"e'] }],
  });
});

test.each([
  ["LFだけ", "\n"],
  ["CRだけ", "\r"],
  ["CRLF", "\r\n"],
])("空の行をはさんでも、制御文字のある行の番号が正しい（%s）", (_name, newline) => {
  expect(findControlCharacter(`a${newline}${newline}\u0001`)).toEqual({ row: 3 });
});

test("閉じた引用符の直後に制御文字があるとき、その行の番号を返す", () => {
  expect(findControlCharacter('"a"\u0001')).toEqual({ row: 1 });
});
