import { expect, test } from "vitest";
import { COMMON_HEADERS, pageContentSecurityPolicy } from "../src/server/security-headers";
import {
  checkNonceRotation,
  checkPageResponse,
  EXPECTED_COMMON_HEADERS,
  scriptNonceOf,
  scriptNonces,
  TARGETS,
} from "./check-built-page.mjs";

// Synthetic values only: the nonces and the markup below are made up for these tests.
const nonce = "c3ludGhldGljLW5vbmNlLTAwMQ==";
const otherNonce = "c3ludGhldGljLW5vbmNlLTAwMg==";
const policy = pageContentSecurityPolicy(nonce, false);
const headers = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex, nofollow",
  "content-security-policy": policy,
};

function page(scripts: string): string {
  return `<!DOCTYPE html><html lang="ja"><head><meta charSet="utf-8"/>${scripts}</head><body><main>合成の画面</main></body></html>`;
}

const html = page(
  `<script src="/_next/static/chunks/synthetic-a.js" async="" nonce="${nonce}"></script>` +
    `<script src="/_next/static/chunks/synthetic-b.js" noModule="" nonce="${nonce}"></script>` +
    `<script nonce="${nonce}" id="_R_">self.__synthetic=1</script>`,
);

function check(response: Partial<Parameters<typeof checkPageResponse>[0]>, status = 200) {
  return checkPageResponse({ status: 200, headers, html, ...response }, { status });
}

test("すべての script に応答の nonce が付き、ヘッダーがそろっていれば、問題は無い", () => {
  expect(check({})).toEqual([]);
  expect(check({ status: 404 }, 404)).toEqual([]);
});

test("script の 1 つに nonce が無ければ、失敗として検出する", () => {
  const broken = page(
    `<script src="/_next/static/chunks/synthetic-a.js" async="" nonce="${nonce}"></script>` +
      `<script src="/_next/static/chunks/synthetic-b.js" async=""></script>`,
  );
  expect(check({ html: broken })).toEqual(["script_nonce_missing"]);
});

test("どの script にも nonce が無い（要求の前に描いたページ）なら、失敗として検出する", () => {
  const prerendered = page(
    `<script src="/_next/static/chunks/synthetic-a.js" async=""></script><script>self.__synthetic=1</script>`,
  );
  expect(check({ html: prerendered })).toEqual(["script_nonce_missing"]);
});

test("nonce が空の script は、nonce が無いものとして検出する", () => {
  expect(check({ html: page(`<script nonce="">self.__synthetic=1</script>`) })).toEqual([
    "script_nonce_missing",
  ]);
  expect(check({ html: page(`<script nonce>self.__synthetic=1</script>`) })).toEqual([
    "script_nonce_missing",
  ]);
});

test("script の nonce が応答ヘッダーの nonce と食い違えば、失敗として検出する", () => {
  const stale = page(
    `<script src="/_next/static/chunks/synthetic-a.js" async="" nonce="${nonce}"></script>` +
      `<script nonce="${otherNonce}">self.__synthetic=1</script>`,
  );
  expect(check({ html: stale })).toEqual(["script_nonce_mismatch"]);
});

test("script が 1 つも無い HTML は、失敗として検出する", () => {
  expect(check({ html: page("") })).toEqual(["script_none"]);
});

test("Content-Security-Policy が無ければ、失敗として検出する", () => {
  const { "content-security-policy": _removed, ...rest } = headers;
  expect(check({ headers: rest })).toEqual(["csp_missing"]);
  expect(check({ headers: { ...headers, "content-security-policy": " " } })).toEqual([
    "csp_missing",
  ]);
});

test.each([
  ["script-src に nonce が無い", "default-src 'self'; script-src 'self' 'strict-dynamic'"],
  ["script-src が無い", `default-src 'self'; style-src 'self' 'nonce-${nonce}'`],
  ["API 用の値", "default-src 'none'; frame-ancestors 'none'"],
  [
    "nonce が 2 つある",
    `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'nonce-${otherNonce}'`,
  ],
])("CSP の %s ときは、失敗として検出する", (_name, value) => {
  expect(check({ headers: { ...headers, "content-security-policy": value } })).toEqual([
    "csp_script_nonce_missing",
  ]);
});

test("CSP に 'unsafe-eval' や 'unsafe-inline' が入っていれば、失敗として検出する", () => {
  // The development policy is what a build with the environment check inverted would send.
  const development = pageContentSecurityPolicy(nonce, true);
  expect(check({ headers: { ...headers, "content-security-policy": development } })).toEqual([
    "csp_unsafe_eval",
    "csp_unsafe_inline",
  ]);
  expect(
    check({
      headers: { ...headers, "content-security-policy": `${policy}; img-src 'unsafe-inline'` },
    }),
  ).toEqual(["csp_unsafe_inline"]);
});

test.each(EXPECTED_COMMON_HEADERS)(
  "共通のヘッダー $key が無い・値が違うときは、失敗として検出する",
  ({ key }) => {
    const { [key as keyof typeof headers]: _removed, ...rest } = headers;
    expect(check({ headers: rest })).toEqual([`header_${key}_unexpected`]);
    expect(check({ headers: { ...headers, [key]: "synthetic-other-value" } })).toEqual([
      `header_${key}_unexpected`,
    ]);
  },
);

test("状態が期待と違えば、失敗として検出する", () => {
  expect(check({ status: 500 })).toEqual(["status_unexpected"]);
  expect(check({ status: 200 }, 404)).toEqual(["status_unexpected"]);
});

test("問題が重なっていれば、すべて返す", () => {
  expect(
    checkPageResponse(
      { status: 500, headers: {}, html: page("<script>self.__synthetic=1</script>") },
      { status: 200 },
    ),
  ).toEqual([
    "status_unexpected",
    "header_x-content-type-options_unexpected",
    "header_referrer-policy_unexpected",
    "header_x-frame-options_unexpected",
    "header_x-robots-tag_unexpected",
    "csp_missing",
    "script_nonce_missing",
  ]);
});

test("検査が見る共通のヘッダーは、アプリが付けるもの（COMMON_HEADERS）と同じ", () => {
  expect(EXPECTED_COMMON_HEADERS).toEqual(
    COMMON_HEADERS.map(({ key, value }) => ({ key: key.toLowerCase(), value })),
  );
});

test("scriptNonceOf は、script-src の nonce だけを読む", () => {
  expect(scriptNonceOf(policy)).toBe(nonce);
  expect(scriptNonceOf(`SCRIPT-SRC 'nonce-${nonce}'`)).toBe(nonce);
  expect(scriptNonceOf(`style-src 'nonce-${nonce}'`)).toBeNull();
  expect(scriptNonceOf("script-src 'nonce-'")).toBeNull();
  expect(scriptNonceOf("")).toBeNull();
});

test("script-src が 2 つあるときは、nonce が無いものとして検出する", () => {
  // A browser uses the first directive only, so a nonce in a later one does not count.
  expect(scriptNonceOf(`script-src 'self'; script-src 'nonce-${nonce}'`)).toBeNull();
  expect(scriptNonceOf(`script-src 'nonce-${nonce}'; script-src 'self'`)).toBeNull();
  expect(
    check({
      headers: {
        ...headers,
        "content-security-policy": `script-src 'self'; script-src 'nonce-${nonce}'`,
      },
    }),
  ).toEqual(["csp_script_nonce_missing"]);
});

test("'unsafe-eval' と 'unsafe-inline' は、大文字で書かれていても検出する", () => {
  expect(
    check({
      headers: {
        ...headers,
        "content-security-policy": `script-src 'nonce-${nonce}' 'UNSAFE-INLINE' 'Unsafe-Eval'`,
      },
    }),
  ).toEqual(["csp_unsafe_eval", "csp_unsafe_inline"]);
});

test("取得する対象は、ページ（200）と存在しない path（404）の 2 つ", () => {
  expect(TARGETS.map(({ label, status }) => ({ label, status }))).toEqual([
    { label: "page", status: 200 },
    { label: "not_found", status: 404 },
  ]);
  expect(TARGETS[0]?.path).toBe("/");
  expect(TARGETS[1]?.path).toMatch(/^\/[a-z-]+$/);
  expect(TARGETS[1]?.path).not.toBe("/");
});

test("scriptNonces は、書き方の違う script の開始タグを読む", () => {
  expect(
    scriptNonces(
      `<SCRIPT NONCE='${nonce}'></SCRIPT>` +
        `<script nonce=${nonce}></script>` +
        `<script\n  data-note="a > b"\n  nonce="${nonce}"\n></script>` +
        `<script data-nonce="${otherNonce}"></script>` +
        `<script nonce="${nonce}" nonce="${otherNonce}"></script>` +
        `<script/>`,
    ),
  ).toEqual([nonce, nonce, nonce, null, nonce, null]);
});

test("scriptNonces は、コメントと script の中身に書かれたタグを数えない", () => {
  expect(
    scriptNonces(
      `<!-- <script></script> -->` +
        `<script nonce="${nonce}">const text = "<script>"; const other = '<script nonce="x">';</script>` +
        `<scripted></scripted><p>script</p>`,
    ),
  ).toEqual([nonce]);
});

test("scriptNonces は、名前が続くだけの終わりのタグでは script を終わらせない", () => {
  const quoted = `<script nonce="${nonce}">"</scriptx><script>"</script >`;
  expect(scriptNonces(quoted)).toEqual([nonce]);
  expect(scriptNonces(`${quoted}<script>x</script>`)).toEqual([nonce, null]);
});

test("scriptNonces は、すぐ閉じる形のコメントの後ろにある script を数える", () => {
  expect(scriptNonces("<!--><script>x</script><p>-->")).toEqual([null]);
  expect(scriptNonces("<!---><script>x</script> -->")).toEqual([null]);
  expect(scriptNonces("<!-- a --!><script>x</script> -->")).toEqual([null]);
  expect(scriptNonces(`<!----><script nonce="${nonce}"></script>`)).toEqual([nonce]);
  expect(scriptNonces("<!-- a --!> <!-- <script></script> -->")).toEqual([]);
});

test("scriptNonces は、閉じていない script の開始タグを nonce の無いものとして数える", () => {
  expect(scriptNonces(`<script nonce="${nonce}`)).toEqual([null]);
  expect(
    check({ html: `${page(`<script nonce="${nonce}"></script>`)}<script nonce="${nonce}` }),
  ).toEqual(["script_nonce_missing"]);
});

test("2 回の応答で nonce が同じなら、失敗として検出する", () => {
  expect(checkNonceRotation([policy, pageContentSecurityPolicy(otherNonce, false)])).toEqual([]);
  expect(checkNonceRotation([policy, policy])).toEqual(["nonce_reused"]);
  // A missing policy is already reported by checkPageResponse.
  expect(checkNonceRotation([policy, undefined])).toEqual([]);
});
