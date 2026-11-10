// Doing a night's work on this machine.
//
// This is `pipeline/src/worker.ts` rearranged for a place with no terminal: pull
// the profile, sweep the boards, push what was found. Same order, same
// endpoints, same refusals. What differs is how a step gets run — the CLI spawns
// `npx tsx src/scrape.ts`, and a packaged app has neither `npx` nor a checkout,
// so this forks the CommonJS bundles `build.mjs` compiled from that same source.
//
// ## The rules it inherits, and does not get to reinterpret
//
// **The server owns the record.** This holds no board, no statuses and no
// ledger, and nothing syncs back the other way. The dashboard in the window is
// the website, not a copy of it.
//
// **It earns no privileges.** Everything it pushes goes through the endpoints
// the MCP server already uses, which hand off to the same scripts a person runs
// by hand — the body floor, the recomputed hash, the thresholds, guardrail 8.
//
// **It can apply, and every gate that binds the Pi binds it.** The policy comes
// from the server and cannot be edited here; the authorisation goes through the
// same endpoint with the same plan hash; the submission ledger is pulled before
// the run and each entry pushed the moment it is written, so this machine can
// see what every other machine has already sent.
//
// Nothing here decides to apply. `config/auto-apply-policy.json` does, it is off
// until somebody types a phrase on the website to turn it on, and every field in
// it can only ever stop an application.

import { app } from "electron";
import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unpackedRoot } from "./paths.js";
import { browsersPath } from "./browsers.js";
import { himalayaBin, mailConfigPath, mailConfigured } from "./mailbox.js";
import { dataRoot, loadSettings } from "./store.js";
import { writeApplyBundle } from "./bundle.js";
import { coerceApplyConsent, mayAutoApply } from "../../../pipeline/src/apply/consent.js";

export interface RunEvent {
  kind: "step" | "log" | "done";
  /** Which step this is about, for the ones that name one. */
  step?: string;
  /** A line worth showing, already plain enough to put on screen. */
  text: string;
  ok?: boolean;
}

export type RunListener = (event: RunEvent) => void;

/** The boards, in the order the nightly host sweeps them. */
const BOARDS: Array<{ step: string; label: string; args?: string[] }> = [
  { step: "scrape", label: "SEEK" },
  { step: "jora", label: "Jora" },
  { step: "workforce", label: "Workforce Australia" },
  { step: "employers", label: "employers' own job pages" },
  { step: "workable", label: "Workable" },
  // Capped, like the website's button: a fund board is read one page per role,
  // and what is not read tonight is remembered and read on the next run.
  { step: "vc-boards", label: "venture funds' job boards", args: ["--max-pages", "60"] },
];

function stepFile(step: string): string {
  return join(unpackedRoot(), "dist", "steps", `${step}.cjs`);
}

/**
 * Run one compiled pipeline step and collect what it printed.
 *
 * `fork` rather than `spawn`, so it runs under Electron's own Node with no
 * dependence on anything being installed on the machine. `SEEKER_ROOT` points at
 * this app's data directory — never a checkout, which is the mistake the CLI
 * version had to be taught to refuse.
 */
async function runStep(
  step: string,
  args: string[],
  onLine: (line: string) => void,
): Promise<boolean> {
  const settingsForEnv = await loadSettings();
  return new Promise((resolve) => {
    const file = stepFile(step);
    if (!existsSync(file)) {
      // Named, rather than treated as a step that found nothing. A missing
      // bundle and an empty board look identical from the outside, and only one
      // of them is a broken build.
      onLine(`This copy of the app is missing the "${step}" step. Nothing ran.`);
      resolve(false);
      return;
    }

    const child = fork(file, args, {
      cwd: app.getPath("userData"),
      silent: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        SEEKER_ROOT: dataRoot(),
        PLAYWRIGHT_BROWSERS_PATH: browsersPath(),
        // What the applying path needs to reach the server, and nothing more.
        //
        // A personal token, never SEEKER_SERVICE_TOKEN: that is the one
        // principal which bypasses ownership, and a copy on a laptop would let
        // this machine read everybody's record. A personal token reaches exactly
        // the profiles its own account owns.
        SEEKER_API: settingsForEnv.server,
        SEEKER_TOKEN: settingsForEnv.token,
        // Off on the server's own host, where the local ledger IS the shared
        // one. On here it is what stops this machine applying to an employer the
        // Pi already wrote to.
        SEEKER_LEDGER_SYNC: "1",
        // Reading this person's replies.
        //
        // The account is named explicitly rather than left to a default.
        // pipeline/src/mail-account.ts records what the default used to be and
        // what it cost: every profile fell through to the operator's own
        // mailbox, so a stranger's dashboard was filled from mail addressed to
        // somebody else. There is no default any more, and this is the naming.
        HIMALAYA_BIN: himalayaBin(),
        HIMALAYA_CONFIG: mailConfigPath(),
        [`HIMALAYA_ACCOUNT_${settingsForEnv.profile.toUpperCase().replace(/-/g, "_")}`]: "seeker",
      },
    });

    const relay = (chunk: Buffer): void => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim() !== "") onLine(line.trim());
      }
    };
    child.stdout?.on("data", relay);
    child.stderr?.on("data", relay);
    child.on("error", (err: Error) => {
      onLine(`could not start: ${err.message}`);
      resolve(false);
    });
    child.on("close", (code) => resolve(code === 0));
  });
}

/**
 * Sign in to SEEK, in a real browser window, with the person doing the signing.
 *
 * The interactive path, not the emailed-code one. The Pi uses `--auto-code`
 * because nobody is sitting at it, and that needs a mailbox this machine has no
 * business holding credentials for. Here there is a person and a screen, which
 * is what `captureSession` was written for: it opens SEEK, waits for a signed-in
 * session to appear, saves it and closes.
 *
 * Seeker never sees the password. SEEK's candidate login does not have one — it
 * emails a code — and either way the typing happens in SEEK's own page.
 */
export async function connectSeek(emit: RunListener): Promise<boolean> {
  const settings = await loadSettings();
  if (settings.profile === "") {
    emit({ kind: "log", text: "Finish setting up first." });
    return false;
  }
  emit({
    kind: "step",
    step: "seek-login",
    text: "Opening SEEK. Sign in there, and this window will save it when you are done.",
  });
  const ok = await runStep("apply", ["--profile", settings.profile, "--seek-login"], (line) =>
    emit({ kind: "log", step: "seek-login", text: line }),
  );
  emit({
    kind: "done",
    ok,
    text: ok
      ? "Signed in to SEEK. This machine can now read your saved jobs."
      : "That did not finish. Nothing was saved, and any sign-in you already had is untouched.",
  });
  return ok;
}

/**
 * A GET against the server, for callers outside this file.
 *
 * The profile and the token come from the same place every other request
 * here uses them from, so a caller cannot reach a profile this machine is
 * not set up for.
 */
export async function apiGet(path: string): Promise<{ status: number; body: string }> {
  return api(path);
}

async function api(path: string, init: RequestInit = {}): Promise<{ status: number; body: string }> {
  const settings = await loadSettings();
  const sep = path.includes("?") ? "&" : "?";
  const url = `${settings.server}${path}${sep}profile=${encodeURIComponent(settings.profile)}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${settings.token}`,
      accept: "application/json",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(init.headers ?? {}),
    },
  });
  return { status: res.status, body: await res.text() };
}

/**
 * Bring this machine's copy of the profile up to date with the server's.
 *
 * Every run, not once at setup. The server's copy is the record — it is what
 * they edit on the website, what their Claude appends to, and what the setup
 * guide reports on. A local copy left to go stale would produce documents built
 * on a version of somebody's career they had already corrected.
 */
async function pullProfile(emit: RunListener): Promise<boolean> {
  const settings = await loadSettings();
  const dir = join(dataRoot(), "profiles", settings.profile);
  await mkdir(dir, { recursive: true });
  await mkdir(join(dataRoot(), "sync", settings.profile), { recursive: true });

  const sot = await api("/api/sot");
  if (sot.status !== 200) {
    emit({
      kind: "log",
      text:
        sot.status === 401
          ? "The website would not accept this app's sign-in. Sign in again from Settings."
          : sot.status === 404
            ? "This account does not have a profile by that name any more."
            : `Could not read your profile from the website (error ${String(sot.status)}).`,
    });
    return false;
  }

  const parsed = JSON.parse(sot.body) as { markdown?: unknown };
  if (typeof parsed.markdown !== "string" || parsed.markdown.trim() === "") {
    emit({
      kind: "log",
      text: "Your profile came back empty, so there is nothing to match jobs against yet.",
    });
    return false;
  }
  await writeFile(join(dir, "USER.md"), parsed.markdown, "utf8");

  // The file itself, not the settings panel's view of it. The pipeline parses
  // the real search.json, and the view drops anything it does not model — a lost
  // track is a whole discipline that stops being searched for.
  const search = await api("/api/search-config?raw=1");
  if (search.status !== 200) {
    emit({ kind: "log", text: "Could not read what you are looking for. Set it up on the website first." });
    return false;
  }
  await writeFile(join(dir, "search.json"), search.body, "utf8");
  return true;
}

/** Every ad this machine has gathered, ready to hand back. */
async function gatheredAds(): Promise<unknown[]> {
  const settings = await loadSettings();
  const dir = join(dataRoot(), "sync", settings.profile, "raw");
  if (!existsSync(dir)) return [];
  const ads: unknown[] = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      ads.push(JSON.parse(await readFile(join(dir, name), "utf8")));
    } catch {
      // One unreadable file is not a reason to drop a night's work.
    }
  }
  return ads;
}

/**
 * Send this run's mailbox scan to the dashboard.
 *
 * Through the same endpoint a person could call by hand, which hands off to
 * `write-email-signals.ts` -- the app earns no privileges, and the checks that
 * refuse a signal with no quote run whichever way it arrives.
 *
 * An empty scan is still sent. "The mailbox was read and nobody had replied" is
 * a different fact from "the mailbox has never been read", and this is the only
 * thing that can tell the dashboard which of them is true.
 */
async function pushSignals(emit: RunListener): Promise<void> {
  const settings = await loadSettings();
  const path = join(dataRoot(), "sync", settings.profile, "email-signals.json");
  if (!existsSync(path)) {
    emit({ kind: "log", step: "mail", text: "Nothing to send: the scan wrote no result." });
    return;
  }
  let scan: unknown;
  try {
    scan = JSON.parse(await readFile(path, "utf8"));
  } catch {
    emit({ kind: "log", step: "mail", text: "The scan result could not be read." });
    return;
  }
  const body = scan as { signals?: unknown[] };
  const res = await api("/api/email-signals", { method: "POST", body: JSON.stringify(scan) });
  if (res.status < 200 || res.status >= 300) {
    emit({ kind: "log", step: "mail", text: `Your dashboard would not take the replies (error ${String(res.status)}).` });
    return;
  }
  const found = Array.isArray(body.signals) ? body.signals.length : 0;
  emit({
    kind: "log",
    step: "mail",
    text:
      found === 0
        ? "Your mail was read. Nobody has replied yet."
        : `Your mail was read. ${String(found)} repl${found === 1 ? "y" : "ies"} to look at on your dashboard.`,
  });
}

interface IngestReply {
  submitted?: number;
  written?: number;
  refused?: number;
  /** Ads the dashboard already had, left as they were. Not a refusal. */
  known?: number;
  reasons?: string[];
}

/**
 * Bring the applying policy here, in the shape the pipeline's loader parses.
 *
 * Pulled every run and never edited locally. The policy is the person's standing
 * instruction, it is set on the website, and every field in it exists to STOP an
 * application — so a worker that kept its own copy would eventually be obeying
 * limits its owner had already tightened.
 */
async function pullPolicy(emit: RunListener): Promise<boolean> {
  const res = await api("/api/apply-policy");
  if (res.status !== 200) {
    emit({
      kind: "log",
      text: `Could not read your applying settings from the website (error ${String(res.status)}).`,
    });
    return false;
  }
  const dir = join(dataRoot(), "config");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "auto-apply-policy.json"), res.body, "utf8");
  return true;
}

/**
 * Whether this profile has actually asked for unattended applications.
 *
 * Read from what the server just handed over, and reported honestly. "Applying
 * is switched off" is the ordinary state and is not a failure — it is what
 * every account is until somebody agrees to it and types a phrase on the
 * website to change it.
 *
 * `enabled` on its own is not the answer, and the consent check is imported
 * from the pipeline rather than rewritten here. It is the same conjunction
 * `coerceProfile` computes, so this pre-check and the run it precedes cannot
 * disagree — and they would have: the compiled autopilot refuses without an
 * agreement, so a local `enabled === true` would have told somebody applying
 * was on and then done nothing all evening.
 */
function applyingEnabled(policyJson: string, slug: string): boolean {
  try {
    const parsed = JSON.parse(policyJson) as {
      profiles?: Record<string, { enabled?: unknown; consent?: unknown }>;
    };
    const entry = parsed.profiles?.[slug];
    if (entry === undefined) return false;
    return entry.enabled === true && mayAutoApply(coerceApplyConsent(entry.consent));
  } catch {
    return false;
  }
}

let running = false;

export function isRunning(): boolean {
  return running;
}

/** What the server should do with the ads once they have been handed over. */
export type AfterSearch = "score_found" | "after_gathering" | null;

export interface RunOptions {
  /**
   * The server sequence to start once the ads are in. `score_found` is what the
   * app has always done; the launchpad's Find jobs button asks for nothing, so
   * scoring stays its own button and its own decision to spend the AI.
   */
  then?: AfterSearch;
}

/**
 * The whole job, start to finish.
 *
 * Reports in plain sentences rather than step names and exit codes, and reports
 * every count including the zeroes — because "nothing was advertised" and
 * "nothing ran" produce the same empty screen and only one of them is fine.
 */
export async function runOnce(emit: RunListener, options: RunOptions = {}): Promise<boolean> {
  if (running) {
    emit({ kind: "log", text: "It is already running." });
    return false;
  }
  running = true;

  try {
    return await searchAndPush(emit, options.then === undefined ? "score_found" : options.then);
  } finally {
    running = false;
  }
}

/** The body of `runOnce`, callable from inside another run that already holds the flag. */
async function searchAndPush(emit: RunListener, then: AfterSearch): Promise<boolean> {
  {
    const settings = await loadSettings();
    if (settings.server === "" || settings.token === "" || settings.profile === "") {
      emit({ kind: "log", text: "Finish setting up first." });
      return false;
    }

    emit({ kind: "step", step: "pull", text: "Getting your profile from the website…" });
    if (!(await pullProfile(emit))) {
      emit({ kind: "done", text: "Stopped before searching.", ok: false });
      return false;
    }

    let anyBoardWorked = false;
    for (const board of BOARDS) {
      emit({ kind: "step", step: board.step, text: `Looking at ${board.label}…` });
      const ok = await runStep(board.step, ["--profile", settings.profile, ...(board.args ?? [])], (line) =>
        emit({ kind: "log", step: board.step, text: line }),
      );
      if (ok) anyBoardWorked = true;
    }

    // Reading replies, if a mailbox is connected.
    //
    // After the boards and before the push, so one run does both halves of what
    // this machine is for: finding roles, and finding out what came of the ones
    // already sent.
    //
    // Its failure never stops the run. A night that swept five boards and could
    // not reach a mailbox is a night that worked, and reporting it as a failure
    // would put a red mark against it -- the same reasoning the Pi applies to a
    // missing SEEK session.
    if (mailConfigured()) {
      emit({ kind: "step", step: "mail", text: "Checking who has replied…" });
      const scanned = await runStep("email-scan", ["--profile", settings.profile], (line) =>
        emit({ kind: "log", step: "mail", text: line }),
      );
      if (scanned) await pushSignals(emit);
      else {
        // Named, because the likeliest cause on this machine is specific and
        // permanent rather than a bad night: sorting replies needs a model, and
        // this computer has none. `email-scan` writes nothing at all in that
        // case, which is the right behaviour -- an unclassified signal file
        // would put "nobody has replied" on a dashboard that had read the mail
        // and understood none of it.
        emit({
          kind: "log",
          step: "mail",
          text:
            "Your mail was not sorted this time. Reading replies needs an AI, and this " +
            "computer does not have one set up — the lines above say which. Nothing was " +
            "written, so your dashboard is not claiming nobody replied.",
        });
      }
    }

    const ads = await gatheredAds();
    emit({
      kind: "step",
      step: "push",
      text: `Found ${String(ads.length)} job ad${ads.length === 1 ? "" : "s"} on this machine.`,
    });

    if (ads.length === 0) {
      // The two reasons are different and the person can act on only one of
      // them, so they are not collapsed into "no jobs found".
      emit({
        kind: "done",
        ok: false,
        text: anyBoardWorked
          ? "No job ads came back. Try widening what you are looking for on the website."
          : "None of the job boards could be read. That is a problem with this machine or your connection, not with the job market.",
      });
      return false;
    }

    emit({ kind: "step", step: "push", text: "Sending them to your dashboard…" });
    const push = await api("/api/raw", { method: "POST", body: JSON.stringify({ ads }) });

    let reply: IngestReply = {};
    try {
      reply = JSON.parse(push.body) as IngestReply;
    } catch {
      emit({ kind: "done", ok: false, text: `The website answered something unexpected (error ${String(push.status)}).` });
      return false;
    }

    // Refusals in full. The website is telling this machine that something it
    // gathered does not look like a job ad, and a count alone leaves somebody
    // with no idea whether their own copy is broken or the employer's page is.
    for (const reason of reply.reasons ?? []) {
      emit({ kind: "log", step: "push", text: `Not accepted: ${reason}` });
    }

    if (push.status !== 200) {
      emit({
        kind: "done",
        ok: false,
        text: `Your dashboard did not accept any of the ${String(reply.submitted ?? ads.length)} ads found. The reasons are above.`,
      });
      return false;
    }

    const added = `${String(reply.written ?? 0)} new job${reply.written === 1 ? "" : "s"} added to your dashboard${
      (reply.known ?? 0) > 0 ? `, ${String(reply.known)} already there` : ""
    }${(reply.refused ?? 0) > 0 ? `, ${String(reply.refused)} not accepted` : ""}`;
    if (then === null) {
      emit({
        kind: "done",
        ok: true,
        text: `${added}. Score them from the launchpad when you are ready.`,
      });
      return true;
    }

    emit({ kind: "done", ok: true, text: `${added}. Scoring them now…` });

    // Handing the ads over is not the job. Without this they arrive and sit
    // there -- raw ads on one tab and an empty Roles tab -- which is exactly the
    // state the website's own button used to leave people in, and it looks like
    // a quiet job market rather than a job half done.
    //
    // Scoring runs on the server, not here: that is where the record is and
    // where the guardrails already run.
    const scored = await api(`/api/run/sequence/${then}`, { method: "POST", body: "{}" });
    if (scored.status !== 202 && scored.status !== 200) {
      emit({
        kind: "done",
        ok: false,
        text:
          `The jobs were saved, but scoring them could not be started. Open your dashboard ` +
          `and press the button on the Roles tab — nothing found is lost.`,
      });
      return false;
    }

    emit({
      kind: "done",
      ok: true,
      // Deliberately does not claim they are scored yet. Scoring runs on the
      // server and takes its own time, and saying "done" over work that is
      // still going is how somebody concludes it found nothing.
      text:
        `${String(reply.written ?? 0)} job${reply.written === 1 ? "" : "s"} sent to your ` +
        `dashboard, and scoring has started there. It appears on the Roles tab as it finishes.`,
    });
    return true;
  }
}

/** How often, and for how long, to wait on a run the server is doing. */
const SERVER_POLL_MS = 10_000;
const SERVER_WAIT_MS = 2 * 60 * 60 * 1000;

interface ServerRunView {
  step?: unknown;
  running?: unknown;
  ok?: unknown;
  output?: unknown;
}

/**
 * Wait for a sequence the server is running, and say how it ended.
 *
 * Three answers, and `unknown` never collapses into either of the others. A run
 * record that vanished means the server restarted mid-run; treating that as a
 * success would apply against documents that were never written, and treating
 * it as a failure would hide that some of them were.
 */
export async function waitForServerRun(
  name: string,
  emit: RunListener,
): Promise<"ok" | "failed" | "unknown"> {
  const deadline = Date.now() + SERVER_WAIT_MS;
  let lastLines = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, SERVER_POLL_MS));
    let body: { runs?: ServerRunView[] };
    try {
      const res = await api("/api/run");
      if (res.status !== 200) continue;
      body = JSON.parse(res.body) as { runs?: ServerRunView[] };
    } catch {
      // A dropped connection is not the run ending. Keep waiting.
      continue;
    }
    const run = (body.runs ?? []).find((r) => r.step === name);
    if (run === undefined) return "unknown";
    // Relay each step's line as it lands, so the window shows progress rather
    // than a spinner for twenty minutes.
    const lines = typeof run.output === "string" ? run.output.split("\n").filter((l) => l.trim() !== "") : [];
    for (const line of lines.slice(lastLines)) emit({ kind: "log", step: "server", text: `Server: ${line}` });
    lastLines = lines.length;
    if (run.running === true) continue;
    return run.ok === true ? "ok" : "failed";
  }
  return "unknown";
}

/**
 * Bring down what the autopilot needs to see a role. `core/bundle.ts` does the
 * writing and records why it exists; this supplies the two fetches and says
 * what happened.
 *
 * Returns how many roles are ready, how many the server left out because
 * their documents are not yet written from research, and how many because an
 * application was made for the person to send himself, or null when the
 * server could not be read.
 */
async function pullApplyBundle(emit: RunListener): Promise<{ ready: number; notFresh: number; heldForYou: number; ruledOut: number } | null> {
  const settings = await loadSettings();
  const result = await writeApplyBundle(join(dataRoot(), "sync", settings.profile), {
    fetchBundle: () => api("/api/worker/apply-bundle"),
    fetchResume: (name) => apiBytes(`/api/resumes/${encodeURIComponent(name)}`),
  });
  if (result.ready === null) {
    emit({ kind: "log", text: result.problem ?? "Could not read your scored jobs from the website." });
    return null;
  }
  const ready = result.ready;
  emit({
    kind: "log",
    step: "apply",
    text:
      `${String(ready)} scored job${ready === 1 ? "" : "s"} at or above ${result.minScore} brought to this computer` +
      (result.missingResume > 0
        ? `, ${String(result.missingResume)} of them without a resume PDF yet (those cannot be sent)`
        : "") +
      // Said, so a pull of nothing is not read as nothing scoring high enough.
      (result.notFresh > 0
        ? `. ${String(result.notFresh)} more ${result.notFresh === 1 ? "is" : "are"} waiting on the website for documents written from their research`
        : "") +
      (result.heldForYou > 0
        ? `. ${String(result.heldForYou)} more ${result.heldForYou === 1 ? "is" : "are"} yours to send yourself, from an application made, or being made, for you`
        : "") +
      (result.ruledOut > 0
        ? `. ${String(result.ruledOut)} more ${result.ruledOut === 1 ? "is" : "are"} ones you moved on, or at an employer you applied to lately (an application made, or being made, for you counts too), which are left alone`
        : "") +
      ".",
  });
  for (const id of result.unreadablePacks) {
    emit({ kind: "log", step: "apply", text: `The application made for you for ${id} could not be read on the website; that role stays held until it is fixed or removed.` });
  }
  return { ready, notFresh: result.notFresh, heldForYou: result.heldForYou, ruledOut: result.ruledOut };
}

/** A binary GET, for PDFs. Null on anything but 200. */
async function apiBytes(path: string): Promise<Buffer | null> {
  const settings = await loadSettings();
  const sep = path.includes("?") ? "&" : "?";
  try {
    const res = await fetch(`${settings.server}${path}${sep}profile=${encodeURIComponent(settings.profile)}`, {
      headers: { authorization: `Bearer ${settings.token}` },
    });
    if (res.status !== 200) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Whether this machine has a saved SEEK sign-in.
 *
 * The file's presence, not a flag the app set. A flag survives the file being
 * deleted and then the app reports itself ready while every application fails to
 * start — and `seek-session.ts` has been rewritten twice over exactly this
 * distinction, because a saved file is not evidence of a usable session either.
 * This is the weaker of the two checks and it is honest about being so: it can
 * say "there is nothing here", and only a real run can say the rest.
 */
export async function seekSessionPresent(): Promise<boolean> {
  const settings = await loadSettings();
  if (settings.profile === "") return false;
  return existsSync(join(dataRoot(), "sync", settings.profile, "seek-session.json"));
}

/**
 * Apply to what the standing policy allows, on this machine.
 *
 * Every gate that binds the Pi binds this, and three of them are checked here
 * before the driver starts because failing them late costs a browser session and
 * tells somebody less:
 *
 *   - **a policy that says yes.** Off is the ordinary state and is reported as
 *     such rather than as an error.
 *   - **a shared submission record.** Without it this machine's duplicate check
 *     cannot see what the server has already sent, and would write to those
 *     employers again where they can see it. `autopilot.ts` refuses too; this is
 *     the earlier and clearer of the two refusals.
 *   - **a SEEK sign-in.** Its absence is the one of the three somebody can fix
 *     from this window.
 *
 * What this does NOT do is decide anything. The policy decides, `authorise`
 * records the decision against a specific plan's hash, and the driver refuses a
 * plan with any unanswered question.
 */
export async function applyOnce(emit: RunListener): Promise<boolean> {
  if (running) {
    emit({ kind: "log", text: "It is already running." });
    return false;
  }
  running = true;

  try {
    return await applyHere(emit);
  } finally {
    running = false;
  }
}

/** The body of `applyOnce`, callable from inside another run that already holds the flag. */
async function applyHere(emit: RunListener): Promise<boolean> {
  {
    const settings = await loadSettings();
    if (settings.server === "" || settings.token === "" || settings.profile === "") {
      emit({ kind: "log", text: "Finish setting up first." });
      return false;
    }

    emit({ kind: "step", step: "policy", text: "Checking your applying settings…" });
    if (!(await pullPolicy(emit))) {
      emit({ kind: "done", ok: false, text: "Stopped before applying to anything." });
      return false;
    }

    const policyJson = await readFile(
      join(dataRoot(), "config", "auto-apply-policy.json"),
      "utf8",
    );
    if (!applyingEnabled(policyJson, settings.profile)) {
      emit({
        kind: "done",
        ok: true,
        text:
          "Applying is switched off for you, so nothing was sent. You can turn it on under " +
          "Settings on the website — it asks you to type a phrase, on purpose.",
      });
      return true;
    }

    // The profile has to be here for the driver to read the answers and the
    // documents from. Pulled the same way a search run pulls it.
    if (!(await pullProfile(emit))) {
      emit({ kind: "done", ok: false, text: "Stopped before applying to anything." });
      return false;
    }

    emit({ kind: "step", step: "apply", text: "Bringing your scored jobs and documents to this computer…" });
    const pulled = await pullApplyBundle(emit);
    if (pulled === null) {
      emit({ kind: "done", ok: false, text: "Stopped before applying to anything." });
      return false;
    }
    if (pulled.ready === 0) {
      emit({
        kind: "done",
        ok: true,
        text:
          pulled.notFresh > 0
            ? `Nothing was sent: the ${String(pulled.notFresh)} role${pulled.notFresh === 1 ? "" : "s"} that score high enough ` +
              "are waiting on the website for documents written from their research. They come down with the next pull once written." +
              (pulled.heldForYou > 0
                ? ` ${String(pulled.heldForYou)} more ${pulled.heldForYou === 1 ? "is" : "are"} yours to send yourself, from an application made, or being made, for you.`
                : "")
            : pulled.heldForYou > 0
              ? `Nothing was sent: the ${String(pulled.heldForYou)} role${pulled.heldForYou === 1 ? "" : "s"} that score high enough ` +
                "are yours to send yourself: an application has been made, or is being made, for each. " +
                "A finished one is on the website's list of roles to send yourself."
              : pulled.ruledOut > 0
                ? `Nothing was sent: the ${String(pulled.ruledOut)} role${pulled.ruledOut === 1 ? "" : "s"} that score high enough ` +
                  "are ones you moved on, or at an employer you applied to lately (an application made, or being made, for you counts too), which the autopilot leaves alone."
                : "Nothing on your dashboard scores high enough to apply to yet, so nothing was sent. " +
              "Find and score first, or lower the minimum score in Settings.",
      });
      return true;
    }

    emit({ kind: "step", step: "apply", text: "Applying to what your settings allow…" });
    const ok = await runStep("apply", ["--profile", settings.profile, "--autopilot"], (line) =>
      emit({ kind: "log", step: "apply", text: line }),
    );

    emit({
      kind: "done",
      ok,
      // Deliberately not "sent N applications". The driver's own report says
      // what went out and the dashboard records it; a count guessed from an exit
      // code would be a claim about somebody's applications made by the wrong
      // part of the system.
      text: ok
        ? "Finished. What was sent is on your dashboard, under Auto-applied."
        : "It stopped early. Nothing further was sent — the report above says why.",
    });
    return ok;
  }
}

/**
 * The server's sequences and steps that spend the AI, for finding one already
 * running. `tailor` renders only and `write_letters` is no longer a step, since
 * 22 October 2026 (pipeline-run.ts).
 */
const MODEL_RUNS = ["score_found", "after_gathering", "everything", "find_jobs", "score"];

/** The name of whichever AI run the server is busy with for this profile, if any. */
async function currentModelRun(): Promise<string | null> {
  try {
    const res = await api("/api/run");
    if (res.status !== 200) return null;
    const body = JSON.parse(res.body) as { runs?: ServerRunView[] };
    const run = (body.runs ?? []).find(
      (r) => r.running === true && typeof r.step === "string" && MODEL_RUNS.includes(r.step),
    );
    return typeof run?.step === "string" ? run.step : null;
  } catch {
    return null;
  }
}

/**
 * Everything, in order: search here, score and render the PDFs on the server,
 * apply here. The server writes the resumes as it scores; it writes a letter
 * for a role just before Seeker applies to it (or when the person presses Make
 * my application), not in this sequence.
 *
 * `confirmApply` is the app's own dialog, asked only once the resumes exist,
 * so the question is put to somebody who can see what was just found. It is not
 * an authorisation -- the policy is -- and declining it ends the run having
 * found, scored and made the PDFs, which is a run that worked.
 *
 * The server half is waited for rather than assumed. Applying against a
 * scoring run that is still going would send the previous shortlist, and
 * against one that died with the server would send documents that were never
 * written.
 */
export async function runWorkflow(emit: RunListener, confirmApply: () => Promise<boolean>): Promise<boolean> {
  if (running) {
    emit({ kind: "log", text: "It is already running." });
    return false;
  }
  running = true;
  try {
    // A search that found nothing new is not a reason to stop: what was found
    // before still wants scoring, rendering and applying.
    await searchAndPush(emit, null);

    emit({ kind: "step", step: "server", text: "Scoring and making the PDFs on the Seeker server…" });
    let started = await api("/api/run/sequence/after_gathering", { method: "POST", body: "{}" });
    if (started.status === 409) {
      // Something that spends the AI is already going for this profile. Wait
      // for it rather than start a second one over the same work -- and then
      // start this one after all, because what was running may have been a
      // bare Score, which writes no letters and renders nothing.
      const busy = await currentModelRun();
      emit({ kind: "log", step: "server", text: "The server is already scoring for you; waiting for that to finish first." });
      if (busy !== null && (await waitForServerRun(busy, emit)) === "unknown") {
        emit({ kind: "done", ok: false, text: "Lost track of the server's run, so nothing was applied to." });
        return false;
      }
      started = await api("/api/run/sequence/after_gathering", { method: "POST", body: "{}" });
    }
    if (started.status !== 202 && started.status !== 200) {
      emit({
        kind: "done",
        ok: false,
        text: `The server would not start scoring (error ${String(started.status)}). Nothing was applied to.`,
      });
      return false;
    }
    const outcome = await waitForServerRun("after_gathering", emit);
    if (outcome === "unknown") {
      emit({
        kind: "done",
        ok: false,
        text:
          "Lost track of the server's scoring run, so nothing was applied to. Check the Jobs tab, " +
          "then press Apply on the launchpad once it looks right.",
      });
      return false;
    }
    if (outcome === "failed") {
      emit({
        kind: "log",
        step: "server",
        text: "Scoring or making the PDFs reported a problem; the lines above say which. Applying to what did finish.",
      });
    }

    if (!(await confirmApply())) {
      emit({ kind: "done", ok: true, text: "Found, scored and made the PDFs. Applying was skipped, as you asked." });
      return true;
    }
    return await applyHere(emit);
  } finally {
    running = false;
  }
}

