// Danny's Claude subscription, asked through the official `claude` CLI.
//
// ## Why the CLI, and why nothing else
//
// OpenAI refused Danny's key from 22 October 2026 and he chose not to restore
// it; he chose his Claude subscription (Max) for scoring, research, writing and
// the review instead. Anthropic's terms decide how: a consumer subscription may
// not be routed through a third-party proxy, or through a tool that stores its
// token, so it must never sit behind the router this install runs (omniroute).
// What the terms allow, and Anthropic documents for scripts, is the unmodified
// CLI on his own machine, headless (`claude -p`), signed in with his plan or
// with a one-year token from `claude setup-token` in `CLAUDE_CODE_OAUTH_TOKEN`.
// docs/claude-cli-route.md has the long form.
//
// So this spawns that CLI and nothing else. Nothing here reads, writes, prints
// or stores the token: Danny generates it and puts it in `.env` himself, and it
// reaches the CLI in the environment the way every other variable does.
//
// ## How it is spawned
//
// - **No shell.** Every argument is its own argv entry, and the prompt goes in
//   on stdin, so nothing an advertisement says is ever read by a shell or seen
//   on a process list.
// - **A directory of its own, outside the repository.** `claude -p` reads
//   CLAUDE.md and `.claude/` from where it runs; run from `pipeline/`, it
//   would put this repository's operating notes into every judgement.
// - **Nothing of this host's configuration.** `--restricted` ignores the
//   user, project and local settings files (and the hooks in them),
//   `--strict-mcp-config` loads no MCP server, and `--no-session-persistence`
//   keeps no transcript of somebody's career on disk.
// - **No tools, unless the step needs them, and never WebFetch.** A JSON call
//   gets none (`--tools ""`); research gets WebSearch and nothing else, allowed
//   up front because nobody is there to answer a permission prompt. WebFetch is
//   refused on every call (an automated security review, 23 October 2026): it
//   fetches from inside this host's network, so a page or a search result
//   carrying a prompt could steer it at the router (`omniroute:20128`), the
//   dashboard on 8082, the LAN or a link-local metadata address. WebSearch runs
//   on Anthropic's side. Every page research cites is read by Seeker's own
//   guarded fetch (research/verify.ts), which refuses private addresses and
//   checks every redirect hop. And every call denies the tools that reach the
//   network or the disk by name (`--disallowedTools`), so a CLI whose `--tools`
//   or `--restricted` behaved differently would still not run them.
// - **Bounded.** A JSON call has a turn or two; research has a fixed number of
//   turns; every call has a timeout, after which the child is killed, as
//   `run()` in server/src/pipeline-run.ts does.
// - **An environment of named variables, never this process's whole one**
//   (`CHILD_ENV_NAMES`, review M3 of 23 October 2026). What it needs to start,
//   the language and time zone, the certificates a host may need to reach
//   Anthropic, and the subscription's token: nothing else. So it never holds
//   this install's own secrets (`SEEKER_SERVICE_TOKEN`, the backup passphrase,
//   a provider key), an `ANTHROPIC_API_KEY` that would bill an API account
//   instead of the plan, an `ANTHROPIC_BASE_URL` or proxy that would send the
//   subscription somewhere else (the router, which the terms forbid), or a
//   switch that moves it to another cloud or another model. A variable added
//   to this host later is withheld until somebody names it here.
// - **It does not update itself or report home** (`DISABLE_AUTOUPDATER`,
//   `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, review M4). The images pin
//   the version whose flags were checked; a CLI that updated itself in a
//   long-lived container would move that pin with no symptom until the first
//   call of a night. And a process that holds somebody's career record sends
//   no telemetry or error reports.
//
// ## What comes back, and what is recorded
//
// `--output-format json` prints one object: `result` is the answer's text,
// `is_error` says whether it is one, `usage` holds the token counts and
// `modelUsage` the model that answered. It is read as the last line of stdout
// that is a JSON object, so a notice printed before it costs nothing. Every
// call that ran is recorded in ai-usage.jsonl as `claude-cli` with
// `cost_usd: 0` and those counts, under the step in force: the subscription
// costs no dollars, so the daily ceiling on research and writing (`spend.ts`)
// counts it as nothing and is not asked before it (`askJson`,
// `ceilingRefusal`). The instrument is `claude-cli:<model>`, the model the CLI
// says answered (`answeringModel`), or the alias asked for when it says none;
// a step set to an effort (`--effort`) adds it, `claude-cli:<model>@<effort>`,
// on the instrument and on the usage line's model alike (23 October 2026).
// Two efforts are two instruments: a score's producer must be recoverable.
//
// Its own limit is the subscription's usage limit. That answer is a problem of
// its own, `usage_limit`, which stops a run cleanly the way the ceiling does;
// see `stopsTheRun` and `stopLine` in ai-score.ts. It is read from the CLI's
// own signals only: a non-zero exit, `is_error`, an error subtype, plain text
// with no JSON of the CLI's around it, or a short `result` with no JSON in it
// that the model wrote nothing towards, which earlier CLIs printed for the
// limit on an exit of 0 (review I1). Never from the model's own words: an
// advertisement can make a model say "usage limit reached", and that must not
// stop every role after it (security finding A, 23 October 2026). Such an
// answer is that role's unreadable answer.
//
// Every other answer belongs to one role, or to this host:
// - A transient error on Anthropic's side (a 5xx, "Overloaded") and an exit it
//   does not explain are `provider_error`, as on the key's route: that role
//   waits and the run goes on (review M1).
// - A request the API refused (a 4xx other than 429, a prompt too long) is
//   `request_refused`: that role's failure, recorded so it is not asked again
//   today, and the run goes on (re-review Important 2). Three roles in a row
//   refused are this host's (`countedInRole`, counted per role as ai-score
//   names them with `claudeCliRole`): `cli_failed`, naming the status.
// - A CLI that is not installed or not signed in is `cli_failed`, which stops
//   the run as a fault somebody has to fix: every later call would fail the
//   same way. Measured against 2.1.289 on 23 October 2026: a CLI whose sign-in
//   had expired printed `is_error: true`, `result: "Failed to authenticate:
//   OAuth session expired and could not be refreshed"` and exited 1.
// - Calls Claude did not answer at all (a timeout, a 5xx or "Overloaded", an
//   exit it does not explain) are counted, and the third in a row stops the
//   run (review M2): each may hold a role for minutes, and an incident on
//   Anthropic's side would otherwise spend a whole cycle's time on roles that
//   all wait anyway. With a timeout, a 5xx or "Overloaded" among them it is an
//   outage, `claude_unavailable`, a clean stop; with nothing but unexplained
//   exits it is the CLI failing on this host, `cli_failed`, and the run fails
//   (`counted`).

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRoute } from "../model-route.js";
import { CLAUDE_CLI_EFFORTS, type ClaudeCliEffort } from "../config.js";
import type { AskFailure, AskProblem } from "./client.js";
import { extractJsonObject } from "./json-object.js";
import { recordUsage, type ReportedUsage } from "./usage.js";

/** The shape of `child_process.spawn` that this uses, so a test can hand in its own. */
export type SpawnLike = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

let spawnImpl: SpawnLike = nodeSpawn;

/**
 * Replace how the CLI is spawned, or put the real one back with null. For
 * tests: nothing in a run calls this, and nothing else may.
 */
export function useClaudeCliSpawn(next: SpawnLike | null): void {
  spawnImpl = next ?? nodeSpawn;
}

/**
 * Where the CLI runs: a directory of its own under the system's temporary
 * directory, never under the repository or the data root, so no CLAUDE.md or
 * `.claude/` of this repository is read into a judgement.
 */
export const CLAUDE_CLI_DIR = join(tmpdir(), "seeker-claude-cli");

/**
 * The one tool research may use. WebSearch runs on Anthropic's side; WebFetch
 * would run here, inside this host's network, and is denied (see the header).
 */
export const RESEARCH_TOOLS = "WebSearch";

/** Denied by name on every call: what fetches from this host, runs a command, or reads or writes its disk. */
export const DENIED_TOOLS = "WebFetch,Bash,Read,Edit,Write,Glob,Grep";

/**
 * Turns for a JSON call. One answer is one turn; the second is room, and with
 * no tools there is nothing to spend it on.
 */
export const JSON_TURNS = 2;

/**
 * Turns for research: each search is a turn, and the answer is one more. The
 * CLI reads no page itself (WebFetch is denied); Seeker's guarded fetch reads
 * every page it names, afterwards.
 */
export const RESEARCH_TURNS = 16;

/** How long a JSON call may take, starting the CLI included: a long resume on the strongest model takes minutes. */
const JSON_TIMEOUT_MS = 6 * 60_000;

/** How long research may take: several searches and page reads, one after another. */
const RESEARCH_TIMEOUT_MS = 10 * 60_000;

/** How long each kind of call may take, unless the caller says (`ClaudeCliCall.timeoutMs`). */
interface CliTimeouts {
  json: number;
  research: number;
}

const DEFAULT_TIMEOUTS: CliTimeouts = { json: JSON_TIMEOUT_MS, research: RESEARCH_TIMEOUT_MS };

let timeouts: CliTimeouts = DEFAULT_TIMEOUTS;

/**
 * Shorten the timeouts, or put the real ones back with null. For tests, so a
 * run of timeouts can be driven through a whole scoring run: nothing in a run
 * calls this, and nothing else may.
 */
export function useClaudeCliTimeouts(next: CliTimeouts | null): void {
  timeouts = next ?? DEFAULT_TIMEOUTS;
}

/** After the timeout's kill, how long to wait before killing it outright. */
const KILL_GRACE_MS = 10_000;

/**
 * The only variables the CLI is handed, matched without regard to case
 * (Windows spells PATH `Path`). See the header: anything not named here is
 * withheld, this install's own secrets included.
 */
export const CHILD_ENV_NAMES: readonly string[] = [
  // To start at all: where programs are, the home its own settings and
  // sign-in live in, and where to put temporary files.
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  // What Windows needs to start a Node program. None is set on the Pi.
  "SYSTEMROOT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "COMSPEC",
  "PATHEXT",
  // Language and time zone, so its dates and text read as this host's.
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  // The certificates a host behind its own authority needs to reach Anthropic.
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  // The subscription. Passed on as it is, and never read here.
  "CLAUDE_CODE_OAUTH_TOKEN",
  // Set by `claudeCliEnv` whatever this process holds.
  "DISABLE_AUTOUPDATER",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
];

/** Set on the child whatever this process holds: no self-update, no telemetry or error reports. */
const FORCED_ENV: Readonly<Record<string, string>> = {
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

/**
 * Taken out of any failure's text by value, wherever it came from: the
 * subscription's token, and what would bill an API account or send the
 * subscription elsewhere, which the child is never handed but this process
 * may hold.
 */
const SCRUBBED = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"];

/** Calls in a row Claude did not answer, or roles in a row refused, after which the run stops (`claude_unavailable`, or `cli_failed`: see `counted`). */
export const UNANSWERED_LIMIT = 3;

export type CliTools = "none" | "research";

export interface ClaudeCliCall {
  system: string;
  /** The user's part, written to stdin. */
  prompt: string;
  tools: CliTools;
  /** Default `JSON_TURNS` for no tools, `RESEARCH_TURNS` for research. */
  maxTurns?: number;
  /** Default six minutes for no tools, ten for research. */
  timeoutMs?: number;
}

export interface ClaudeCliAnswer {
  ok: true;
  /** The `result` the CLI printed: the answer's text, exactly. */
  text: string;
  /**
   * `claude-cli:<model>`, for `scored_by`, `written_by` and the reviewer: the
   * model the CLI says answered, or the alias asked for when it says none, and
   * `@<effort>` after it when the route set one.
   */
  instrument: string;
  /** Searches the CLI reported running, for a research call; null when it reported none. */
  searches: number | null;
}

/** The command: `claude`, or `SEEKER_CLAUDE_BIN` where the CLI is installed somewhere PATH does not reach. */
function command(): string {
  const named = (process.env.SEEKER_CLAUDE_BIN ?? "").trim();
  return named === "" ? "claude" : named;
}

/**
 * The argv for one call, each entry its own. The prompt is not here: it goes on
 * stdin. `--effort` only for one of the five levels, and never otherwise: a
 * step with no effort runs at the CLI's default, and a value that is not a
 * level (one that slipped past the config's reader) must not become an
 * argument the CLI refuses at the first call of a night.
 */
export function claudeCliArgs(model: string, call: Pick<ClaudeCliCall, "system" | "tools" | "maxTurns">, effort: ClaudeCliEffort | null = null): string[] {
  const research = call.tools === "research";
  const turns = call.maxTurns ?? (research ? RESEARCH_TURNS : JSON_TURNS);
  const level = knownEffort(effort);
  return [
    "-p",
    "--output-format",
    "json",
    "--model",
    model,
    ...(level === null ? [] : ["--effort", level]),
    "--max-turns",
    String(turns),
    "--system-prompt",
    call.system,
    "--tools",
    research ? RESEARCH_TOOLS : "",
    ...(research ? ["--allowedTools", RESEARCH_TOOLS, "--permission-prompts", "none"] : []),
    "--disallowedTools",
    DENIED_TOOLS,
    "--restricted",
    "--strict-mcp-config",
    "--no-session-persistence",
  ];
}

/**
 * The child's environment: only the variables `CHILD_ENV_NAMES` names, under
 * the spelling this process has them, then `FORCED_ENV` over the top.
 */
export function claudeCliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const allowed = new Set(CHILD_ENV_NAMES.map((name) => name.toUpperCase()));
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && allowed.has(name.toUpperCase())) out[name] = value;
  }
  for (const [name, value] of Object.entries(FORCED_ENV)) {
    for (const held of Object.keys(out)) if (held.toUpperCase() === name && held !== name) delete out[held];
    out[name] = value;
  }
  return out;
}

/** What one run of the CLI left. */
interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The spawn's own error (`ENOENT` for a CLI that is not installed), or null when it started. */
  startError: { code: string; message: string } | null;
}

function runOnce(args: string[], prompt: string, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    try {
      mkdirSync(CLAUDE_CLI_DIR, { recursive: true });
    } catch {
      // The spawn reports a missing directory itself, as a failure to start.
    }
    let child: ChildProcess;
    try {
      child = spawnImpl(command(), args, {
        cwd: CLAUDE_CLI_DIR,
        env: claudeCliEnv(),
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err: unknown) {
      const e = err as NodeJS.ErrnoException;
      resolve({ code: null, stdout: "", stderr: "", timedOut: false, startError: { code: e.code ?? "", message: e.message ?? String(err) } });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let grace: NodeJS.Timeout | null = null;
    const finish = (ran: Ran): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (grace !== null) clearTimeout(grace);
      resolve(ran);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      // A child that ignores the first signal is killed outright, so a run is
      // never held open by a CLI that will not stop.
      grace = setTimeout(() => {
        child.kill("SIGKILL");
        finish({ code: null, stdout, stderr, timedOut: true, startError: null });
      }, KILL_GRACE_MS);
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      finish({ code: null, stdout, stderr, timedOut, startError: { code: err.code ?? "", message: err.message } });
    });
    child.on("close", (code: number | null) => {
      finish({ code, stdout, stderr, timedOut, startError: null });
    });
    // A CLI that exits before reading its prompt closes the pipe under us;
    // that is reported by its exit, not by a write error.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(prompt);
  });
}

/** What `--output-format json` prints, as far as this reads it. */
interface CliPayload {
  subtype?: unknown;
  is_error?: unknown;
  result?: unknown;
  api_error_status?: unknown;
  num_turns?: unknown;
  usage?: {
    input_tokens?: unknown;
    cache_creation_input_tokens?: unknown;
    cache_read_input_tokens?: unknown;
    output_tokens?: unknown;
    server_tool_use?: { web_search_requests?: unknown };
  };
  /** Each model that answered any part of the call, by its id: `{ inputTokens, outputTokens, ... }`. */
  modelUsage?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function payloadFrom(text: string): CliPayload | null {
  if (text === "") return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? (parsed as CliPayload) : null;
  } catch {
    return null;
  }
}

/**
 * The CLI's JSON: the whole of stdout when that is one object, else the last
 * line of it that is one. A notice printed before the JSON ("A new version is
 * available") used to make the whole of stdout unreadable, and the role was
 * charged for it (review I1, 23 October 2026). Never a scan for braces across
 * stdout: the answer inside `result` is a string, and its braces are the
 * model's.
 */
function cliPayload(stdout: string): CliPayload | null {
  const whole = payloadFrom(stdout.trim());
  if (whole !== null) return whole;
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? "").trim();
    if (!line.startsWith("{")) continue;
    const found = payloadFrom(line);
    if (found !== null) return found;
  }
  return null;
}

/**
 * The counts as ai/usage.ts reads them. Every token of input counts, cached or
 * not: a cached read is still a read, and the subscription's limit counts it.
 * Null when the CLI reported no counts at all, which is not zero.
 */
function reportedUsage(payload: CliPayload | null): ReportedUsage | undefined {
  const usage = payload?.usage;
  if (!isRecord(usage)) return undefined;
  const parts = [usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens].map(count);
  const prompt = parts.every((p) => p === null) ? null : parts.reduce<number>((sum, p) => sum + (p ?? 0), 0);
  return { prompt_tokens: prompt, completion_tokens: count(usage.output_tokens) };
}

function searchesOf(payload: CliPayload | null): number | null {
  const tools = payload?.usage?.server_tool_use;
  return isRecord(tools) ? count(tools.web_search_requests) : null;
}

/** What a model id looks like. Nothing else is written into `scored_by` or `written_by`. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@[\]-]{0,99}$/;

/**
 * The model that answered, from `modelUsage`, or null when it names none
 * (review M7). The alias is what was asked for and stays the same when the
 * pinned CLI moves to a newer model; the id is what answered.
 *
 * It can name more than one: the CLI may ask a small model for chores of its
 * own beside the one it was asked for. So the answer is taken from the ids that
 * carry the alias (`claude-opus-...` for `opus`), or from all of them when
 * none does, and of those from the one that wrote the most.
 */
function answeringModel(payload: CliPayload | null, alias: string): string | null {
  const usage = payload?.modelUsage;
  if (!isRecord(usage)) return null;
  const models = Object.entries(usage)
    .filter(([id]) => MODEL_ID.test(id))
    .map(([id, counts]) => ({
      id,
      wrote: isRecord(counts) ? (count(counts.outputTokens) ?? 0) : 0,
      read: isRecord(counts) ? (count(counts.inputTokens) ?? 0) : 0,
    }));
  const named = models.filter((m) => m.id.toLowerCase().includes(alias.toLowerCase()));
  const pool = named.length > 0 ? named : models;
  pool.sort((a, b) => b.wrote - a.wrote || b.read - a.read);
  return pool[0]?.id ?? null;
}

/** One of the five levels, or null for anything else. */
function knownEffort(effort: ClaudeCliEffort | null | undefined): ClaudeCliEffort | null {
  return effort !== null && effort !== undefined && CLAUDE_CLI_EFFORTS.includes(effort) ? effort : null;
}

/**
 * What an effort adds to a model's name on the record: `@medium`, or nothing.
 * Two efforts are two instruments (CLAUDE.md: the producer of a score must be
 * recoverable), so a score from Haiku at medium never reads as one at low.
 * A reader of the family takes what is before the first colon
 * (`scorerAccepted` in apply/autopilot.ts), which this leaves alone.
 */
function effortSuffix(effort: ClaudeCliEffort | null | undefined): string {
  const known = knownEffort(effort);
  return known === null ? "" : `@${known}`;
}

/** The model each alias was last answered by in this process (`claudeCliModel`). */
const answeredBy = new Map<string, string>();

/**
 * The model an alias names, as far as this process has seen: the one that last
 * answered for it, or the alias itself before any answer said. For a record
 * written after the answer it describes by code that names the route rather
 * than the answer (`instrumentName` in client.ts: `written_by`, the reviewer).
 */
export function claudeCliModel(alias: string): string {
  return answeredBy.get(alias) ?? alias;
}

/**
 * A route's instrument as the record names it, for a record written after the
 * answer it describes: `claude-cli:<model>`, or `claude-cli:<model>@<effort>`
 * with an effort set (`instrumentName` in client.ts).
 */
export function claudeCliInstrument(alias: string, effort: ClaudeCliEffort | null = null): string {
  return `claude-cli:${claudeCliModel(alias)}${effortSuffix(effort)}`;
}

/**
 * How Claude says its usage limit is reached. Several wordings have been used
 * ("Claude AI usage limit reached|<time>", "5-hour limit reached ∙ resets 2am",
 * "You've hit your session limit · resets 3pm"), so it is read by its words,
 * and by a 429 when the CLI reports the status.
 */
const LIMIT_WORDS =
  /\b(?:usage|session|weekly|daily|opus|sonnet|5-hour|five-hour)\s+limit\b|\blimit\s+(?:reached|hit)\b|\bhit\s+your\s+(?:\w+\s+)?limit\b|\bout\s+of\s+(?:extra\s+)?usage\b|\brate[_\s]limit/i;

export function isUsageLimit(text: string, status: unknown = null): boolean {
  return status === 429 || LIMIT_WORDS.test(text);
}

/** The longest a limit notice printed as an answer is read as one. Every wording seen is under a hundred characters. */
const LIMIT_NOTICE_MAX = 300;

/**
 * The limit, printed by the CLI where an answer goes: earlier CLIs in print
 * mode exited 0 with `result: "Claude AI usage limit reached|<time>"` (review
 * I1), and a CLI may print it as plain text. Read as the limit only when it is
 * short and holds no JSON object.
 *
 * Asked only of text the CLI wrote, never of the model's: plain text with no
 * JSON of the CLI's around it, or a `result` the model wrote nothing towards
 * (`modelWroteNothing`). An advertisement or an employer's page can say "usage
 * limit reached", and a model that repeats it must not stop every role after
 * it (security finding A, 23 October 2026). A reading that throws is not the
 * limit.
 */
function isLimitNotice(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > LIMIT_NOTICE_MAX || !LIMIT_WORDS.test(trimmed)) return false;
  try {
    return extractJsonObject(trimmed) === null;
  } catch {
    return false;
  }
}

/**
 * The model wrote nothing in this call: no output token in `usage`, nor under
 * any model in `modelUsage`. Absent counts count as none, since a `result` the
 * model wrote always comes with its counts. Only then can a `result` that reads
 * as the limit be the CLI's own notice rather than the model's words.
 */
function modelWroteNothing(payload: CliPayload): boolean {
  const usage = payload.usage;
  if (isRecord(usage) && (count(usage.output_tokens) ?? 0) > 0) return false;
  const models = payload.modelUsage;
  if (isRecord(models)) {
    for (const counts of Object.values(models)) {
      if (isRecord(counts) && (count(counts.outputTokens) ?? 0) > 0) return false;
    }
  }
  return true;
}

/** An error subtype (`error_max_turns`, `error_during_execution`): the CLI's own word that the call failed. */
function isErrorSubtype(subtype: unknown): boolean {
  return typeof subtype === "string" && subtype.startsWith("error");
}

/** A CLI that cannot reach the plan because it is not signed in. */
const SIGNED_OUT = /authenticat|\/login|not logged in|log in again|oauth|invalid api key|unauthori[sz]ed|token (?:has )?expired/i;

/** How the CLI passes on a transient error from Anthropic's side, when it gives no status. */
const PROVIDER_BUSY = /\boverloaded\b|\binternal server error\b|\bapi error:\s*5\d\d\b|\bservice unavailable\b|\bbad gateway\b/i;

/**
 * Anthropic's side failed for this one answer: a 5xx, or "Overloaded". That is
 * the provider not answering, as a 5xx is on the key's route, so the role
 * waits for the next run and the run goes on. Stopping the night as a fault
 * over one overloaded answer is the wrong shape; a CLI that cannot answer at
 * all is `cli_failed`, below.
 */
export function isProviderBusy(text: string, status: unknown = null): boolean {
  return (typeof status === "number" && status >= 500 && status <= 599) || PROVIDER_BUSY.test(text);
}

/**
 * The API refused this one request: a 4xx other than the limit and sign-in,
 * or a prompt too long for the model. That is about the request, which is one
 * role's (one oversized advertisement), so it is that role's failure and the
 * run goes on (review M1): the work list's order is stable, and stopping here
 * stopped every run at the same role until it aged out. It is a failure, not a
 * role that waits (re-review Important 2): asked again, it is refused again.
 */
const REQUEST_REFUSED = /\bprompt is too long\b|\brequest too large\b|\binvalid_request_error\b|\bapi error:\s*4\d\d\b/i;

function isRequestRefused(text: string, status: unknown): boolean {
  return (typeof status === "number" && status >= 400 && status <= 499) || REQUEST_REFUSED.test(text);
}

/**
 * Text that is safe to show: the token taken out by value, wherever it came
 * from, and no control characters. Cut to length after, never before: a cut
 * through the middle of the token would leave a piece that no longer matches.
 */
function scrub(text: string): string {
  let out = text;
  for (const name of SCRUBBED) {
    const secret = (process.env[name] ?? "").trim();
    if (secret.length >= 8) out = out.split(secret).join("[token]");
  }
  return out.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

function firstLine(text: string): string {
  return scrub(text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "").slice(0, 240);
}

function failure(problem: AskProblem, detail: string): AskFailure {
  return { ok: false, problem, detail: scrub(detail).slice(0, 400) };
}

/** What a finished run means. */
interface RunRead {
  outcome: ClaudeCliAnswer | AskFailure;
  payload: CliPayload | null;
  /** The model the call is recorded under: the one that answered, else the alias, with the effort when one is set. */
  model: string;
  /** The model `modelUsage` named, or null when it named none. */
  answeredModel: string | null;
  /**
   * Claude did not answer at all: a timeout, a 5xx or "Overloaded", or an exit
   * the CLI did not explain. Counted towards `UNANSWERED_LIMIT`; anything else
   * starts the count again. `why` is that, in a few words; `crash` says it was
   * an exit the CLI did not explain, rather than a timeout or Anthropic's side.
   */
  unanswered: Unanswered | null;
  /**
   * The API refused the request (`request_refused`). Counted towards
   * `UNANSWERED_LIMIT` on a count of its own, of roles; `why` names the status.
   */
  refused: { why: string } | null;
}

/** A call Claude did not answer, as the breaker counts it. */
interface Unanswered {
  why: string;
  /** An exit the CLI did not explain: the CLI on this host, not Anthropic's side. */
  crash: boolean;
}

/**
 * What a finished run means, the counts it reported, and the model that
 * answered. With an effort, the model it is recorded under carries it
 * (`claude-haiku-5-5@medium`), as the instrument does.
 */
export function readRun(ran: Ran, alias: string, effort: ClaudeCliEffort | null = null): RunRead {
  const suffix = effortSuffix(effort);
  const read = (
    outcome: ClaudeCliAnswer | AskFailure,
    payload: CliPayload | null,
    unanswered: Unanswered | null = null,
    refused: { why: string } | null = null,
  ): RunRead => {
    const answeredModel = answeringModel(payload, alias);
    return { outcome, payload, model: `${answeredModel ?? alias}${suffix}`, answeredModel, unanswered, refused };
  };
  if (ran.startError !== null) {
    return read(
      ran.startError.code === "ENOENT"
        ? failure("cli_failed", `the claude CLI is not installed on this host (${command()} was not found); install @anthropic-ai/claude-code, or set SEEKER_CLAUDE_BIN`)
        : failure("cli_failed", `the claude CLI could not be started: ${ran.startError.message}`),
      null,
    );
  }
  if (ran.timedOut) {
    return read(failure("request_failed", "the Claude CLI did not answer in time and was stopped; this is tried again on the next run"), null, { why: "no answer in time", crash: false });
  }
  const payload = cliPayload(ran.stdout);
  const text = typeof payload?.result === "string" ? payload.result : "";
  const said = [text, ran.stderr, payload === null ? ran.stdout : ""].join("\n");
  const status = payload?.api_error_status ?? null;
  // Failed by the CLI's own signals only: its exit, `is_error`, or an error
  // subtype. Never by what the model's answer says (security finding A).
  const failed = payload === null ? ran.code !== 0 : payload.is_error === true || ran.code !== 0 || isErrorSubtype(payload.subtype);

  if (failed) {
    // Out of turns first: a call that ran out of turns may carry the model's
    // last words, and those are never the limit.
    if (payload?.subtype === "error_max_turns") {
      return read(failure("truncated", `the Claude CLI used its ${String(count(payload.num_turns) ?? "")} turn(s) without finishing; this is tried again on the next run`), payload);
    }
    if (isUsageLimit(said, status)) {
      return read(failure("usage_limit", `Claude's usage limit is reached (${firstLine(text || ran.stderr || ran.stdout)})`), payload);
    }
    if (status === 401 || status === 403 || SIGNED_OUT.test(said)) {
      return read(
        failure(
          "cli_failed",
          `the Claude CLI is not signed in (${firstLine(text || ran.stderr)}). Make a token with \`claude setup-token\` and put it in .env as CLAUDE_CODE_OAUTH_TOKEN`,
        ),
        payload,
      );
    }
    if (isProviderBusy(said, status)) {
      const busy = firstLine(text || ran.stderr || ran.stdout);
      return read(failure("provider_error", `Claude did not answer (${busy}); this is tried again on the next run`), payload, { why: busy, crash: false });
    }
    if (isRequestRefused(said, status)) {
      const refusal = firstLine(text || ran.stderr || ran.stdout);
      const why = typeof status === "number" ? `status ${String(status)}: ${refusal}` : refusal;
      return read(failure("request_refused", `Claude refused this request (${why}); this role is not asked again today`), payload, null, { why });
    }
    // Neither the limit, nor sign-in, nor a refusal it named: one role's call
    // failed, and the count of calls in a row that did not answer decides
    // whether the run goes on.
    return read(
      failure("provider_error", `the Claude CLI exited ${String(ran.code)}: ${firstLine(text || ran.stderr || ran.stdout) || "it said nothing"}; this role waits for the next run`),
      payload,
      { why: `it exited ${String(ran.code)}`, crash: true },
    );
  }
  if (payload === null) {
    if (isLimitNotice(ran.stdout)) return read(failure("usage_limit", `Claude's usage limit is reached (${firstLine(ran.stdout)})`), null);
    return read(failure("unparseable", `the Claude CLI's output was not its JSON: ${firstLine(ran.stdout)}`), null);
  }
  if (text.trim() === "") return read(failure("empty_reply", "the model returned no content"), payload);
  // An answer that is not an error is the model's, and its words are never the
  // limit: only a notice the model wrote nothing towards is the CLI's own.
  if (modelWroteNothing(payload) && isLimitNotice(text)) return read(failure("usage_limit", `Claude's usage limit is reached (${firstLine(text)})`), payload);
  return read({ ok: true, text, instrument: `claude-cli:${answeringModel(payload, alias) ?? alias}${suffix}`, searches: searchesOf(payload) }, payload);
}

/** Calls in a row in this run that Claude did not answer (`RunRead.unanswered`). */
let unansweredInARow = 0;

/** Whether every call in that run of them was an exit the CLI did not explain. */
let onlyCrashes = true;

/** Roles in a row in this run that a request was refused for (`RunRead.refused`). */
let refusedRoles = 0;

/** The role the run's calls are for (`claudeCliRole`), or null while none is named. */
let role: string | null = null;

/** Whether that role asked Claude anything, and whether a request for it was refused. */
let roleAsked = false;
let roleRefused = false;

/** Once `UNANSWERED_LIMIT` were reached: the stop every later call in the run returns, unasked. */
let unavailable: AskFailure | null = null;

/**
 * Start the count again. A run is one process and starts at nought; this is
 * for tests, which make many calls in one, and nothing in a run calls it.
 */
export function resetClaudeCliBreaker(): void {
  unansweredInARow = 0;
  onlyCrashes = true;
  refusedRoles = 0;
  role = null;
  roleAsked = false;
  roleRefused = false;
  unavailable = null;
}

/**
 * Name the role the run's calls are for from here on, so refusals are counted
 * per role (the coordinator's ruling of 23 October 2026, on re-review 3
 * Minor 1). The role named before ends here: one that asked Claude something
 * and had nothing refused starts the count of refused roles again, and one
 * that asked nothing changes nothing. Naming the role in hand again changes
 * nothing either, so a step that works on it from inside another (a review's
 * revision) does not end it. Until a role is named, each call is a role of
 * its own, as calls were counted before.
 */
export function claudeCliRole(id: string): void {
  if (id === role) return;
  endRole();
  role = id;
}

/** The role in hand ends. See `claudeCliRole`. */
function endRole(): void {
  if (roleAsked && !roleRefused) refusedRoles = 0;
  roleAsked = false;
  roleRefused = false;
}

/**
 * The outcome, as the breaker sees it. An answer of any kind starts the count
 * again; a call Claude did not answer adds one, and the one that reaches
 * `UNANSWERED_LIMIT` stops the run, in one line. Refusals are counted by
 * role, on a count of their own (`countedInRole`).
 *
 * Which stop depends on what the calls were (the coordinator's ruling of
 * 23 October 2026, on concern 3 of fix round 1). With a timeout, a 5xx or
 * "Overloaded" among them it is an outage on Anthropic's side:
 * `claude_unavailable`, a clean stop. With nothing but exits the CLI did not
 * explain it is the CLI failing on this host (a module that will not load, a
 * broken binary, a sign-in failure worded some new way): `cli_failed`, which
 * fails the run, so a broken install never reads as a quiet night. Both name
 * the last exit or reason.
 */
function counted(read: RunRead): ClaudeCliAnswer | AskFailure {
  const outcome = countedInRole(read);
  // A call made while no role is named is a role of its own.
  if (role === null) endRole();
  return outcome;
}

function countedInRole(read: RunRead): ClaudeCliAnswer | AskFailure {
  roleAsked = true;
  // Refusals are counted on their own (re-review Important 2, 23 October
  // 2026), and per role (re-review 3 Minor 1). One is about its request,
  // which is one role's. The same refusal for every role (an alias that
  // resolves to a retired model, a parameter the API no longer takes) is this
  // host's, and would otherwise read as a night with nothing to send: the
  // third role in a row fails the run, naming the status. An answer to
  // another of the role's calls changes nothing, since the step refused may
  // be a role's last: only a role that ends without a refusal starts the
  // count again (`claudeCliRole`).
  if (read.refused !== null) {
    unansweredInARow = 0;
    onlyCrashes = true;
    if (!roleRefused) {
      roleRefused = true;
      refusedRoles += 1;
    }
    if (refusedRoles < UNANSWERED_LIMIT) return read.outcome;
    unavailable = failure(
      "cli_failed",
      `the Claude CLI's requests for ${String(UNANSWERED_LIMIT)} roles in a row were refused (the last: ${read.refused.why}); nothing more is asked of it in this run`,
    );
    return unavailable;
  }
  if (read.unanswered === null) {
    unansweredInARow = 0;
    onlyCrashes = true;
    return read.outcome;
  }
  unansweredInARow += 1;
  onlyCrashes = onlyCrashes && read.unanswered.crash;
  if (unansweredInARow < UNANSWERED_LIMIT) return read.outcome;
  const times = `${String(UNANSWERED_LIMIT)} times in a row (the last: ${read.unanswered.why})`;
  unavailable = onlyCrashes
    ? failure("cli_failed", `the Claude CLI failed on this host ${times}; nothing more is asked of it in this run`)
    : failure("claude_unavailable", `Claude did not answer ${times}; nothing more is asked of it in this run`);
  return unavailable;
}

/**
 * Ask the CLI once and record the call. No retry: a timeout or a dropped
 * answer is a role that waits for the next run, and a refusal asked again is
 * refused again.
 *
 * Refused before anything is spawned for a route that is not `claude-cli`: the
 * route is made by `claudeCliRoute`, which checks the allowlist, and nothing
 * else may make one. Refused too, unasked, once Claude has not answered
 * `UNANSWERED_LIMIT` times in a row in this run.
 */
export async function askClaudeCli(route: ModelRoute, call: ClaudeCliCall): Promise<ClaudeCliAnswer | AskFailure> {
  if (route.kind !== "claude-cli") return failure("no_route", "the Claude CLI answers only on its own route");
  if (unavailable !== null) return unavailable;
  const research = call.tools === "research";
  const ran = await runOnce(
    claudeCliArgs(route.model, call, route.effort ?? null),
    call.prompt,
    call.timeoutMs ?? (research ? timeouts.research : timeouts.json),
  );
  const read = readRun(ran, route.model, route.effort ?? null);
  // Every call that ran is a line, failures included: a limit answer or a
  // timeout still spent some of the plan. A CLI that never started spent
  // nothing and is not a call.
  if (ran.startError === null) {
    await recordUsage(
      { kind: route.kind, model: read.model },
      reportedUsage(read.payload),
      read.outcome.ok,
      { costUsd: 0, ...(research ? { webSearchCalls: searchesOf(read.payload) ?? undefined } : {}) },
    );
  }
  if (read.outcome.ok && read.answeredModel !== null) answeredBy.set(route.model, read.answeredModel);
  return counted(read);
}
