/**
 * The footer carries fixed lines under the disclaimer (docs/design.md 6.5, #123, #295): what the
 * hosting platform records, how to report problems, and a link to the source. The texts and the
 * link target are compared with the design document in `../server/fixed-texts.test.ts`; this file
 * draws `footer.tsx` (#353) and checks what it puts out and where: the four lines that are always
 * there, their order, and the note about storage, which is the only line the caller switches.
 *
 * The link itself is drawn by the link part of `navigation.tsx` (#352): the footer names the
 * destination by its key, and `navigation.test.ts` draws the part and compares the `a` element.
 *
 * The end of the file checks the functions of `messages.ts` that put the source of the stock
 * master into words, and that no other file of the screen writes those words.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { expect, test } from "vitest";
import { Footer } from "./footer";
import { asOfMonthEnd, importedLine, MESSAGES, sourceLine } from "./messages";
import { DESTINATIONS, SOURCE_URL } from "./navigation";

// `react-dom` ships no types and `@types/react-dom` is not a dependency, so the module is read
// the same way as in `../dashboard-render.test.ts`. `renderToString` is read as well: unlike the
// static markup, it marks where two pieces of text meet (`<!-- -->`), as the HTML of the page does.
const { renderToStaticMarkup, renderToString } = (await import("react-dom/server" as string)) as {
  renderToStaticMarkup: (element: ReactElement) => string;
  renderToString: (element: ReactElement) => string;
};

const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function read(path: string): string {
  return readFileSync(join(WEB_ROOT, path), "utf8");
}

const source = read("src/client/footer.tsx");
const dashboard = read("src/client/dashboard.tsx");
const screenState = read("src/client/screen-state.ts");
const noticeBand = read("src/client/notice-band.tsx");
const navigation = read("src/client/navigation.tsx");
const css = read("app/globals.css");

/** The source without its comments, so that a word in a comment is not read as code. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** The footer with its props written out, so that the types see each one. */
function footer(props: Parameters<typeof Footer>[0]): ReactElement {
  return createElement(Footer, props);
}

/** The text as React writes it into HTML. */
function escaped(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

function count(html: string, part: string): number {
  return html.split(part).length - 1;
}

const NOTE = `<p>${escaped(MESSAGES.storageNote)}</p>`;
const LICENSES = `<a href="/third-party-notices.txt">${escaped(MESSAGES.licenses)}</a>`;
const DISCLAIMER = `<p>${escaped(MESSAGES.disclaimer)} ${LICENSES}</p>`;
const SERVER_LOGS = `<p>${escaped(MESSAGES.serverLogs)}</p>`;
const CONTACT = `<p>${escaped(MESSAGES.contact)}</p>`;
const SOURCE = `<p><a href="${escaped(SOURCE_URL)}">${escaped(MESSAGES.sourceCode)}</a></p>`;
/** The four lines that are always there, in the order of the screen. */
const ALWAYS = [DISCLAIMER, SERVER_LOGS, CONTACT, SOURCE];

const WITHOUT_NOTE = `<footer class="footer">${ALWAYS.join("")}</footer>`;
const WITH_NOTE = `<footer class="footer">${NOTE}${ALWAYS.join("")}</footer>`;

/** As `../dashboard-render.test.ts` writes its expected files: one element per line. */
function readable(html: string): string {
  return html.replaceAll("><", ">\n<");
}

test("保存の注記を出さないときの HTML は、免責、サーバーのログの説明、連絡先、ソースの場所の 4 行だけ", () => {
  expect(renderToStaticMarkup(footer({ showStorageNote: false }))).toBe(WITHOUT_NOTE);
});

test("保存の注記を出すときの HTML は、注記が先頭に 1 行増えるだけで、ほかの 4 行は同じ", () => {
  const html = renderToStaticMarkup(footer({ showStorageNote: true }));
  expect(html).toBe(WITH_NOTE);
  expect(html.replace(NOTE, "")).toBe(WITHOUT_NOTE);
});

test.each([false, true])(
  "免責、サーバーのログの説明、連絡先、ソースの場所の 4 つは、注記の有無（%s）にかかわらず 1 回ずつ、この順に出る",
  (showStorageNote) => {
    const html = renderToStaticMarkup(footer({ showStorageNote }));
    const places = ALWAYS.map((line) => {
      expect(count(html, line), line).toBe(1);
      return html.indexOf(line);
    });
    expect(places).toEqual([...places].sort((a, b) => a - b));
    // Nothing else is drawn: the paragraphs are these four, and the note when it is asked for.
    expect(count(html, "<p>")).toBe(showStorageNote ? 5 : 4);
    expect(count(html, NOTE)).toBe(showStorageNote ? 1 : 0);
    expect(count(html, escaped(MESSAGES.storageNote))).toBe(showStorageNote ? 1 : 0);
    // The disclaimer is one paragraph with the link to the licences beside it.
    expect(count(html, escaped(MESSAGES.disclaimer))).toBe(1);
    // After the disclaimer come the three lines, and nothing between or after them.
    expect(html.slice(html.indexOf(DISCLAIMER) + DISCLAIMER.length)).toBe(
      `${SERVER_LOGS}${CONTACT}${SOURCE}</footer>`,
    );
  },
);

test("文字のつなぎ目の印は、免責の文と、ライセンスのリンクの前の空白のあいだの 1 つだけ", () => {
  const seam = `<p>${escaped(MESSAGES.disclaimer)}<!-- --> ${LICENSES}</p>`;
  for (const showStorageNote of [false, true]) {
    const html = renderToString(footer({ showStorageNote }));
    expect(count(html, "<!--"), String(showStorageNote)).toBe(1);
    expect(html).toBe((showStorageNote ? WITH_NOTE : WITHOUT_NOTE).replace(DISCLAIMER, seam));
  }
});

test("描いたフッターは、画面全体の期待値のファイルのフッターと同じ（切り出す前の HTML）", () => {
  const expected = (name: string): string => read(`src/__snapshots__/${name}.html`);
  // `empty` has no result and `result-dividend-range` has one.
  expect(expected("empty")).toContain(`\n${readable(WITHOUT_NOTE)}\n`);
  expect(expected("result-dividend-range")).toContain(`\n${readable(WITH_NOTE)}\n`);
  expect(count(expected("empty"), "<footer")).toBe(1);
  expect(count(expected("result-dividend-range"), "<footer")).toBe(1);
});

test("footer.tsx の条件式は保存の注記の 1 つだけで、免責の段落は条件の外にある", () => {
  const text = code(source);
  // No other way to leave a line out: one `&&`, and no `?`, `||`, `if`, `switch` or early return.
  expect(text.match(/&&|\|\||\?|\bif\b|\bswitch\b/g)).toEqual(["&&"]);
  expect(text.match(/\breturn\b/g)).toEqual(["return"]);
  const lines = text
    .slice(text.indexOf('<footer className="footer">'), text.indexOf("</footer>"))
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  expect(lines).toEqual([
    '<footer className="footer">',
    "{showStorageNote && <p>{MESSAGES.storageNote}</p>}",
    "<p>",
    '{MESSAGES.disclaimer} <NavLink to="licenses">{MESSAGES.licenses}</NavLink>',
    "</p>",
    "<p>{MESSAGES.serverLogs}</p>",
    "<p>{MESSAGES.contact}</p>",
    "<p>",
    '<NavLink to="source">{MESSAGES.sourceCode}</NavLink>',
    "</p>",
  ]);
});

test("受け取るのは、保存の注記を出すかどうかの真偽値 1 つだけ", () => {
  // The lines below must not compile; `pnpm typecheck` fails if one of them starts to.
  // @ts-expect-error the prop is required
  footer({});
  // @ts-expect-error a boolean, not the result itself
  footer({ showStorageNote: null });
  // @ts-expect-error no way to hand in a text
  footer({ showStorageNote: false, disclaimer: "x" });
  // @ts-expect-error no children
  footer({ showStorageNote: false, children: "x" });
  // What slips past the types is not drawn.
  const props = { showStorageNote: false, disclaimer: "x", children: "x", className: "x" };
  expect(renderToStaticMarkup(footer(props as { showStorageNote: boolean }))).toBe(WITHOUT_NOTE);
  expect(code(source)).toContain(
    "export function Footer({ showStorageNote }: { readonly showStorageNote: boolean }) {",
  );
});

test("footer.tsx が読み込むのは messages と navigation だけで、a 要素も行き先も自分では書かない", () => {
  const text = code(source);
  expect(text.match(/^import .*$/gm)).toEqual([
    'import { MESSAGES } from "./messages";',
    'import { NavLink } from "./navigation";',
  ]);
  expect(text).not.toMatch(/\bimport\s*\(|\brequire\b/);
  // The key the footer names leads to the source, and the part comes from `navigation.tsx`.
  expect(DESTINATIONS.source).toBe(SOURCE_URL);
  // The footer writes no `a` element and no address of its own.
  expect(text).not.toMatch(/<a[\s>]|href|https?:/);
  // It needs no hook and no browser API, so it is not marked as a browser part.
  expect(source).not.toMatch(/^\s*["']use client["']/m);
});

test("dashboard.tsx は footer 要素を自分では書かず、結果があるかどうかだけを Footer に渡す", () => {
  const text = code(dashboard);
  expect(text).toContain('import { Footer } from "./footer";');
  expect(text).not.toMatch(/<footer[\s>]/);
  expect(text.match(/<Footer\b[^>]*>/g)).toEqual(["<Footer showStorageNote={result !== null} />"]);
  // The texts of the footer are no longer read here.
  expect(text).not.toMatch(/MESSAGES\.(disclaimer|licenses|serverLogs|contact|sourceCode)\b/);
  expect(text).not.toContain("NavLink");
});

test("ソースの場所へのリンクは素の a 要素で、Tab で届き、フォーカスの枠を消していない（6.6）", () => {
  expect(source).not.toMatch(/tabIndex/);
  const html = renderToStaticMarkup(footer({ showStorageNote: true }));
  expect(html).not.toMatch(/tabindex/i);
  // Each link is an `a` element with the address and nothing else.
  expect(html.match(/<a[\s>][^>]*>/g)).toEqual([
    `<a href="${DESTINATIONS.licenses}">`,
    `<a href="${DESTINATIONS.source}">`,
  ]);
  expect(css).not.toMatch(/outline:\s*(none|0)/);
  // The link part writes one plain `a` element: the address from the list, and nothing else.
  expect(navigation.match(/<a[\s>][^>]*>?/g)).toEqual(["<a href={DESTINATIONS[to]}>"]);
  expect(navigation).not.toMatch(/tabIndex|className|style=|\{\.\.\./);
});

// ---------------------------------------------------------------------------------------------
// The source of the stock master in words (`messages.ts`)
// ---------------------------------------------------------------------------------------------

test("基準日の文は「Y年M月末時点」で、月をゼロで埋めない（1 桁の月、2 桁の月）", () => {
  expect(asOfMonthEnd("2027", 1)).toBe("2027年1月末時点");
  expect(asOfMonthEnd("2026", 9)).toBe("2026年9月末時点");
  expect(asOfMonthEnd("2026", 10)).toBe("2026年10月末時点");
  expect(asOfMonthEnd("2026", 12)).toBe("2026年12月末時点");
  // It puts what it is given into the sentence and works nothing out: the year stays as written.
  expect(asOfMonthEnd("0999", 3)).toBe("0999年3月末時点");
  expect(asOfMonthEnd("", Number.NaN)).toBe("年NaN月末時点");
});

test("出典の文は「出典：」、出典、「（」、基準日、「）」の 5 つの文字で、受け取った文字をそのまま置く", () => {
  expect(sourceLine("合成データ", "2027年1月末時点")).toEqual([
    "出典：",
    "合成データ",
    "（",
    "2027年1月末時点",
    "）",
  ]);
  expect(sourceLine("合成データ", asOfMonthEnd("2026", 10)).join("")).toBe(
    "出典：合成データ（2026年10月末時点）",
  );
  expect(sourceLine("", "")).toEqual(["出典：", "", "（", "", "）"]);
  expect(sourceLine(" a ", " b ")).toEqual(["出典：", " a ", "（", " b ", "）"]);
});

test("ヘッダーの文は、取り込みの日時、「 取り込み ・ 出典：」、出典の文の残りの 6 つの文字", () => {
  expect(importedLine("2026年11月13日 0:30", "合成データ", "2026年9月末時点")).toEqual([
    "2026年11月13日 0:30",
    " 取り込み ・ 出典：",
    "合成データ",
    "（",
    "2026年9月末時点",
    "）",
  ]);
  expect(importedLine("2026年11月13日 0:30", "合成データ", asOfMonthEnd("2026", 10)).join("")).toBe(
    "2026年11月13日 0:30 取り込み ・ 出典：合成データ（2026年10月末時点）",
  );
  // The source line follows in the same form: the same pieces after the words of the header.
  expect(importedLine("x", "y", "z").join("")).toBe(
    `x 取り込み ・ ${sourceLine("y", "z").join("")}`,
  );
  expect(importedLine("x", "y", "z").slice(2)).toEqual(sourceLine("y", "z").slice(1));
});

/** The line of the header as `dashboard.tsx` draws it. */
function headerLine(savedAt: string, name: string, asOf: string): ReactElement {
  return createElement("span", { className: "meta" }, importedLine(savedAt, name, asOf));
}

/** The line of the notice band as `notice-band.tsx` draws it. */
function noticeLine(name: string, asOf: string): ReactElement {
  return createElement("p", { className: "notice-rows" }, sourceLine(name, asOf));
}

test("出典の文は、文字の並びのまま要素に入れると、期待値のファイルの行と同じ HTML になる", () => {
  const expected = (name: string): string => read(`src/__snapshots__/${name}.html`);
  const header = headerLine("2026年11月13日 0:30", "合成データ", asOfMonthEnd("2026", 9));
  expect(expected("result-two-notices")).toContain(`\n${renderToStaticMarkup(header)}\n`);
  const notice = noticeLine("合成データ", asOfMonthEnd("2027", 1));
  expect(expected("inspection-failed")).toContain(`\n${renderToStaticMarkup(notice)}\n`);
});

test("出典の文の文字のつなぎ目の印は、ヘッダーで 5 つ、通知の帯で 4 つで、文字を分けていた位置にある", () => {
  // The browser draws one piece of text per piece here. One joined string draws the same letters
  // a fraction of a pixel narrower, and the expected files of the screen cannot tell the two apart.
  const header = renderToString(
    headerLine("2026年11月13日 0:30", "合成データ", asOfMonthEnd("2026", 9)),
  );
  expect(header).toBe(
    '<span class="meta">2026年11月13日 0:30<!-- --> 取り込み ・ 出典：<!-- -->合成データ<!-- -->（<!-- -->2026年9月末時点<!-- -->）</span>',
  );
  expect(count(header, "<!-- -->")).toBe(5);
  const notice = renderToString(noticeLine("合成データ", asOfMonthEnd("2027", 1)));
  expect(notice).toBe(
    '<p class="notice-rows">出典：<!-- -->合成データ<!-- -->（<!-- -->2027年1月末時点<!-- -->）</p>',
  );
  expect(count(notice, "<!-- -->")).toBe(4);
});

test("出典の文は、ヘッダーでも通知の帯でも、文字の並びのまま要素の子に置き、1 つの文字列につながない", () => {
  // Since #355 the line of the notice band is made in `screen-state.ts` (`noticeView`) and drawn
  // by `notice-band.tsx`; the line of the header is still made and drawn in `dashboard.tsx`.
  const header = code(dashboard);
  const texts = code(screenState);
  const band = code(noticeBand);
  // Neither call is followed by a method (`.join("")`) or put into a string, in any of the three.
  for (const text of [header, texts, band]) {
    expect(text).not.toMatch(/(String\(|\$\{)\s*(sourceLine|importedLine)\b/);
    expect(text).not.toMatch(/\b(sourceLine|importedLine)\([^;]*\)\s*\.\s*\w/);
  }
  {
    const start = header.indexOf("importedLine(");
    expect(start).toBeGreaterThan(-1);
    // From the call to the end of the element, there is only the call and its closing brace.
    const rest = header.slice(start, header.indexOf("</", start)).replace(/\s+/g, " ");
    expect(rest).toMatch(/^\w+\([\w\s.,()]*\)\} $/);
    expect(rest).not.toContain(").");
  }
  expect(header.replace(/\s+/g, " ")).toContain(
    '<span className="meta"> {importedLine(figures.savedAt, result.stockMaster.source, asOfText(figures.asOf))} </span>',
  );
  // The bundle takes the list of pieces as `sourceLine` returns it, or null.
  expect(texts.replace(/\s+/g, " ")).toContain(
    "source: stockMaster === null ? null : sourceLine(stockMaster.source, asOfText(stockMaster.asOf)), };",
  );
  expect(texts.match(/\bsource\b[^\n]*/g)?.filter((line) => line.includes(".join"))).toEqual([]);
  // The band puts the list into the element as it is: nothing but the value between the braces.
  expect(band.match(/.*notice\.source.*/g)?.map((line) => line.trim())).toEqual([
    '{notice.source !== null && <p className="notice-rows">{notice.source}</p>}',
  ]);
  expect(band).not.toMatch(/\.join\(|sourceLine|importedLine/);
  // `dashboard.tsx` hands the bundle on and does not touch the line.
  expect(header).not.toContain("sourceLine");
  expect(header.replace(/\s+/g, " ")).toContain("notice={noticeView(notice)}");
});

test("「出典：」と「月末時点」の文字は、apps/web と packages/core のテスト以外では messages.ts だけにある", () => {
  const under = (directory: string): string[] =>
    readdirSync(join(WEB_ROOT, directory)).flatMap((name) => {
      const path = `${directory}/${name}`;
      return statSync(join(WEB_ROOT, path)).isDirectory() ? under(path) : [path];
    });
  // The files directly in `apps/web` (`next.config.ts`, `proxy.ts` and the like).
  const atRoot = readdirSync(WEB_ROOT).filter(
    (name) => /\.(ts|tsx|mjs|js)$/.test(name) && statSync(join(WEB_ROOT, name)).isFile(),
  );
  // Everything of the app and of the core but the tests and the expected files of the tests.
  const files = [
    ...under("src"),
    ...under("app"),
    ...under("scripts"),
    ...atRoot,
    ...under("../../packages/core/src"),
  ].filter((path) => !/\.test\.tsx?$/.test(path) && !path.startsWith("src/__snapshots__/"));
  expect(files).toContain("src/client/dashboard.tsx");
  expect(files).toContain("src/client/footer.tsx");
  expect(files).toContain("src/client/notice-band.tsx");
  expect(files).toContain("src/client/screen-state.ts");
  expect(files).toContain("src/server/current-stock-master.ts");
  expect(files).toContain("next.config.ts");
  expect(files.some((path) => path.startsWith("../../packages/core/src/"))).toBe(true);
  for (const word of ["出典：", "月末時点"]) {
    const found = files.filter((path) => read(path).includes(word));
    expect(found, word).toEqual(["src/client/messages.ts"]);
  }
  // In `messages.ts` each is written once, in the function that owns it.
  const messages = code(read("src/client/messages.ts"));
  expect(count(messages, "出典：")).toBe(1);
  expect(count(messages, "月末時点")).toBe(1);
  // The screen builds the sentences with the functions only: the line of the header in
  // `dashboard.tsx`, and the line of the notice band in `screen-state.ts` (#355).
  const text = code(dashboard);
  expect(text.match(/\b(asOfMonthEnd|sourceLine|importedLine)\(/g)).toEqual([
    "asOfMonthEnd(",
    "importedLine(",
  ]);
  const texts = code(screenState);
  expect(texts.match(/\b(asOfMonthEnd|sourceLine|importedLine)\(/g)).toEqual([
    "asOfMonthEnd(",
    "sourceLine(",
  ]);
  // The date is taken apart on the side of the numbers (`asOfParts` in `result-view.ts`, #354);
  // each of the two files only hands the year and the month to `asOfMonthEnd`, in one function,
  // and formats neither the date nor the time of the import itself.
  expect(text.replace(/\s+/g, " ")).toContain(
    "function asOfText({ year, month }: AsOfParts): string { return asOfMonthEnd(year, month); }",
  );
  expect(text.match(/\b(asOfText|asOfParts)\([^)]*\)/g)).toEqual([
    "asOfText({ year, month }: AsOfParts)",
    "asOfText(figures.asOf)",
  ]);
  expect(texts.replace(/\s+/g, " ")).toContain(
    "function asOfText(asOf: string): string { const { year, month } = asOfParts(asOf); return asOfMonthEnd(year, month); }",
  );
  expect(texts.match(/\b(asOfText|asOfParts)\([^)]*\)/g)).toEqual([
    "asOfText(asOf: string)",
    "asOfParts(asOf)",
    "asOfText(stockMaster.asOf)",
  ]);
  // The part that draws the band builds no sentence and takes no date apart.
  const band = code(noticeBand);
  expect(band).not.toMatch(/\b(asOfMonthEnd|sourceLine|importedLine|asOfText|asOfParts)\b/);
  for (const [name, file] of Object.entries({ text, texts, band })) {
    expect(file, name).not.toMatch(/\b(Intl|Date|Number)\b|\.split\(/);
  }
});
