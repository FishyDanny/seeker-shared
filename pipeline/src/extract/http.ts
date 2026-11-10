// Shared HTTP for the extraction tiers.
//
// The board scrapers hold themselves to low volume and generous delays, and the
// same restraint has to carry over here — more so, because an employer ingester
// can be pointed at an arbitrary host and a careers page belongs to a much
// smaller operator than SEEK does. Every request goes through this module so the
// pacing is one decision rather than one per adapter.

/** Matches the user agent the board scrapers already send. */
export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

export const REQUEST_DELAY_MS = Number(process.env.SCRAPE_DELAY_MS ?? "2500");

const TIMEOUT_MS = Number(process.env.EXTRACT_TIMEOUT_MS ?? "20000");

export const sleep = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms));

/** Raised when a host answered but not with something usable. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, url: string) {
    super(`${status} from ${url}`);
    this.name = "HttpError";
    this.status = status;
  }
}

interface FetchOptions {
  accept?: string;
  /**
   * Retry once on a transport failure or a 5xx. Deliberately once, not a backoff
   * ladder: this pipeline runs nightly and unattended, and hammering a careers
   * page that is genuinely down is the behaviour the restraint above exists to
   * prevent. A board that is down tonight is scraped tomorrow.
   */
  retry?: boolean;
  /**
   * JSON request body. Present only for a board whose list endpoint is a POST.
   *
   * Workday is the one such case: its search takes paging and facets in the body
   * rather than the query string. That is still a read — the endpoint its own
   * careers site calls to render a results page — and it is sent through the same
   * pacing and timeout as every GET here rather than around them.
   */
  json?: unknown;
}

async function request(url: string, options: FetchOptions): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const hasBody = options.json !== undefined;
  try {
    return await fetch(url, {
      method: hasBody ? "POST" : "GET",
      headers: {
        "user-agent": USER_AGENT,
        accept: options.accept ?? "*/*",
        "accept-language": "en-AU,en;q=0.9",
        ...(hasBody ? { "content-type": "application/json" } : {}),
      },
      body: hasBody ? JSON.stringify(options.json) : undefined,
      redirect: "follow",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function withRetry(url: string, options: FetchOptions): Promise<Response> {
  try {
    const response = await request(url, options);
    if (response.status >= 500 && options.retry !== false) {
      await sleep(REQUEST_DELAY_MS);
      return await request(url, options);
    }
    return response;
  } catch (err: unknown) {
    if (options.retry === false) throw err;
    await sleep(REQUEST_DELAY_MS);
    return await request(url, options);
  }
}

/**
 * GET a JSON document.
 *
 * Returns the parsed body typed as the caller asserts. The assertion is checked
 * by the adapters rather than here: every adapter reads its payload through
 * guards that tolerate a missing field, because an ATS that changes its schema
 * should cost one empty board and a warning, not a crashed nightly run.
 */
export async function fetchJson<T>(url: string): Promise<T> {
  const response = await withRetry(url, { accept: "application/json" });
  if (!response.ok) throw new HttpError(response.status, url);
  return (await response.json()) as T;
}

/**
 * POST a JSON document and read a JSON response.
 *
 * Only for a board whose *search* is a POST. Retrying is safe here for the same
 * reason it is safe on the GETs above: these endpoints read a result page, so a
 * repeated call returns the same board rather than creating anything.
 */
export async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await withRetry(url, { accept: "application/json", json: body });
  if (!response.ok) throw new HttpError(response.status, url);
  return (await response.json()) as T;
}

/** GET a document as text, for the tiers that read markup. */
export async function fetchText(url: string): Promise<string> {
  const response = await withRetry(url, {
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  });
  if (!response.ok) throw new HttpError(response.status, url);
  return await response.text();
}
