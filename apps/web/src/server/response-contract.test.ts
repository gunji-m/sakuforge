/**
 * The screen reads the API's JSON with its own parsers so that the core never ships to
 * the browser. These tests pass what the server function actually returns through those
 * parsers, so that the two sides cannot drift apart unnoticed (docs/design.md section 8).
 */
import {
  DEFAULT_INSPECTION_LIMITS,
  inspectAndAggregateHoldingsCsv,
  type StockMaster,
} from "@sakuforge/core";
import { expect, test } from "vitest";
import { POST } from "../../app/api/inspect/route";
import {
  MAX_FINDINGS,
  MAX_UNKNOWN_CODES,
  parseApiError,
  parseInspectResponse,
  SUPPORTED_SCHEMA_VERSION,
} from "../client/api-response";
import { MAX_CSV_BYTES } from "../client/precheck";
import { ERRORS, errorResponse } from "./errors";
import { aggregatedResponse, RESPONSE_SCHEMA_VERSION } from "./response";
import { DEFAULT_STOCK_MASTER_LIMITS } from "./stock-master";

const header = "銘柄,銘柄,銘柄,銘柄,銘柄,銘柄,銘柄,保有株数,取得単価,現在値,予想1株配当";

function post(
  body: string | Uint8Array<ArrayBuffer> | null,
  contentType = "text/csv",
): Promise<Response> {
  return POST(
    new Request("http://localhost/api/inspect", {
      method: "POST",
      body: typeof body === "string" ? new TextEncoder().encode(body) : body,
      headers: { "Content-Type": contentType },
    }),
  );
}

async function readByScreen(response: Response) {
  const json: Record<string, unknown> = await response.json();
  // The screen checks the version and then keeps everything else, unchanged.
  const { schemaVersion, ...body } = json;
  expect(schemaVersion).toBe(SUPPORTED_SCHEMA_VERSION);
  return { body, parsed: parseInspectResponse(json) };
}

test.each([
  ["集計できた応答", `${header}\n--,--,--,--,9A9A,--,--,100,1000,1200,40`],
  [
    "未知の証券コードつきの応答",
    `${header}\n--,--,--,--,9A9A,--,--,100,1000,1200,40\n--,--,--,--,9D9D,--,--,10,500,600,5`,
  ],
  ["合計が 0 で構成を計算できない応答", `${header}\n--,--,--,--,9A9A,--,--,0,1000,1200,40`],
])("%sを、画面がそのまま読める", async (_name, csv) => {
  const response = await post(csv);
  expect(response.status).toBe(200);
  const { body, parsed } = await readByScreen(response);
  expect(parsed).not.toBeNull();
  expect(parsed?.result).toBe("aggregated");
  expect(parsed).toEqual(body);
});

// The longest amount the API returns (docs/design.md 8.4): the largest input values, on so many
// rows that the total reaches 24 integer digits and still ends in a non-zero 8th decimal.
test("整数部 24 桁・小数 8 桁の金額を、画面がそのまま読める", async () => {
  const row = "\n--,--,--,--,9A9A,--,--,9999999999.9999,1000,9999999999.9999,1.0001~999999.9999";
  const { body, parsed } = await readByScreen(await post(header + row.repeat(9999)));
  expect(parsed).toEqual(body);
  if (parsed?.result !== "aggregated") throw new Error("expected aggregated");
  expect(parsed.aggregation).toMatchObject({
    totalAssetValue: "999899999999980002000000.00009999",
    annualDividend: { lower: "99999998999999.00000001", upper: "99989999990000000100.00009999" },
  });
});

test("未知の証券コードは、画面の読み取りの後も一覧と件数が残る", async () => {
  const { parsed } = await readByScreen(
    await post(`${header}\n--,--,--,--,9D9D,--,--,10,500,600,5`),
  );
  expect(parsed?.inspection.stockCodeMatch).toEqual({
    status: "checked",
    unknownCodes: ["9D9D"],
    unknownCount: 1,
  });
});

test("合計が 0 の応答は、画面の読み取りの後も構成を計算不可のまま持つ", async () => {
  const { parsed } = await readByScreen(
    await post(`${header}\n--,--,--,--,9A9A,--,--,0,1000,1200,40`),
  );
  if (parsed?.result !== "aggregated") throw new Error("expected aggregated");
  expect(parsed.aggregation.sector17.status).toBe("not_computable");
  expect(parsed.aggregation.sector33.status).toBe("not_computable");
});

test.each([
  ["値の不正による検査 NG", `${header}\n--,--,--,--,9A9A,--,--,-1,1000,1200,40`],
  ["空の CSV による検査 NG", null],
])("%sの応答を、画面がそのまま読める", async (_name, csv) => {
  const response = await post(csv);
  expect(response.status).toBe(200);
  const { body, parsed } = await readByScreen(response);
  expect(parsed).not.toBeNull();
  expect(parsed?.result).toBe("inspection_failed");
  expect(parsed).toEqual(body);
});

test("文字コードを読み取れない応答（encoding が null）を、画面がそのまま読める", async () => {
  // A lone 0x81 can be read neither as UTF-8 nor as CP932.
  const { body, parsed } = await readByScreen(await post(new Uint8Array([0x81])));
  expect(parsed).toEqual(body);
  expect(parsed).toMatchObject({
    result: "inspection_failed",
    inspection: { encoding: null, findings: [{ code: "csv_encoding_unsupported" }] },
  });
});

test("1 行目（見出しの行）を指す所見の応答を、画面がそのまま読める", async () => {
  const { body, parsed } = await readByScreen(await post(`"${header}`));
  expect(parsed).toEqual(body);
  expect(parsed).toMatchObject({
    result: "inspection_failed",
    inspection: { findings: [{ code: "csv_structure_invalid", row: 1 }] },
  });
});

test.each(Object.keys(ERRORS) as (keyof typeof ERRORS)[])(
  "検査へ進めなかったときの %s を、画面がそのまま読める",
  async (code) => {
    const response = errorResponse(code);
    expect(response.status).toBe(ERRORS[code].status);
    const body: unknown = await response.json();
    expect(parseApiError(body)).toEqual({ code, message: ERRORS[code].message });
  },
);

// The cut list and its three numbers are plain numbers and a boolean, so a mix-up between them
// passes the type check; past the limit the screen would then refuse the whole response.
test("所見が上限を超えた応答は、上限までの一覧と、本当の件数を、画面が読める", async () => {
  const row = "\n--,--,--,--,9A9A,--,--,abc,1000,1200,40";
  const { body, parsed } = await readByScreen(await post(header + row.repeat(MAX_FINDINGS + 1)));
  expect(parsed).toEqual(body);
  if (parsed?.result !== "inspection_failed") throw new Error("expected inspection_failed");
  expect(parsed.inspection.findings).toHaveLength(MAX_FINDINGS);
  expect(parsed.inspection).toMatchObject({
    totalCount: MAX_FINDINGS + 1,
    returnedCount: MAX_FINDINGS,
    truncated: true,
  });
});

// The two axes have the same type, and the synthetic master gives both the same codes and names,
// so only a master whose axes differ shows that they are not swapped on the way.
test("17 業種と 33 業種の構成は、入れ替わらずに画面へ届く", async () => {
  const stockMaster: StockMaster = new Map([
    [
      "9A9A",
      { sector17: { code: "1", name: "合成17業種" }, sector33: { code: "50", name: "合成33業種" } },
    ],
  ]);
  const csv = `${header}\n--,--,--,--,9A9A,--,--,100,1000,1200,40`;
  const result = inspectAndAggregateHoldingsCsv(csv, stockMaster);
  if (result.kind !== "aggregated") throw new Error("expected aggregated");
  const attribution = { source: "合成データ", asOf: "2026-01-01" };
  const { parsed } = await readByScreen(
    aggregatedResponse(result.inspection, result.aggregation, attribution),
  );
  if (parsed?.result !== "aggregated") throw new Error("expected aggregated");
  expect(parsed.aggregation.sector17.sectors).toMatchObject([{ code: "1", name: "合成17業種" }]);
  expect(parsed.aggregation.sector33.sectors).toMatchObject([{ code: "50", name: "合成33業種" }]);
});

test("サーバー関数が返した 415 を、画面がそのまま読める", async () => {
  const response = await post(
    `${header}\n--,--,--,--,9A9A,--,--,100,1000,1200,40`,
    "application/json",
  );
  expect(response.status).toBe(415);
  expect(parseApiError(await response.json())).toEqual({
    code: "unsupported_media_type",
    message: ERRORS.unsupported_media_type.message,
  });
});

test("画面が読む応答の版は、サーバー関数が返す版と同じ", () => {
  expect(SUPPORTED_SCHEMA_VERSION).toBe(RESPONSE_SCHEMA_VERSION);
});

test("画面が送る前に確かめる大きさの上限は、core の上限と同じ", () => {
  expect(MAX_CSV_BYTES).toBe(DEFAULT_INSPECTION_LIMITS.maxBytes);
});

test("画面が受け付ける所見と未知の証券コードの上限は、core の上限と同じ", () => {
  expect(MAX_FINDINGS).toBe(DEFAULT_INSPECTION_LIMITS.maxReturnedFindings);
  // Unknown codes are all returned (docs/design.md section 5), so at most one per data row.
  expect(MAX_UNKNOWN_CODES).toBe(DEFAULT_INSPECTION_LIMITS.maxDataRows);
});

test("画面が受け付ける業種名の長さの上限は、銘柄マスターの name の上限と同じ", async () => {
  const response = await post(`${header}\n--,--,--,--,9A9A,--,--,100,1000,1200,40`);
  const json: Record<string, unknown> = await response.json();
  const withSectorName = (length: number): Record<string, unknown> => {
    const copy = structuredClone(json) as {
      aggregation: Record<"sector17" | "sector33", { sectors: { name: string | null }[] }>;
    };
    const sectors = copy.aggregation.sector17.sectors;
    const classified = sectors.find((sector) => sector.name !== null);
    if (classified === undefined) throw new Error("expected a classified sector");
    classified.name = "業".repeat(length);
    return copy;
  };
  const max = DEFAULT_STOCK_MASTER_LIMITS.maxNameLength;
  expect(parseInspectResponse(withSectorName(max))).not.toBeNull();
  expect(parseInspectResponse(withSectorName(max + 1))).toBeNull();
});
