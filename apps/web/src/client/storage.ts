import {
  type Aggregation,
  type InspectResponse,
  parseAggregation,
  parseStockMaster,
  type StockMasterAttribution,
  SUPPORTED_SCHEMA_VERSION,
} from "./api-response";
import { MESSAGES } from "./messages";

/** One imported result as the browser keeps it (docs/design.md 8.5). Aggregates only. */
export interface StoredResult {
  readonly schemaVersion: typeof SUPPORTED_SCHEMA_VERSION;
  /** When the browser imported it, ISO 8601 in UTC. */
  readonly savedAt: string;
  readonly aggregation: Aggregation;
  readonly stockMaster: StockMasterAttribution;
  readonly summary: { readonly rowsScanned: number; readonly unknownCount: number };
}

/** The response that is stored: one that carries an aggregation. */
type AggregatedResponse = Extract<InspectResponse, { result: "aggregated" }>;

/** What `saveResult` hands back: the entry it made, and whether the browser kept it. */
export interface SavedResult {
  readonly entry: StoredResult;
  readonly ok: boolean;
}

/** How `clearResults` ended. */
export type ClearOutcome = "cleared" | "failed" | "cancelled";

export const STORAGE_KEY = "sakuforge.results";
export const MAX_STORED_RESULTS = 200;

/** The part of Web Storage this module uses, so tests can pass a fake. */
export type ResultStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Wraps a storage that may throw when it is obtained (for example `window.localStorage`
 * when the browser denies storage access), so that the failure happens inside the calls
 * below and is handled like any other storage failure.
 */
function deferredStorage(get: () => ResultStorage): ResultStorage {
  return {
    getItem: (key) => get().getItem(key),
    setItem: (key, value) => get().setItem(key, value),
    removeItem: (key) => get().removeItem(key),
  };
}

/**
 * The browser's storage, and the only place that names it. Some browser settings make
 * `window.localStorage` itself throw, and on the server there is no `window`, so it is obtained
 * per call and never when this module is loaded.
 *
 * Every function below takes the storage as its last parameter with this as the default. The
 * parameter exists so that tests can pass a fake (ADR 0007); no other file fills it, which
 * `client-boundary.test.ts` checks.
 */
const browserStorage = deferredStorage(() => window.localStorage);

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseStored(value: unknown): StoredResult | null {
  try {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const { schemaVersion, savedAt, summary } = value as Record<string, unknown>;
    if (
      schemaVersion !== SUPPORTED_SCHEMA_VERSION ||
      typeof savedAt !== "string" ||
      !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/.test(savedAt) ||
      Number.isNaN(Date.parse(savedAt)) ||
      summary === null ||
      typeof summary !== "object"
    ) {
      return null;
    }
    const { rowsScanned, unknownCount } = summary as Record<string, unknown>;
    const aggregation = parseAggregation((value as Record<string, unknown>).aggregation);
    const stockMaster = parseStockMaster((value as Record<string, unknown>).stockMaster);
    if (
      !isCount(rowsScanned) ||
      !isCount(unknownCount) ||
      aggregation === null ||
      stockMaster === null
    ) {
      return null;
    }
    return {
      schemaVersion,
      savedAt,
      aggregation,
      stockMaster,
      summary: { rowsScanned, unknownCount },
    };
  } catch {
    return null;
  }
}

/** The stored list as written (newest first), or null when it cannot be read as a list. */
function readList(storage: ResultStorage): unknown[] | null {
  const text = storage.getItem(STORAGE_KEY);
  if (text === null) return [];
  const list: unknown = JSON.parse(text);
  return Array.isArray(list) ? list : null;
}

/**
 * Every stored result that this version understands, in the order written (newest first). Entries
 * of an unknown version or shape are skipped, never deleted (docs/design.md 8.6). Stored data that
 * cannot be read as a list, or a browser that refuses to read, gives an empty array.
 */
export function loadResults(storage: ResultStorage = browserStorage): StoredResult[] {
  try {
    const results: StoredResult[] = [];
    for (const entry of readList(storage) ?? []) {
      const parsed = parseStored(entry);
      if (parsed !== null) results.push(parsed);
    }
    return results;
  } catch {
    return [];
  }
}

/** The newest stored result that this version understands, or null when there is none. */
export function loadLatestResult(storage: ResultStorage = browserStorage): StoredResult | null {
  return loadResults(storage)[0] ?? null;
}

/**
 * The entry to store for an aggregated response (docs/design.md 8.5). Not exported: the time of
 * an import is made in `saveResult` only, so no other file can choose it.
 */
function toStoredResult(response: AggregatedResponse, savedAt: string): StoredResult {
  const { stockCodeMatch } = response.inspection;
  return {
    schemaVersion: 1,
    savedAt,
    aggregation: response.aggregation,
    stockMaster: response.stockMaster,
    summary: {
      rowsScanned: response.inspection.rowsScanned,
      unknownCount: stockCodeMatch.status === "checked" ? stockCodeMatch.unknownCount : 0,
    },
  };
}

/**
 * Adds one entry in front and keeps the newest MAX_STORED_RESULTS entries. Returns false when
 * nothing was written; stored data that is not a list is left untouched rather than replaced.
 */
function writeEntry(storage: ResultStorage, entry: StoredResult): boolean {
  try {
    const list = readList(storage);
    if (list === null) return false;
    storage.setItem(STORAGE_KEY, JSON.stringify([entry, ...list].slice(0, MAX_STORED_RESULTS)));
    return true;
  } catch {
    // Quota, private mode, storage disabled, unreadable stored text.
    return false;
  }
}

/**
 * Stores an aggregated response as imported now. Returns the entry, which the screen shows even
 * when the browser could not keep it, and whether it was written.
 */
export function saveResult(
  response: AggregatedResponse,
  storage: ResultStorage = browserStorage,
): SavedResult {
  const entry = toStoredResult(response, new Date().toISOString());
  return { entry, ok: writeEntry(storage, entry) };
}

/**
 * Tells whether anything is kept under the storage key, including text this version
 * cannot show (unreadable text, unknown versions). Such data can still be cleared.
 */
export function hasStoredData(storage: ResultStorage = browserStorage): boolean {
  try {
    return storage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * Asks the user, then removes every stored result. There is no way to clear without asking.
 * `cancelled` when the user declined, and nothing was touched; `failed` when the browser refused
 * to remove.
 */
export function clearResults(storage: ResultStorage = browserStorage): ClearOutcome {
  if (!window.confirm(MESSAGES.clearConfirm)) return "cancelled";
  try {
    storage.removeItem(STORAGE_KEY);
    return "cleared";
  } catch {
    return "failed";
  }
}
