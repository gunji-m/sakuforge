/** Synthetic response bodies in the shape of docs/design.md 8.2, for tests only. */

type Json = Record<string, unknown>;

export function inspection(changes: Json = {}): Json {
  return {
    valid: true,
    profile: "domestic_cash_holdings_v1",
    encoding: "utf-8",
    rowsScanned: 3,
    findings: [],
    errorCount: 0,
    warningCount: 0,
    totalCount: 0,
    returnedCount: 0,
    truncated: false,
    stockCodeMatch: { status: "checked", unknownCodes: [], unknownCount: 0 },
    ...changes,
  };
}

export function composition(): Json {
  return {
    status: "computed",
    sectors: [
      { code: "1", name: "合成業種1", ratio: "93.68", held: true },
      { code: null, name: null, ratio: "6.32", held: true },
      { code: "2", name: "合成業種2", ratio: "0.00", held: false },
    ],
  };
}

export function aggregation(changes: Json = {}): Json {
  return {
    totalAssetValue: "128100",
    annualDividend: { lower: "4011", upper: "5011" },
    sector17: composition(),
    sector33: composition(),
    ...changes,
  };
}

export const stockMaster = { source: "合成データ", asOf: "2026-10-31" };

export function aggregated(changes: Json = {}): Json {
  return {
    schemaVersion: 1,
    result: "aggregated",
    inspection: inspection(),
    aggregation: aggregation(),
    stockMaster,
    ...changes,
  };
}

export const failedFinding = {
  code: "holding_count_invalid",
  severity: "error",
  message: "保有株数を読み取れません。0以上の数値が必要です。",
  row: 2,
  column: 2,
  field: "holding_count",
};

export function inspectionFailed(changes: Json = {}): Json {
  return {
    schemaVersion: 1,
    result: "inspection_failed",
    inspection: inspection({
      valid: false,
      findings: [failedFinding],
      errorCount: 1,
      totalCount: 1,
      returnedCount: 1,
    }),
    stockMaster,
    ...changes,
  };
}

// ---------------------------------------------------------------------------------------------
// Bodies for the rendering test (dashboard-render.test.ts, #359). Sector names, stock codes,
// messages and amounts are made up, like everything else in this file.
// ---------------------------------------------------------------------------------------------

/**
 * A computed composition from the ratios of the held sectors, as hundredths of a percent in
 * descending order. The unclassified row takes the rest up to 100.00 and comes last among the
 * held rows; `unheld` sectors without holdings follow (docs/domain-rules.md 7).
 */
export function compositionOf(held: readonly number[], unheld: number): Json {
  const ratio = (hundredths: number) =>
    `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`;
  const rest = 10000 - held.reduce((total, hundredths) => total + hundredths, 0);
  return {
    status: "computed",
    sectors: [
      ...held.map((hundredths, index) => ({
        code: String(index + 1),
        name: `合成業種${index + 1}`,
        ratio: ratio(hundredths),
        held: true,
      })),
      ...(rest > 0 ? [{ code: null, name: null, ratio: ratio(rest), held: true }] : []),
      ...Array.from({ length: unheld }, (_, index) => ({
        code: String(held.length + index + 1),
        name: `合成業種${held.length + index + 1}`,
        ratio: "0.00",
        held: false,
      })),
    ],
  };
}

/** The dividend has one value, so the screen shows one amount instead of a range. */
export function aggregatedWithSingleDividend(): Json {
  return aggregated({
    aggregation: aggregation({ annualDividend: { lower: "4011", upper: "4011.4" } }),
  });
}

/**
 * More held rows than the donut has colours (seven), on both axes: nine sectors and the
 * unclassified row on the 17 axis, twelve sectors on the 33 axis. The donut sums the rows beyond
 * the seventh into "その他". The two axes differ, so the test also sees which one is shown.
 */
export function aggregatedWithManySectors(): Json {
  return aggregated({
    inspection: inspection({ rowsScanned: 14 }),
    aggregation: aggregation({
      totalAssetValue: "9876543.5",
      annualDividend: { lower: "123456", upper: "234567.49" },
      sector17: compositionOf([3000, 2000, 1500, 1000, 800, 600, 500, 300, 205], 8),
      sector33: compositionOf([2400, 1800, 1400, 1100, 900, 700, 600, 400, 300, 200, 150, 50], 21),
    }),
  });
}

export const unknownCodeWarning = {
  code: "stock_code_unknown",
  severity: "warning",
  message: "合成の注意の文言",
};

/** Stock codes the stock master does not know (three by default); their rows are unclassified. */
export function aggregatedWithUnknownCodes(
  codes: readonly string[] = ["9D9D", "9E9E", "9F9F"],
): Json {
  return aggregated({
    inspection: inspection({
      rowsScanned: 5,
      findings: [unknownCodeWarning],
      warningCount: 1,
      totalCount: 1,
      returnedCount: 1,
      stockCodeMatch: { status: "checked", unknownCodes: codes, unknownCount: codes.length },
    }),
  });
}

/** The total is 0, so neither composition can be computed. */
export function aggregatedNotComputable(): Json {
  const notComputable = { status: "not_computable", sectors: [] };
  return aggregated({
    aggregation: {
      totalAssetValue: "0",
      annualDividend: { lower: "0", upper: "0" },
      sector17: notComputable,
      sector33: notComputable,
    },
  });
}

/**
 * Amounts the screen cannot format, which it shows as "—". The reader of responses
 * (api-response.ts) refuses such a body, so the rendering test puts them into a result it has
 * already read, to draw the fallback of the formatter.
 */
export const unformattableAmounts = {
  totalAssetValue: "1e5",
  annualDividend: { lower: "-1", upper: "5011" },
};

/**
 * A failed inspection as the API cuts it short: two codes on several rows, one finding without a
 * row, and the warning about unknown stock codes, with one more finding left out. The last finding
 * of the first code has a message of its own, which the real API never does: the screen shows the
 * message of the first finding of a code, and this lets the test see that.
 */
export function inspectionFailedWithManyFindings(): Json {
  const priceFinding = {
    code: "current_price_invalid",
    severity: "error",
    message: "合成の所見の文言（現在値）",
    column: 3,
    field: "current_price",
  };
  const findings = [
    failedFinding,
    { ...priceFinding, row: 4 },
    { ...failedFinding, row: 7 },
    { ...failedFinding, row: 7, column: 5, message: "合成の所見の文言（画面に出ない）" },
    { ...priceFinding, row: 12 },
    { code: "csv_column_count_invalid", severity: "error", message: "合成の所見の文言（行なし）" },
    unknownCodeWarning,
  ];
  return inspectionFailed({
    inspection: inspection({
      valid: false,
      rowsScanned: 40,
      findings,
      errorCount: 7,
      warningCount: 1,
      totalCount: 8,
      returnedCount: findings.length,
      truncated: true,
      stockCodeMatch: { status: "checked", unknownCodes: ["9D9D"], unknownCount: 1 },
    }),
  });
}
