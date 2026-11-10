// Whether an applicant tracking system's API may be read at all.
//
// Every board this pipeline reads publishes its postings as JSON, and that is
// what makes reading them a supported interface rather than a scrape. A vendor
// can still say no in its robots.txt, and this file is where that answer is
// asked for and obeyed, once per host per run, before any adapter in `ats.ts`
// sends a request.
//
// It exists because one vendor does say no. On 21 October 2026
// api.smartrecruiters.com served
//
//   User-agent: LinkedInBot
//   Allow: /v1/companies/
//   User-agent: *
//   Disallow: /
//
// and Seeker had been reading it anyway, for 58 Canva roles that came in through
// the venture fund boards. CLAUDE.md already refuses api.getro.com for exactly
// this reason; the adapter had simply never been asked the question.
//
// How the answer is read:
//
// - A robots.txt that loads is obeyed, through the same parser the fund boards
//   use (`parseRobots` and `isDisallowed`, the `User-agent: *` group only).
// - A 4xx other than 429 means there is no file to obey, which is how search
//   engines treat it. Ashby's API answers its robots.txt with 401, and refusing
//   on that would cut an employer board that publishes its postings for exactly
//   this kind of reader.
// - A 429, a 5xx or no answer at all refuses this run. Not knowing is not
//   permission, and the board is tried again tomorrow.
//
// A refusal is thrown as `RobotsRefusal` from the request path itself, so a
// caller added later cannot read a disallowed host by forgetting to ask.

import { isDisallowed, parseRobots, type RobotsRules } from "./getro.js";
import { USER_AGENT } from "./http.js";

/** Thrown when a host's robots.txt does not let this pipeline read a path. */
export class RobotsRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RobotsRefusal";
  }
}

/** What a host's robots.txt came to, before any path is judged against it. */
type HostRules =
  | { kind: "rules"; rules: RobotsRules }
  | { kind: "none"; status: number }
  | { kind: "unreadable"; why: string };

/** The status and text of one robots.txt request, without throwing on a 4xx. */
export type RobotsFetcher = (url: string) => Promise<{ status: number; text: string }>;

const ROBOTS_TIMEOUT_MS = 15_000;

const defaultFetcher: RobotsFetcher = async (url) => {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "text/plain,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MS),
  });
  return { status: response.status, text: response.ok ? await response.text() : "" };
};

/** One lookup per origin per process, shared by every adapter. */
const cache = new Map<string, Promise<HostRules>>();

async function rulesFor(origin: string, fetcher: RobotsFetcher): Promise<HostRules> {
  try {
    const { status, text } = await fetcher(`${origin}/robots.txt`);
    if (status >= 200 && status < 300) return { kind: "rules", rules: parseRobots(text) };
    if (status >= 400 && status < 500 && status !== 429) return { kind: "none", status };
    return { kind: "unreadable", why: `robots.txt answered ${status}` };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    return { kind: "unreadable", why: `robots.txt could not be read (${reason})` };
  }
}

/**
 * Whether `url` may be requested, by its host's robots.txt.
 *
 * The verdict is `ok: false` with a reason naming the host and the rule, so a
 * caller that reports it reports something a person can check.
 */
export async function apiRobotsVerdict(
  url: string,
  fetcher: RobotsFetcher = defaultFetcher,
): Promise<{ ok: true } | { ok: false; why: string }> {
  const parsed = new URL(url);
  let pending = cache.get(parsed.origin);
  if (pending === undefined) {
    pending = rulesFor(parsed.origin, fetcher);
    cache.set(parsed.origin, pending);
  }
  const host = await pending;

  if (host.kind === "none") return { ok: true };
  if (host.kind === "unreadable") {
    return { ok: false, why: `${parsed.host}: ${host.why}, so it is not read this run` };
  }
  if (isDisallowed(parsed.pathname, host.rules)) {
    return {
      ok: false,
      why: `${parsed.host}: robots.txt disallows ${parsed.pathname} for every agent this pipeline is`,
    };
  }
  return { ok: true };
}

/** Throw `RobotsRefusal` unless `url` may be requested. */
export async function assertApiAllowed(
  url: string,
  fetcher: RobotsFetcher = defaultFetcher,
): Promise<void> {
  const verdict = await apiRobotsVerdict(url, fetcher);
  if (!verdict.ok) throw new RobotsRefusal(verdict.why);
}

/** Forget every host's answer. For tests, which inject a fetcher per case. */
export function clearRobotsCache(): void {
  cache.clear();
}
