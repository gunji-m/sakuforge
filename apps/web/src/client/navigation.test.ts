/**
 * `navigation.tsx` is the one place of the screen that links and reloads (docs/design.md 2.1,
 * #352). These tests fix the three destinations, draw the link part and compare the `a` element
 * with what the screen wrote by hand before the part existed, and check when the reload is called.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { DESTINATIONS, type Destination, NavLink, reloadPage, SOURCE_URL } from "./navigation";
import { RenderFailed } from "./render-failed";

// `react-dom` ships no types and `@types/react-dom` is not a dependency, so the module is read
// the same way as in `../dashboard-render.test.ts`.
const { renderToStaticMarkup } = (await import("react-dom/server" as string)) as {
  renderToStaticMarkup: (element: ReactElement) => string;
};

/** The link part with its props written out, so that the types see each one. */
function link(props: Parameters<typeof NavLink>[0]): ReactElement {
  return createElement(NavLink, props);
}

const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Every file under `src/client/` and `app/` that is not a test, as a path from `apps/web/`. */
function screenFiles(): string[] {
  const under = (directory: string): string[] =>
    readdirSync(join(WEB_ROOT, directory)).flatMap((name) => {
      const path = `${directory}/${name}`;
      return statSync(join(WEB_ROOT, path)).isDirectory() ? under(path) : [path];
    });
  return [...under("src/client"), ...under("app")].filter((path) => !/\.test\.tsx?$/.test(path));
}

function read(path: string): string {
  return readFileSync(join(WEB_ROOT, path), "utf8");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("next/server");
  vi.resetModules();
});

test("行き先の一覧は、トップ、ライセンスの表示、ソースの場所の 3 つで、値は変わっていない", () => {
  expect(DESTINATIONS).toEqual({
    top: "/",
    licenses: "/third-party-notices.txt",
    source: "https://github.com/gunji-m/sakuforge",
  });
  expect(Object.keys(DESTINATIONS)).toEqual(["top", "licenses", "source"]);
  expect(SOURCE_URL).toBe("https://github.com/gunji-m/sakuforge");
  expect(DESTINATIONS.source).toBe(SOURCE_URL);
  // The list cannot be rewritten at run time either.
  expect(Object.isFrozen(DESTINATIONS)).toBe(true);
});

test("外の URL を書いているのは navigation.tsx だけ（アイコンの名前空間を除く）", () => {
  const found: Record<string, string[]> = {};
  const files = screenFiles();
  for (const path of files) {
    const urls = read(path).match(/https?:[^\s"'`)<>]*/g);
    if (urls !== null) {
      found[path] = urls;
    }
  }
  expect(files).toContain("src/client/messages.ts");
  expect(files).toContain("app/not-found.tsx");
  expect(found).toEqual({
    // Not an address anyone is sent to: the namespace an SVG file has to name.
    "app/icon.svg": ["http://www.w3.org/2000/svg"],
    "src/client/navigation.tsx": [SOURCE_URL],
  });
});

test('navigation.tsx は "use client" を付けていない（404 のリンクをサーバーで素の a 要素として描くため）', () => {
  expect(read("src/client/navigation.tsx")).not.toMatch(/^\s*["']use client["']/m);
});

test("リンクの部品は、素の a 要素を href だけで描く（属性も要素も空白も足さない）", () => {
  const cases: [Destination, string, string][] = [
    ["top", "SakuForge を開く", '<a href="/">SakuForge を開く</a>'],
    ["licenses", "ライセンス", '<a href="/third-party-notices.txt">ライセンス</a>'],
    [
      "source",
      "ソースコード（GitHub）",
      '<a href="https://github.com/gunji-m/sakuforge">ソースコード（GitHub）</a>',
    ],
  ];
  expect(cases.map(([to]) => to)).toEqual(Object.keys(DESTINATIONS));
  for (const [to, label, html] of cases) {
    expect(renderToStaticMarkup(link({ to, children: label })), to).toBe(html);
  }
});

test("リンクの部品は、前後の文字とのあいだに何も足さない（免責の段落の中の形）", () => {
  const paragraph = createElement(
    "p",
    null,
    "免責。",
    " ",
    link({ to: "licenses", children: "ライセンス" }),
  );
  expect(renderToStaticMarkup(paragraph)).toBe(
    '<p>免責。 <a href="/third-party-notices.txt">ライセンス</a></p>',
  );
});

test("一覧に無い行き先と、行き先のほかの属性は、型で書けない", () => {
  // The lines below must not compile; `pnpm typecheck` fails if one of them starts to.
  // @ts-expect-error an address is not a key of the list
  link({ to: "https://example.com/", children: "x" });
  // @ts-expect-error a key that is not in the list
  link({ to: "home", children: "x" });
  // @ts-expect-error the address cannot be handed in from outside
  link({ to: "top", href: "https://example.com/", children: "x" });
  // @ts-expect-error no other attribute either
  link({ to: "top", target: "_blank", children: "x" });
  // @ts-expect-error the destination is required
  link({ children: "x" });
  // An attribute that slips past the types is still not drawn.
  const props = { to: "top", href: "https://example.com/", target: "_blank" } as {
    to: Destination;
  };
  expect(renderToStaticMarkup(link({ ...props, children: "x" }))).toBe('<a href="/">x</a>');
});

test("再読み込みの関数は、呼ばれたときに window.location.reload を 1 回だけ、location を this にして呼ぶ", () => {
  const receivers: unknown[] = [];
  const location = {
    reload: vi.fn(function (this: unknown) {
      receivers.push(this);
    }),
  };
  vi.stubGlobal("window", { location });
  // Importing the file and drawing a link do not reload.
  renderToStaticMarkup(link({ to: "top", children: "x" }));
  expect(location.reload).toHaveBeenCalledTimes(0);
  expect(reloadPage()).toBeUndefined();
  expect(location.reload).toHaveBeenCalledTimes(1);
  expect(location.reload).toHaveBeenCalledWith();
  expect(receivers).toEqual([location]);
});

test("描けなかったときの画面は、描くだけでは再読み込みせず、ボタンを押したときに 1 回だけ再読み込みする", () => {
  const reload = vi.fn();
  vi.stubGlobal("window", { location: { reload } });
  expect(renderToStaticMarkup(createElement(RenderFailed))).toBe(
    '<main class="main"><section class="card empty" role="alert">' +
      "<h2>表示できませんでした。ページを再読み込みしてください。</h2>" +
      '<button type="button" class="button">再読み込み</button></section></main>',
  );
  expect(reload).toHaveBeenCalledTimes(0);

  type Node = ReactElement<{ children?: unknown; onClick?: (...args: unknown[]) => unknown }>;
  const buttons: Node[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (typeof node === "object" && node !== null && "props" in node) {
      const element = node as Node;
      if (element.type === "button") {
        buttons.push(element);
      }
      visit(element.props.children);
    }
  };
  visit(RenderFailed());
  expect(buttons).toHaveLength(1);
  expect(reload).toHaveBeenCalledTimes(0);
  // The handler ignores what the browser hands it (the click event) and reloads once.
  expect(buttons[0]?.props.onClick?.({ type: "click" })).toBeUndefined();
  expect(reload).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledWith();
});

test("再読み込みの関数を読み込むのは render-failed.tsx だけで、書くのはボタンの onClick の 1 か所だけ", () => {
  const users = screenFiles().filter(
    (path) => path !== "src/client/navigation.tsx" && read(path).includes("reloadPage"),
  );
  expect(users).toEqual(["src/client/render-failed.tsx"]);
  const lines = read("src/client/render-failed.tsx")
    .split("\n")
    .filter((line) => line.includes("reloadPage"))
    .map((line) => line.trim());
  expect(lines).toEqual([
    'import { reloadPage } from "./navigation";',
    '<button type="button" className="button" onClick={() => reloadPage()}>',
  ]);
});

test("404 の画面のリンクは、トップへの素の a 要素で、文言は変わっていない", async () => {
  vi.doMock("next/server", () => ({ connection: async () => undefined }));
  const { default: NotFound } = await import("../../app/not-found");
  expect(renderToStaticMarkup(await NotFound())).toBe(
    '<main class="main"><section class="card empty"><h2>ページが見つかりません</h2>' +
      '<p><a href="/">SakuForge を開く</a></p></section></main>',
  );
});
