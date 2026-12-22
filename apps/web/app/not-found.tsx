import { connection } from "next/server";
import { MESSAGES } from "../src/client/messages";
import { NavLink } from "../src/client/navigation";

export default async function NotFound() {
  // Rendered per request, for the same reason as the page.
  await connection();
  return (
    <main className="main">
      <section className="card empty">
        <h2>{MESSAGES.notFound}</h2>
        <p>
          <NavLink to="top">SakuForge を開く</NavLink>
        </p>
      </section>
    </main>
  );
}
