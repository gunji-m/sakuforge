/**
 * The headers and the robots meta every response must carry (docs/design.md 7.1, #251). These read
 * the real configuration, so removing a line from next.config.ts or app/layout.tsx fails here.
 */
import { PHASE_PRODUCTION_SERVER } from "next/constants";
import { expect, test, vi } from "vitest";
import { metadata } from "../../app/layout";
import NotFound from "../../app/not-found";
import Page from "../../app/page";
import configFor from "../../next.config";
import { Dashboard } from "../client/dashboard";
import { API_CONTENT_SECURITY_POLICY, COMMON_HEADERS } from "./security-headers";

// `connection()` is replaced by a promise the tests settle by hand, to see that a page waits for it.
const pending = vi.hoisted(() => ({ calls: 0, settle: [] as (() => void)[] }));
vi.mock("next/server", () => ({
  connection: () => {
    pending.calls += 1;
    return new Promise<void>((settle) => {
      pending.settle.push(settle);
    });
  },
}));

const nextConfig = configFor(PHASE_PRODUCTION_SERVER);

test("すべての応答に、共通の 4 つのヘッダー（X-Robots-Tag を含む）を付ける", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  const all = rules.find((rule) => rule.source === "/:path*");
  expect(all?.headers).toEqual([...COMMON_HEADERS]);
  expect(all?.headers).toContainEqual({ key: "X-Robots-Tag", value: "noindex, nofollow" });
});

test("X-Powered-By を付けない", () => {
  expect(nextConfig.poweredByHeader).toBe(false);
});

test("ページに robots の meta（noindex, nofollow）を入れる", () => {
  expect(metadata.robots).toEqual({ index: false, follow: false });
});

test("検査 API と /api/ の下のすべての応答に、何も読み込ませない CSP を付ける", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  const api = rules.find((rule) => rule.source === "/api/:path*");
  expect(api?.headers).toEqual([
    { key: "Content-Security-Policy", value: API_CONTENT_SECURITY_POLICY },
  ]);
});

// Without `await connection()` the page can be rendered ahead of the request, and then the
// scripts do not get the nonce of the Content-Security-Policy (docs/design.md 7.1, #349). Neither
// the build nor the other tests notice when the line goes missing, so it is checked here. The page
// must also hand back the Dashboard, the component the rendering test draws (#359).
test.each([
  ["app/page.tsx", Page, Dashboard],
  ["app/not-found.tsx", NotFound, "main"],
])("%s は、描く前に await connection() で要求を待つ", async (_file, component, type) => {
  pending.calls = 0;
  pending.settle.length = 0;
  let rendered = false;
  const element = component().then((value) => {
    rendered = true;
    return value;
  });
  expect(pending.calls).toBe(1);
  // Long enough for a page that calls `connection()` without waiting for it to finish.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(rendered).toBe(false);
  for (const settle of pending.settle) settle();
  expect((await element).type).toBe(type);
  expect(rendered).toBe(true);
});
