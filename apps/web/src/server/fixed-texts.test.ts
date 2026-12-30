/**
 * The fixed texts users see are written in the documents, which are the source of truth
 * (AGENTS.md), and copied into code. These tests read the documents' tables and compare each
 * text in code with its own row, word for word, so that a changed, shortened or swapped text
 * fails (#140).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FINDING_MESSAGES } from "@sakuforge/core";
import { expect, test } from "vitest";
import { MESSAGES, omittedFindings, unknownIncluded } from "../client/messages";
import { SOURCE_URL } from "../client/navigation";
import { TSE_STOCK_MASTER_SOURCE } from "./current-stock-master";
import { ERRORS } from "./errors";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

function doc(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

/** The body rows of the Markdown table whose header line is `header`, as trimmed cells. */
export function tableRows(text: string, header: string): string[][] {
  const lines = text.split("\n");
  const start = lines.indexOf(header);
  if (start === -1) throw new Error(`table not found: ${header}`);
  const rows: string[][] = [];
  // Skip the header and the separator line; the table ends at the first line that is not a row.
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith("|")) break;
    rows.push(
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );
  }
  return rows;
}

/** `code` cell (in backticks) to the last cell of its row. */
function messagesByCode(rows: readonly string[][]): Record<string, string> {
  return Object.fromEntries(
    rows.map((cells) => [(cells[0] ?? "").replace(/^`|`$/g, ""), cells.at(-1) ?? ""]),
  );
}

test("所見の message は、ドメイン規則 6 節の表の同じ code の行と完全に一致する", () => {
  const rows = tableRows(doc("docs/domain-rules.md"), "| code | 位置 | 意味 | 固定 message |");
  expect(messagesByCode(rows)).toEqual({ ...FINDING_MESSAGES });
});

test("検査へ進めなかったときの message は、設計 8.3 の表の同じ code の行と完全に一致する", () => {
  const rows = tableRows(doc("docs/design.md"), "| code | HTTP | 意味 | message |");
  const fromCode = Object.fromEntries(
    Object.entries(ERRORS).map(([code, { message }]) => [code, message]),
  );
  expect(messagesByCode(rows)).toEqual(fromCode);
  const statusByCode = Object.fromEntries(rows.map((cells) => [cells[0]?.slice(1, -1), cells[1]]));
  for (const [code, { status }] of Object.entries(ERRORS)) {
    expect(statusByCode[code]).toBe(String(status));
  }
});

test("画面が持つ固定の文言は、それぞれ設計 6.5 の表のどれかの行の文言と完全に一致する", () => {
  const texts = tableRows(doc("docs/design.md"), "| 場面 | 文言 |").map((cells) => cells[1]);
  for (const [name, text] of Object.entries(MESSAGES)) {
    expect(texts, name).toContain(text);
  }
  // The omitted-findings line carries a count, written as N in the table.
  expect(texts).toContain(omittedFindings(0).replace("0", "N"));
  expect(texts).toContain(unknownIncluded(0).replace("0", "N"));
});

type ScreenText = keyof typeof MESSAGES | "omittedFindings" | "unknownIncluded";

/**
 * Which text belongs to which scene of the 6.5 table, in the order of the table. A scene is its
 * cell without the notes in parentheses at the end. The test above only asks that each text is
 * somewhere in the table; with this list, two texts put in each other's place and a row that is
 * only in the table fail as well (#342).
 */
const SCENES: readonly (readonly [string, ScreenText])[] = [
  ["JavaScript が動かないとき", "noScript"],
  ["空の見出し", "emptyHeading"],
  ["空の案内", "emptyGuide"],
  ["受け付ける CSV の条件", "csvCondition"],
  ["保存の説明", "storageNote"],
  ["免責（ダッシュボードの下に常に出す）", "disclaimer"],
  ["免責の横の、第三者のライセンスの表示への導線", "licenses"],
  ["免責の下：基盤の記録", "serverLogs"],
  ["免責の下：連絡の方法", "contact"],
  ["免責の下：ソースの場所へのリンク", "sourceCode"],
  ["送信中", "sending"],
  ["取り込めたとき（読み上げの道具にだけ伝える。#406）", "imported"],
  ["送る前の確認：ファイル名", "fileName"],
  ["送る前の確認：大きさ", "tooLarge"],
  ["検査 NG の帯の見出し", "inspectionFailed"],
  ["所見の一覧を一部だけ返されたとき", "omittedFindings"],
  ["表示している結果に未知の証券コードがあったとき", "unknownIncluded"],
  ["基盤の 413", "tooLarge"],
  ["基盤の 504", "timeout"],
  ["基盤の 429", "rateLimited"],
  ["基盤のそれ以外の、固定の code を持たない応答", "unavailable"],
  ["通信の切断", "network"],
  ["HTTP 200 で形の合わない応答、知らない版", "invalidResponse"],
  ["保存の失敗", "storageFailed"],
  ["消す前の確認", "clearConfirm"],
  ["表示できない保存分が残っているとき", "leftover"],
  ["消せなかったとき", "clearFailed"],
  ["評価額の合計が 0 で構成を計算できないとき", "notComputable"],
  ["初回", "firstImport"],
  ["図の下", "compareNote"],
  ["評価額の合計が 0 で図を出せないときの注", "compareNoteWithoutChart"],
  ["「すべての業種を見る」の見出し", "allSectors"],
  ["「すべての業種を見る」の中", "allSectorsNote"],
  ["存在しないページ", "notFound"],
  ["画面を描けなかったとき", "renderFailed"],
];

test("設計 6.5 の表は、場面ごとに画面の文言と一致し、表にだけある行もコードにだけある文言も無い", () => {
  const texts: Record<ScreenText, string> = {
    ...MESSAGES,
    omittedFindings: omittedFindings(0).replace("0", "N"),
    unknownIncluded: unknownIncluded(0).replace("0", "N"),
  };
  const rows = tableRows(doc("docs/design.md"), "| 場面 | 文言 |");
  // Only notes in parentheses are cut off, so a row with another scene shows up in the difference.
  const actual = rows.map(([scene = "", text], index) => {
    const listed = SCENES[index]?.[0];
    return [listed !== undefined && scene.startsWith(`${listed}（`) ? listed : scene, text];
  });
  expect(actual).toEqual(SCENES.map(([scene, name]) => [scene, texts[name]]));
  expect([...new Set(SCENES.map(([, name]) => name))].sort()).toEqual(Object.keys(texts).sort());
});

test("ファイルの選び直しを促す文は、通信の失敗の文言の最後にだけ付く", () => {
  const advice = "直らないときは、ファイルを選び直してください。";
  const withAdvice = Object.entries(MESSAGES).filter(([, text]) => text.includes(advice));
  expect(withAdvice.map(([name]) => name)).toEqual(["network"]);
  expect(MESSAGES.network.endsWith(`もう一度お試しください。${advice}`)).toBe(true);
});

/** The 6.5 table rows whose scene starts with `prefix`, as [scene, text]. */
function rowsStartingWith(prefix: string): string[][] {
  return tableRows(doc("docs/design.md"), "| 場面 | 文言 |").filter(([scene]) =>
    scene?.startsWith(prefix),
  );
}

test("免責の下の 3 行は、設計 6.5 の表の「免責の下」の行と同じ文言で、同じ順に並ぶ", () => {
  const texts = rowsStartingWith("免責の下").map((cells) => cells[1]);
  expect(texts).toEqual([MESSAGES.serverLogs, MESSAGES.contact, MESSAGES.sourceCode]);
});

test("ソースの場所のリンク先は、設計 6.5 の表に書いた GitHub のリポジトリ", () => {
  expect(SOURCE_URL).toBe("https://github.com/gunji-m/sakuforge");
  const [row] = rowsStartingWith("免責の下：ソースの場所へのリンク");
  expect(row?.[0]).toContain(`\`${SOURCE_URL}\``);
});

test("表の読み取りは、行の文言を縮めたり取り違えたりしたものを一致としない", () => {
  const table = ["| code | 意味 | message |", "| --- | --- | --- |", "| `a` | x | 文言A。 |", ""];
  const rows = tableRows(table.join("\n"), "| code | 意味 | message |");
  expect(messagesByCode(rows)).toEqual({ a: "文言A。" });
  expect(messagesByCode(rows)).not.toEqual({ a: "文言A" });
});

test("東証の出典の表記は、外部データとの約束 3 節と設計 8.2 にそのまま書かれている", () => {
  expect(doc("docs/external-data-policy.md")).toContain(TSE_STOCK_MASTER_SOURCE);
  expect(doc("docs/design.md")).toContain(TSE_STOCK_MASTER_SOURCE);
});
