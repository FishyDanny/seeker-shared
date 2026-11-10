// Run a pipeline script as a child process.
//
// The dashboard needs to re-render a resume when the operator attaches a variant,
// and a cover letter when they edit one. Both are pipeline step 4, and CLAUDE.md
// is explicit that a pipeline step is run rather than reimplemented — so this
// spawns the real script instead of growing a second layout engine inside the
// server. There is already a weaker renderer here (pdf.ts, seed-only); a third
// would guarantee the three drift apart.
//
// Arguments go as an argv array with no shell, and the job id is pattern-checked
// before it gets there. The id reaches this from a route parameter, and a shell
// string would turn that into command injection.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { profileDirs, profileRoot, REPO_ROOT, ROOT } from "./profiles.js";

/** Job ids are slugified title-company-hash; nothing else may reach a child process. */
const JOB_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,199}$/i;

export function isSafeJobId(id: string): boolean {
  return JOB_ID_PATTERN.test(id);
}

export interface RunResult {
  ok: boolean;
  /** Combined stdout and stderr, for reporting a failure rather than hiding it. */
  output: string;
}

/** How a child is spawned, beyond what every step does. */
interface RunOptions {
  /**
   * Run the script with node and the tsx loader, directly and with no shell,
   * where the default goes through `npx`, which on Windows needs one.
   *
   * For a child handed a string a person typed. On Windows the shell joins the
   * argument list into one command line, so a link with `&`, `|`, `^` or `%` in
   * it would be read by cmd.exe whatever the checks before it made of it.
   * Without a shell every argument is exactly one argv entry on every platform,
   * which is how `make-application.ts` spawns its own children.
   */
  direct?: boolean;
  /** Called with each piece of output as it arrives, and with the stream it came from. */
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
  /** Stop the child, and say so in its output, if it has not finished by then. For a child a request is waiting on. */
  timeoutMs?: number;
}

function run(script: string, args: string[], extraEnv: Record<string, string> = {}, options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const spawnOptions = {
      // REPO_ROOT, not ROOT. The scripts are code that ships with the checkout,
      // the same call the server already makes for dashboard/dist and
      // mcp/seeker-mcp.mjs. This said ROOT until 20 August 2026, which meant
      // that with SEEKER_ROOT set, every spawn ran with a cwd that did not
      // exist — and Node reports a missing cwd as ENOENT against the shell
      // binary, so the message read `spawn C:\Windows\system32\cmd.exe ENOENT`
      // and said nothing whatever about the directory that was actually
      // missing. Every readiness report, apply plan and contact lookup in the
      // dashboard 500'd with that.
      cwd: join(REPO_ROOT, "pipeline"),
      // And the data root goes with it, because fixing only the cwd would have
      // been worse than the bug: the spawn would succeed and the child would
      // read the repository's own profiles/ and sync/ while the server read the
      // redirected ones. No error, both halves working, on different data.
      // `pipeline/src/paths.ts` honours this with the same
      // refuse-if-it-does-not-exist rule the server applies.
      // `extraEnv` is how free text reaches a child: the environment is never
      // shell-interpolated, where an argument on Windows is (see `shell` below).
      env: { ...process.env, SEEKER_ROOT: ROOT, ...extraEnv },
      windowsHide: true,
    };
    const child =
      options.direct === true
        ? spawn(process.execPath, ["--import", "tsx", join("src", script), ...args], spawnOptions)
        : spawn("npx", ["tsx", join("src", script), ...args], {
            ...spawnOptions,
            // npx resolves through a shim on Windows, so the shell is required for the
            // executable lookup. Every argument is still passed as a separate argv
            // entry and the only caller-supplied one is an id matched against
            // JOB_ID_PATTERN above, so nothing here is shell-interpolated.
            shell: process.platform === "win32",
          });

    let output = "";
    let timedOut = false;
    const timer =
      options.timeoutMs === undefined
        ? null
        : setTimeout(() => {
            timedOut = true;
            child.kill();
          }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      const piece = chunk.toString();
      output += piece;
      options.onOutput?.(piece, "stdout");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const piece = chunk.toString();
      output += piece;
      options.onOutput?.(piece, "stderr");
    });
    child.on("error", (err: Error) => {
      if (timer !== null) clearTimeout(timer);
      resolve({ ok: false, output: `could not start ${script}: ${err.message}` });
    });
    child.on("close", (code: number | null) => {
      if (timer !== null) clearTimeout(timer);
      resolve(
        timedOut
          ? { ok: false, output: `${output}\n${script} did not finish in ${String(Math.round((options.timeoutMs ?? 0) / 1000))} seconds and was stopped` }
          : { ok: code === 0, output },
      );
    });
  });
}

/** Re-render one resume PDF from sync/<slug>/resumes/<id>.txt. */
export async function renderResume(slug: string, id: string): Promise<RunResult> {
  if (!isSafeJobId(id)) return { ok: false, output: `unsafe job id: ${id}` };
  return run("render-resume.ts", ["--profile", slug, id]);
}

/** Re-render one cover letter PDF, merging the operator's edits. */
export async function renderCoverLetter(slug: string, id: string): Promise<RunResult> {
  if (!isSafeJobId(id)) return { ok: false, output: `unsafe job id: ${id}` };
  return run("render-cover-letter.ts", ["--profile", slug, id]);
}

/** What one role's letter run is called among the step runs, and in `usesModel`. */
export function letterRunName(id: string): string {
  return `write_letter:${id}`;
}

/**
 * Write the cover letter for one role, then render it. Added 14 October 2026:
 * a role's page had no way to ask for its letter. Since 21 October the page
 * offers it only where "Make my application" cannot run (Task 23), and since
 * 22 October it is the only way left to start `--letters-only` from the web.
 *
 * This is `ai-score.ts --letters-only` narrowed to one id, which that script
 * already accepts. It writes through the same door,
 * `land/cover-letters.ts`, with every refusal there: the threshold, an
 * estimate, a reserved role, the numbers check and the AI-tells list. A
 * refused letter is reported and nothing is written; nothing repairs it.
 *
 * The id is its own argv entry after `isSafeJobId`, never interpolated.
 */
export async function writeLetterFor(slug: string, id: string): Promise<RunResult> {
  if (profileDirs(slug) === null) return { ok: false, output: `unusable profile slug: ${slug}` };
  if (!isSafeJobId(id)) return { ok: false, output: `unsafe job id: ${id}` };
  const wrote = await run("ai-score.ts", ["--profile", slug, "--letters-only", "--limit", "1", id], {
    SEEKER_RUN_ORIGIN: "dashboard",
  });
  if (!wrote.ok) return wrote;
  const dirs = profileDirs(slug);
  if (dirs === null || !existsSync(join(dirs.coverLettersDir, `${id}.json`))) return wrote;
  const rendered = await run("render-cover-letter.ts", ["--profile", slug, id]);
  return { ok: rendered.ok, output: `${wrote.output}\n${rendered.output}` };
}

/** What one role's application run is called among the step runs, and in `usesModel`. */
export function applicationRunName(id: string): string {
  return `make_application:${id}`;
}

/**
 * Make the application for one role: `make-application.ts`, which researches
 * the employer, writes the resume and the letter through their doors, reads the
 * form and renders the PDFs, then assembles the pack he sends himself.
 *
 * It takes minutes, so the caller passes `onOutput` and keeps the run record up
 * to date as the child prints: the page shows the step the run has reached
 * while it is going, which it could not if the output arrived only at exit.
 *
 * The id is its own argv entry after `isSafeJobId`, never interpolated, and the
 * child runs without a shell. `SEEKER_RUN_ORIGIN` names a button in the
 * model-run lock the script takes, so a timer refused because of this run can
 * say who started it.
 */
export async function makeApplicationFor(
  slug: string,
  id: string,
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void,
): Promise<RunResult> {
  if (profileDirs(slug) === null) return { ok: false, output: `unusable profile slug: ${slug}` };
  if (!isSafeJobId(id)) return { ok: false, output: `unsafe job id: ${id}` };
  return run("make-application.ts", ["--profile", slug, id], { SEEKER_RUN_ORIGIN: "dashboard" }, { direct: true, onOutput });
}

/** The longest a pasted link may be. */
const MAX_AD_LINK = 2048;

/**
 * Whether a string is a web address the ingest may be handed: http or https, at
 * most 2048 characters, no whitespace or control characters, and one the URL
 * parser reads. Whether the page may then be fetched is `ingest-url`'s to say
 * (robots.txt, private addresses, SEEK), and its refusal is shown as it words it.
 */
export function isPlainWebAddress(value: string): boolean {
  if (value === "" || value.length > MAX_AD_LINK) return false;
  if (!/^https?:\/\//i.test(value) || /[\s\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/** How long a request waits for an ad to be taken before the child is stopped. */
const INGEST_TIMEOUT_MS = 90_000;

/**
 * Take one job ad that no scraper reached: from a link, or from text pasted in.
 *
 * This fetches nothing itself. `ingest-url.ts` does, through the guard every
 * page nobody chose goes through (robots.txt first, private addresses and
 * redirects into them refused, SEEK never fetched), and a link it will not read
 * is answered with a request to paste the text. What the server adds is the
 * boundary to the child: a link only when it is a plain http(s) address, and
 * text only through a temporary file, as `runWithBatch` hands a batch over, so
 * the ad never rides on a command line. The child runs without a shell, so a
 * link with `&` in it is one argument on every platform.
 *
 * Returns the new role's id, read from the last JSON line the child printed (a
 * warning can follow it). The ad is written to `sync/<slug>/raw/` and nothing
 * else; it is scored when the application is made.
 */
export async function ingestAd(
  slug: string,
  input: { url?: string; title?: string; company?: string; text?: string },
): Promise<RunResult & { id: string | null }> {
  // A refusal the server makes is worded as the ingest words its own, with the
  // same prefix, so `ingestMessage` shows it and shows nothing else (final
  // review D, M7).
  const refuse = (why: string): RunResult & { id: string | null } => ({ ok: false, output: `[ingest-url] ${why}`, id: null });
  if (profileDirs(slug) === null) return refuse(`unusable profile slug: ${slug}`);

  const url = (input.url ?? "").trim();
  const title = (input.title ?? "").trim();
  const company = (input.company ?? "").trim();
  const text = input.text ?? "";
  if (url !== "" && !isPlainWebAddress(url)) {
    return refuse("that is not a web address to read the ad from: it must start with http:// or https://, have no spaces, and be under 2048 characters");
  }
  if (url === "" && text.trim() === "") return refuse("give a link to the ad, or paste its text");

  let result: RunResult;
  if (text.trim() !== "") {
    let dir: string;
    try {
      dir = await mkdtemp(join(tmpdir(), "seeker-paste-"));
    } catch (err) {
      console.error(`[ingest-url] could not create a temporary directory: ${String(err)}`);
      return refuse("Seeker could not take that ad in just now. Nothing was saved.");
    }
    const path = join(dir, "ad.json");
    try {
      // Only the four fields the ingest takes; it refuses any other.
      await writeFile(path, JSON.stringify({ title, company, text, ...(url === "" ? {} : { url }) }), "utf8");
      result = await run("ingest-url.ts", ["--profile", slug, "--from-file", path], {}, { direct: true, timeoutMs: INGEST_TIMEOUT_MS });
    } catch (err) {
      console.error(`[ingest-url] could not write the ad: ${String(err)}`);
      return refuse("Seeker could not take that ad in just now. Nothing was saved.");
    } finally {
      // The ad's text does not stay in the system temp directory after the
      // script has read it.
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  } else {
    // A link alone. The title and company are optional overrides for a page
    // that does not name them; one starting with a dash would be read by the
    // ingest's own argument parser as another flag. `--pasted`: a link he
    // pasted is his role, stored as pasted, so the autopilot never sends it and
    // liveness and the recheck never open it (final review D1 = C6).
    if (title.startsWith("-") || company.startsWith("-")) return refuse("a title or company may not start with a dash");
    result = await run("ingest-url.ts", linkIngestArgs(slug, { url, title, company }), {}, { direct: true, timeoutMs: INGEST_TIMEOUT_MS });
  }

  const line = result.ok ? lastJsonLine(result.output) : null;
  let id: string | null = null;
  if (line !== null) {
    const parsed = JSON.parse(line) as { id?: unknown };
    if (typeof parsed.id === "string" && isSafeJobId(parsed.id)) id = parsed.id;
  }
  // A child that exited cleanly and named no usable id did not take the ad.
  return { ok: result.ok && id !== null, output: result.output, id };
}

/**
 * The arguments a link is handed to `ingest-url` with. `--pasted`: a link he
 * pasted is his role, stored as pasted, so the autopilot never sends it and
 * liveness and the recheck never open it (final review D1 = C6). The title and
 * company are optional overrides for a page that does not name them; one
 * starting with a dash would be read by the ingest's own parser as a flag, and
 * the caller has refused it before this. Exported so a test reads them back
 * through the ingest's own reader.
 */
export function linkIngestArgs(slug: string, link: { url: string; title: string; company: string }): string[] {
  return [
    "--profile",
    slug,
    "--url",
    link.url,
    "--pasted",
    ...(link.title === "" ? [] : ["--title", link.title]),
    ...(link.company === "" ? [] : ["--company", link.company]),
  ];
}

/**
 * The sentence `ingest-url` gave for refusing an ad: its last `[ingest-url]`
 * line, found by that prefix and never by position (the last line is often a
 * runtime warning). A refusal the server itself made carries the same prefix.
 * Anything else the child printed -- a crash's error class and stack, a path, a
 * timeout -- is not shown: the answer is empty, and the page puts its own
 * sentence for the mode beside the field (final review D, M7). The full output
 * is in the server's log.
 */
export function ingestMessage(output: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = /^\[ingest-url\]\s+(\S.*)$/.exec(lines[i] ?? "");
    if (match !== null) return match[1] ?? "";
  }
  return "";
}

/**
 * An address that may be written into somebody's record.
 *
 * It reaches profile-new.ts through the environment, never argv, so nothing
 * here is about a shell. What is refused is whitespace, control characters and
 * square brackets -- `[LIKE_THIS]` is how USER.md says "not settled", and an
 * address that reads as a placeholder is refused as one. `o'neil@` and `a&b@`
 * are ordinary addresses and were refused until 24 September 2026, which made
 * the registration form answer 500 for them.
 */
export function isSafeEmail(value: string): boolean {
  if (value.length > 254 || /[\s\x00-\x1f\x7f[\]]/.test(value)) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const domain = value.slice(at + 1);
  return /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(domain);
}

/** Run contact discovery for one role, writing sync/<slug>/contacts/<id>.json. */
export async function discoverContacts(slug: string, id: string): Promise<RunResult> {
  if (!isSafeJobId(id)) return { ok: false, output: `unsafe job id: ${id}` };
  return run("contacts.ts", ["--profile", slug, id]);
}

/**
 * Read the profile's application-answer bank.
 *
 * Runs the pipeline's parser rather than a second copy of it here, for the same
 * reason `verifyContact` runs the pipeline's verifier: two parsers of USER.md
 * would eventually disagree about someone's work rights in front of them, with
 * nothing on screen to say which was right. The script prints one JSON line.
 */
export async function readApplyAnswers(slug: string): Promise<RunResult> {
  return run("apply.ts", ["--profile", slug, "--answers"]);
}

/**
 * Read the profile's readiness report.
 *
 * Spawned rather than reimplemented, for the reason `readApplyAnswers` gives:
 * this parses USER.md, and a second parser here would eventually disagree with
 * the pipeline's about whether a block is citable — with the dashboard reporting
 * one answer and the resume built on the other.
 */
export async function readReadiness(slug: string): Promise<RunResult> {
  // Kept until USER.md or search.json moves, the two files the report is
  // read from. The profile banner, the setup guide and the health check all
  // ask for it, and each ask was a child process: about 0.7 s of the Pi's CPU
  // (14 October 2026). A failed run is never kept.
  let root: string;
  try {
    root = profileRoot(slug);
  } catch {
    return run("readiness.ts", ["--profile", slug, "--json"]);
  }
  const key = `${await fileKey(join(root, "USER.md"))}|${await fileKey(join(root, "search.json"))}`;
  const held = readinessHeld.get(slug);
  if (held !== undefined && held.key === key) return held.result;
  const result = await run("readiness.ts", ["--profile", slug, "--json"]);
  if (result.ok) readinessHeld.set(slug, { key, result });
  return result;
}

const readinessHeld = new Map<string, { key: string; result: RunResult }>();

/** Size and mtime, or "absent". Enough to tell a file was rewritten. */
async function fileKey(file: string): Promise<string> {
  try {
    const info = await stat(file);
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return "absent";
  }
}

/**
 * Read the block mirror: what each block records, and what its siblings record
 * that it does not.
 *
 * Spawned for the reason `readReadiness` gives. It parses USER.md, and a second
 * parser here would eventually disagree with the pipeline's about what a block
 * is - with this panel describing one file and every generated document built
 * from another reading of it.
 */
export async function readBlockMirror(slug: string): Promise<RunResult> {
  return run("block-mirror.ts", ["--profile", slug, "--json"]);
}

/** Read the staleness report: which artefacts cite a block that has since changed. */
export async function readStaleness(slug: string): Promise<RunResult> {
  return run("stale.ts", ["--profile", slug, "--json"]);
}

/** Build the fill plan for one role, writing sync/<slug>/apply-plans/<id>.json. */
export async function buildApplyPlan(slug: string, id: string): Promise<RunResult> {
  if (!isSafeJobId(id)) return { ok: false, output: `unsafe job id: ${id}` };
  return run("apply.ts", ["--profile", slug, id]);
}

/**
 * Re-check one address, without re-running the whole discovery.
 *
 * The script prints a single JSON line, parsed by the caller. Reimplementing the
 * MX and SMTP logic here would put a second answer to "is this deliverable?" in
 * the codebase, and the two would eventually disagree in front of the operator.
 */
export async function verifyContact(email: string): Promise<RunResult> {
  if (!isSafeEmail(email)) return { ok: false, output: `unsafe address: ${email}` };
  return run("contacts.ts", ["--verify", email]);
}

/**
 * Free text that may be written into a new profile: a name, a discipline.
 *
 * Until 24 September 2026 this was `[A-Za-z0-9 ,.'()/-]{1,80}`, because the
 * values reached profile-new.ts as arguments and the Windows spawn goes through
 * a shell. Signing up as "Nguyễn Văn An" answered 500; so did José, any CJK
 * name, "R&D" and "C++". The values travel in the environment now, which no
 * shell interpolates, so the rule is about what belongs in a record:
 *
 *   - not empty, at most 120 characters;
 *   - no control characters or newlines, which would break the line they
 *     land on;
 *   - no square brackets, because `[LIKE_THIS]` is how USER.md says "not
 *     settled" and a name that reads as a placeholder is refused as one.
 */
export function isSafeProfileText(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "" || value.length > 120) return false;
  return !/[\x00-\x1f\x7f[\]]/.test(value);
}

/**
 * Sign in to SEEK for this profile, using the code SEEK emails.
 *
 * SEEK's candidate login is passwordless -- there is no password field on the
 * page -- so this does not break the rule that Seeker never handles a
 * credential. What it does need is the mailbox, because the code arrives there.
 *
 * **This is a real capability and the screen that offers it says so.** A saved
 * SEEK session is, in the words of the script that writes it, to be treated like
 * a password: anyone holding the file is signed in as that person. Offering it
 * behind a button rather than a command does not change that, which is why the
 * card carries a disclaimer rather than a spinner.
 *
 * Long-running: it opens a browser, asks SEEK for a code, and waits for the mail
 * to arrive. The caller runs it in the background and reports afterwards.
 */
/**
 * Which pipeline steps may be started from outside, and what each one is called.
 *
 * A fixed table rather than a script name taken from a request. The value
 * reaches `spawn` and the spawn goes through a shell on Windows, so the set of
 * things that can be run is decided here and a caller chooses from it -- there
 * is no path where a string from a client becomes a filename.
 *
 * Every step in it is one that only reads boards and writes into this profile's
 * own `sync/` tree. **Nothing that applies for anybody is in this table and
 * nothing that applies may be added to it.** Submission stays where CLAUDE.md
 * puts it: behind a recorded, plan-bound authorisation, never behind a tool
 * call. The autopilot is not reachable from here and neither is the driver.
 *
 * `args` are fixed here, beside the script, and never taken from a request.
 * The scraper caps are the entries that use them.
 *
 * ## Step 3b is not in this table, again
 *
 * It was, as `write_letters` (`ai-score.ts --letters-only` for the whole
 * profile), from 29 September to 22 October 2026. It left the web sequences
 * first (final review A, finding 7) and then the table (re-review, N2): on a
 * host that prepares just in time it wrote under the day's ceiling a letter for
 * every role at 60 or more with no research behind it, which the autopilot
 * never sends, and since the ceiling became one total for the host a single
 * press here or through the MCP `seeker_run_step` tool could spend every
 * profile's day. Letters for the roles the autopilot sends come from prepare
 * only; one role's letter is written from its page (`writeLetterFor`) only
 * where "Make my application" cannot run. What may never be added here is
 * anything that SENDS.
 */
interface RunnableEntry {
  script: string;
  label: string;
  args?: readonly string[];
  usesModel?: boolean;
}

const RUNNABLE = {
  scrape_seek: { script: "scrape.ts", label: "Search SEEK" },
  scrape_jora: { script: "jora.ts", label: "Search Jora" },
  scrape_workforce: { script: "workforce.ts", label: "Search Workforce Australia" },
  scrape_workable: { script: "workable.ts", label: "Search Workable" },
  // Capped per press. The nightly reads the rest; a button that read a whole
  // fund board page by page would hold somebody at "Find jobs" for half an hour.
  scrape_vc_boards: {
    script: "vc-boards.ts",
    label: "Read venture funds' job boards",
    args: ["--max-pages", "40"],
  },
  scrape_employers: { script: "employers.ts", label: "Read employer boards" },
  // Three page loads for a whole filtered search, so no cap per press is needed.
  scrape_unsw_connect: { script: "unsw-connect.ts", label: "Search UNSW Connect" },
  // Ten seconds a page by the site's own robots.txt, so a press reads a few
  // minutes' worth; the nightly reads more and the cache carries the rest.
  scrape_employment_hero: {
    script: "employment-hero.ts",
    label: "Read Employment Hero",
    args: ["--max-pages", "20"],
  },
  // Two requests for the list, then one employer page per new link, capped
  // per press; the nightly reads more and the cache carries the rest.
  scrape_unsw_employability: {
    script: "unsw-employability.ts",
    label: "Read UNSW's job list",
    args: ["--max-pages", "20"],
  },
  prefilter: { script: "prefilter.ts", label: "Sort what was found" },
  dedupe: { script: "dedupe.ts", label: "Group repeated listings" },
  // Labelled for what it does on a host with a route, which is delegate to
  // `ai-score.ts`. It said "Score without a model", which is only true where
  // there is no key and no router -- and on the host friends are pointed at,
  // there is a key.
  score: { script: "score.ts", label: "Score jobs", usesModel: true },
  render_resumes: { script: "render-resume.ts", label: "Render resume PDFs" },
  render_letters: { script: "render-cover-letter.ts", label: "Render letter PDFs" },
  validate: { script: "validate.ts", label: "Check every guardrail" },
  placement: { script: "placement.ts", label: "Check guardrail 8 placement" },
  stale: { script: "stale.ts", label: "Find superseded documents" },
} as const satisfies Record<string, RunnableEntry>;

export type RunnableStep = keyof typeof RUNNABLE;

/** One entry, widened so the optional fields can be read off any of them. */
function entryFor(step: RunnableStep): RunnableEntry {
  return RUNNABLE[step];
}

/**
 * Named runs of several steps, in order.
 *
 * A person who has just filled in their profile wants jobs on their board. They
 * do not want to learn that finding them is five steps, that sorting them is a
 * sixth, and that nothing scores anything until a seventh -- and until this
 * existed, the only button in the dashboard ran a SEEK sweep and stopped. That
 * left raw ads on one tab and an empty Roles tab forever, which is the exact
 * failure this repository is written against: a screen that looks like a quiet
 * job market and is actually a pipeline that stopped a third of the way through.
 *
 * Every entry is a list of steps already in RUNNABLE, so this adds no new
 * capability whatever -- **nothing that applies to a job may appear here**, for
 * the reason RUNNABLE itself gives: an application needs a standing policy, a
 * recorded authorisation and a plan hash, and a button has none of them.
 *
 * The board sweeps are all listed even though most profiles enable one or two.
 * A step for a board that is switched off exits cleanly having done nothing,
 * which is the same thing the nightly run does and is why the nightly can be one
 * list for everybody.
 */
export const SEQUENCES = {
  find_jobs: {
    label: "Find jobs for me",
    steps: [
      "scrape_seek",
      "scrape_jora",
      "scrape_workforce",
      "scrape_employers",
      "scrape_workable",
      "scrape_vc_boards",
      "scrape_unsw_connect",
      "scrape_employment_hero",
      "scrape_unsw_employability",
      "prefilter",
      "dedupe",
      "score",
    ],
  },
  /**
   * Everything after gathering: sort, group, score.
   *
   * For a worker that did the gathering itself. The desktop app sweeps the
   * boards on somebody's own machine and hands the ads back, and without this
   * they arrived and sat there -- raw ads on one tab and an empty Roles tab,
   * which is exactly the state the dashboard's own button used to leave people
   * in.
   *
   * Scoring stays here rather than moving into the app, because this is where
   * the record is and where the guardrails already run.
   */
  score_found: {
    label: "Score what was found",
    steps: ["prefilter", "dedupe", "score"],
  },
  /**
   * Sweep the boards and sort what came back, without scoring it.
   *
   * The launchpad's "Find jobs" button in a browser. Scoring is its own button
   * there, because it is the step that spends the model, and somebody who only
   * wanted to see what is out there should not be billed for it.
   */
  gather: {
    label: "Find jobs",
    steps: [
      "scrape_seek",
      "scrape_jora",
      "scrape_workforce",
      "scrape_employers",
      "scrape_workable",
      "scrape_vc_boards",
      "scrape_unsw_connect",
      "scrape_employment_hero",
      "scrape_unsw_employability",
      "prefilter",
      "dedupe",
    ],
  },
  /**
   * The PDFs both documents need.
   *
   * Scoring writes the tailored resume body; this renders it, and any letter
   * already written. Without the render the documents exist as text and an
   * application has nothing to upload, which is the state `score_found` alone
   * leaves a profile in until the nightly renders it.
   *
   * It wrote letters too, until 22 October 2026 (final review A, finding 7;
   * reversing ruling 333). On a host that prepares just in time those letters
   * were written under the day's ceiling for every role at 60 or more, with no
   * research behind them, so the autopilot sent none of them, and a press could
   * spend the day's limit before prepare wrote a letter it would send. Letters
   * for the roles the autopilot sends come only from prepare now; a role's own
   * page can still write that role's letter, or make its whole application.
   */
  tailor: {
    label: "Render resumes and letters",
    steps: ["render_resumes", "render_letters"],
  },
  /**
   * Everything after gathering, through to documents that can be sent.
   *
   * What the desktop app asks for when somebody presses "Complete workflow":
   * the app sweeps the boards on their own machine, hands the ads here, and
   * this sorts, scores and renders. Letters come from prepare (see `tailor`).
   * Applying stays on their machine, behind their policy.
   */
  after_gathering: {
    label: "Score and render what was found",
    steps: ["prefilter", "dedupe", "score", "render_resumes", "render_letters"],
  },
  /**
   * The whole of it on this server, for somebody in a browser with no app.
   *
   * Sweeping boards here works -- the image carries the browser libraries now
   * -- and it is the slower half. Applying is still not in it, for the reason
   * RUNNABLE gives, and nor are letters, for the reason `tailor` gives.
   */
  everything: {
    label: "Find, score and render",
    steps: [
      "scrape_seek",
      "scrape_jora",
      "scrape_workforce",
      "scrape_employers",
      "scrape_workable",
      "scrape_vc_boards",
      "scrape_unsw_connect",
      "scrape_employment_hero",
      "scrape_unsw_employability",
      "prefilter",
      "dedupe",
      "score",
      "render_resumes",
      "render_letters",
    ],
  },
} as const satisfies Record<string, { label: string; steps: readonly RunnableStep[] }>;

export type SequenceName = keyof typeof SEQUENCES;

export function isSequence(value: string): value is SequenceName {
  return Object.prototype.hasOwnProperty.call(SEQUENCES, value);
}

/**
 * Run a whole sequence, reporting each step as it goes.
 *
 * Steps run in order and a failure does NOT stop the rest. A board that was
 * unreachable tonight is not a reason to skip scoring what the other boards
 * found -- and the alternative, stopping at the first failure, would mean one
 * flaky site leaves somebody with an empty board and no scoring, which is the
 * thing this exists to prevent.
 *
 * What it will not do is pretend. The caller gets every step's result, so a run
 * where every board failed is distinguishable from a run where every board
 * worked and there were no jobs.
 */
/**
 * The one line of a step's output worth putting in front of a person.
 *
 * On success that is the last line: every one of these scripts prints its
 * counts last, including the zeroes, and the counts are the part somebody needs.
 *
 * On failure the last line is whatever the crash happened to end with, which is
 * a different kind of thing entirely. Playwright's launch error ends in a box of
 * ASCII art, so a newly registered account that pressed "Find jobs for me" was
 * shown, in full: `scrape_seek: FAILED — }`. One character, no cause, nothing to
 * do about it, beneath a run that reported itself finished.
 *
 * So a failure keeps the last few lines that read like prose -- three letters in
 * a row, and not punctuation alone. Falling back to the raw tail rather than to
 * nothing, because a bad line still beats a blank, and last of all to a sentence
 * saying it stopped without explaining itself, which is at least true.
 */
export function stepSummary(ok: boolean, output: string): string {
  const lines = output.trim().split(/\r?\n/).filter((l) => l.trim() !== "");
  if (ok) return lines.slice(-1)[0] ?? "";
  const prose = lines.filter(
    (l) =>
      /[A-Za-z]{3}/.test(l) &&
      !/^[\W_]+$/.test(l) &&
      // Stack frames and the object dump a thrown Error prints after them. They
      // are the last readable lines in almost every crash and say nothing about
      // the cause -- taking the last three gave "at main (...scrape.ts:243:30) {
      // / log: [], / name: 'Error'", which is readable and still useless.
      !/^\s*at\s/.test(l) &&
      !/^\s*\w+:\s*(?:\[\]|\{\}|\'[^']*')\s*,?\s*$/.test(l),
  );
  // The FIRST readable lines, not the last. What went wrong is stated at the top
  // of a crash; everything after it is where. On success it is the other way
  // round, which is why the two branches differ.
  return (
    prose.slice(0, 3).join(" / ") ||
    lines.slice(0, 3).join(" / ") ||
    "it stopped without saying why"
  );
}

export async function runSequence(
  name: SequenceName,
  slug: string,
  onStep: (step: RunnableStep, result: RunResult) => void,
): Promise<{ ok: boolean; results: Array<{ step: RunnableStep; ok: boolean; output: string }> }> {
  const results: Array<{ step: RunnableStep; ok: boolean; output: string }> = [];
  for (const step of SEQUENCES[name].steps) {
    const result = await runStep(step, slug);
    onStep(step, result);
    results.push({ step, ok: result.ok, output: result.output });
  }
  // Not "every step worked". The scoring step is the one that decides whether
  // anything reaches the board, and a sweep that found nothing on a board the
  // person does not use is not a failed run.
  //
  // A sequence with no scoring step is judged by what it is for: every step of
  // `tailor`, and for `gather` whether any board could be read at all. Until
  // `tailor` existed every sequence scored, and a rule that looked only for
  // `score` would have reported a tailor run whose every render failed as a
  // success.
  const scoring = results.find((r) => r.step === "score");
  if (scoring !== undefined) return { ok: scoring.ok, results };
  const boards = results.filter((r) => r.step.startsWith("scrape_"));
  if (boards.length > 0) return { ok: boards.some((r) => r.ok), results };
  return { ok: results.every((r) => r.ok), results };
}
/**
 * Ask the discovery step what job boards a company runs.
 *
 * Deliberately NOT in `RUNNABLE`, and not reachable through `/api/run`. That
 * table is steps that act on a profile's data; this takes a domain a person
 * typed and returns a report. It writes nothing — `--discover` never has.
 *
 * JSON rather than the printed form, because the difference between a slug the
 * employer published and one constructed from their domain is the entire safety
 * property, and a parser over prose is how that distinction gets lost.
 */
export async function discoverEmployerBoards(domain: string): Promise<RunResult> {
  return run("employers.ts", ["--discover", domain, "--json"]);
}

export function isRunnableStep(value: string): value is RunnableStep {
  return Object.prototype.hasOwnProperty.call(RUNNABLE, value);
}

export function runnableSteps(): Array<{ id: RunnableStep; label: string }> {
  return (Object.keys(RUNNABLE) as RunnableStep[]).map((id) => ({ id, label: RUNNABLE[id].label }));
}

/**
 * Run one pipeline step for one profile.
 *
 * The output is returned in full rather than reduced to a boolean, because
 * every one of these scripts reports its counts including the zeroes on purpose
 * -- "0 written" and "the endpoint moved" are the same exit code and different
 * situations, and a caller that only saw `ok` would report the second as a quiet
 * night.
 */
export async function runStep(step: RunnableStep, slug: string): Promise<RunResult> {
  if (profileDirs(slug) === null) return { ok: false, output: `unusable profile slug: ${slug}` };
  const entry = entryFor(step);
  // Named in the model-run lock the scoring scripts take, so a timer refused
  // because of this run can say a button started it (model-run-lock.ts).
  return run(entry.script, ["--profile", slug, ...(entry.args ?? [])], { SEEKER_RUN_ORIGIN: "dashboard" });
}

/**
 * Whether running this spends the model this install pays for.
 *
 * The server refuses a second one of these for a profile while one is running,
 * whatever it is called: `score_found` and `after_gathering` both score, and
 * two scorers racing over the same work list write the same evaluations and
 * pay for them twice.
 */
export function usesModel(stepOrSequence: string): boolean {
  // One role's letter is `ai-score.ts --letters-only` for one id, and spends the model.
  if (stepOrSequence.startsWith("write_letter:")) return true;
  // And so is making one role's whole application: research, resume and letter.
  if (stepOrSequence.startsWith("make_application:")) return true;
  if (isRunnableStep(stepOrSequence)) return entryFor(stepOrSequence).usesModel === true;
  if (isSequence(stepOrSequence)) {
    return SEQUENCES[stepOrSequence].steps.some((s) => entryFor(s).usesModel === true);
  }
  return false;
}

/**
 * Why this host cannot sign in to SEEK, or null when it can.
 *
 * Checked BEFORE anything is spawned, because the failure it prevents is a
 * misdiagnosis rather than a crash. `captureSessionWithEmailedCode` checks the
 * mailbox first and reports "the mailbox is not readable" — which is true, and
 * on this host it is also not the problem. The app image installs neither
 * himalaya nor a browser (Dockerfile line 87 sets
 * `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, deliberately: this container is not the
 * one that drives a browser, Dockerfile.pipeline is), and the sign-in path is
 * headed by design. So a button pressed here would always fail, always blame
 * the mailbox, and send somebody to fix a mailbox that is fine.
 *
 * That is the shape docs/checks.md keeps naming from the other direction: a
 * report that is accurate about the thing it looked at, and silent about the
 * thing that actually decided the outcome.
 */
export function seekLoginBlocker(): string | null {
  if (existsSync("/.dockerenv")) {
    // Names the path that works. An earlier version said signing in "has to
    // happen on the machine itself", which is true and names nothing -- and for
    // somebody with no terminal that is not a friendlier message, it is a dead
    // end. There is a working route on this host and it is worth pointing at.
    return (
      "Signing in to SEEK needs a real browser on a real computer, and this website is not " +
      "one — it runs on a small server with no screen. The Seeker app does it: you sign in to " +
      "SEEK yourself, in a normal browser window, and it remembers. Nothing was started."
    );
  }
  // Headed by design, and that is not an oversight to work around: the path was
  // written and verified against a real window, and seek-session.ts records that
  // a headless context drew Cloudflare's bot check twice while it was being
  // written. A server with no display cannot show one.
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return (
      "This machine has no screen, and signing in to SEEK opens a real browser window. The " +
      "Seeker app does it on your own computer instead. Nothing was started."
    );
  }
  return null;
}

/**
 * The last line of a child's output that parses as a JSON object, or null.
 *
 * Scanned BACKWARDS rather than taking the last line, and that is not fussiness.
 * Measured on a real refusal: `draft-blocks.ts` handed an invalid key printed
 * its `bad_key` reply and then, on Windows, a libuv assertion as the fetch
 * socket closed. The last line was `Assertion failed: !(handle->flags &
 * UV_HANDLE_CLOSING)`, and a caller taking it would have answered 500 to a
 * refusal that had already explained itself perfectly.
 * `run()` merges stdout and stderr into one string with no ordering guarantee
 * between the two streams, and `npx tsx` emits ExperimentalWarning and
 * deprecation notices on stderr. So the final line is routinely a warning, and a
 * caller taking it would report every one of the child's own considered
 * refusals as a server fault -- turning "no API key is set, connect Claude
 * instead" and "this PDF is a scan" into a 500, which are precisely the two
 * messages written to tell somebody what to do next.
 */
export function lastJsonLine(output: string): string | null {
  const lines = output.trim().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? "").trim();
    if (!line.startsWith("{")) continue;
    try {
      JSON.parse(line);
      return line;
    } catch {
      // Not this one. A line that starts with a brace and does not parse is
      // ordinary log output, not a broken reply.
    }
  }
  return null;
}

/**
 * Names of stored uploads that may be handed to a child process.
 *
 * `safeUploadName` already produced every filename in that directory, so this
 * re-states the same shape rather than trusting it: a name reaches argv here,
 * and on Windows the spawn above goes through a shell for npx's sake.
 */
const UPLOAD_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}\.(pdf|txt|md)$/;

/**
 * Draft achievement blocks from an uploaded resume.
 *
 * Spawned, never fetched from here, for the reason `readApplyAnswers` gives and
 * one more specific to this: the script reads OPENAI_API_KEY through
 * `pipeline/src/env.ts`, which is already the one reader of it. A `fetch` in the
 * server would be a second place a key is loaded from, and the two would
 * eventually disagree about which file is in force.
 *
 * It prints one JSON line and WRITES NOTHING. `appendBlocks` stays the only
 * thing that can add to a USER.md, and the drafts go through the person first.
 */
export async function draftBlocksFrom(slug: string, upload: string): Promise<RunResult> {
  if (profileDirs(slug) === null) return { ok: false, output: `unusable profile slug: ${slug}` };
  if (!UPLOAD_NAME_PATTERN.test(upload)) {
    return { ok: false, output: `unusable upload name: ${upload}` };
  }
  return run("draft-blocks.ts", ["--profile", slug, "--from", upload]);
}

export async function seekLogin(slug: string): Promise<RunResult> {
  if (profileDirs(slug) === null) return { ok: false, output: `unusable profile slug: ${slug}` };
  const blocker = seekLoginBlocker();
  if (blocker !== null) return { ok: false, output: blocker };
  return run("apply.ts", ["--profile", slug, "--seek-login", "--auto-code"]);
}

export async function scaffoldProfile(
  slug: string,
  name: string,
  discipline: string,
  email = "",
): Promise<RunResult> {
  if (!isSafeProfileText(name)) return { ok: false, output: `unsafe name: ${name}` };
  if (!isSafeProfileText(discipline)) {
    return { ok: false, output: `unsafe discipline: ${discipline}` };
  }
  // Checked the same way the other two are. It reaches a child process and it
  // is written into a file that gets copied onto a document sent to an
  // employer, so it is not exempt for being "just an address".
  if (email !== "" && !isSafeEmail(email)) {
    return { ok: false, output: `unsafe email: ${email}` };
  }
  // The three free-text values go in the environment, not argv: see
  // isSafeProfileText. `--from-env` tells profile-new.ts where to look.
  return run("profile-new.ts", ["--slug", slug, "--from-env"], {
    SEEKER_PROFILE_NAME: name,
    SEEKER_PROFILE_DISCIPLINE: discipline,
    SEEKER_PROFILE_EMAIL: email,
  });
}

/**
 * Land a batch of already-decided evaluations, or report why the batch was
 * refused.
 *
 * This is the only write path for step 3 output that the server offers, and it
 * exists so the MCP server can hand a model's judgement back without that
 * judgement bypassing a single check. `write-evaluations.ts` enforces the
 * tailoring threshold, carries the ad's own fields across from the raw file so
 * they cannot drift, checks guardrail 8 placement, and stamps
 * `sot_block_hashes`. Writing JSON into `sync/<slug>/jobs/` from here instead
 * would skip every one of those.
 *
 * A refusal is returned verbatim and is never repaired. CLAUDE.md is explicit
 * about the equivalent case for prose — "Report and refuse; never repair" — and
 * the reasoning is the same: a repair pass runs after the checks have already
 * passed judgement, which is precisely where it must not run.
 */
async function runWithBatch(script: string, slug: string, batch: unknown): Promise<RunResult> {
  let dir: string;
  try {
    dir = await mkdtemp(join(tmpdir(), "seeker-batch-"));
  } catch (err) {
    return { ok: false, output: `could not create a temporary directory: ${String(err)}` };
  }
  const path = join(dir, "batch.json");
  try {
    await writeFile(path, JSON.stringify(batch), "utf8");
    return await run(script, ["--profile", slug, path]);
  } catch (err) {
    return { ok: false, output: `could not write the batch: ${String(err)}` };
  } finally {
    // The batch holds somebody's resume text. It does not stay in the system
    // temp directory after the script has read it.
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function writeEvaluations(slug: string, batch: unknown): Promise<RunResult> {
  return runWithBatch("write-evaluations.ts", slug, batch);
}

/** Mirrors REQUEST_ID_PATTERN in special-requests.ts; nothing else reaches the child. */
const REQUEST_ID_ARG = /^r-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Record a special request's result through `special-request.ts`, which
 * refuses one naming a role this host never scored. The request id is the
 * only caller-supplied argument and is matched against its pattern first.
 */
export async function recordSpecialRequest(slug: string, requestId: string, result: unknown): Promise<RunResult> {
  if (requestId.length > 80 || !REQUEST_ID_ARG.test(requestId)) {
    return { ok: false, output: `"${requestId}" is not a request id` };
  }
  let dir: string;
  try {
    dir = await mkdtemp(join(tmpdir(), "seeker-request-"));
  } catch (err) {
    return { ok: false, output: `could not create a temporary directory: ${String(err)}` };
  }
  const path = join(dir, "result.json");
  try {
    await writeFile(path, JSON.stringify(result), "utf8");
    return await run("special-request.ts", ["--profile", slug, "--request", requestId, path]);
  } catch (err) {
    return { ok: false, output: `could not write the result: ${String(err)}` };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Land a batch of scraped ads that were gathered somewhere else.
 *
 * Step 1 output, which the server could not previously receive at all. It exists
 * so a worker on somebody's own machine can do the scraping and hand back the
 * result, rather than every board sweep having to happen on the host that serves
 * the dashboard.
 *
 * Spawned like every other batch, and for a reason sharper here than anywhere
 * else: `write-raw.ts` is the one place in this repository that writes a RawAd
 * from input it did not gather itself, and CLAUDE.md's step 1e rule is pointed
 * exactly at that act. Writing JSON into `sync/<slug>/raw/` from here would skip
 * the body floor, the truncation checks, the recomputed hash and the stamped
 * timestamp -- and a snippet that gets in is scored, tailored for and written
 * about to an employer with nothing downstream able to see it.
 */
export function writeRawAds(slug: string, batch: unknown): Promise<RunResult> {
  return runWithBatch("write-raw.ts", slug, batch);
}

/**
 * Land a mailbox scan that happened on somebody else's computer.
 *
 * Step 9 output, for the same reason `writeRawAds` exists for step 1: the
 * machine that can do the work is not always the one serving the dashboard.
 * Here it never is, for anybody but the operator -- reading a mailbox needs a
 * credential, and `desktop/src/core/mailbox.ts` records why that credential
 * lives on the person's own computer and not on this one.
 *
 * Spawned like every other batch rather than written from here, so the same
 * checks run whichever way it arrives. A signal with no quote is refused
 * there: a classification the operator cannot check against the employer's own
 * sentence is an assertion, and this system does not store those.
 */
export function writeEmailSignals(slug: string, batch: unknown): Promise<RunResult> {
  return runWithBatch("write-email-signals.ts", slug, batch);
}

export function writeCoverLetters(slug: string, batch: unknown): Promise<RunResult> {
  return runWithBatch("write-cover-letters.ts", slug, batch);
}

/** Run the guardrail check over everything a profile has generated. */
export function validateProfile(slug: string): Promise<RunResult> {
  return run("validate.ts", ["--profile", slug]);
}
