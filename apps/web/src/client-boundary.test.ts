/**
 * The screen's files follow the map in docs/design.md section 2.1 (ADR 0007): each kind of file
 * may use only the browser APIs, imports, elements and attributes the map gives it. This test is
 * the gate for that map; the Biome rules are only an early net, because a suppression comment
 * can switch them off without approval.
 *
 * How it reads the code: as a syntax tree, parsed with `parseAst` from `vitest/node` (the parser
 * Vitest itself runs on, so no dependency is added). Reading the text alone cannot tell the
 * global `open` from a local variable called `open`, a `src` attribute from `src` in an import
 * path, or `document` in a comment from the global. The one check that stays on the raw text is
 * the search for "biome-ignore", which must find every occurrence wherever it is written.
 * `parseAst` is deprecated in Vite 8 in favour of `parseSync`, which `vitest/node` does not
 * re-export. If a Vitest upgrade removes it, this file fails at import; switch to the parser
 * Vitest then exposes.
 *
 * The check fails closed where it can: imports and elements are allow-lists, a file the map does
 * not know fails, and a known exception that no longer occurs fails too. What it cannot stop is
 * listed in docs/design.md section 2.1 ("止められない書き方").
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { parseAst } from "vitest/node";

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DESIGN_DOC = resolve(WEB_ROOT, "../../docs/design.md");

/** Reads a file by its path under `apps/web/` (with `/`), or `null` when there is no such file. */
type ReadSource = (path: string) => string | null;

// ---------------------------------------------------------------------------------------------
// The map (docs/design.md section 2.1). `apisCell` and `importsCell` are the table's cells as
// written; a test below compares every row with the document, so the two cannot drift apart.
// ---------------------------------------------------------------------------------------------

interface MapRow {
  readonly kind: string;
  /** As in the table: a name in `src/client/`, or a path starting with `app/`. */
  readonly files: readonly string[];
  /** Files of this row that do not exist yet. Their rules apply as soon as they are created. */
  readonly planned?: readonly string[];
  readonly apisCell: string;
  readonly importsCell: string;
  /**
   * Global names this row may use, as dotted paths. `window.confirm` allows that call but not
   * `window` on its own, nor `window.fetch`.
   */
  readonly globals: readonly string[];
  /**
   * What this row may import: a file of `src/client/` by its name without the extension, a
   * package of `PACKAGES`, `css`, or `type:` in front of one of those for a type-only import.
   * `type:*` is a type-only import of any file of the map in `src/client/`.
   */
  readonly imports: readonly string[];
  /** Imports allowed for single files of the row only. */
  readonly importsOnly?: Readonly<Record<string, readonly string[]>>;
  /** Elements allowed in addition to `ELEMENTS`. */
  readonly elements?: readonly string[];
  /** Watched attributes (`WATCHED_ATTRIBUTES`) this row may write. */
  readonly attributes?: readonly string[];
  /**
   * The values this row may import by name from a package of `NAMED_PACKAGES`. A package the row
   * may import but that is missing here gives no values at all, only types.
   */
  readonly values?: Readonly<Record<string, readonly string[]>>;
  /** Values allowed for single files of the row only, in addition to `values`. */
  readonly valuesOnly?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** Calls of `DENIED_CALLS` this row may make, written as in the source, once each. */
  readonly calls?: readonly string[];
}

const NUMBER_FILES = ["format", "sectors", "result-view", "history"] as const;

const ROWS_ABOVE_DASHBOARD: readonly MapRow[] = [
  {
    kind: "保存",
    files: ["storage.ts"],
    apisCell: "`window.localStorage`、`window.confirm`、`Date`",
    importsCell: "`api-response`、`messages`",
    globals: ["window.localStorage", "window.confirm", "Date"],
    imports: ["api-response", "messages"],
  },
  {
    kind: "通信",
    files: ["submit.ts"],
    apisCell: "`fetch`、`AbortController`、タイマー、応答を読む `text()`",
    importsCell: "`api-response`",
    globals: [
      "fetch",
      "AbortController",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
    imports: ["api-response"],
    // The answer of the server function is read as text before it is checked. Nothing else here
    // may be read: the chosen file goes through this file too.
    calls: ["response.text"],
  },
  {
    kind: "通信",
    files: ["api-response.ts", "precheck.ts"],
    apisCell: "なし",
    importsCell: "なし",
    globals: [],
    imports: [],
  },
  {
    kind: "移動・リンク",
    files: ["navigation.tsx"],
    apisCell: "`window.location.reload`、`<a>` 要素",
    importsCell: "`messages`、react",
    globals: ["window.location.reload"],
    imports: ["messages", "react"],
    values: { react: ["Fragment"] },
    elements: ["a"],
    attributes: ["href"],
  },
  {
    kind: "数字",
    files: ["format.ts", "sectors.ts", "result-view.ts", "history.ts"],
    apisCell: "`Intl`、`Date`（整形だけ）",
    importsCell: "`api-response` の型、数字の側どうし",
    globals: ["Intl", "Date"],
    imports: ["type:api-response", ...NUMBER_FILES],
  },
  {
    kind: "免責・文言",
    files: ["messages.ts", "screen-state.ts", "footer.tsx"],
    apisCell: "なし",
    importsCell: "型、`messages`、`navigation`（`footer.tsx` だけ）、数字の側",
    globals: [],
    imports: ["type:*", "messages", ...NUMBER_FILES],
    importsOnly: { "footer.tsx": ["navigation"] },
  },
];

const VIEW_ROW: MapRow = {
  kind: "見た目だけ",
  files: ["sector-charts.tsx", "history-chart.tsx", "figures.tsx", "notice-band.tsx"],
  apisCell: "なし。`<a>` も書かない",
  importsCell:
    "react と型だけ（hook は `sector-charts.tsx` と `history-chart.tsx` の `useState` だけ）",
  globals: [],
  imports: ["react", "type:*"],
  // Nothing that builds an element without JSX (`createElement`, `cloneElement`), and no hooks:
  values: { react: ["Fragment"] },
  // but the one that folds the list of sectors without holdings, which changes neither a figure
  // nor a text (#349), and the one that keeps which sector the comparison chart stresses (#448).
  valuesOnly: {
    "sector-charts.tsx": { react: ["useState"] },
    "history-chart.tsx": { react: ["useState"] },
  },
  // The ribbon between two bars of the comparison chart is a `path` (#448).
  elements: ["path"],
};

function moduleNames(rows: readonly MapRow[]): string[] {
  return rows.flatMap((row) => row.files.map((file) => file.replace(/\.tsx?$/, "")));
}

const MAP: readonly MapRow[] = [
  ...ROWS_ABOVE_DASHBOARD,
  {
    kind: "つなぎ役",
    files: ["dashboard.tsx"],
    apisCell:
      "DOM のイベントと、選ばれた `File` の名前と大きさ（中身は読まない）、取り込みの `<input>` のフォーカスを見て移すこと（`matches`・`closest`・`querySelector`・`focus`）、`<noscript>` 要素、`<input>` 要素",
    importsCell: "上の全部と、見た目の部品",
    // Events and the chosen file reach the component as arguments, not as global names.
    globals: [],
    imports: [...moduleNames(ROWS_ABOVE_DASHBOARD), "react", "type:*", ...moduleNames([VIEW_ROW])],
    values: { react: ["Fragment", "useEffect", "useId", "useReducer", "useRef", "useState"] },
    // The way a file comes in, and the text for when JavaScript does not run (#349).
    elements: ["noscript", "input"],
  },
  {
    kind: "つなぎ役（ブラウザ側）",
    files: ["render-failed.tsx", "app/error.tsx", "app/global-error.tsx"],
    apisCell: "なし",
    importsCell: "`navigation`、`messages`、`render-failed`、CSS",
    globals: [],
    imports: ["navigation", "messages", "render-failed", "css"],
  },
  {
    kind: "つなぎ役（サーバー側の部品）",
    files: ["app/page.tsx", "app/layout.tsx", "app/not-found.tsx"],
    apisCell:
      "なし。サーバー側の出口（`process.env`、`next/headers`、Node の `fetch`、`fs`）も使わない",
    importsCell:
      "`navigation`、`messages`、`dashboard`、`next/server`、`next` と `react` の型、CSS",
    globals: [],
    imports: [
      "navigation",
      "messages",
      "dashboard",
      "next/server",
      "type:next",
      "type:react",
      "css",
    ],
    values: { "next/server": ["connection"] },
  },
  VIEW_ROW,
  {
    kind: "テスト専用",
    files: ["test-data.ts"],
    apisCell: "なし",
    importsCell: "なし。テスト以外から import しない",
    globals: [],
    imports: [],
  },
];

const TEST_ONLY_KIND = "テスト専用";

/** Packages a row can name in `imports`. Every other bare specifier is refused. */
const PACKAGES = ["react", "next", "next/server"];

/**
 * Packages whose values are allowed name by name (`MapRow.values`). `react` exports functions
 * that build elements and attributes without JSX (`createElement`, `cloneElement`), and
 * `next/server` exports ones that run code after the response (`after`), so "may import the
 * package" is not enough.
 */
const NAMED_PACKAGES = ["react", "next/server"];

/** The CSS files the `css` rule allows. */
const CSS_FILES = ["app/globals.css", "src/fonts/noto-sans-jp/noto-sans-jp.css"];

/**
 * Files in the walked directories that the map leaves out on purpose: the style sheet, the icon,
 * and the server function, which is the server side and has its own tests. Anything else that
 * appears in `src/client/` or `app/` must be added to the map.
 */
const OUTSIDE_MAP = ["app/globals.css", "app/icon.svg", "app/api/inspect/route.ts"];

/**
 * What may sit directly in `apps/web/` and in `apps/web/src/`. Next.js also picks up code from
 * places this test does not walk (`pages/`, `src/pages/`, `src/app/`, `instrumentation.ts`,
 * `instrumentation-client.ts`, `middleware.ts`, `mdx-components.tsx`), and the Pages Router even
 * turns `pages/api/x.test.ts` into a server function. So the two directories are allow-lists: a
 * new name fails until it is added here, which needs approval. The second list is what
 * `.gitignore` keeps out of the repository and the tools create.
 */
const WEB_TOP_LEVEL = [
  ...["app", "src", "public", "scripts"],
  ...["next.config.ts", "proxy.ts", "package.json", "tsconfig.json", "vercel.json"],
  ...["next-env.d.ts", "node_modules", "data", "tsconfig.tsbuildinfo"],
];
const SRC_TOP_LEVEL = ["__snapshots__", "client", "fonts", "server"];

/**
 * Elements every file of the map may write. `a` is added by the row that owns links, and `input`
 * and `noscript` by the row of `dashboard.tsx`.
 */
const ELEMENTS = [
  ...["html", "body", "title", "div", "header", "main", "footer", "section"],
  ...["h1", "h2", "p", "span", "ul", "li", "details", "summary"],
  ...["button", "label"],
  ...["svg", "rect", "circle", "line", "text"],
];

/** Attributes that can load, link or inject. A spread (`{...props}`) could carry any of them. */
const WATCHED_ATTRIBUTES = [
  ...["dangerouslySetInnerHTML", "style", "ref", "href", "src"],
  // Not named in ADR 0007, but they load, send or navigate in the same way as `href` and `src`.
  ...["srcSet", "srcDoc", "action", "formAction", "data", "poster", "ping", "background"],
  ...["manifest", "xlinkHref", "httpEquiv"],
];
const SPREAD = "{...}";

/**
 * Global names that lead out of a component: storage, network, navigation, other windows, the
 * clock, timers, code evaluation, and Node's exits, because the screen's code also runs when the
 * server renders the page. Global names cannot be allow-listed, so this is a deny-list; a name
 * that is missing here is not caught. A local variable with the same name is not a global.
 */
const GLOBAL_EXITS = new Set([
  ...["window", "self", "globalThis", "top", "parent", "frames", "opener", "document"],
  ...["navigator", "location", "history", "open", "alert", "confirm", "prompt", "print"],
  ...["localStorage", "sessionStorage", "indexedDB", "caches", "cookieStore"],
  ...["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "RTCPeerConnection"],
  ...["Request", "Response", "Headers", "FormData", "AbortController", "AbortSignal"],
  ...["BroadcastChannel", "MessageChannel", "postMessage", "Worker", "SharedWorker"],
  ...["Notification", "FileReader", "URL", "Image", "Audio", "importScripts", "eval", "Function"],
  ...["setTimeout", "setInterval", "setImmediate", "clearTimeout", "clearInterval"],
  ...["clearImmediate", "requestAnimationFrame", "requestIdleCallback", "queueMicrotask"],
  ...["Date", "Intl", "crypto", "performance"],
  ...["process", "require", "module", "exports", "__dirname", "__filename", "Buffer", "global"],
  ...["Bun", "Deno", "import.meta"],
  // More ways to send, navigate, listen, read a file or leave a trace.
  ...["fetchLater", "navigation", "FontFace", "WebSocketStream", "console", "name", "status"],
  ...["addEventListener", "removeEventListener", "dispatchEvent", "DOMParser", "CSS"],
  ...["customElements", "close", "stop", "focus", "getSelection", "getComputedStyle"],
  ...["matchMedia", "scrollTo", "reportError", "showOpenFilePicker", "showSaveFilePicker"],
  ...["PaymentRequest", "Blob", "File"],
]);

/**
 * Property names that lead out of a component from a value it already holds: a React event's
 * `view` is `window`, an element's `ownerDocument.defaultView` too, and `innerHTML` injects.
 * They are refused on every value, also when read by destructuring or as `value["name"]`. A path
 * that starts at a global name is left to `GLOBAL_EXITS` and the row's `globals` up to the names
 * the row may use; what is read past those is refused like on any other value. This is a deny-list
 * like `GLOBAL_EXITS`: a name that is missing here is not caught.
 */
const PROPERTY_EXITS = new Set([
  ...["view", "ownerDocument", "defaultView", "getRootNode", "constructor"],
  ...["fetch", "sendBeacon", "localStorage", "sessionStorage", "indexedDB", "cookie"],
  ...["innerHTML", "outerHTML", "insertAdjacentHTML", "srcdoc", "contentWindow"],
  "contentDocument",
]);

/**
 * Methods that read what is in a file (or in any other body). No file of the map may call them on
 * any value: the chosen file is handed to `submitCsv` and nothing of the screen reads it. Only
 * calls are read (`file.text()`, also with type syntax around the method), because the same names
 * are ordinary properties elsewhere (`notice.text`). A row gets one back as it is written, once
 * (`MapRow.calls`).
 */
const DENIED_CALLS = ["text", "arrayBuffer", "stream", "bytes"];

interface AllowedIgnore {
  readonly file: string;
  readonly rule: string;
  readonly count: number;
}

/**
 * Suppression comments that are allowed, with how many times each may appear in the file. Empty
 * since #367: the one in `dashboard.tsx` went away when the notices got a number as their key.
 */
const BIOME_IGNORE_ALLOWED: readonly AllowedIgnore[] = [];

/**
 * The functions of the storage and submission files, with their parameters in order. `ports` are
 * the parameters that take a storage or a fetch function: they exist so that tests can pass a
 * fake (ADR 0007), and no other file may fill them. A function or parameter that is missing here
 * fails, so the table has to be updated together with the signatures.
 */
const PORTS: Readonly<
  Record<
    string,
    Readonly<
      Record<string, { readonly params: readonly string[]; readonly ports: readonly string[] }>
    >
  >
> = {
  "src/client/storage.ts": {
    loadResults: { params: ["storage"], ports: ["storage"] },
    loadLatestResult: { params: ["storage"], ports: ["storage"] },
    saveResult: { params: ["response", "storage"], ports: ["storage"] },
    hasStoredData: { params: ["storage"], ports: ["storage"] },
    clearResults: { params: ["storage"], ports: ["storage"] },
  },
  "src/client/submit.ts": {
    submitCsv: { params: ["body", "fetcher", "timeoutMs"], ports: ["fetcher"] },
  },
};

interface KnownException {
  readonly file: string;
  readonly rule: string;
  /** How many times the violation occurs in the file. One more or one fewer fails. */
  readonly count: number;
}

/**
 * Where the code differs from the map, as pairs of file and violation with the number of
 * occurrences. The list is empty since #355: the child Issues of #328 moved the code, and every
 * violation fails. A pair that occurs more often, less often or not at all fails the test, so a
 * listed file cannot collect more of the same violation and the list cannot outlive it. The same
 * pairs are listed in docs/design.md section 2.1, and a test below compares the two.
 */
const KNOWN_EXCEPTIONS: readonly KnownException[] = [];

// ---------------------------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------------------------

function mapPath(tableName: string): string {
  return tableName.startsWith("app/") ? tableName : `src/client/${tableName}`;
}

const ROW_OF = new Map<string, { readonly row: MapRow; readonly tableName: string }>(
  MAP.flatMap((row) =>
    row.files.map((tableName) => [mapPath(tableName), { row, tableName }] as const),
  ),
);

function withoutExtension(path: string): string {
  return path.replace(/\.[mc]?tsx?$/, "");
}

/** Files of the map in `src/client/` that a type-only import may name (`type:*`). */
const TYPE_SOURCES = new Set(
  [...ROW_OF]
    .filter(([path, { row }]) => path.startsWith("src/client/") && row.kind !== TEST_ONLY_KIND)
    .map(([path]) => withoutExtension(path)),
);

function isCode(path: string): boolean {
  return /\.[mc]?[jt]sx?$/.test(path);
}

function isTestFile(path: string): boolean {
  return /\.test\.[^/]+$/.test(path);
}

/** Tests, and the helpers only tests read. */
function isTestOnly(path: string): boolean {
  return isTestFile(path) || ROW_OF.get(path)?.row.kind === TEST_ONLY_KIND;
}

// ---------------------------------------------------------------------------------------------
// Reading the syntax tree
// ---------------------------------------------------------------------------------------------

interface AstNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && typeof (value as AstNode).type === "string";
}

function child(node: AstNode, key: string): AstNode | null {
  const value = node[key];
  return isNode(value) ? value : null;
}

function list(node: AstNode, key: string): AstNode[] {
  const value = node[key];
  return Array.isArray(value) ? value.filter(isNode) : [];
}

function text(node: AstNode | null, key: string): string | null {
  const value = node?.[key];
  return typeof value === "string" ? value : null;
}

function children(node: AstNode): AstNode[] {
  return Object.values(node).flatMap((value) =>
    Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : [],
  );
}

function parse(path: string, source: string): AstNode | null {
  const lang = /\.[mc]?ts$/.test(path) ? "ts" : /\.tsx$/.test(path) ? "tsx" : "jsx";
  try {
    const program: unknown = parseAst(source, { lang }, path);
    return isNode(program) ? program : null;
  } catch {
    return null;
  }
}

/** The names a declaration introduces (`const { a, b: [c] } = ...` gives a and c). */
function bindingNames(pattern: AstNode | null): string[] {
  if (pattern === null) return [];
  switch (pattern.type) {
    case "Identifier":
      return [text(pattern, "name") ?? ""];
    case "ObjectPattern":
      return list(pattern, "properties").flatMap((property) =>
        bindingNames(
          property.type === "RestElement" ? child(property, "argument") : child(property, "value"),
        ),
      );
    case "ArrayPattern":
      return list(pattern, "elements").flatMap(bindingNames);
    case "AssignmentPattern":
      return bindingNames(child(pattern, "left"));
    case "RestElement":
      return bindingNames(child(pattern, "argument"));
    case "TSParameterProperty":
      return bindingNames(child(pattern, "parameter"));
    default:
      return [];
  }
}

/**
 * How a local name came to be. A name used as a JSX tag must be one of the first five: a
 * variable could hold the name of an element (`const Tag = "img"`), which would get around the
 * allow-list of elements.
 */
type BindingKind = "import" | "function" | "class" | "const-function" | "param" | "other";
const COMPONENT_KINDS: readonly BindingKind[] = [
  ...(["import", "function", "class", "const-function", "param"] as const),
];

/** A local name, with the range of the scope that declares it. */
interface Binding {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly kind: BindingKind;
}

/** The names of a parameter that have a default value (`(Tag = "img") => ...`). */
function defaultedNames(pattern: AstNode | null): string[] {
  if (pattern === null) return [];
  switch (pattern.type) {
    case "AssignmentPattern":
      return bindingNames(child(pattern, "left"));
    case "ObjectPattern":
      return list(pattern, "properties").flatMap((property) =>
        defaultedNames(
          property.type === "RestElement" ? child(property, "argument") : child(property, "value"),
        ),
      );
    case "ArrayPattern":
      return list(pattern, "elements").flatMap(defaultedNames);
    case "RestElement":
      return defaultedNames(child(pattern, "argument"));
    case "TSParameterProperty":
      return defaultedNames(child(pattern, "parameter"));
    default:
      return [];
  }
}

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const BLOCK_SCOPES = new Set([
  ...["BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement"],
  ...["StaticBlock", "CatchClause", "ClassDeclaration", "ClassExpression"],
]);

/** Every local name of the file with its scope, so that a use can be told from a global. */
function collectBindings(program: AstNode): Binding[] {
  const bindings: Binding[] = [];
  const declare = (names: readonly string[], scope: AstNode, kind: BindingKind) => {
    for (const name of names) bindings.push({ name, start: scope.start, end: scope.end, kind });
  };
  const walk = (node: AstNode, block: AstNode, fn: AstNode) => {
    // `declare const fetch: ...` only describes a global; it does not make a local name.
    if (node.declare === true) return;
    let innerBlock = block;
    let innerFn = fn;
    const id = bindingNames(child(node, "id"));
    if (FUNCTIONS.has(node.type)) {
      declare(id, node.type === "FunctionDeclaration" ? block : node, "function");
      for (const param of list(node, "params")) {
        const defaulted = defaultedNames(param);
        for (const name of bindingNames(param)) {
          declare([name], node, defaulted.includes(name) ? "other" : "param");
        }
      }
      innerBlock = node;
      innerFn = node;
    } else if (BLOCK_SCOPES.has(node.type)) {
      if (node.type === "ClassDeclaration") declare(id, block, "class");
      if (node.type === "ClassExpression") declare(id, node, "class");
      if (node.type === "CatchClause") declare(bindingNames(child(node, "param")), node, "other");
      innerBlock = node;
      // A `var` in a static block stays in the block; it is not a name of the function around.
      if (node.type === "StaticBlock") innerFn = node;
    } else if (node.type === "VariableDeclaration") {
      const scope = node.kind === "var" ? fn : block;
      for (const declarator of list(node, "declarations")) {
        const target = child(declarator, "id");
        const init = child(declarator, "init");
        const isFunction =
          node.kind === "const" &&
          target?.type === "Identifier" &&
          init !== null &&
          (init.type === "FunctionExpression" || init.type === "ArrowFunctionExpression");
        declare(bindingNames(target), scope, isFunction ? "const-function" : "other");
      }
    } else if (node.type === "ImportDeclaration") {
      // A type-only import is erased, so its name is not a local value: used as a value, the
      // same name is the global (`import type { X as fetch }` and then `fetch(...)`).
      if (node.importKind !== "type") {
        declare(
          list(node, "specifiers")
            .filter((specifier) => specifier.importKind !== "type")
            .flatMap((specifier) => bindingNames(child(specifier, "local"))),
          block,
          "import",
        );
      }
    } else if (node.type === "TSEnumDeclaration" || node.type === "TSModuleDeclaration") {
      declare(id, block, "other");
    }
    for (const next of children(node)) walk(next, innerBlock, innerFn);
  };
  walk(program, program, program);
  return bindings;
}

/** A name used as a value: `fetch`, or `window.location.reload` as a path. */
interface Use {
  readonly path: readonly string[];
  /** The identifier at the start of the path. */
  readonly node: AstNode;
  /** The node that holds the identifier when the path is a single name. */
  readonly parent: AstNode | null;
}

/** Plain names joined by dots (`a.b.c`), with the identifier they start at. */
interface PlainPath {
  readonly root: AstNode;
  readonly path: readonly string[];
}

/** A property read from a value: `value.name`, `value["name"]`, or `const { name } = value`. */
interface PropertyRead {
  readonly name: string;
  /**
   * The plain names the value starts with (`a.b` for `c` in `a.b.c`, `a` for `c` in `a["b"].c`),
   * or `null` when it does not start at a name.
   */
  readonly from: PlainPath | null;
  /** `value.name(...)`. */
  readonly called: boolean;
  /** The whole path as written (`a.b.name`), or `null` when it does not start at a plain name. */
  readonly path: string | null;
}

interface Facts {
  readonly uses: Use[];
  readonly properties: PropertyRead[];
  /** Names used as a JSX tag that are not elements: `<Part />`. `null` for `<a.b />`. */
  readonly components: (AstNode | null)[];
  readonly elements: string[];
  readonly attributes: string[];
  readonly directives: string[];
  /** TypeScript syntax that emits code this check does not read (enum, namespace, `import =`). */
  readonly unread: string[];
}

/** TypeScript nodes that wrap a value (`x as T`, `x!`); every other `TS...` node is a type. */
const TS_VALUE_WRAPPERS = new Set([
  ...["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion"],
  ...["TSInstantiationExpression", "TSParameterProperty"],
]);
const TS_UNREAD = new Set([
  ...["TSEnumDeclaration", "TSModuleDeclaration", "TSImportEqualsDeclaration"],
  "TSExportAssignment",
]);

/** `a.b.c` written with plain names, as the starting identifier and the path. */
function memberPath(node: AstNode): PlainPath | null {
  if (node.type === "Identifier") return { root: node, path: [text(node, "name") ?? ""] };
  if (node.type !== "MemberExpression" || node.computed !== false) return null;
  const object = child(node, "object");
  const property = child(node, "property");
  const inner = object === null ? null : memberPath(object);
  if (inner === null || property?.type !== "Identifier") return null;
  return { root: inner.root, path: [...inner.path, text(property, "name") ?? ""] };
}

/** The plain names a chain of property reads starts with, or `null` (`f().a`, `this.a`). */
function plainStart(node: AstNode | null): PlainPath | null {
  if (node === null) return null;
  const found = memberPath(node);
  if (found !== null || node.type !== "MemberExpression") return found;
  return plainStart(child(node, "object"));
}

/**
 * The function a call names, without the syntax around it that does not change what is called:
 * types, which are erased (`f!`, `f as T`), and the node that ends an optional chain.
 */
function calledNode(call: AstNode): AstNode | null {
  let callee = child(call, "callee");
  while (
    callee !== null &&
    (TS_VALUE_WRAPPERS.has(callee.type) || callee.type === "ChainExpression")
  ) {
    callee = child(callee, "expression");
  }
  return callee;
}

/**
 * The name a property key spells out: `a.name`, `a["name"]`, `{ name: x }`, `{ "name": x }`. Type
 * syntax around the key (`a["name" as const]`) is erased, so the name is the same with it.
 */
function keyName(key: AstNode | null, computed: unknown): string | null {
  if (key === null) return null;
  if (TS_VALUE_WRAPPERS.has(key.type)) return keyName(child(key, "expression"), computed);
  if (computed !== true && key.type === "Identifier") return text(key, "name");
  return key.type === "Literal" ? text(key, "value") : null;
}

/**
 * Collects what the code uses. Types are skipped. Every identifier that is not known to be a
 * property name or a label counts as a use, so an unfamiliar construct is read too strictly
 * rather than missed.
 */
function collectFacts(program: AstNode): Facts {
  const facts: Facts = {
    uses: [],
    properties: [],
    components: [],
    elements: [],
    attributes: [],
    directives: [],
    unread: [],
  };
  // A call is walked before the function it names.
  const callees = new Set<AstNode | null>();
  const walkAll = (nodes: readonly (AstNode | null)[], parent: AstNode) => {
    for (const node of nodes) if (node !== null) walk(node, parent);
  };
  const walk = (node: AstNode, parent: AstNode | null): void => {
    // `declare const fetch: ...` describes a global; it uses nothing.
    if (node.declare === true) return;
    if (node.type.startsWith("TS")) {
      if (TS_UNREAD.has(node.type)) facts.unread.push(node.type);
      if (!TS_VALUE_WRAPPERS.has(node.type)) return;
    }
    switch (node.type) {
      // Imports are checked on their own.
      case "ImportDeclaration":
      case "ExportAllDeclaration":
      case "BreakStatement":
      case "ContinueStatement":
      case "JSXClosingElement":
        return;
      case "ExportNamedDeclaration":
        if (child(node, "source") !== null) return;
        walkAll([child(node, "declaration")], node);
        for (const specifier of list(node, "specifiers")) {
          walkAll([child(specifier, "local")], specifier);
        }
        return;
      case "Identifier":
        facts.uses.push({ path: [text(node, "name") ?? ""], node, parent });
        return;
      case "CallExpression":
        callees.add(calledNode(node));
        break;
      case "MemberExpression": {
        const called = callees.has(node);
        const found = memberPath(node);
        if (found !== null) {
          facts.uses.push({ path: found.path, node: found.root, parent: null });
          found.path.slice(1).forEach((name, index) => {
            const last = index === found.path.length - 2;
            const path = found.path.slice(0, index + 2).join(".");
            const from = { root: found.root, path: found.path.slice(0, index + 1) };
            facts.properties.push({ name, from, called: called && last, path });
          });
          return;
        }
        const name = keyName(child(node, "property"), node.computed);
        if (name !== null) {
          const from = plainStart(child(node, "object"));
          facts.properties.push({ name, from, called, path: null });
        }
        walkAll([child(node, "object"), node.computed ? child(node, "property") : null], node);
        return;
      }
      case "Property":
        // `const { view } = event` reads the property like `event.view` does.
        if (parent?.type === "ObjectPattern") {
          const name = keyName(child(node, "key"), node.computed);
          if (name !== null) facts.properties.push({ name, from: null, called: false, path: null });
        }
        walkAll([node.computed ? child(node, "key") : null, child(node, "value")], node);
        return;
      case "MethodDefinition":
      case "PropertyDefinition":
      case "AccessorProperty":
        walkAll([node.computed ? child(node, "key") : null, child(node, "value")], node);
        walkAll(list(node, "decorators"), node);
        return;
      case "LabeledStatement":
        walkAll([child(node, "body")], node);
        return;
      case "MetaProperty":
        if (text(child(node, "meta"), "name") === "import") {
          facts.uses.push({ path: ["import.meta"], node, parent: null });
        }
        return;
      case "ExpressionStatement": {
        const directive = text(node, "directive");
        if (directive !== null) facts.directives.push(directive);
        break;
      }
      case "JSXOpeningElement": {
        let name = child(node, "name");
        if (name?.type === "JSXIdentifier") {
          const tag = text(name, "name") ?? "";
          // A lower-case name is an element; an upper-case one is a component, which is a value.
          if (/^[a-z]/.test(tag) || tag.includes("-")) {
            facts.elements.push(tag);
          } else {
            facts.uses.push({ path: [tag], node: name, parent: node });
            facts.components.push(name);
          }
        } else if (name?.type === "JSXMemberExpression") {
          // `<tags.T />` could be any element, whatever `tags` is.
          facts.components.push(null);
          while (name?.type === "JSXMemberExpression") name = child(name, "object");
          if (name !== null) {
            facts.uses.push({ path: [text(name, "name") ?? ""], node: name, parent: node });
          }
        } else {
          facts.elements.push("(namespace)");
        }
        walkAll(list(node, "attributes"), node);
        return;
      }
      case "JSXAttribute": {
        const name = child(node, "name");
        // `xlink:href` is read as `href`.
        const local = name?.type === "JSXNamespacedName" ? child(name, "name") : name;
        facts.attributes.push(text(local, "name") ?? "");
        walkAll([child(node, "value")], node);
        return;
      }
      case "JSXSpreadAttribute":
        facts.attributes.push(SPREAD);
        break;
    }
    walkAll(children(node), node);
  };
  walk(program, null);
  return facts;
}

interface ImportUse {
  /** The specifier as written, or `null` when it is not a plain string (`import(name)`). */
  readonly specifier: string | null;
  readonly typeOnly: boolean;
  readonly node: AstNode;
}

function stringValue(node: AstNode | null): string | null {
  if (node === null) return null;
  if (node.type === "TSLiteralType") return stringValue(child(node, "literal"));
  return node.type === "Literal" ? text(node, "value") : null;
}

function allOfKind(node: AstNode, key: string): boolean {
  const specifiers = list(node, "specifiers");
  return specifiers.length > 0 && specifiers.every((specifier) => specifier[key] === "type");
}

/** Every import of the file, in any form: static, re-export, `import()`, and type imports. */
function collectImports(program: AstNode): ImportUse[] {
  const imports: ImportUse[] = [];
  const walk = (node: AstNode) => {
    const source = child(node, "source") ?? child(node, "argument");
    if (node.type === "ImportDeclaration") {
      const typeOnly = node.importKind === "type" || allOfKind(node, "importKind");
      imports.push({ specifier: stringValue(source), typeOnly, node });
    } else if (node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") {
      if (child(node, "source") !== null) {
        const typeOnly = node.exportKind === "type" || allOfKind(node, "exportKind");
        imports.push({ specifier: stringValue(source), typeOnly, node });
      }
    } else if (node.type === "ImportExpression") {
      imports.push({ specifier: stringValue(source), typeOnly: false, node });
    } else if (node.type === "TSImportType") {
      imports.push({ specifier: stringValue(source), typeOnly: true, node });
    }
    for (const next of children(node)) walk(next);
  };
  walk(program);
  return imports;
}

/**
 * The file a relative specifier leads to, tried the same way as in `import-boundary.test.ts`:
 * the path itself, the TypeScript extensions, a directory's `index`, and `./x.js` for `./x.ts`.
 */
function resolveRelative(from: string, specifier: string, read: ReadSource): string | null {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  const withoutJs = base.replace(/\.[mc]?jsx?$/, "");
  const candidates = [
    base,
    ...[".ts", ".tsx", ".mts", ".cts"].map((extension) => `${base}${extension}`),
    ...[".ts", ".tsx", ".mts", ".cts"].map((extension) => `${withoutJs}${extension}`),
    posix.join(base, "index.ts"),
    posix.join(base, "index.tsx"),
  ];
  return candidates.find((candidate) => read(candidate) !== null) ?? null;
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

function importAllowed(
  rules: readonly string[],
  target: string,
  typeOnly: boolean,
  relative: boolean,
): boolean {
  return rules.some((rule) => {
    const name = rule.replace(/^type:/, "");
    if (name !== rule && !typeOnly) return false;
    if (!relative) return PACKAGES.includes(name) && target === name;
    if (name === "css") return CSS_FILES.includes(target);
    if (name === "*") return TYPE_SOURCES.has(withoutExtension(target));
    return !PACKAGES.includes(name) && withoutExtension(target) === `src/client/${name}`;
  });
}

function globalAllowed(allowed: readonly string[], path: readonly string[]): boolean {
  return allowed.some((entry) => {
    const parts = entry.split(".");
    return parts.every((part, index) => path[index] === part);
  });
}

/** The exported functions of a file with their parameter names, as `PORTS` lists them. */
function exportedFunctions(program: AstNode): Map<string, string[]> | null {
  const functions = new Map<string, string[]>();
  for (const statement of list(program, "body")) {
    if (
      statement.type === "ExportDefaultDeclaration" ||
      statement.type === "ExportAllDeclaration"
    ) {
      return null;
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declaration = child(statement, "declaration");
    // `export { a }` and `export ... from` could publish a function under another name.
    if (declaration === null) {
      if (statement.exportKind === "type" || allOfKind(statement, "exportKind")) continue;
      return null;
    }
    const declared =
      declaration.type === "VariableDeclaration"
        ? list(declaration, "declarations").map((declarator) => ({
            id: child(declarator, "id"),
            fn: child(declarator, "init"),
          }))
        : [{ id: child(declaration, "id"), fn: declaration }];
    for (const { id, fn } of declared) {
      if (fn === null || !FUNCTIONS.has(fn.type)) continue;
      const params = list(fn, "params").map((param) => bindingNames(param).join(","));
      functions.set(bindingNames(id).join(","), params);
    }
  }
  return functions;
}

/** `PORTS` must describe the file's exported functions exactly. */
function portTableDrift(file: string, program: AstNode): string[] {
  const table = PORTS[file] ?? {};
  const actual = exportedFunctions(program);
  if (actual === null) return ["port-table:(an export this check cannot read)"];
  const names = new Set([...Object.keys(table), ...actual.keys()]);
  return [...names]
    .filter((name) => table[name]?.params.join(" ") !== actual.get(name)?.join(" "))
    .map((name) => `port-table:${name}`);
}

function countBiomeIgnores(source: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const match of source.matchAll(/biome-ignore(?:-[a-z]+)?[ \t]*([\w/]*)/g)) {
    const rule = match[1] === "" || match[1] === undefined ? "(no rule)" : match[1];
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
  }
  return counts;
}

/** The violations of one file of the map, without the import checks. */
function checkMappedFile(
  file: string,
  row: MapRow,
  program: AstNode,
  portFunctions: ReadonlyMap<string, string>,
): string[] {
  const found: string[] = [];
  const facts = collectFacts(program);
  const bindings = collectBindings(program);
  const inScope = (name: string, at: number) =>
    bindings.filter((binding) => binding.name === name && binding.start <= at && at < binding.end);
  const isLocal = (name: string, at: number) => inScope(name, at).length > 0;
  const isGlobalExit = (node: AstNode) => {
    const name = text(node, "name") ?? "";
    return GLOBAL_EXITS.has(name) && !isLocal(name, node.start);
  };

  const callsLeft = new Set(row.calls ?? []);
  for (const property of facts.properties) {
    // A path from a global name is judged by the loop below, up to the names the row may use.
    const { from } = property;
    if (from !== null && isGlobalExit(from.root) && !globalAllowed(row.globals, from.path)) {
      continue;
    }
    const deniedCall =
      property.called &&
      DENIED_CALLS.includes(property.name) &&
      !callsLeft.delete(property.path ?? "");
    if (PROPERTY_EXITS.has(property.name) || deniedCall) found.push(`property:${property.name}`);
  }

  for (const component of facts.components) {
    if (component === null) {
      found.push("element:(member)");
      continue;
    }
    // The declaration in the innermost scope is the one the tag refers to.
    const candidates = inScope(text(component, "name") ?? "", component.start);
    const size = Math.min(...candidates.map((binding) => binding.end - binding.start));
    const innermost = candidates.filter((binding) => binding.end - binding.start === size);
    const isComponent =
      innermost.length > 0 && innermost.every((binding) => COMPONENT_KINDS.includes(binding.kind));
    if (!isComponent) found.push("element:(variable)");
  }

  for (const use of facts.uses) {
    const [name = ""] = use.path;
    if (GLOBAL_EXITS.has(name) && !isLocal(name, use.node.start)) {
      if (!globalAllowed(row.globals, use.path)) found.push(`global:${use.path.join(".")}`);
    }
    // A function of the storage or submission file must be called directly, without its ports.
    const fn = portFunctions.get(name);
    if (fn === undefined) continue;
    const call = use.parent?.type === "CallExpression" ? use.parent : null;
    if (use.path.length > 1 || call === null || child(call, "callee") !== use.node) {
      found.push(`port:${fn} (not a direct call)`);
      continue;
    }
    const args = list(call, "arguments");
    const port = Object.values(PORTS).find((table) => fn in table)?.[fn];
    for (const param of port?.ports ?? []) {
      const index = port?.params.indexOf(param) ?? -1;
      const spread = args.slice(0, index + 1).some((arg) => arg.type === "SpreadElement");
      if (args.length > index || spread) found.push(`port:${fn}(${param})`);
    }
  }

  const elements = [...ELEMENTS, ...(row.elements ?? [])];
  for (const element of facts.elements) {
    if (!elements.includes(element)) found.push(`element:${element}`);
  }
  for (const attribute of facts.attributes) {
    const watched = attribute === SPREAD || WATCHED_ATTRIBUTES.includes(attribute);
    if (watched && !(row.attributes ?? []).includes(attribute)) {
      found.push(`attribute:${attribute}`);
    }
  }
  for (const directive of facts.directives) {
    if (directive !== "use client") found.push(`directive:${directive}`);
  }
  for (const type of facts.unread) found.push(`syntax:${type}`);
  if (file in PORTS) found.push(...portTableDrift(file, program));
  return found;
}

/** The values an import takes from a package by name; `*` for one that could carry any of them. */
function importedValues(node: AstNode): string[] {
  if (node.type !== "ImportDeclaration") return ["*"];
  return list(node, "specifiers").flatMap((specifier) => {
    if (specifier.type !== "ImportSpecifier") return ["*"];
    const imported = child(specifier, "imported");
    const name = text(imported, "name") ?? text(imported, "value") ?? "";
    return specifier.importKind === "type" ? [] : [name];
  });
}

/** The local names under which a file imports the functions of a `PORTS` file. */
function importedPortFunctions(target: string, node: AstNode): Map<string, string> | null {
  if (node.type !== "ImportDeclaration") return null;
  const locals = new Map<string, string>();
  for (const specifier of list(node, "specifiers")) {
    if (specifier.type !== "ImportSpecifier") return null;
    const imported = child(specifier, "imported");
    const name = text(imported, "name") ?? text(imported, "value") ?? "";
    const local = text(child(specifier, "local"), "name") ?? "";
    if (specifier.importKind !== "type" && name in (PORTS[target] ?? {})) locals.set(local, name);
  }
  return locals;
}

/**
 * Checks the files found by walking `src/client/` and `app/`, and every file they import, against
 * the map. Paths are relative to `apps/web/`. Returns one line per file and violation; one that
 * occurs more than once in the file has the number at the end (`... (×2)`).
 */
export function boundaryViolations(
  walked: readonly string[],
  read: ReadSource,
  ignoresAllowed: readonly AllowedIgnore[] = BIOME_IGNORE_ALLOWED,
): string[] {
  const found = new Map<string, number>();
  const seen = new Set<string>();
  const queue = [...walked];
  while (queue.length > 0) {
    const file = queue.shift();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    if (isTestFile(file) || OUTSIDE_MAP.includes(file)) continue;
    const add = (rule: string) => {
      found.set(`${file}: ${rule}`, (found.get(`${file}: ${rule}`) ?? 0) + 1);
    };
    const row = ROW_OF.get(file);
    // A file the map does not know fails, whatever it contains.
    if (row === undefined) add("unmapped");
    const source = read(file);
    if (source === null || !isCode(file)) continue;

    const ignores = countBiomeIgnores(source);
    for (const [rule, count] of ignores) {
      const allowed = ignoresAllowed.find((entry) => entry.file === file && entry.rule === rule);
      if (count > (allowed?.count ?? 0)) add(`biome-ignore:${rule}`);
    }

    const program = parse(file, source);
    if (program === null) {
      add("parse");
      continue;
    }

    const rules =
      row === undefined
        ? []
        : [...row.row.imports, ...(row.row.importsOnly?.[row.tableName] ?? [])];
    const portFunctions = new Map<string, string>();
    for (const { specifier, typeOnly, node } of collectImports(program)) {
      if (specifier === null) {
        add("import:(not a plain string)");
        continue;
      }
      const relative = specifier.startsWith(".");
      const target: string | null = relative ? resolveRelative(file, specifier, read) : specifier;
      if (target === null) {
        // Fail closed: a path this check cannot follow might lead anywhere.
        add(`import:${specifier} (unresolved)`);
        continue;
      }
      if (relative && isTestOnly(target)) {
        add(`test-only:${specifier}`);
        continue;
      }
      // Followed even when it is outside the walked directories, so that it is checked too.
      if (relative && isCode(target)) queue.push(target);
      if (row === undefined) continue;
      if (!importAllowed(rules, target, typeOnly, relative)) {
        add(`import:${specifier}`);
      } else if (NAMED_PACKAGES.includes(target) && !typeOnly) {
        const values = [
          ...(row.row.values?.[target] ?? []),
          ...(row.row.valuesOnly?.[row.tableName]?.[target] ?? []),
        ];
        for (const name of importedValues(node)) {
          if (!values.includes(name)) add(`${target}:${name}`);
        }
      }
      if (target in PORTS && target !== file && !typeOnly) {
        const locals = importedPortFunctions(target, node);
        if (locals === null) add("port:(not a named import)");
        for (const [local, name] of locals ?? []) portFunctions.set(local, name);
      }
    }
    if (row === undefined) continue;
    for (const rule of checkMappedFile(file, row.row, program, portFunctions)) add(rule);
  }
  return [...found].map(([line, count]) => (count === 1 ? line : `${line} (×${count})`)).sort();
}

/**
 * Compares the violations with the known exceptions. Every difference fails: a violation that is
 * not listed, a listed exception that no longer occurs, and one that occurs more or less often
 * than listed.
 */
export function compareWithKnown(
  violations: readonly string[],
  known: readonly KnownException[],
): string[] {
  const actual = new Map(
    violations.map((line) => {
      const counted = /^(.*) \(×(\d+)\)$/.exec(line);
      return [counted?.[1] ?? line, Number(counted?.[2] ?? 1)] as const;
    }),
  );
  const expected = new Map(known.map(({ file, rule, count }) => [`${file}: ${rule}`, count]));
  return [
    ...[...actual]
      .filter(([line]) => !expected.has(line))
      .map(([line, count]) => (count === 1 ? line : `${line} (×${count})`)),
    ...[...expected].flatMap(([line, count]) => {
      const occurs = actual.get(line);
      if (occurs === undefined) return [`${line} (listed as a known exception, but not found)`];
      return occurs === count ? [] : [`${line} (found ${occurs} times, listed with ${count})`];
    }),
  ];
}

/** What to do about each kind of line; shown when the test on the real files fails. */
const HOW_TO_FIX = [
  "地図（docs/design.md 2.1 節）と違う点があります。直し方は 2.1 節の「テストが落ちたとき」にあります。",
  "一覧に無い違反は、コードを地図に合わせて直します。",
  "「listed as a known exception, but not found」と「found N times, listed with M」は、コードを移した結果なら、",
  "このテストの KNOWN_EXCEPTIONS と 2.1 節の既知の例外の表の同じ行を消すか、数を直します（増えたのならコードを直します）。",
  "「unmapped」は、地図（MAP と 2.1 節の表）に行を足します。git が追っていないファイル",
  "（.DS_Store、エディタの一時ファイル）が src/client/ か app/ にあるだけでも出ます。",
  "「port-table」は、PORTS を関数の形に合わせます。このテストは承認の対象です。",
].join("\n");

/**
 * The names in a directory that its allow-list does not know. Names that start with a dot are
 * left out: Next.js reads no code from them, and they are what tools and editors leave behind.
 */
export function unexpectedEntries(
  entries: readonly { readonly name: string; readonly isFile: boolean }[],
  allowed: readonly string[],
  testFiles: boolean,
): string[] {
  return entries
    .filter(({ name, isFile }) => {
      if (name.startsWith(".") || allowed.includes(name)) return false;
      return !(testFiles && isFile && /\.test\.ts$/.test(name));
    })
    .map(({ name }) => name)
    .sort();
}

// ---------------------------------------------------------------------------------------------
// The real files
// ---------------------------------------------------------------------------------------------

function filesUnder(directory: string): string[] {
  return readdirSync(join(WEB_ROOT, directory)).flatMap((name) => {
    const path = `${directory}/${name}`;
    return statSync(join(WEB_ROOT, path)).isDirectory() ? filesUnder(path) : [path];
  });
}

function readFromDisk(path: string): string | null {
  const full = join(WEB_ROOT, path);
  return existsSync(full) && statSync(full).isFile() ? readFileSync(full, "utf8") : null;
}

function walkedFiles(): string[] {
  return [...filesUnder("src/client"), ...filesUnder("app")];
}

test("画面側のファイルは、地図（docs/design.md 2.1 節）のとおりに API・import・要素を使う", () => {
  const walked = walkedFiles();
  // The check is meaningful only if it actually found the screen's files.
  for (const file of ["src/client/dashboard.tsx", "src/client/storage.ts", "app/page.tsx"]) {
    expect(walked).toContain(file);
  }
  expect(
    compareWithKnown(boundaryViolations(walked, readFromDisk), KNOWN_EXCEPTIONS),
    HOW_TO_FIX,
  ).toEqual([]);
});

function entriesOf(directory: string): { name: string; isFile: boolean }[] {
  return readdirSync(join(WEB_ROOT, directory)).map((name) => ({
    name,
    isFile: statSync(join(WEB_ROOT, directory, name)).isFile(),
  }));
}

test("apps/web/ と apps/web/src/ の直下には、決めた名前しか無い（歩く外に、Next.js が拾う置き場を作らない）", () => {
  const message =
    "Next.js は pages/、src/pages/、instrumentation.ts、middleware.ts などからもコードを拾います。" +
    "このテストが歩くのは src/client/ と app/ だけなので、直下に足す名前は一覧（WEB_TOP_LEVEL、SRC_TOP_LEVEL）に足します。";
  expect(unexpectedEntries(entriesOf("."), WEB_TOP_LEVEL, false), message).toEqual([]);
  expect(unexpectedEntries(entriesOf("src"), SRC_TOP_LEVEL, true), message).toEqual([]);
});

test("地図のファイルは、これから作るもの以外は実在する", () => {
  const missing = [...ROW_OF]
    .filter(([, { row, tableName }]) => !(row.planned ?? []).includes(tableName))
    .map(([path]) => path)
    .filter((path) => readFromDisk(path) === null);
  expect(missing).toEqual([]);
  expect([...CSS_FILES, ...OUTSIDE_MAP].filter((path) => readFromDisk(path) === null)).toEqual([]);
});

/** The lines of the first table after a line of docs/design.md, without the two header lines. */
function tableAfter(marker: string): string[] {
  const lines = readFileSync(DESIGN_DOC, "utf8").split("\n");
  const at = lines.findIndex((line) => line.startsWith(marker));
  expect(at, marker).toBeGreaterThan(-1);
  const start = lines.findIndex((line, index) => index > at && line.startsWith("|"));
  const end = lines.findIndex((line, index) => index > start && !line.startsWith("|"));
  return lines.slice(start + 2, end);
}

test("テストの中の地図は、docs/design.md 2.1 節の表と同じ", () => {
  const rows = MAP.map((row) => {
    const files = row.files
      .map((file) => `\`${file}\`${(row.planned ?? []).includes(file) ? "（これから作る）" : ""}`)
      .join("、");
    return `| ${row.kind} | ${files} | ${row.apisCell} | ${row.importsCell} |`;
  });
  expect(tableAfter("### 2.1 ")).toEqual(rows);
});

test("既知の例外の一覧は、docs/design.md 2.1 節の表と同じ", () => {
  const listed = tableAfter("テストが見つける違いは、次の表のとおりです").map((line) => {
    const [, file = "", rule = "", count = ""] = line.split("|").map((cell) => cell.trim());
    return `${mapPath(file.replaceAll("`", ""))}: ${rule.replaceAll("`", "")} ×${count}`;
  });
  const known = KNOWN_EXCEPTIONS.map(({ file, rule, count }) => `${file}: ${rule} ×${count}`);
  expect(listed.sort()).toEqual(known.sort());
});

// ---------------------------------------------------------------------------------------------
// Samples: the same check on small synthetic files, keyed by their path under `apps/web/`
// ---------------------------------------------------------------------------------------------

function check(files: Record<string, string>, ignoresAllowed?: readonly AllowedIgnore[]): string[] {
  const walked = Object.keys(files).filter(
    (path) => path.startsWith("src/client/") || path.startsWith("app/"),
  );
  return boundaryViolations(walked, (path) => files[path] ?? null, ignoresAllowed);
}

/** `storage.ts` and `submit.ts` with the signatures `PORTS` lists and nothing else. */
const PORT_FILES = {
  "src/client/storage.ts": [
    "export function loadResults(storage = null) { return storage; }",
    "export function loadLatestResult(storage = null) { return storage; }",
    "export function saveResult(response, storage = null) { return [response, storage]; }",
    "export function hasStoredData(storage = null) { return storage; }",
    "export function clearResults(storage = null) { return storage; }",
  ].join("\n"),
  "src/client/submit.ts":
    "export async function submitCsv(body, fetcher = null, timeoutMs = 1) { return [body, fetcher, timeoutMs]; }\n",
};

test("地図のとおりのファイルは通る", () => {
  expect(
    check({
      ...PORT_FILES,
      "src/client/messages.ts": 'export const MESSAGES = { reload: "再読み込み" } as const;\n',
      "src/client/api-response.ts": "export interface Finding { readonly code: string }\n",
      "src/client/navigation.tsx": [
        'import type { ReactNode } from "react";',
        'import { MESSAGES } from "./messages";',
        "export function reload() { window.location.reload(); }",
        "export function Link({ children }: { readonly children: ReactNode }) {",
        '  return <a href="/">{children}{MESSAGES.reload}</a>;',
        "}",
      ].join("\n"),
      "src/client/figures.tsx": [
        'import { Fragment } from "react";',
        'import type { Finding } from "./api-response";',
        "export function Figures({ finding }: { readonly finding: Finding }) {",
        '  return <Fragment><p className="figure">{finding.code}</p></Fragment>;',
        "}",
      ].join("\n"),
      "src/client/sector-charts.tsx": [
        '"use client";',
        'import { Fragment, useState } from "react";',
        "export function SectorCharts({ rows }: { readonly rows: readonly string[] }) {",
        "  const [open, setOpen] = useState(false);",
        '  return <Fragment><button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{rows}</button></Fragment>;',
        "}",
      ].join("\n"),
      "src/client/dashboard.tsx": [
        '"use client";',
        'import { useState } from "react";',
        'import { Figures } from "./figures";',
        'import { Link } from "./navigation";',
        'import { SectorCharts } from "./sector-charts";',
        'import { submitCsv } from "./submit";',
        "export function Dashboard() {",
        '  const [code] = useState("a");',
        "  const onChange = (file: File) => submitCsv(file);",
        '  return <main><noscript><p>x</p></noscript><input type="file" onChange={() => onChange} /><Figures finding={{ code }} /><SectorCharts rows={[code]} /><Link>x</Link></main>;',
        "}",
      ].join("\n"),
      "app/page.tsx": [
        'import { connection } from "next/server";',
        'import { Dashboard } from "../src/client/dashboard";',
        "export default async function Page() { await connection(); return <Dashboard />; }",
      ].join("\n"),
      "app/layout.tsx": [
        'import type { Metadata } from "next";',
        'import "./globals.css";',
        'export const metadata: Metadata = { title: "x" };',
      ].join("\n"),
      "app/globals.css": "body { margin: 0; }\n",
    }),
  ).toEqual([]);
});

test("今のコードにある名前（引数の action、変数の open、コメントの document、パスの src）では落ちない", () => {
  expect(
    check({
      "src/client/messages.ts": "export const MESSAGES = {};\n",
      "src/client/screen-state.ts": [
        "// The document and window are not used here; fetch is only a word in this comment.",
        "interface Action { readonly type: string }",
        "export function reduce(state: number, action: Action): number {",
        '  const open = action.type === "open";',
        '  const text = "window.localStorage and fetch in a string";',
        "  const location = { history: text.length, fetch: 1 };",
        "  return open ? state + location.history : state;",
        "}",
        "export const toggle = (open: boolean, history: number[], location: string) =>",
        "  history.map((status) => (open ? status : location.length));",
        "export const flip = (set: (next: (open: boolean) => boolean) => void) => set((open) => !open);",
        "export function read(response: Response, storage: Storage): Date | null {",
        "  return response.ok && storage.length > 0 ? null : null;",
        "}",
      ].join("\n"),
      "app/error.tsx": [
        '"use client";',
        'import { MESSAGES } from "../src/client/messages";',
        "export default function ErrorPage() { return <p>{String(MESSAGES)}</p>; }",
      ].join("\n"),
    }),
  ).toEqual([]);
});

test("見た目だけのファイルに fetch を書くと見つける", () => {
  expect(
    check({
      "src/client/figures.tsx":
        'export function Figures() { void fetch("/api/inspect"); return <p>x</p>; }\n',
    }),
  ).toEqual(["src/client/figures.tsx: global:fetch"]);
});

test("グローバルの出口を、ブラウザのものも Node のものも、書き方によらず見つける", () => {
  const cases: [string, string][] = [
    ['window.localStorage.setItem("k", "v");', "global:window.localStorage.setItem"],
    ["const w = window;", "global:window"],
    ['window["fetch"]("/x");', "global:window"],
    ["globalThis.fetch;", "global:globalThis.fetch"],
    ["document.cookie;", "global:document.cookie"],
    ['location.href = "https://example.com/";', "global:location.href"],
    ['open("https://example.com/");', "global:open"],
    ['navigator.sendBeacon("/x");', "global:navigator.sendBeacon"],
    ['new XMLHttpRequest().open("GET", "/x");', "global:XMLHttpRequest"],
    ['new WebSocket("wss://example.com/");', "global:WebSocket"],
    ["const send = { fetch };", "global:fetch"],
    ["const now = Date.now();", "global:Date.now"],
    ["setTimeout(() => {}, 1);", "global:setTimeout"],
    ['eval("1");', "global:eval"],
    ["const key = process.env.KEY;", "global:process.env.KEY"],
    ['const fs = require("node:fs");', "global:require"],
    ["const url = import.meta.url;", "global:import.meta"],
    ["function f() { const open = 1; return open; }\nopen();", "global:open"],
    // `const` belongs to its block, not to the function around it.
    ["function f() { { const fetch = 1; void fetch; } return fetch; }", "global:fetch"],
    // A `var` in a static block does not reach the code around the class.
    [
      "class Shadow { static { var fetch: unknown; void fetch; } }\nvoid [Shadow, fetch];",
      "global:fetch",
    ],
    ['fetchLater("https://example.com/");', "global:fetchLater"],
    ['navigation.navigate("https://example.com/");', "global:navigation.navigate"],
    ['console.log("x");', "global:console.log"],
    ['addEventListener("message", () => {});', "global:addEventListener"],
    // Describing the global as a type does not make it a local name.
    ["declare const fetch: () => void;\nfetch();", "global:fetch"],
  ];
  for (const [source, expected] of cases) {
    expect(check({ "src/client/precheck.ts": `${source}\nexport {};\n` }), source).toEqual([
      `src/client/precheck.ts: ${expected}`,
    ]);
  }
  // A type-only import is erased, so the name it gives is still the global when used as a value.
  const files = {
    "src/client/api-response.ts": "export interface Finding { readonly code: string }\n",
  };
  for (const source of [
    'import type { Finding as fetch } from "./api-response";\nfetch("/x");',
    'import { type Finding as fetch } from "./api-response";\nfetch("/x");',
  ]) {
    expect(check({ ...files, "src/client/format.ts": `${source}\n` }), source).toEqual([
      "src/client/format.ts: global:fetch",
    ]);
  }
});

test("グローバルの名前を書かずに、手元の値から辿る道を見つける", () => {
  const cases: [string, string[]][] = [
    ['(e) => { void e.view.fetch("https://example.com/"); }', ["property:fetch", "property:view"]],
    [
      '(e) => { void (e.view as unknown as Window).fetch("https://example.com/"); }',
      ["property:fetch", "property:view"],
    ],
    [
      '(e) => e.currentTarget.ownerDocument.defaultView?.localStorage.setItem("k", "v")',
      ["property:defaultView", "property:localStorage", "property:ownerDocument"],
    ],
    ["(e) => e.currentTarget.ownerDocument.cookie", ["property:cookie", "property:ownerDocument"]],
    ['(e) => { e.currentTarget.innerHTML = "<p>x</p>"; }', ["property:innerHTML"]],
    ['(e) => e["view"]', ["property:view"]],
    ["(e) => { const { view } = e; return view; }", ["property:view"]],
    ["({ view: w }) => w", ["property:view"]],
    ['(e) => e.constructor("return 1")', ["property:constructor"]],
  ];
  for (const [handler, expected] of cases) {
    const source = `export const F = () => <button type="button" onClick={${handler}} />;\n`;
    expect(check({ "src/client/figures.tsx": source }), handler).toEqual(
      expected.map((rule) => `src/client/figures.tsx: ${rule}`),
    );
  }
  // The row that may use the global keeps its path, and a key of an object literal is no read.
  expect(
    check({
      ...PORT_FILES,
      "src/client/storage.ts": `${PORT_FILES["src/client/storage.ts"]}\nconst s = () => window.localStorage.getItem("k");\nexport const o = { view: 1, fetch: 2, s };\n`,
    }),
  ).toEqual([]);
});

test("行が使ってよいグローバルの名前から先も、外へ出るプロパティの名前を見つける", () => {
  const format = (body: string) => check({ "src/client/format.ts": `${body}\nexport {};\n` });
  for (const body of [
    'void Date.constructor("x");',
    'void Date["constructor"];',
    'void Date["constructor" as const];',
    "void Intl.NumberFormat.constructor;",
    'void Intl.NumberFormat["constructor"];',
    'void Date["prototype"].constructor;',
    "void Date.now?.constructor;",
  ]) {
    expect(format(body), body).toEqual(["src/client/format.ts: property:constructor"]);
  }
  for (const body of ["void Date.now();", "void new Intl.NumberFormat();", 'void Date["now"]();']) {
    expect(format(body), body).toEqual([]);
  }

  // A name of the allowed path itself (`localStorage`) is no finding; the same name past it is.
  const port = (name: "storage" | "submit", body: string) => {
    const file = `src/client/${name}.ts` as const;
    return check({ ...PORT_FILES, [file]: `${PORT_FILES[file]}\n${body}\n` });
  };
  expect(port("storage", 'void window.localStorage.getItem("k");')).toEqual([]);
  for (const [name, body, expected] of [
    ["storage", "void window.confirm.constructor;", "property:constructor"],
    ["storage", 'void window.localStorage["constructor"];', "property:constructor"],
    ["submit", "void fetch.constructor;", "property:constructor"],
    // A path the row may not use is one finding, not two.
    ["storage", "void window.fetch;", "global:window.fetch"],
    ["storage", "void window.constructor;", "global:window.constructor"],
    ["storage", 'void window["localStorage"];', "global:window"],
    ["storage", 'void window["localStorage"]["constructor"];', "global:window"],
  ] as const) {
    expect(port(name, body), body).toEqual([`src/client/${name}.ts: ${expected}`]);
  }
});

test("つなぎ役が、選ばれたファイルの中身を読む呼び出しを見つける", () => {
  const dashboard = (body: string) => check({ "src/client/dashboard.tsx": `${body}\n` });
  for (const method of ["text", "arrayBuffer", "stream", "bytes"]) {
    expect(dashboard(`export const f = (file: File) => file.${method}();`), method).toEqual([
      `src/client/dashboard.tsx: property:${method}`,
    ]);
  }
  // Syntax that only concerns types is erased, so the call is the same with it.
  for (const call of [
    "file.text!()",
    "(file.text as () => Promise<string>)()",
    "(file.text satisfies () => Promise<string>)()",
    "(file.text<string>)()",
    "(file.text as unknown as () => Promise<string>)!()",
    'file["text"]!()',
    'file["text" as const]()',
    "file?.text!()",
    "(file?.text as () => Promise<string>)()",
  ]) {
    expect(dashboard(`export const f = (file: File) => ${call};`), call).toEqual([
      "src/client/dashboard.tsx: property:text",
    ]);
  }
  // The name and the size, and a property that only shares the name, are fine.
  expect(
    dashboard(
      "export const f = (file: File, notice: { text: string }) => [file.name, file.size, notice.text];",
    ),
  ).toEqual([]);
  expect(
    dashboard("export const f = (notice: { text?: string }) => String(notice.text!);"),
  ).toEqual([]);
});

test("ファイルの中身を読む呼び出しは、どのファイルでも見つける（submit.ts の response.text() を 1 回だけ通す）", () => {
  // Every file of the map; the two files of `PORTS` need their functions and come further down.
  const files = [...ROW_OF.keys()].filter((path) => !(path in PORTS));
  for (const file of ["src/client/dashboard.tsx", "src/client/figures.tsx", "app/page.tsx"]) {
    expect(files).toContain(file);
  }
  expect(files).toHaveLength(ROW_OF.size - 2);
  for (const file of files) {
    for (const method of DENIED_CALLS) {
      const source = `export const f = (file: File) => file.${method}();\n`;
      expect(check({ [file]: source }), `${file} ${method}`).toEqual([
        `${file}: property:${method}`,
      ]);
    }
    // A property that only shares the name is no call.
    const source = "export const f = (notice: { text: string }) => notice.text;\n";
    expect(check({ [file]: source }), file).toEqual([]);
  }
  const read = (method: string) =>
    `const g = (answer: { ${method}: () => unknown }) => answer.${method}();\nvoid g;\n`;
  for (const method of DENIED_CALLS) {
    expect(
      check({
        ...PORT_FILES,
        "src/client/storage.ts": `${PORT_FILES["src/client/storage.ts"]}\n${read(method)}`,
      }),
      method,
    ).toEqual([`src/client/storage.ts: property:${method}`]);
    // The submission file may not read any other value, the chosen file (`body`) included.
    expect(
      check({
        ...PORT_FILES,
        "src/client/submit.ts": `${PORT_FILES["src/client/submit.ts"]}${read(method)}`,
      }),
      method,
    ).toEqual([`src/client/submit.ts: property:${method}`]);
  }

  // What it may do is read the answer of the server function as text, once.
  const submit = (...lines: string[]) =>
    check({
      ...PORT_FILES,
      "src/client/submit.ts": [
        PORT_FILES["src/client/submit.ts"],
        "async function send(body, response) {",
        ...lines,
        "}",
        "void send;",
      ].join("\n"),
    });
  const violation = ["src/client/submit.ts: property:text"];
  expect(submit("return await response.text();")).toEqual([]);
  for (const other of ["body.text()", "response.body.text()", "body.response.text()"]) {
    expect(submit(`return await ${other};`), other).toEqual(violation);
  }
  expect(submit("return (await response).text();")).toEqual(violation);
  expect(submit("await response.text();", "await response.text();")).toEqual(violation);
  expect(submit("await response.text();", "await body.text();")).toEqual(violation);
  // With type syntax around the method it is the same call: allowed once, and it uses up the one.
  expect(submit("return await response.text!();")).toEqual([]);
  expect(submit("await response.text!();", "await response.text();")).toEqual(violation);
  expect(submit("await response.text();", "await (response.text as Read)();")).toEqual(violation);
  expect(submit("return await body.text!();")).toEqual(violation);
  expect(submit("return await (<Read>body.text)();")).toEqual(violation);
  // Around the value, it is not the one way of writing that is allowed.
  expect(submit("return await response!.text();")).toEqual(violation);
});

test("使ってよい API は、地図の行ごとに違う", () => {
  const source = [
    "const a = () => window.localStorage;",
    'const b = () => window.confirm("x");',
    "const c = () => new Date().toISOString();",
    "const d = () => window.location.reload();",
    'const e = () => new Intl.NumberFormat("ja-JP");',
  ].join("\n");
  expect(
    check({
      ...PORT_FILES,
      "src/client/storage.ts": `${PORT_FILES["src/client/storage.ts"]}\n${source}`,
    }),
  ).toEqual([
    "src/client/storage.ts: global:Intl.NumberFormat",
    "src/client/storage.ts: global:window.location.reload",
  ]);
  expect(check({ "src/client/sectors.ts": source })).toEqual([
    "src/client/sectors.ts: global:window.confirm",
    "src/client/sectors.ts: global:window.localStorage",
    "src/client/sectors.ts: global:window.location.reload",
  ]);
});

test("サーバー側で動く部品が、サーバー側の出口を使うと見つける", () => {
  expect(
    check({
      "app/page.tsx": [
        'import { headers } from "next/headers";',
        'import { readFileSync } from "node:fs";',
        "export default async function Page() {",
        '  const response = await fetch(process.env.TARGET ?? "");',
        "  return <p>{String(headers)}{String(readFileSync)}{response.status}</p>;",
        "}",
      ].join("\n"),
    }),
  ).toEqual([
    "app/page.tsx: global:fetch",
    "app/page.tsx: global:process.env.TARGET",
    "app/page.tsx: import:next/headers",
    "app/page.tsx: import:node:fs",
  ]);
});

test("許していない import を、書き方によらず見つける", () => {
  const files = {
    "src/client/api-response.ts": "export const MAX = 1;\nexport type Finding = string;\n",
    "src/client/messages.ts": "export const MESSAGES = {};\n",
  };
  const cases: [string, string][] = [
    ['import { MESSAGES } from "./messages";', "import:./messages"],
    ['import * as messages from "./messages";', "import:./messages"],
    ['export { MESSAGES } from "./messages";', "import:./messages"],
    ['export * from "./messages";', "import:./messages"],
    ['const load = () => import("./messages");', "import:./messages"],
    ['import "./messages";', "import:./messages"],
    ['import { MESSAGES } from "./messages.js";', "import:./messages.js"],
    // A value where the map allows only the type.
    ['import { MAX } from "./api-response";', "import:./api-response"],
    ['import { type Finding, MAX } from "./api-response";', "import:./api-response"],
    ['import { render } from "react-dom";', "import:react-dom"],
    ['import { jsx } from "react/jsx-runtime";', "import:react/jsx-runtime"],
    ['import { readFileSync } from "node:fs";', "import:node:fs"],
    ["const load = (name: string) => import(name);", "import:(not a plain string)"],
    ['import { x } from "./missing";', "import:./missing (unresolved)"],
    ['export type M = import("./messages").M;', "import:./messages"],
  ];
  for (const [source, expected] of cases) {
    expect(check({ ...files, "src/client/format.ts": `${source}\n` }), source).toEqual([
      `src/client/format.ts: ${expected}`,
    ]);
  }
  // The type alone is allowed.
  for (const source of [
    'import type { Finding } from "./api-response";',
    'import { type Finding } from "./api-response";',
    'export type { Finding } from "./api-response";',
    'export type Local = import("./api-response").Finding;',
  ]) {
    expect(check({ ...files, "src/client/format.ts": `${source}\n` }), source).toEqual([]);
  }
  // A package is matched by its whole name, also in a row that may import `react`.
  for (const name of ["react-dom", "react/jsx-runtime"]) {
    expect(
      check({ "src/client/figures.tsx": `import { x } from "${name}";\nexport const f = x;\n` }),
    ).toEqual([`src/client/figures.tsx: import:${name}`]);
  }
  // `navigation` is for `footer.tsx` alone, not for the other files of its row.
  const navigation = { "src/client/navigation.tsx": "export const Link = () => null;\n" };
  const useLink = 'import { Link } from "./navigation";\nexport const f = Link;\n';
  expect(check({ ...navigation, "src/client/footer.tsx": useLink })).toEqual([]);
  expect(check({ ...navigation, "src/client/messages.ts": useLink })).toEqual([
    "src/client/messages.ts: import:./navigation",
  ]);
  // Only the two style sheets of the map count as CSS.
  expect(check({ "app/layout.tsx": 'import "./other.css";\n', "app/other.css": "" })).toEqual([
    "app/layout.tsx: import:./other.css",
    "app/other.css: unmapped",
  ]);
});

test("見た目だけの部品は、画面側のどのファイルからも値を読み込めない（型だけは通る）", () => {
  const views = VIEW_ROW.files.map((file) => `src/client/${file}`);
  expect(views).toEqual([
    "src/client/sector-charts.tsx",
    "src/client/history-chart.tsx",
    "src/client/figures.tsx",
    "src/client/notice-band.tsx",
  ]);
  // Every other file of `src/client/` in the map, with one value and one type to read. The file
  // only tests read has a rule of its own (`test-only:`), with a test further down.
  const targets = [...ROW_OF.keys()].filter(
    (path) =>
      path.startsWith("src/client/") && !(path in PORTS) && path !== "src/client/test-data.ts",
  );
  const names = targets.map((path) => path.replace(/^src\/client\/|\.tsx?$/g, ""));
  for (const name of [
    ...["messages", "sectors", "format", "result-view", "history", "screen-state", "api-response"],
    ...["precheck", "navigation", "footer", "dashboard", "render-failed"],
    ...["sector-charts", "history-chart", "figures", "notice-band"],
  ]) {
    expect(names).toContain(name);
  }
  const files: Record<string, string> = { ...PORT_FILES };
  for (const path of targets) files[path] = "export const x = 1;\nexport type T = number;\n";
  expect(check(files)).toEqual([]);
  for (const view of views) {
    for (const name of [...names, "storage", "submit"]) {
      if (view === `src/client/${name}.tsx`) continue;
      const rule = `${view}: import:./${name}`;
      for (const source of [
        `import { x } from "./${name}";\nexport const f = x;\n`,
        `import { type T, x } from "./${name}";\nexport const f = (t: T) => [t, x];\n`,
        `import * as all from "./${name}";\nexport const f = all;\n`,
        `export { x } from "./${name}";\n`,
      ]) {
        // The two files of `PORTS` add findings of their own to some of these ways of writing.
        expect(check({ ...files, [view]: source }), `${view} ${source}`).toContain(rule);
      }
      expect(
        check({ ...files, [view]: `import { x } from "./${name}";\nexport const f = x;\n` }),
        `${view} ${name}`,
      ).toEqual([rule]);
      // The type alone is allowed, from every file.
      for (const source of [
        `import type { T } from "./${name}";\nexport const f = (t: T) => t;\n`,
        `import { type T } from "./${name}";\nexport const f = (t: T) => t;\n`,
      ]) {
        expect(check({ ...files, [view]: source }), `${view} ${source}`).toEqual([]);
      }
    }
    // No package but `react`, by any of the names the other rows read.
    for (const name of ["next", "next/link", "next/navigation", "next/server", "next/headers"]) {
      const source = `import { x } from "${name}";\nexport const f = x;\n`;
      expect(check({ ...files, [view]: source }), `${view} ${name}`).toEqual([
        `${view}: import:${name}`,
      ]);
    }
  }
});

test("リンクの要素と、一覧に無い要素を見つける", () => {
  expect(
    check({
      "src/client/figures.tsx":
        'export function Figures() { return <p><a href="https://example.com/">x</a></p>; }\n',
    }),
  ).toEqual(["src/client/figures.tsx: attribute:href", "src/client/figures.tsx: element:a"]);
  for (const element of ["script", "iframe", "form", "img", "link", "object", "noscript"]) {
    expect(
      check({ "src/client/figures.tsx": `export const F = () => <${element}></${element}>;\n` }),
    ).toEqual([`src/client/figures.tsx: element:${element}`]);
  }
});

test("noscript と input を書けるのは dashboard.tsx だけ", () => {
  const source = 'export const F = () => <p><noscript>x</noscript><input type="file" /></p>;\n';
  expect(check({ "src/client/dashboard.tsx": source })).toEqual([]);
  for (const file of [
    ...["src/client/figures.tsx", "src/client/notice-band.tsx", "src/client/sector-charts.tsx"],
    ...["src/client/navigation.tsx", "src/client/footer.tsx", "src/client/render-failed.tsx"],
    ...["app/page.tsx", "app/layout.tsx", "app/not-found.tsx", "app/error.tsx"],
  ]) {
    expect(check({ [file]: source }), file).toEqual([
      `${file}: element:input`,
      `${file}: element:noscript`,
    ]);
  }
  // `dashboard.tsx` gets these two and nothing else: no link, and no other element.
  expect(
    check({ "src/client/dashboard.tsx": "export const F = () => <a><form /></a>;\n" }),
  ).toEqual(["src/client/dashboard.tsx: element:a", "src/client/dashboard.tsx: element:form"]);
});

test("要素名を変数やメンバーで書いた JSX を見つける（部品として書けるのは、import・関数・クラス・引数だけ）", () => {
  const view = (body: string) => check({ "src/client/figures.tsx": `${body}\n` });
  const at = (rule: string) => `src/client/figures.tsx: ${rule}`;
  for (const body of [
    'const Tag = "style";\nexport const F = () => <Tag>x</Tag>;',
    "let Tag = () => null;\nexport const F = () => <Tag />;",
    'export const F = () => { const Tag = "script"; return <Tag />; };',
    'export const F = ({ Tag = "iframe" }) => <Tag />;',
    'function Tag() { return null; }\nexport const F = () => { const Tag = "img"; return <Tag />; };',
    'import type { Finding as Tag } from "./api-response";\nexport const F = () => <Tag />;',
  ]) {
    expect(
      check({
        "src/client/api-response.ts": "export interface Finding { readonly code: string }\n",
        "src/client/figures.tsx": `${body}\n`,
      }),
      body,
    ).toEqual([at("element:(variable)")]);
  }
  expect(
    view('const tags = { T: "object" } as const;\nexport const F = () => <tags.T />;'),
  ).toEqual([at("element:(member)")]);
  // Components written as a function, a class or a parameter are fine.
  expect(
    view(
      [
        "function A() { return null; }",
        "const B = () => null;",
        "const C = function () { return null; };",
        "class D { render() { return null; } }",
        "export const F = ({ E }: { E: () => null }) => <p><A /><B /><C /><D /><E /></p>;",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("見張る属性（dangerouslySetInnerHTML、style、ref、href、src など）と、属性の展開を見つける", () => {
  const cases: [string, string][] = [
    ['<p dangerouslySetInnerHTML={{ __html: "x" }} />', "attribute:dangerouslySetInnerHTML"],
    ['<p style={{ color: "red" }} />', "attribute:style"],
    ["<p ref={(node) => void node} />", "attribute:ref"],
    ['<p href="/x" />', "attribute:href"],
    ['<button type="button" src="/x" />', "attribute:src"],
    ['<svg xlink:href="/x" />', "attribute:href"],
    ['<p srcSet="https://example.com/x.png 1x" />', "attribute:srcSet"],
    ['<p srcDoc="<p>x</p>" />', "attribute:srcDoc"],
    ['<p action="https://example.com/" />', "attribute:action"],
    ['<button type="button" formAction="https://example.com/" />', "attribute:formAction"],
    ['<p data="https://example.com/x" />', "attribute:data"],
    ['<p httpEquiv="refresh" />', "attribute:httpEquiv"],
    ['<p xlinkHref="/x" />', "attribute:xlinkHref"],
    ['<Part poster="/x" />', "attribute:poster"],
    ['<Part style={{ color: "red" }} />', "attribute:style"],
    ['<p {...{ href: "/x" }} />', `attribute:${SPREAD}`],
  ];
  for (const [jsx, expected] of cases) {
    const source = `const Part = (props: object) => <p>{String(props)}</p>;\nexport const F = () => ${jsx};\n`;
    expect(check({ "src/client/figures.tsx": source }), jsx).toEqual([
      `src/client/figures.tsx: ${expected}`,
    ]);
  }
  // A local name `src` and the `src` in a path are not the attribute.
  expect(
    check({
      "src/client/messages.ts": "export const MESSAGES = {};\n",
      "app/error.tsx":
        'import { MESSAGES } from "../src/client/messages";\nconst src = String(MESSAGES);\nexport default () => <p>{src}</p>;\n',
    }),
  ).toEqual([]);
});

test("テスト以外のファイルが、保存先や通信の関数を渡して呼ぶと見つける", () => {
  const dashboard = (body: string) =>
    check({
      ...PORT_FILES,
      "src/client/dashboard.tsx": [
        'import { clearResults as clear, saveResult } from "./storage";',
        'import { submitCsv } from "./submit";',
        body,
      ].join("\n"),
    });
  const at = (rule: string) => `src/client/dashboard.tsx: ${rule}`;
  expect(dashboard("export const f = (file: File) => submitCsv(file);")).toEqual([]);
  expect(dashboard("export const f = (file: File, fake: never) => submitCsv(file, fake);")).toEqual(
    [at("port:submitCsv(fetcher)")],
  );
  expect(
    dashboard("export const f = (file: File) => submitCsv(file, (url, init) => fetch(url, init));"),
  ).toEqual([at("global:fetch"), at("port:submitCsv(fetcher)")]);
  expect(dashboard("export const f = (answer: never) => [saveResult(answer), clear()];")).toEqual(
    [],
  );
  expect(
    dashboard("export const f = (answer: never, fake: never) => saveResult(answer, fake);"),
  ).toEqual([at("port:saveResult(storage)")]);
  expect(dashboard("export const f = (fake: never) => clear(fake);")).toEqual([
    at("port:clearResults(storage)"),
  ]);
  expect(dashboard("export const f = (args: never[]) => submitCsv(...args);")).toEqual([
    at("port:submitCsv(fetcher)"),
  ]);
  // Handing the function on would let another place fill the port.
  expect(dashboard("export const f = saveResult;")).toEqual([
    at("port:saveResult (not a direct call)"),
  ]);
  expect(dashboard("export const f = (fake: never) => submitCsv.call(null, fake, fake);")).toEqual([
    at("port:submitCsv (not a direct call)"),
  ]);
  expect(
    check({
      ...PORT_FILES,
      "src/client/dashboard.tsx":
        'import * as storage from "./storage";\nexport const f = storage;\n',
    }),
  ).toEqual([at("port:(not a named import)")]);
});

test("保存と送信の関数の形が、テストの中の表と違うと落ちる", () => {
  expect(
    check({
      ...PORT_FILES,
      "src/client/storage.ts": `${PORT_FILES["src/client/storage.ts"]}\nexport const exportResults = (storage, target) => [storage, target];\n`,
      "src/client/submit.ts": "export async function submitCsv(body, timeoutMs, fetcher) {}\n",
    }),
  ).toEqual([
    "src/client/storage.ts: port-table:exportResults",
    "src/client/submit.ts: port-table:submitCsv",
  ]);
});

test("react と next/server から読み込める値は、行ごとに名前で決まっている（hook、createElement、after）", () => {
  expect(
    check({
      "src/client/figures.tsx":
        'import { Fragment, useEffect, useState } from "react";\nexport const F = () => <Fragment>{String([useEffect, useState])}</Fragment>;\n',
    }),
  ).toEqual(["src/client/figures.tsx: react:useEffect", "src/client/figures.tsx: react:useState"]);
  // Of the parts that only draw, `sector-charts.tsx` and `history-chart.tsx` alone may read a
  // hook, and `useState` alone.
  const hooks =
    'import { Fragment, useEffect, useId, useReducer, useRef, useState } from "react";\nexport const F = () => <Fragment>{String([useEffect, useId, useReducer, useRef, useState])}</Fragment>;\n';
  const others = ["useEffect", "useId", "useReducer", "useRef"];
  for (const file of ["src/client/sector-charts.tsx", "src/client/history-chart.tsx"]) {
    expect(check({ [file]: hooks }), file).toEqual(others.map((name) => `${file}: react:${name}`));
  }
  for (const file of ["src/client/figures.tsx", "src/client/notice-band.tsx"]) {
    expect(check({ [file]: hooks }), file).toEqual(
      [...others, "useState"].map((name) => `${file}: react:${name}`),
    );
  }
  expect(
    check({
      "src/client/navigation.tsx":
        'import { useState } from "react";\nexport const f = useState;\n',
    }),
  ).toEqual(["src/client/navigation.tsx: react:useState"]);
  expect(
    check({
      "src/client/figures.tsx":
        'import * as React from "react";\nexport const F = () => String(React);\n',
    }),
  ).toEqual(["src/client/figures.tsx: react:*"]);
  expect(
    check({
      "src/client/figures.tsx":
        'import React from "react";\nexport const F = () => String(React);\n',
    }),
  ).toEqual(["src/client/figures.tsx: react:*"]);
  // Building an element without JSX would get around the lists of elements and attributes.
  for (const name of ["createElement", "cloneElement", "createFactory", "isValidElement", "lazy"]) {
    for (const file of ["src/client/figures.tsx", "src/client/dashboard.tsx"]) {
      const source = `import { ${name} } from "react";\nexport const f = ${name};\n`;
      expect(check({ [file]: source }), `${file} ${name}`).toEqual([`${file}: react:${name}`]);
    }
  }
  expect(
    check({
      "src/client/dashboard.tsx":
        'import { type ChangeEvent, useEffect, useId, useReducer, useRef, useState } from "react";\nexport const f = [useEffect, useId, useReducer, useRef, useState];\nexport type E = ChangeEvent;\n',
    }),
  ).toEqual([]);
  for (const name of ["after", "NextResponse"]) {
    const source = `import { ${name} } from "next/server";\nexport const f = ${name};\n`;
    expect(check({ "app/page.tsx": source }), name).toEqual([`app/page.tsx: next/server:${name}`]);
  }
});

test("biome-ignore は、どこに書いても拾い、一覧に無いものは落とす", () => {
  const allowed = "// biome-ignore lint/suspicious/noArrayIndexKey: synthetic\n";
  const other = "// biome-ignore lint/suspicious/noConsole: synthetic\n";
  // The list for the real files is empty: not even the one that used to be allowed passes (#367).
  expect(BIOME_IGNORE_ALLOWED).toEqual([]);
  expect(check({ "src/client/dashboard.tsx": `${allowed}export {};\n` })).toEqual([
    "src/client/dashboard.tsx: biome-ignore:lint/suspicious/noArrayIndexKey",
  ]);
  // With an entry in the list, that file may have the comment as often as listed, and no more.
  const listed = [
    { file: "src/client/dashboard.tsx", rule: "lint/suspicious/noArrayIndexKey", count: 1 },
  ];
  expect(check({ "src/client/dashboard.tsx": `${allowed}export {};\n` }, listed)).toEqual([]);
  expect(check({ "src/client/dashboard.tsx": `${allowed}${allowed}export {};\n` }, listed)).toEqual(
    ["src/client/dashboard.tsx: biome-ignore:lint/suspicious/noArrayIndexKey"],
  );
  expect(check({ "src/client/format.ts": `${allowed}export {};\n` }, listed)).toEqual([
    "src/client/format.ts: biome-ignore:lint/suspicious/noArrayIndexKey",
  ]);
  expect(check({ "src/client/dashboard.tsx": `${other}export {};\n` })).toEqual([
    "src/client/dashboard.tsx: biome-ignore:lint/suspicious/noConsole",
  ]);
  expect(check({ "src/client/format.ts": `${allowed}export {};\n` })).toEqual([
    "src/client/format.ts: biome-ignore:lint/suspicious/noArrayIndexKey",
  ]);
  expect(
    check({ "src/client/format.ts": "/* biome-ignore-all lint: synthetic */\nexport {};\n" }),
  ).toEqual(["src/client/format.ts: biome-ignore:lint"]);
  expect(
    check({ "src/client/figures.tsx": "export const F = () => <p>{/* biome-ignore */}</p>;\n" }),
  ).toEqual(["src/client/figures.tsx: biome-ignore:(no rule)"]);
});

test("テスト以外のファイルが、テストとテスト専用のファイルを読み込むと見つける", () => {
  const files = {
    "src/client/test-data.ts": 'export const stockMaster = { source: "合成データ" };\n',
    "src/client/format.test.ts": "export const helper = 1;\n",
  };
  expect(
    check({ ...files, "src/client/dashboard.tsx": 'import { stockMaster } from "./test-data";\n' }),
  ).toEqual(["src/client/dashboard.tsx: test-only:./test-data"]);
  expect(
    check({ ...files, "src/client/format.ts": 'import type { helper } from "./format.test";\n' }),
  ).toEqual(["src/client/format.ts: test-only:./format.test"]);
  // Tests themselves may read them, and are not checked against the map.
  expect(
    check({
      ...files,
      "src/client/storage.test.ts": 'import { stockMaster } from "./test-data";\n',
    }),
  ).toEqual([]);
});

test("地図に無いファイルが増えると落ちる（歩く外でも、import で辿れるなら見る）", () => {
  expect(check({ "src/client/new-part.tsx": "export const NewPart = () => <p>x</p>;\n" })).toEqual([
    "src/client/new-part.tsx: unmapped",
  ]);
  expect(
    check({
      "app/about/page.tsx": "export default () => <p>x</p>;\n",
      "app/api/extra/route.ts": "export const GET = () => new Response();\n",
      "app/extra.js": "export {};\n",
      "app/extra.css": "",
    }),
  ).toEqual([
    "app/about/page.tsx: unmapped",
    "app/api/extra/route.ts: unmapped",
    "app/extra.css: unmapped",
    "app/extra.js: unmapped",
  ]);
  expect(
    check({
      "src/client/format.ts":
        'import { helper } from "../shared/helper";\nexport const f = helper;\n',
      "src/shared/helper.ts": 'export { deep as helper } from "./deep";\n',
      "src/shared/deep/index.ts": 'export const deep = () => fetch("/x");\n',
    }),
  ).toEqual([
    "src/client/format.ts: import:../shared/helper",
    "src/shared/deep/index.ts: unmapped",
    "src/shared/helper.ts: unmapped",
  ]);
});

test("読めないファイル、決めていない指示、型だけでない TypeScript の書き方は落とす", () => {
  expect(check({ "src/client/format.ts": "export const = ;\n" })).toEqual([
    "src/client/format.ts: parse",
  ]);
  expect(
    check({ "src/client/format.ts": 'export async function f() { "use server"; return 1; }\n' }),
  ).toEqual(["src/client/format.ts: directive:use server"]);
  expect(check({ "src/client/format.ts": "export enum Kind { A }\n" })).toEqual([
    "src/client/format.ts: syntax:TSEnumDeclaration",
  ]);
});

test("既知の例外は、一覧に無い違反でも、一覧にあるのに無い違反でも、数が違っても落ちる", () => {
  const known = [{ file: "src/client/dashboard.tsx", rule: "global:fetch", count: 1 }];
  expect(compareWithKnown(["src/client/dashboard.tsx: global:fetch"], known)).toEqual([]);
  expect(
    compareWithKnown(
      ["src/client/dashboard.tsx: global:fetch", "src/client/figures.tsx: global:fetch (×2)"],
      known,
    ),
  ).toEqual(["src/client/figures.tsx: global:fetch (×2)"]);
  expect(compareWithKnown([], known)).toEqual([
    "src/client/dashboard.tsx: global:fetch (listed as a known exception, but not found)",
  ]);
  // A file that is listed cannot collect more of the same violation.
  const twice = check({
    "src/client/dashboard.tsx":
      'export const a = () => fetch("/api/inspect");\nexport const b = () => fetch("https://example.com/");\n',
  });
  expect(twice).toEqual(["src/client/dashboard.tsx: global:fetch (×2)"]);
  expect(compareWithKnown(twice, known)).toEqual([
    "src/client/dashboard.tsx: global:fetch (found 2 times, listed with 1)",
  ]);
  expect(
    compareWithKnown(twice, [{ file: "src/client/dashboard.tsx", rule: "global:fetch", count: 3 }]),
  ).toEqual(["src/client/dashboard.tsx: global:fetch (found 2 times, listed with 3)"]);
});

test("直下の一覧に無い名前（Next.js が拾うほかの置き場）を見つける", () => {
  const entry = (name: string, isFile = true) => ({ name, isFile });
  const web = [
    ...[entry("app", false), entry("src", false), entry("next.config.ts"), entry(".next", false)],
    ...[entry("pages", false), entry("instrumentation.ts"), entry("instrumentation-client.ts")],
    ...[entry("middleware.ts"), entry("mdx-components.tsx"), entry("leak.test.ts")],
  ];
  expect(unexpectedEntries(web, WEB_TOP_LEVEL, false)).toEqual([
    "instrumentation-client.ts",
    "instrumentation.ts",
    "leak.test.ts",
    "mdx-components.tsx",
    "middleware.ts",
    "pages",
  ]);
  const src = [
    ...[entry("client", false), entry("server", false), entry("import-boundary.test.ts")],
    ...[entry("pages", false), entry("app", false), entry("instrumentation.ts")],
    entry("pages.test.ts", false),
  ];
  expect(unexpectedEntries(src, SRC_TOP_LEVEL, true)).toEqual([
    "app",
    "instrumentation.ts",
    "pages",
    "pages.test.ts",
  ]);
});
