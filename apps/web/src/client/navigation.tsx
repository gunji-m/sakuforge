/**
 * Where the screen can take the user (docs/design.md 2.1, ADR 0007): the list of destinations,
 * the link that draws one of them, and the reload. This is the only file of the screen that
 * writes an `a` element or calls `window.location.reload`.
 *
 * The file has no `"use client"` on purpose: it uses no hook and touches `window` only inside
 * `reloadPage`, so the server part `app/not-found.tsx` draws the link on the server, and the
 * browser parts (`dashboard.tsx`, `render-failed.tsx`) take it into their own bundle.
 */
import type { ReactNode } from "react";

/** Where the source is published; the footer links to it under the disclaimer (docs/design.md 6.5). */
export const SOURCE_URL = "https://github.com/gunji-m/sakuforge";

/**
 * Every place a link of the screen may lead to. A link picks one by its key. The list is frozen,
 * so an assignment that gets past the types still changes nothing.
 */
export const DESTINATIONS = Object.freeze({
  top: "/",
  licenses: "/third-party-notices.txt",
  source: SOURCE_URL,
} as const);

export type Destination = keyof typeof DESTINATIONS;

/**
 * A plain `a` element to one of `DESTINATIONS`. It takes the key, not an address, and no other
 * attribute, so a caller cannot link anywhere else. Nothing changes the tab order: the element
 * is reached with Tab and keeps the browser's focus ring (docs/design.md 6.6).
 */
export function NavLink({
  to,
  children,
}: {
  readonly to: Destination;
  readonly children: ReactNode;
}) {
  return <a href={DESTINATIONS[to]}>{children}</a>;
}

/** Loads the page again. Call it from an event handler in the browser only. */
export function reloadPage(): void {
  window.location.reload();
}
