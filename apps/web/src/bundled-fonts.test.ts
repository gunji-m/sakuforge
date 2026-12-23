/**
 * The bundled font files (docs/design.md 6.4, #115) are binary, so a diff cannot show what changed
 * in them. `SHA256SUMS` next to them lists the SHA-256 of every file, taken from the files of the
 * npm package named at the top of the font CSS. These tests read the real files and fail when the
 * files and the list disagree: a changed, added or removed file, or a changed list (#209). They do
 * not inspect the build output.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const FONT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "fonts/noto-sans-jp");

/** Weights 400 and 700 of each unicode-range subset (docs/design.md 6.4). */
const EXPECTED_FILE_COUNT = 248;

const LINE = /^([0-9a-f]{64}) {2}(noto-sans-jp-[0-9a-z-]+\.woff2)$/;

type ParsedList = { entries: Map<string, string>; problems: string[] };

/**
 * Reads the list: one `<sha256 in lower-case hex>  <file name>` line per file, in the form
 * `sha256sum` writes, sorted by file name, each name once, every line ending in a line feed.
 */
function parseList(text: string): ParsedList {
  const entries = new Map<string, string>();
  const problems: string[] = [];
  if (!text.endsWith("\n")) {
    problems.push("the last line does not end in a line feed");
  }
  const lines = text.split("\n");
  lines.pop();
  let previous = "";
  lines.forEach((line, index) => {
    const match = LINE.exec(line);
    if (match === null) {
      problems.push(`line ${index + 1} is not "<sha256>  <name>.woff2"`);
      return;
    }
    const hash = match[1] ?? "";
    const name = match[2] ?? "";
    if (entries.has(name)) {
      problems.push(`line ${index + 1} repeats ${name}`);
    } else if (name < previous) {
      problems.push(`line ${index + 1} is out of order: ${name}`);
    }
    entries.set(name, hash);
    previous = name;
  });
  return { entries, problems };
}

/** Names that are on one side only, in both directions. */
function difference(
  listed: Iterable<string>,
  present: Iterable<string>,
): { missing: string[]; unlisted: string[] } {
  const listedSet = new Set(listed);
  const presentSet = new Set(present);
  return {
    missing: [...listedSet].filter((name) => !presentSet.has(name)).sort(),
    unlisted: [...presentSet].filter((name) => !listedSet.has(name)).sort(),
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Listed files whose bytes do not hash to the listed value. `read` is called once per name. */
function findChanged(
  entries: ReadonlyMap<string, string>,
  read: (name: string) => Uint8Array,
): string[] {
  const changed: string[] = [];
  for (const [name, hash] of entries) {
    if (sha256(read(name)) !== hash) {
      changed.push(name);
    }
  }
  return changed;
}

function referencedFiles(css: string): string[] {
  return [...css.matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/g)].map((match) => match[1] ?? "");
}

const list = parseList(readFileSync(resolve(FONT_DIR, "SHA256SUMS"), "utf8"));
const filesOnDisk = readdirSync(resolve(FONT_DIR, "files"));

test("the list has one well-formed line per file, sorted and without repeats", () => {
  expect(list.problems).toEqual([]);
  expect(list.entries.size).toBe(EXPECTED_FILE_COUNT);
});

test("the bundled font directory holds exactly the listed files", () => {
  expect(difference(list.entries.keys(), filesOnDisk)).toEqual({ missing: [], unlisted: [] });
});

test("every bundled font file has the listed SHA-256", () => {
  const present = new Set(filesOnDisk);
  const readable = new Map([...list.entries].filter(([name]) => present.has(name)));
  expect(readable.size).toBe(EXPECTED_FILE_COUNT);
  expect(findChanged(readable, (name) => readFileSync(resolve(FONT_DIR, "files", name)))).toEqual(
    [],
  );
});

test("the font CSS refers to exactly the listed files", () => {
  const css = readFileSync(resolve(FONT_DIR, "noto-sans-jp.css"), "utf8");
  // url() is the only way the font CSS names another file.
  expect(css).not.toMatch(/@import/i);
  const references = referencedFiles(css);
  expect(references.length).toBe(EXPECTED_FILE_COUNT);
  const outside = references.filter((reference) => !reference.startsWith("./files/"));
  expect(outside).toEqual([]);
  const names = references.map((reference) => reference.slice("./files/".length));
  expect(difference(list.entries.keys(), names)).toEqual({ missing: [], unlisted: [] });
});

describe("parseList", () => {
  const A = `${"a".repeat(64)}  noto-sans-jp-0-400-normal.woff2`;
  const B = `${"b".repeat(64)}  noto-sans-jp-0-700-normal.woff2`;

  test("reads well-formed lines", () => {
    const parsed = parseList(`${A}\n${B}\n`);
    expect(parsed.problems).toEqual([]);
    expect([...parsed.entries]).toEqual([
      ["noto-sans-jp-0-400-normal.woff2", "a".repeat(64)],
      ["noto-sans-jp-0-700-normal.woff2", "b".repeat(64)],
    ]);
  });

  test.each([
    ["a missing final line feed", `${A}\n${B}`],
    ["a repeated name", `${A}\n${A}\n`],
    ["names out of order", `${B}\n${A}\n`],
    ["an empty line", `${A}\n\n${B}\n`],
    ["a carriage return", `${A}\r\n`],
    ["one space between hash and name", `${"a".repeat(64)} noto-sans-jp-0-400-normal.woff2\n`],
    ["an upper-case hash", `${"A".repeat(64)}  noto-sans-jp-0-400-normal.woff2\n`],
    ["a short hash", `${"a".repeat(63)}  noto-sans-jp-0-400-normal.woff2\n`],
    ["a path instead of a name", `${"a".repeat(64)}  files/noto-sans-jp-0-400-normal.woff2\n`],
    ["another kind of file", `${"a".repeat(64)}  noto-sans-jp-0-400-normal.woff\n`],
  ])("reports %s", (_label, text) => {
    expect(parseList(text).problems.length).toBeGreaterThan(0);
  });
});

describe("difference", () => {
  test("reports names on one side only, in both directions", () => {
    expect(difference(["a", "b"], ["b", "c"])).toEqual({ missing: ["a"], unlisted: ["c"] });
    expect(difference(["a"], ["a"])).toEqual({ missing: [], unlisted: [] });
  });
});

describe("findChanged", () => {
  const bytes = new TextEncoder().encode("synthetic bytes");
  const entries = new Map([["a.woff2", sha256(bytes)]]);

  test("accepts bytes that hash to the listed value", () => {
    expect(findChanged(entries, () => bytes)).toEqual([]);
  });

  test("reports a file when one byte differs", () => {
    const altered = Uint8Array.from(bytes);
    altered[0] = (altered[0] ?? 0) ^ 1;
    expect(findChanged(entries, () => altered)).toEqual(["a.woff2"]);
  });
});

describe("referencedFiles", () => {
  test("reads bare and quoted url() values", () => {
    expect(
      referencedFiles(`src: url(./files/a.woff2) format("woff2"); src: url("b.woff2");`),
    ).toEqual(["./files/a.woff2", "b.woff2"]);
  });
});
