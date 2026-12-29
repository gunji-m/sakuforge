import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type InspectResponse, parseAggregation, parseInspectResponse } from "./api-response";
import { MESSAGES } from "./messages";
import {
  clearResults,
  hasStoredData,
  loadLatestResult,
  loadResults,
  MAX_STORED_RESULTS,
  type ResultStorage,
  type SavedResult,
  STORAGE_KEY,
  type StoredResult,
  saveResult,
} from "./storage";
import { aggregated, aggregation, inspection, stockMaster, unknownCodeWarning } from "./test-data";

const SAVED_AT = "2026-11-12T09:00:00.000Z";

// The time of an import and the answer to the question before clearing are not parameters of
// storage.ts (#350): the clock is set here, and `window` is replaced where a test needs it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(SAVED_AT));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function memoryStorage(initial?: string): ResultStorage & { text: () => string | null } {
  let value: string | null = initial ?? null;
  return {
    getItem: (key) => (key === STORAGE_KEY ? value : null),
    setItem: (key, next) => {
      if (key === STORAGE_KEY) value = next;
    },
    removeItem: (key) => {
      if (key === STORAGE_KEY) value = null;
    },
    text: () => value,
  };
}

/** The entry that `save` with the same time and total is expected to write. */
function stored(savedAt = SAVED_AT, total = "128100"): StoredResult {
  const parsed = parseAggregation(aggregation({ totalAssetValue: total }));
  if (parsed === null) throw new Error("合成テストデータが不正です");
  return {
    schemaVersion: 1,
    savedAt,
    aggregation: parsed,
    stockMaster,
    summary: { rowsScanned: 3, unknownCount: 1 },
  };
}

/** An aggregated response of three rows with one stock code the stock master did not know. */
function answer(total = "128100"): Extract<InspectResponse, { result: "aggregated" }> {
  const parsed = parseInspectResponse(
    aggregated({
      inspection: inspection({
        findings: [unknownCodeWarning],
        warningCount: 1,
        totalCount: 1,
        returnedCount: 1,
        stockCodeMatch: { status: "checked", unknownCodes: ["9D9D"], unknownCount: 1 },
      }),
      aggregation: aggregation({ totalAssetValue: total }),
    }),
  );
  if (parsed?.result !== "aggregated") throw new Error("合成テストデータが不正です");
  return parsed;
}

/** Imports at the given time, as the screen does: the time comes from the clock. */
function save(storage: ResultStorage, savedAt = SAVED_AT, total = "128100"): SavedResult {
  vi.setSystemTime(new Date(savedAt));
  return saveResult(answer(total), storage);
}

/** Replaces `window` with one that answers the question before clearing. */
function confirming(reply: boolean, more: object = {}) {
  const confirm = vi.fn((_text?: string) => reply);
  vi.stubGlobal("window", Object.assign(more, { confirm }));
  return confirm;
}

/** A `window` whose `localStorage` cannot even be obtained, as with storage access denied. */
function deniedWindow(): { readonly localStorage: ResultStorage } {
  return {
    get localStorage(): ResultStorage {
      throw new DOMException("合成例外", "SecurityError");
    },
  };
}

test("何も保存していなければ、最新の結果は無い", () => {
  expect(loadLatestResult(memoryStorage())).toBeNull();
});

test("保存した結果を、同じ値で読み戻す", () => {
  const storage = memoryStorage();
  expect(save(storage)).toEqual({ entry: stored(), ok: true });
  expect(loadLatestResult(storage)).toEqual(stored());
});

// The usual result: the stock master knows every stock code, so the count is 0 (#342).
test("未知の証券コードが 0 件の結果も、保存して読み戻せる", () => {
  const parsed = parseInspectResponse(aggregated());
  if (parsed?.result !== "aggregated") throw new Error("合成テストデータが不正です");
  const storage = memoryStorage();
  const { entry } = saveResult(parsed, storage);
  expect(entry.summary).toEqual({ rowsScanned: 3, unknownCount: 0 });
  expect(loadLatestResult(storage)).toEqual(entry);
});

test("取り込むたびに 1 件足し、同じ日でも上書きしない。最新は先頭", () => {
  const storage = memoryStorage();
  save(storage, "2026-11-12T09:00:00.000Z", "1");
  save(storage, "2026-11-12T09:05:00.000Z", "2");
  const list = JSON.parse(storage.text() ?? "[]") as StoredResult[];
  expect(list.map(({ aggregation: { totalAssetValue } }) => totalAssetValue)).toEqual(["2", "1"]);
  expect(loadLatestResult(storage)?.aggregation.totalAssetValue).toBe("2");
});

test("最大件数を超えたら、古いものから消す", () => {
  const storage = memoryStorage();
  for (let index = 0; index <= MAX_STORED_RESULTS; index++) {
    save(storage, "2026-11-12T09:00:00.000Z", String(index));
  }
  const list = JSON.parse(storage.text() ?? "[]") as StoredResult[];
  expect(list).toHaveLength(MAX_STORED_RESULTS);
  expect(list[0]?.aggregation.totalAssetValue).toBe(String(MAX_STORED_RESULTS));
  expect(list.at(-1)?.aggregation.totalAssetValue).toBe("1");
});

test("保存する JSON は、設計 8.5 の項目だけを持つ", () => {
  const storage = memoryStorage();
  save(storage);
  const [entry] = JSON.parse(storage.text() ?? "[]") as Record<string, unknown>[];
  expect(Object.keys(entry ?? {}).sort()).toEqual([
    "aggregation",
    "savedAt",
    "schemaVersion",
    "stockMaster",
    "summary",
  ]);
});

test("知らない版と形の合わないものは表示に使わず、消さない", () => {
  const future = { schemaVersion: 2, savedAt: "2026-12-01T00:00:00.000Z", next: "合成の将来の形" };
  const broken = { schemaVersion: 1, savedAt: "2026-11-30" };
  const storage = memoryStorage(JSON.stringify([future, broken, stored()]));
  expect(loadLatestResult(storage)).toEqual(stored());
  save(storage, "2026-12-02T00:00:00.000Z", "5");
  expect(JSON.parse(storage.text() ?? "[]")).toEqual([
    stored("2026-12-02T00:00:00.000Z", "5"),
    future,
    broken,
    stored(),
  ]);
});

test.each([
  ["版が違う", { ...stored(), schemaVersion: 2 }],
  ["取り込み日時が無い", { ...stored(), savedAt: undefined }],
  ["取り込み日時の形が違う", { ...stored(), savedAt: "2026-11-12 09:00" }],
  ["取り込み日時が実在しない", { ...stored(), savedAt: "2026-13-40T09:00:00.000Z" }],
  ["集計の形が違う", { ...stored(), aggregation: { totalAssetValue: 1 } }],
  ["出典が無い", { ...stored(), stockMaster: null }],
  ["件数が負", { ...stored(), summary: { rowsScanned: -1, unknownCount: 0 } }],
  ["件数が無い", { ...stored(), summary: null }],
  ["文字列", "合成文字列"],
  ["null", null],
])("形の合わない保存分（%s）は表示に使わない", (_name, entry) => {
  expect(loadLatestResult(memoryStorage(JSON.stringify([entry])))).toBeNull();
});

test.each(["{", '{"results":[]}', '"合成文字列"'])(
  "一覧として読めない保存 %j は表示に使わず、上書きもしない",
  (text) => {
    const storage = memoryStorage(text);
    expect(loadLatestResult(storage)).toBeNull();
    expect(save(storage)).toEqual({ entry: stored(), ok: false });
    expect(storage.text()).toBe(text);
  },
);

test("ブラウザが保存を拒んだら、例外を出さずに失敗を返す", () => {
  confirming(true);
  const refusing: ResultStorage = {
    getItem: () => null,
    setItem: () => {
      throw new DOMException("合成例外", "QuotaExceededError");
    },
    removeItem: () => {
      throw new DOMException("合成例外", "SecurityError");
    },
  };
  expect(save(refusing)).toEqual({ entry: stored(), ok: false });
  expect(clearResults(refusing)).toBe("failed");
  const unreadable: ResultStorage = {
    ...refusing,
    getItem: () => {
      throw new DOMException("合成例外", "SecurityError");
    },
  };
  expect(loadLatestResult(unreadable)).toBeNull();
  expect(save(unreadable)).toEqual({ entry: stored(), ok: false });
});

test("消すと、保存したものがすべて無くなる", () => {
  confirming(true);
  const storage = memoryStorage();
  save(storage);
  expect(clearResults(storage)).toBe("cleared");
  expect(storage.text()).toBeNull();
  expect(loadLatestResult(storage)).toBeNull();
});

test("a storage that cannot even be obtained is handled as a storage failure", () => {
  confirming(true, deniedWindow());
  expect(loadLatestResult()).toBeNull();
  expect(saveResult(answer())).toEqual({ entry: stored(), ok: false });
  expect(clearResults()).toBe("failed");
});

test("without a storage argument, calls pass through to window.localStorage", () => {
  const storage = memoryStorage();
  confirming(true, { localStorage: storage });
  expect(saveResult(answer())).toEqual({ entry: stored(), ok: true });
  expect(JSON.parse(storage.text() ?? "[]")).toEqual([stored()]);
  expect(loadLatestResult()).toEqual(stored());
  expect(hasStoredData()).toBe(true);
  expect(clearResults()).toBe("cleared");
  expect(storage.text()).toBeNull();
  expect(hasStoredData()).toBe(false);
});

test("stored data that cannot be shown is still reported, so that it can be cleared", () => {
  confirming(true);
  expect(hasStoredData(memoryStorage())).toBe(false);
  const broken = memoryStorage("{not json");
  expect(loadLatestResult(broken)).toBeNull();
  expect(hasStoredData(broken)).toBe(true);
  expect(clearResults(broken)).toBe("cleared");
  expect(hasStoredData(broken)).toBe(false);
  vi.stubGlobal("window", deniedWindow());
  expect(hasStoredData()).toBe(false);
});

test("window.localStorage は、読み込んだ時ではなく、呼ぶたびに取り出す", () => {
  let obtained = 0;
  const first = memoryStorage();
  const second = memoryStorage();
  let current = first;
  vi.stubGlobal("window", {
    get localStorage(): ResultStorage {
      obtained += 1;
      return current;
    },
  });
  // storage.ts is already loaded here, and nothing has been obtained yet.
  expect(obtained).toBe(0);
  expect(saveResult(answer()).ok).toBe(true);
  expect(obtained).toBeGreaterThan(0);
  expect(first.text()).not.toBeNull();
  current = second;
  expect(loadLatestResult()).toBeNull();
  expect(hasStoredData()).toBe(false);
  expect(second.text()).toBeNull();
});

test("window が無い所（サーバー側の描画）では、例外を出さずに「無い」「書けなかった」を返す", () => {
  expect(typeof window).toBe("undefined");
  expect(loadLatestResult()).toBeNull();
  expect(hasStoredData()).toBe(false);
  expect(saveResult(answer())).toEqual({ entry: stored(), ok: false });
});

test("保存の時刻は、書く関数の中で今の時刻から作る（ISO 8601、UTC、ミリ秒まで）", () => {
  const storage = memoryStorage();
  vi.setSystemTime(new Date("2026-12-31T15:00:00.123Z"));
  const first = saveResult(answer(), storage);
  expect(first.entry.savedAt).toBe("2026-12-31T15:00:00.123Z");
  vi.setSystemTime(new Date("2027-01-01T00:00:00.000+09:00"));
  const second = saveResult(answer(), storage);
  expect(second.entry.savedAt).toBe("2026-12-31T15:00:00.000Z");
  const list = JSON.parse(storage.text() ?? "[]") as StoredResult[];
  expect(list.map(({ savedAt }) => savedAt)).toEqual([
    "2026-12-31T15:00:00.000Z",
    "2026-12-31T15:00:00.123Z",
  ]);
  // The entry handed back is the one that was written and can be read back.
  expect(list[0]).toEqual(second.entry);
  expect(loadLatestResult(storage)).toEqual(second.entry);
});

test("保存する結果は、集計・出典・取り込み日時・件数だけを持つ", () => {
  const storage = memoryStorage();
  const { entry } = save(storage);
  expect(entry).toEqual({
    schemaVersion: 1,
    savedAt: SAVED_AT,
    aggregation: aggregation(),
    stockMaster,
    summary: { rowsScanned: 3, unknownCount: 1 },
  });
  expect(JSON.stringify(entry)).not.toContain("9D9D");
  expect(storage.text()).not.toContain("9D9D");
  expect(storage.text()).not.toContain(unknownCodeWarning.message);
});

test("消す前に、決まった文言で 1 回確かめる", () => {
  const storage = memoryStorage();
  save(storage);
  const confirm = confirming(true);
  expect(clearResults(storage)).toBe("cleared");
  expect(confirm.mock.calls).toEqual([[MESSAGES.clearConfirm]]);
});

test("確認を取り消すと、消さずに「取り消した」を返し、保存先に触れない", () => {
  const storage = memoryStorage();
  save(storage);
  const before = storage.text();
  const touched = vi.fn();
  const watched: ResultStorage = {
    getItem: (key) => {
      touched();
      return storage.getItem(key);
    },
    setItem: touched,
    removeItem: touched,
  };
  let obtained = 0;
  const confirm = confirming(false, {
    get localStorage(): ResultStorage {
      obtained += 1;
      return watched;
    },
  });
  expect(clearResults(watched)).toBe("cancelled");
  expect(clearResults()).toBe("cancelled");
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(touched).not.toHaveBeenCalled();
  expect(obtained).toBe(0);
  expect(storage.text()).toBe(before);
  expect(loadLatestResult(storage)).toEqual(stored());
});

test("確認は、消せないブラウザでも先に出す。取り消せば失敗にもならない", () => {
  const cancel = confirming(false, deniedWindow());
  expect(clearResults()).toBe("cancelled");
  expect(cancel).toHaveBeenCalledTimes(1);
  const accept = confirming(true, deniedWindow());
  expect(clearResults()).toBe("failed");
  expect(accept).toHaveBeenCalledTimes(1);
});

test("読める保存分をすべて、保存されている順（新しい順）で返す", () => {
  const storage = memoryStorage();
  save(storage, "2026-11-12T09:00:00.000Z", "1");
  save(storage, "2026-11-12T09:05:00.000Z", "2");
  save(storage, "2026-11-13T09:00:00.000Z", "3");
  const totals = loadResults(storage).map(
    ({ aggregation: { totalAssetValue } }) => totalAssetValue,
  );
  expect(totals).toEqual(["3", "2", "1"]);
});

test("知らない版と形の合わない保存分は飛ばし、読んでも保存文字列は変わらない", () => {
  const future = { schemaVersion: 2, savedAt: "2026-12-01T00:00:00.000Z", next: "合成の将来の形" };
  const broken = { schemaVersion: 1, savedAt: "2026-11-30" };
  const text = JSON.stringify([
    future,
    stored("2026-11-14T00:00:00.000Z", "7"),
    broken,
    "合成文字列",
    null,
    stored(),
  ]);
  const storage = memoryStorage(text);
  expect(loadResults(storage)).toEqual([stored("2026-11-14T00:00:00.000Z", "7"), stored()]);
  expect(storage.text()).toBe(text);
});

test.each([[undefined], ["{"], ['{"results":[]}'], ['"合成文字列"'], ["[]"]])(
  "保存分が無い・一覧として読めない（%j）なら、空の配列を返し、文字列は変わらない",
  (text) => {
    const storage = memoryStorage(text);
    expect(loadResults(storage)).toEqual([]);
    expect(storage.text()).toBe(text ?? null);
  },
);

test("ブラウザが保存を読ませなくても、空の配列を返す", () => {
  const refusing: ResultStorage = {
    getItem: () => {
      throw new DOMException("合成例外", "SecurityError");
    },
    setItem: () => {},
    removeItem: () => {},
  };
  expect(loadResults(refusing)).toEqual([]);
});
