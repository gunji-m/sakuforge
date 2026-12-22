/**
 * The footer carries fixed lines under the disclaimer (docs/design.md 6.5, #123, #295): what the
 * hosting platform records, how to report problems, and a link to the source. The texts and the
 * link target are compared with the design document in `../server/fixed-texts.test.ts`; this file
 * checks where the footer places them. It reads the component's source, since rendering it here
 * would need a new dependency (`@types/react-dom`).
 *
 * The link itself is drawn by the link part of `navigation.tsx` (#352): the footer names the
 * destination by its key, and `navigation.test.ts` draws the part and compares the `a` element.
 */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { DESTINATIONS, SOURCE_URL } from "./navigation";

const source = readFileSync(new URL("./dashboard.tsx", import.meta.url), "utf8");
const navigation = readFileSync(new URL("./navigation.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

function footer(): string {
  const start = source.indexOf('<footer className="footer">');
  const end = source.indexOf("</footer>", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

test("フッターは、免責の段落の後に 3 行を、結果の有無にかかわらず出す", () => {
  const lines = footer()
    .split("\n")
    .map((line) => line.trim());
  const disclaimerAt = lines.findIndex((line) => line.startsWith("{MESSAGES.disclaimer}"));
  const rest = lines.slice(disclaimerAt + 1).filter((line) => !["", "<p>", "</p>"].includes(line));
  expect(disclaimerAt).toBeGreaterThan(-1);
  expect(rest).toEqual([
    "<p>{MESSAGES.serverLogs}</p>",
    "<p>{MESSAGES.contact}</p>",
    '<NavLink to="source">{MESSAGES.sourceCode}</NavLink>',
  ]);
  // The key the footer names leads to the source, and the part comes from `navigation.tsx`.
  expect(DESTINATIONS.source).toBe(SOURCE_URL);
  expect(source).toContain('import { NavLink } from "./navigation";');
  // The footer writes no `a` element and no address of its own.
  expect(footer()).not.toMatch(/<a[\s>]|href|https?:/);
});

test("ソースの場所へのリンクは素の a 要素で、Tab で届き、フォーカスの枠を消していない（6.6）", () => {
  expect(footer()).not.toMatch(/tabIndex/);
  expect(css).not.toMatch(/outline:\s*(none|0)/);
  // The link part writes one plain `a` element: the address from the list, and nothing else.
  expect(navigation.match(/<a[\s>][^>]*>?/g)).toEqual(["<a href={DESTINATIONS[to]}>"]);
  expect(navigation).not.toMatch(/tabIndex|className|style=|\{\.\.\./);
});
