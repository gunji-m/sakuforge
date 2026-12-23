import {
  type ApiError,
  type InspectResponse,
  parseApiError,
  parseInspectResponse,
} from "./api-response";

export type SubmitOutcome =
  | { readonly kind: "response"; readonly response: InspectResponse }
  | { readonly kind: "api_error"; readonly error: ApiError }
  | { readonly kind: "failure"; readonly reason: FailureReason };

/**
 * Why a submission gave no result (docs/design.md 6.5). `invalid` is a 200 the
 * screen cannot read, which a page reload can fix when the deployment changed.
 * `network` also covers a connection that drops while the body is being read
 * (#276), which a reload does not fix, and a chosen file the browser cannot read
 * (deleted after it was chosen, say): both reach the screen as the same exception (#367).
 * `unavailable` is any other platform answer without the API's fixed code
 * (503 while the project is paused, a 5xx or 4xx that is not JSON).
 */
export type FailureReason =
  | "too_large"
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "network"
  | "invalid";

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * The browser's `fetch`, and the only place in the screen's code (`src/client/`, `app/`) outside
 * tests that names it. The global is looked up per call and never when this module is loaded, so
 * the module can be imported on the server, and a missing `fetch` becomes a `network` failure
 * instead of an exception. It is called as a bare `fetch(...)`, never as a method of another
 * object, which browsers reject (Illegal invocation).
 *
 * `submitCsv` takes the fetch function as a parameter with this as the default. The parameter
 * exists so that tests can pass a fake (ADR 0007); no other file fills it, which
 * `client-boundary.test.ts` checks.
 */
const browserFetch: Fetch = (url, init) => fetch(url, init);

/**
 * The screen's own time limit for one submission, from sending the first byte
 * to reading the whole response (docs/design.md 6.5). The platform waits for
 * the whole body before calling the function, so the upload is not covered by
 * the function's `maxDuration` (10 s, #20) and needs most of this budget.
 */
export const SUBMIT_TIMEOUT_MS = 60_000;

/**
 * Sends the CSV bytes only: no file name, no multipart (docs/design.md 8.1).
 * Only a complete, well-formed 200 becomes a result (docs/design.md 7, row 5).
 * A submission that runs out of time is aborted and never becomes a result.
 */
export async function submitCsv(
  body: Blob,
  fetcher: Fetch = browserFetch,
  timeoutMs: number = SUBMIT_TIMEOUT_MS,
): Promise<SubmitOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await send(body, fetcher, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function send(body: Blob, fetcher: Fetch, signal: AbortSignal): Promise<SubmitOutcome> {
  let response: Response;
  try {
    response = await fetcher("/api/inspect", {
      method: "POST",
      headers: { "Content-Type": "text/csv" },
      body,
      cache: "no-store",
      credentials: "omit",
      signal,
    });
  } catch {
    return signal.aborted ? timedOut : { kind: "failure", reason: "network" };
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    // The body stopped arriving: the time ran out, or the connection dropped.
    return signal.aborted ? timedOut : { kind: "failure", reason: "network" };
  }
  // Drop whatever arrived once the time is up, even a complete response.
  if (signal.aborted) return timedOut;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (response.status === 200) {
    const parsed = parseInspectResponse(json);
    return parsed === null
      ? { kind: "failure", reason: "invalid" }
      : { kind: "response", response: parsed };
  }
  const error = parseApiError(json);
  if (error !== null) return { kind: "api_error", error };
  // The platform answers these itself, not always with JSON.
  if (response.status === 413) return { kind: "failure", reason: "too_large" };
  if (response.status === 504) return timedOut;
  // The WAF rate limit answers 429 by default (#210).
  if (response.status === 429) return { kind: "failure", reason: "rate_limited" };
  return { kind: "failure", reason: "unavailable" };
}

const timedOut: SubmitOutcome = { kind: "failure", reason: "timeout" };
