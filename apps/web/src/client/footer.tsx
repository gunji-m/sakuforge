/**
 * The footer of the screen (docs/design.md 2.1 and 6.5, #353): the disclaimer with the link to the
 * licences, what the hosting platform records, how to report problems, and the link to the
 * source. These four lines are written without a condition, so they are drawn whether or not a
 * result is shown. Only the note about storage depends on the caller.
 *
 * The file has no `"use client"`: it uses no hook and no browser API, so it is drawn wherever the
 * part that imports it is drawn (today `dashboard.tsx`, a browser part that is also rendered on
 * the server for the first HTML).
 */
import { MESSAGES } from "./messages";
import { NavLink } from "./navigation";

export function Footer({ showStorageNote }: { readonly showStorageNote: boolean }) {
  return (
    <footer className="footer">
      {showStorageNote && <p>{MESSAGES.storageNote}</p>}
      <p>
        {MESSAGES.disclaimer} <NavLink to="licenses">{MESSAGES.licenses}</NavLink>
      </p>
      <p>{MESSAGES.serverLogs}</p>
      <p>{MESSAGES.contact}</p>
      <p>
        <NavLink to="source">{MESSAGES.sourceCode}</NavLink>
      </p>
    </footer>
  );
}
