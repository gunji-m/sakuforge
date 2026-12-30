import type { DividendChange, MovedSectorView } from "./history";
import { MISSING } from "./result-view";

/** Fixed texts the screen owns (docs/design.md 6.5). API messages are shown as received. */
export const MESSAGES = {
  noScript: "この画面を使うには、ブラウザで JavaScript を有効にしてください。",
  emptyHeading: "保有資産のCSVを選んでください",
  sending: "CSVを検査しています…",
  imported: "CSVを取り込みました。",
  notComputable: "評価額の合計が 0 のため、構成を計算できません。",
  notFound: "ページが見つかりません",
  emptyGuide:
    "証券会社から書き出した国内株式（現物）の保有資産CSVを選ぶと、評価額の合計、年間配当見込み、業種の構成を表示します。CSVと結果はサーバーに保存しません。",
  csvCondition:
    "使えるのは、国内株式（現物）の保有資産を、証券会社の画面から既定の設定のまま書き出したCSVです（先頭に「銘柄」の見出しが7つ並ぶ形）。書き出す項目を変えたCSVや、形の違うCSVは取り込めないことがあります。",
  disclaimer: "SakuForge は投資助言を提供しません。計算結果の正確性・完全性は保証しません。",
  licenses: "ライセンス",
  serverLogs:
    "CSVの中身と結果は、サーバーに保存も記録もしません。配信の基盤（Vercel）は、通信の記録（日時、アクセス先、応答の状態など）を残すことがあります。",
  contact: "不具合や脆弱性は、GitHubの非公開の報告（Report a vulnerability）から連絡してください。",
  sourceCode: "ソースコード（GitHub）",
  storageNote:
    "結果はこのブラウザにだけ保存します。別の端末や別のブラウザでは表示されません。しばらくこのページを開かないと、ブラウザが保存した結果を消すことがあります。",
  fileName: "CSVファイル（.csv）を選んでください。",
  tooLarge: "CSVが大きすぎます。4 MiB以下のファイルを選んでください。",
  inspectionFailed: "今回のCSVは取り込めませんでした。次の点を直して、もう一度選んでください。",
  timeout: "時間内に処理できませんでした。時間をおいて再度お試しください。",
  rateLimited: "アクセスが集中しています。しばらく時間をおいて、もう一度お試しください。",
  unavailable: "処理できませんでした。時間をおいて再度お試しください。",
  network:
    "通信できませんでした。接続を確かめて、もう一度お試しください。直らないときは、ファイルを選び直してください。",
  invalidResponse: "処理できませんでした。ページを再読み込みして、もう一度お試しください。",
  storageFailed:
    "結果をこのブラウザに保存できませんでした。表示している結果は、ページを閉じると消えます。",
  clearFailed: "保存した結果を消せませんでした。ブラウザの設定を確かめてください。",
  leftover: "このブラウザに、この版では表示できない保存分が残っています。",
  renderFailed: "表示できませんでした。ページを再読み込みしてください。",
  clearConfirm: "このブラウザに保存した結果をすべて消します。元に戻せません。",
  firstImport: "次に取り込むと、ここに変化が表示されます。",
  compareNote:
    "日付を選ぶと、比べる日が変わります。売買で増減した分も含みます。損益ではありません。",
  compareNoteWithoutChart: "売買で増減した分も含みます。損益ではありません。",
  allSectors: "すべての業種を見る",
  allSectorsNote: "銘柄の業種分類が変わると、売買がなくても割合が変わることがあります。",
} as const;

const WORDS_OF_CHANGE = { increase: "増えました", decrease: "減りました" } as const;

/**
 * The change of the total against the day compared with (docs/design.md 6.8). The amount and the
 * rate come signed from `history.ts`; the sentence writes the direction in words and keeps the
 * sign of the rate. A rate that could not be made (the earlier total was 0) is left out.
 */
export function totalChange(
  date: string,
  change: { readonly diff: string; readonly rate: string; readonly direction: string },
): string | null {
  if (change.direction === "same") return `${date}から変わっていません。`;
  if (change.direction !== "increase" && change.direction !== "decrease") return null;
  const amount = change.diff.replace(/^[+-]/, "");
  const rate = change.rate === MISSING ? "" : `（${change.rate}%）`;
  return `${date}から ${amount}円${rate}${WORDS_OF_CHANGE[change.direction]}。`;
}

/** The sectors whose ratio moved most; a side that has no sector is left out. */
export function movedSectors(
  increased: MovedSectorView | null,
  decreased: MovedSectorView | null,
): string | null {
  if (increased !== null && decreased !== null) {
    return `割合がいちばん増えたのは${increased.label}、減ったのは${decreased.label}です。`;
  }
  if (increased !== null) return `割合がいちばん増えたのは${increased.label}です。`;
  if (decreased !== null) return `割合がいちばん減ったのは${decreased.label}です。`;
  return null;
}

/** The difference of the expected dividend of a year against the day compared with. */
export function dividendDifference(date: string, change: DividendChange): string | null {
  switch (change.kind) {
    case "missing":
      return null;
    case "single":
      return change.direction === "same"
        ? `${date}から 変わりなし`
        : `${date}から ${change.diff}円`;
    case "range":
      return `${date}から 下限 ${change.lower}円、上限 ${change.upper}円`;
  }
}

/** The line under a findings list when the API returned only part of the findings. */
export function omittedFindings(count: number): string {
  return `ほかに ${count} 件あります。`;
}

/** The line by the bar list when the shown result had stock codes the stock master did not know. */
export function unknownIncluded(count: number): string {
  return `未分類には、銘柄マスターに無い証券コードの銘柄（${count} 件）を含みます。`;
}

/**
 * The date of the stock master as the screen writes it: the end of a month. It takes the year as
 * written and the month as a number, and does not pad the month ("9月", not "09月"; #293).
 */
export function asOfMonthEnd(year: string, month: number): string {
  return `${year}年${month}月末時点`;
}

/**
 * Where the stock master comes from, with its date already put into words (`asOfMonthEnd`).
 *
 * The pieces are returned apart and the caller puts the list into an element as it is. Joined
 * into one string the letters would be the same, but the browser would draw one piece of text
 * where it drew five, and the line comes out a fraction of a pixel narrower (#353).
 */
export function sourceLine(source: string, asOf: string): readonly string[] {
  return ["出典：", source, "（", asOf, "）"];
}

/**
 * The line in the header of a shown result: when it was imported, then the source line. In pieces
 * for the same reason as `sourceLine`; the words before the source are one piece with its head.
 */
export function importedLine(savedAt: string, source: string, asOf: string): readonly string[] {
  const [head = "", ...rest] = sourceLine(source, asOf);
  return [savedAt, ` 取り込み ・ ${head}`, ...rest];
}
