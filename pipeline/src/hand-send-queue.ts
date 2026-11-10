// Step 3f: get the hand-send queue ready (W13, 9 November 2026).
//
//   npm run hand-send-queue -- --profile danny
//
// The queue itself is the server's (server/src/hand-send-queue.ts): at most
// five hand-overs in his first four fields, early career, first seen in the
// last week. This step makes each one worth an evening, in two parts:
//
//   1. Liveness, now. `recheck-closed --ids` checks the queued roles today,
//      whatever their age, so a role that closed since it was found leaves the
//      queue (the board reads scored-liveness.json, and the hand-over list drops
//      a closed role). On 2 November only 4 of 73 listed roles were sendable.
//   2. Documents, ahead. For each role still live whose documents were not
//      written from its current research, `score:ai --prepare --for-person`:
//      the path "Make my application" uses, with no reviewer (he reads them),
//      inside the day's ceiling and under the model-run lock the child takes.
//      It writes no pack and holds no role: the pack is assembled when he
//      presses "Make my application", which reuses fresh documents without
//      spending again.
//
// It asks the server for the queue the way the autopilot asks it for an
// authorisation: `SEEKER_API`, with `SEEKER_SERVICE_TOKEN` (or a personal
// `SEEKER_TOKEN` on a laptop). A server it cannot reach, or one that refuses
// the token, fails the step by name, never "the queue is empty": an empty
// queue and an app that is down look the same from here, and only one of them
// is a quiet week.
//
// It sends nothing, writes no status and no file of its own. What it causes to
// be written goes through recheck-closed.ts (the only writer of
// scored-liveness.json) and the `land/` doors behind `score:ai`.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadEnv } from "./env.js";
import { LOCK_HELD_EXIT } from "./model-run.js";
import { REPO_ROOT, ROOT } from "./paths.js";
import { loadProfile, resolveSlug } from "./profile.js";

/**
 * The most roles the server's queue holds (`QUEUE_LIMIT` in
 * server/src/hand-send-queue.ts) and recheck-closed checks on demand
 * (`MAX_NAMED`). server/test/hand-send-queue.test.ts holds the three equal.
 */
export const QUEUE_MAX = 5;

/** The step could not get the queue, or a part of it failed. */
export const FAILED_EXIT = 1;

/**
 * The parts of the server's `HandSendItem` (server/src/hand-send-queue.ts) this
 * step reads. server/test/hand-send-queue.test.ts feeds the server's own answer
 * through `queuedRoles`, so the two cannot drift apart unnoticed.
 */
export interface QueuedRole {
  id: string;
  title: string;
  company: string;
  documents_fresh: boolean;
}

/** One child step's outcome. */
export interface ChildResult {
  code: number | null;
}

/** Runs one pipeline script with its arguments, as its own process. */
export type RunScript = (script: string, args: string[]) => Promise<ChildResult>;

export interface HandSendStepOptions {
  slug: string;
  syncRoot: string;
  /** The app's address. `SEEKER_API`, else the compose convention. */
  base?: string;
  /** How this caller proves who it is. From the environment when absent. */
  headers?: Record<string, string>;
  run?: RunScript;
  log?: (line: string) => void;
  /** How long to wait for the queue. The hand-over list it is built on can take seconds on the Pi. */
  timeoutMs?: number;
}

const SAFE_JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

/** The caller's credentials as the autopilot sends them: the service token, else a personal one. */
export function callerHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const service = env.SEEKER_SERVICE_TOKEN ?? "";
  const user = env.SEEKER_TOKEN ?? "";
  if (service !== "") return { "x-seeker-service-token": service };
  if (user !== "") return { authorization: `Bearer ${user}` };
  return {};
}

function whyUnreachable(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The queue's roles from the server's answer, or a sentence saying why it is not one. */
export function queuedRoles(body: unknown): QueuedRole[] | string {
  if (!isRecord(body) || !Array.isArray(body.items)) return "the answer has no list of roles";
  const out: QueuedRole[] = [];
  for (const item of body.items) {
    if (!isRecord(item) || typeof item.id !== "string" || !SAFE_JOB_ID.test(item.id) || typeof item.documents_fresh !== "boolean") {
      return `the answer holds a role that is not one: ${JSON.stringify(item).slice(0, 120)}`;
    }
    out.push({
      id: item.id,
      title: typeof item.title === "string" ? item.title : "",
      company: typeof item.company === "string" ? item.company : "",
      documents_fresh: item.documents_fresh,
    });
  }
  // The server sends five at most; more would be a server this was not written against.
  if (out.length > QUEUE_MAX) return `the answer holds ${String(out.length)} roles, more than the queue's ${String(QUEUE_MAX)}`;
  return out;
}

/** Why the queue is empty, from the server's counts, in one line. */
function emptyBecause(body: unknown): string {
  if (!isRecord(body) || !isRecord(body.left_out)) return "";
  const l = body.left_out;
  const parts: string[] = [];
  const say = (key: string, words: string): void => {
    const n = l[key];
    if (typeof n === "number" && n > 0) parts.push(`${String(n)} ${words}`);
  };
  say("not_in_field", "outside the four fields");
  say("not_early_career", "not early career");
  say("older_than_window", "first seen over a week ago");
  say("closing_passed", "past their closing date");
  say("skipped", "marked not sending");
  const considered = typeof body.considered === "number" ? body.considered : null;
  return `${considered === null ? "" : `of ${String(considered)} hand-over(s): `}${parts.length === 0 ? "none left out" : parts.join(", ")}`;
}

/** Closed by the recheck: a real "no longer advertised", never a page that could not be read. */
async function closedNow(syncRoot: string, ids: readonly string[]): Promise<Set<string>> {
  const file = join(syncRoot, "scored-liveness.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw new Error(`${file} could not be read after the recheck (${err instanceof Error ? err.message : String(err)})`);
  }
  const verdicts = isRecord(parsed) && isRecord(parsed.verdicts) ? parsed.verdicts : {};
  const closed = new Set<string>();
  for (const id of ids) {
    const v = verdicts[id];
    if (isRecord(v) && v.live === false) closed.add(id);
  }
  return closed;
}

/** One pipeline script, its own process, the same data root; output passes straight through. */
export const runScript: RunScript = (script, args) =>
  new Promise((resolve) => {
    // node with the tsx loader, never a shell: every argument is its own argv
    // entry, and every id was checked above.
    const child = spawn(process.execPath, ["--import", "tsx", join("src", script), ...args], {
      cwd: join(REPO_ROOT, "pipeline"),
      env: { ...process.env, SEEKER_ROOT: ROOT },
      stdio: "inherit",
      windowsHide: true,
    });
    child.on("error", (err: Error) => {
      console.error(`hand-send-queue: could not start ${script}: ${err.message}`);
      resolve({ code: null });
    });
    child.on("close", (code: number | null) => resolve({ code }));
  });

/** The step. Returns the exit code; prints every reason. */
export async function runHandSendQueue(options: HandSendStepOptions): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const run = options.run ?? runScript;
  const base = options.base ?? process.env.SEEKER_API ?? "http://127.0.0.1:8082";
  const tag = `hand-send-queue [${options.slug}]`;
  const fail = (why: string): number => {
    log(`${tag}: FAILED: ${why}. Nothing was checked or prepared; this is not an empty queue.`);
    return FAILED_EXIT;
  };

  const url = `${base}/api/handovers/queue?profile=${encodeURIComponent(options.slug)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json", ...(options.headers ?? callerHeaders()) },
      signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
    });
  } catch (err: unknown) {
    return fail(`could not reach the app at ${base} (${whyUnreachable(err)})`);
  }
  const text = await response.text().catch(() => "");
  if (response.status === 401 || response.status === 403) {
    return fail(
      `the app at ${base} would not accept this caller (${String(response.status)}): ` +
        `SEEKER_SERVICE_TOKEN ${process.env.SEEKER_SERVICE_TOKEN ? "is set here but did not match the app's" : "is not set here"}`,
    );
  }
  if (response.status === 404) return fail(`the app at ${base} has no profile "${options.slug}" this caller may read (404)`);
  if (!response.ok) return fail(`the app at ${base} answered ${String(response.status)}: ${text.slice(0, 300)}`);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail(`the app at ${base} answered something that is not JSON`);
  }
  const roles = queuedRoles(body);
  if (typeof roles === "string") return fail(roles);
  if (roles.length === 0) {
    log(`${tag}: the queue is empty (${emptyBecause(body)}). Nothing to check or prepare.`);
    return 0;
  }
  log(`${tag}: ${String(roles.length)} role(s) in the queue: ${roles.map((r) => `${r.id} (${r.company}, ${r.title})`).join("; ")}`);

  // 1. Liveness for those ids, now.
  const ids = roles.map((r) => r.id);
  const recheck = await run("recheck-closed.ts", ["--profile", options.slug, "--ids", ids.join(",")]);
  if (recheck.code !== 0) return fail(`the liveness recheck exited ${String(recheck.code)}, so whether these roles are still open is not known`);
  let closed: Set<string>;
  try {
    closed = await closedNow(options.syncRoot, ids);
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  for (const id of closed) log(`${tag}: ${id} has closed, so it leaves the queue and nothing is prepared for it`);

  // 2. Documents for the live ones that have none fresh.
  const live = roles.filter((r) => !closed.has(r.id));
  const ready = live.filter((r) => r.documents_fresh);
  const toPrepare = live.filter((r) => !r.documents_fresh).map((r) => r.id);
  if (ready.length > 0) log(`${tag}: documents already written from current research for ${ready.map((r) => r.id).join(", ")}`);
  if (toPrepare.length === 0) {
    log(`${tag}: nothing to prepare: ${String(live.length)} live role(s), each with fresh documents`);
    return 0;
  }
  log(`${tag}: preparing documents for ${toPrepare.join(", ")}`);
  const prepared = await run("ai-score.ts", ["--profile", options.slug, "--prepare", "--for-person", ...toPrepare]);
  if (prepared.code === LOCK_HELD_EXIT) {
    log(`${tag}: another run that uses the AI holds the profile's lock, so ${toPrepare.join(", ")} wait for the next cycle`);
    return 0;
  }
  if (prepared.code !== 0) return fail(`preparing the documents exited ${String(prepared.code)}; the lines above say why`);
  log(`${tag}: done`);
  return 0;
}

// Only when run as a CLI, so a test can import `runHandSendQueue`.
if (/[\\/]hand-send-queue\.(ts|js)$/.test(process.argv[1] ?? "")) {
  // The token as it stands on disk, as ai-score.ts reads its key; the real
  // environment still wins.
  loadEnv();
  const slug = resolveSlug();
  loadProfile(slug)
    .then((profile) => runHandSendQueue({ slug: profile.slug, syncRoot: dirname(profile.jobsDir) }))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error("hand-send-queue failed:", err);
      process.exitCode = FAILED_EXIT;
    });
}
