import { expect, test, vi } from "vitest";
import { type InspectResponse, parseInspectResponse } from "./api-response";
import { asOfMonthEnd, MESSAGES, omittedFindings, sourceLine, unknownIncluded } from "./messages";
import {
  type Action,
  chartNotes,
  INITIAL_STATE,
  noticeView,
  reduce,
  type State,
} from "./screen-state";
import { type StoredResult, saveResult } from "./storage";
import {
  aggregated,
  aggregation,
  failedFinding,
  inspection,
  inspectionFailed,
  stockMaster,
} from "./test-data";

const savedAt = "2026-11-12T09:00:00.000Z";

function response(body: unknown): InspectResponse {
  const parsed = parseInspectResponse(body);
  if (parsed === null) throw new Error("合成テストデータが不正です");
  return parsed;
}

/**
 * The entry the storage file makes for an answer imported at the given time. The time is not a
 * parameter of storage.ts (#350), so the clock is set for the call; nothing is kept.
 */
function entryAt(answer: Extract<InspectResponse, { result: "aggregated" }>, at: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(at));
    return saveResult(answer, { getItem: () => null, setItem: () => {}, removeItem: () => {} })
      .entry;
  } finally {
    vi.useRealTimers();
  }
}

function stored(body: unknown = aggregated(), at = savedAt): StoredResult {
  const parsed = response(body);
  if (parsed.result !== "aggregated") throw new Error("合成テストデータが不正です");
  return entryAt(parsed, at);
}

/** Starts an import and finishes it with the given body, saving as the screen does. */
function finished(state: State, body: unknown, saveOk = true): State {
  const parsed = response(body);
  const action: Action =
    parsed.result === "aggregated"
      ? {
          type: "finished",
          outcome: { kind: "response", response: parsed },
          saved: { entry: entryAt(parsed, savedAt), ok: saveOk },
        }
      : { type: "finished", outcome: { kind: "response", response: parsed } };
  return reduce(reduce(state, { type: "started" }), action);
}

const empty = reduce(INITIAL_STATE, { type: "restored", stored: null });
const shown = finished(empty, aggregated());

const unknownCodes = aggregated({
  inspection: inspection({
    findings: [{ code: "stock_code_unknown", severity: "warning", message: "合成の注意の文言" }],
    warningCount: 1,
    totalCount: 1,
    returnedCount: 1,
    stockCodeMatch: { status: "checked", unknownCodes: ["9D9D", "9E9E"], unknownCount: 2 },
  }),
});

test("保存を読むまでは、空の案内も結果も出さない", () => {
  expect(INITIAL_STATE).toEqual({ loaded: false, result: null, sending: false, notices: [] });
});

test("保存した結果が無ければ空、あれば最新の 1 件を表示する", () => {
  expect(empty).toEqual({ loaded: true, result: null, sending: false, notices: [] });
  expect(reduce(INITIAL_STATE, { type: "restored", stored: stored() }).result).toEqual({
    aggregation: aggregation(),
    stockMaster,
    rowsScanned: 3,
    unknownCount: 0,
    savedAt,
  });
});

test("開き直した結果は、未知の証券コードの件数を持つ（無ければ 0）", () => {
  const restored = reduce(INITIAL_STATE, { type: "restored", stored: stored(unknownCodes) });
  expect(restored.result?.unknownCount).toBe(2);
  expect(restored.notices).toEqual([]);
  expect(finished(empty, unknownCodes).result?.unknownCount).toBe(2);
  expect(shown.result?.unknownCount).toBe(0);
});

test("送信を始めると、表示を残したまま送信中になり、通知が消える", () => {
  const withNotice = reduce(shown, { type: "stopped", text: MESSAGES.fileName });
  expect(withNotice.notices).toEqual([{ kind: "message", text: MESSAGES.fileName }]);
  expect(reduce(withNotice, { type: "started" })).toEqual({
    ...shown,
    sending: true,
    notices: [],
  });
});

test.each([
  ["空", empty],
  ["表示", shown],
  ["表示と前の通知", reduce(shown, { type: "stopped", text: MESSAGES.tooLarge })],
])("送る前の確認で止まると、表示（%s）を残して通知を置き換え、送信を終える", (_name, before) => {
  const stopped = { ...before, notices: [{ kind: "message", text: MESSAGES.fileName }] };
  expect(stopped.sending).toBe(false);
  const action: Action = { type: "stopped", text: MESSAGES.fileName };
  expect(reduce(before, action)).toEqual(stopped);
  expect(reduce(reduce(before, { type: "started" }), action)).toEqual(stopped);
});

test("集計できた応答で、今回の結果を表示する", () => {
  expect(shown).toEqual({
    loaded: true,
    sending: false,
    notices: [],
    result: { aggregation: aggregation(), stockMaster, rowsScanned: 3, unknownCount: 0, savedAt },
  });
});

test("未知の証券コードがあれば、結果を表示して注意の帯にコードの一覧を出す", () => {
  const state = finished(empty, unknownCodes);
  expect(state.result).not.toBeNull();
  expect(state.notices).toEqual([
    { kind: "unknown_codes", text: "合成の注意の文言", codes: ["9D9D", "9E9E"] },
  ]);
});

test("保存に失敗しても結果は表示し、保存できなかったことを伝える", () => {
  const state = finished(empty, unknownCodes, false);
  expect(state.result).not.toBeNull();
  expect(state.notices).toEqual([
    { kind: "unknown_codes", text: "合成の注意の文言", codes: ["9D9D", "9E9E"] },
    { kind: "message", text: MESSAGES.storageFailed },
  ]);
});

test.each([
  ["空", empty],
  ["表示", shown],
])("検査NGでは、元の状態（%s）を残して所見を出す", (_name, before) => {
  const state = finished(before, inspectionFailed());
  expect(state.result).toBe(before.result);
  expect(state.sending).toBe(false);
  expect(state.notices).toMatchObject([
    {
      kind: "inspection_failed",
      omitted: 0,
      findings: [{ code: "holding_count_invalid", row: 2 }],
    },
  ]);
});

test("省略された所見の数を伝える", () => {
  const body = inspectionFailed();
  const state = finished(empty, {
    ...body,
    inspection: {
      ...(body.inspection as object),
      totalCount: 250,
      errorCount: 250,
      truncated: true,
    },
  });
  expect(state.notices).toMatchObject([{ kind: "inspection_failed", omitted: 249 }]);
});

test("検査NGの所見に銘柄マスター由来のものがあれば、出典と基準日を通知に持たせる", () => {
  const warning = { code: "stock_code_unknown", severity: "warning", message: "合成の注意の文言" };
  const body = inspectionFailed();
  const withWarning = finished(empty, {
    ...body,
    inspection: {
      ...(body.inspection as object),
      findings: [(body.inspection as { findings: unknown[] }).findings[0], warning],
      warningCount: 1,
      totalCount: 2,
      returnedCount: 2,
      stockCodeMatch: { status: "checked", unknownCodes: ["9D9D"], unknownCount: 1 },
    },
  });
  expect(withWarning.notices).toMatchObject([
    { kind: "inspection_failed", stockMaster: { source: "合成データ", asOf: "2026-10-31" } },
  ]);
  expect(finished(empty, body).notices).toMatchObject([
    { kind: "inspection_failed", stockMaster: null },
  ]);
});

test.each([
  ["too_large", MESSAGES.tooLarge],
  ["timeout", MESSAGES.timeout],
  ["rate_limited", MESSAGES.rateLimited],
  ["unavailable", MESSAGES.unavailable],
  ["network", MESSAGES.network],
  ["invalid", MESSAGES.invalidResponse],
] as const)("失敗（%s）では、前回の結果を残して固定の文言を出す", (reason, text) => {
  const state = reduce(reduce(shown, { type: "started" }), {
    type: "finished",
    outcome: { kind: "failure", reason },
  });
  expect(state).toEqual({ ...shown, notices: [{ kind: "message", text }] });
});

test("API の誤りでは、前回の結果を残して応答の message を出す", () => {
  const state = reduce(reduce(shown, { type: "started" }), {
    type: "finished",
    outcome: { kind: "api_error", error: { code: "csv_too_many_rows", message: "合成の固定文言" } },
  });
  expect(state).toEqual({ ...shown, notices: [{ kind: "message", text: "合成の固定文言" }] });
});

test("新しい結果は、前回の結果を置き換える", () => {
  const next = finished(shown, aggregated({ aggregation: aggregation({ totalAssetValue: "1" }) }));
  expect(next.result?.aggregation.totalAssetValue).toBe("1");
});

test("通知は 1 つずつ閉じられ、表示は変わらない", () => {
  const state = finished(empty, unknownCodes, false);
  expect(reduce(state, { type: "notice_closed", index: 0 })).toEqual({
    ...state,
    notices: [{ kind: "message", text: MESSAGES.storageFailed }],
  });
});

test("保存した結果を消すと、空に戻る", () => {
  const withNotice = finished(shown, inspectionFailed());
  expect(reduce(withNotice, { type: "cleared", ok: true })).toEqual(empty);
});

test("消せなかったら、表示を残してそのことを伝える", () => {
  expect(reduce(shown, { type: "cleared", ok: false })).toEqual({
    ...shown,
    notices: [{ kind: "message", text: MESSAGES.clearFailed }],
  });
});

// ---------------------------------------------------------------------------------------------
// The texts the parts are handed (#355): the band of a notice, and the sentences by the charts
// ---------------------------------------------------------------------------------------------

test("文言だけの通知の束は、文言をそのまま持つ", () => {
  expect(noticeView({ kind: "message", text: MESSAGES.fileName })).toEqual({
    kind: "message",
    text: MESSAGES.fileName,
  });
});

test("取り込めなかった通知の束は、題、code ごとの行、省いた件数の文、出典の行を文字で持つ", () => {
  const findings = [
    { code: "b_code", severity: "error", message: "合成の文言 B", row: 9 },
    { code: "a_code", severity: "error", message: "合成の文言 A", row: 4 },
    { code: "b_code", severity: "error", message: "合成の文言（画面に出ない）", row: 2 },
    { code: "b_code", severity: "error", message: "合成の文言 B", row: 9 },
    { code: "c_code", severity: "error", message: "合成の文言 C" },
  ] as const;
  const view = noticeView({
    kind: "inspection_failed",
    findings,
    omitted: 50,
    stockMaster: { source: "合成データ", asOf: "2026-09-30" },
  });
  expect(view).toEqual({
    kind: "inspection_failed",
    title: MESSAGES.inspectionFailed,
    // One line per code in the order the codes first appear; the rows joined, each row once.
    findings: [
      { code: "b_code", message: "合成の文言 B", rows: "9、2" },
      { code: "a_code", message: "合成の文言 A", rows: "4" },
      { code: "c_code", message: "合成の文言 C", rows: null },
    ],
    omitted: omittedFindings(50),
    // The pieces of `sourceLine`, not one string; the month is not padded.
    source: ["出典：", "合成データ", "（", "2026年9月末時点", "）"],
  });
  expect(view.kind === "inspection_failed" && view.source).toEqual(
    sourceLine("合成データ", asOfMonthEnd("2026", 9)),
  );
});

test("省いた所見が無ければその文は null、銘柄マスターによる所見が無ければ出典の行は null", () => {
  const base = { kind: "inspection_failed", findings: [], omitted: 0, stockMaster: null } as const;
  expect(noticeView(base)).toEqual({
    kind: "inspection_failed",
    title: MESSAGES.inspectionFailed,
    findings: [],
    omitted: null,
    source: null,
  });
  expect(noticeView({ ...base, omitted: 1 })).toMatchObject({
    omitted: omittedFindings(1),
    source: null,
  });
  expect(
    noticeView({ ...base, stockMaster: { source: "合成データ", asOf: "2027-01-31" } }),
  ).toMatchObject({
    omitted: null,
    source: ["出典：", "合成データ", "（", "2027年1月末時点", "）"],
  });
  // Row 0 is a row: the line has a text, not null.
  expect(
    noticeView({
      ...base,
      findings: [{ code: "a_code", severity: "error", message: "A", row: 0 }],
    }),
  ).toMatchObject({ findings: [{ code: "a_code", message: "A", rows: "0" }] });
});

test("未知コードの通知の束は、注意の文、件数、「、」でつないだコードを持つ", () => {
  expect(
    noticeView({ kind: "unknown_codes", text: "合成の注意の文言", codes: ["9D9D", "9E9E"] }),
  ).toEqual({ kind: "unknown_codes", text: "合成の注意の文言", count: 2, codes: "9D9D、9E9E" });
  expect(noticeView({ kind: "unknown_codes", text: "x", codes: ["9D9D"] })).toEqual({
    kind: "unknown_codes",
    text: "x",
    count: 1,
    codes: "9D9D",
  });
  expect(noticeView({ kind: "unknown_codes", text: "x", codes: [] })).toMatchObject({
    count: 0,
    codes: "",
  });
});

test("状態が持つ通知から束を作っても、状態の通知は書き換わらない（reduce と Notice の形はそのまま）", () => {
  const failed = finished(empty, inspectionFailed());
  const [notice] = failed.notices;
  if (notice === undefined) throw new Error("合成テストデータが不正です");
  const before = JSON.stringify(notice);
  expect(Object.keys(notice).sort()).toEqual(["findings", "kind", "omitted", "stockMaster"]);
  expect(noticeView(notice)).toEqual({
    kind: "inspection_failed",
    title: MESSAGES.inspectionFailed,
    findings: [{ code: "holding_count_invalid", message: failedFinding.message, rows: "2" }],
    omitted: null,
    source: null,
  });
  expect(JSON.stringify(notice)).toBe(before);
  const withUnknown = finished(empty, unknownCodes);
  expect(withUnknown.notices).toEqual([
    { kind: "unknown_codes", text: "合成の注意の文言", codes: ["9D9D", "9E9E"] },
  ]);
  expect(withUnknown.notices.map(noticeView)).toEqual([
    { kind: "unknown_codes", text: "合成の注意の文言", count: 2, codes: "9D9D、9E9E" },
  ]);
});

test.each([
  ["computed", 0, null, null],
  ["computed", 1, null, unknownIncluded(1)],
  ["computed", 300, null, unknownIncluded(300)],
  ["not_computable", 0, MESSAGES.notComputable, null],
  // Without a composition there is no line about unknown stock codes either.
  ["not_computable", 3, MESSAGES.notComputable, null],
] as const)(
  "図のそばの 2 つの文：構成が %s で未知コードが %s 件なら、計算できない文は %j、未分類の文は %j",
  (status, unknownCount, notComputable, included) => {
    expect(chartNotes(status, unknownCount)).toEqual({
      notComputable,
      unknownIncluded: included,
    });
  },
);

test("図のそばの文は、計算できたときは「計算できない」が null、できなかったときは必ず文字になる", () => {
  for (const unknownCount of [0, 1, 2, 300]) {
    expect(chartNotes("computed", unknownCount).notComputable).toBeNull();
    expect(chartNotes("not_computable", unknownCount).notComputable).toBe(MESSAGES.notComputable);
    expect(chartNotes("not_computable", unknownCount).unknownIncluded).toBeNull();
  }
});
