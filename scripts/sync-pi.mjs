// Reconcile the local sync/ directory with the copy seeker-host serves from.
//
// Seeker runs in two places: a dev server on localhost reading ./sync, and the
// container on seeker-host reading /home/pi/seeker-data/sync (see
// docker-compose.yml). Both write. `sync/` is gitignored precisely because it is
// pipeline output rather than source, so git will never reconcile them and the
// two records drift the moment the operator advances a status in one dashboard
// and not the other.
//
//   node scripts/sync-pi.mjs status          # read-only comparison (default)
//   node scripts/sync-pi.mjs pull --apply    # seeker-host -> local
//   node scripts/sync-pi.mjs push --apply    # local -> seeker-host
//
// Flags:
//   --apply    actually transfer. Without it every mode is a dry run.
//   --force    include operator-owned files that differ (see below).
//   --delete   remove destination files the source does not have.
//   --profile  restrict to one profile slug, e.g. --profile danny
//   --restart  restart the Pi's container afterwards (push only). See below.
//   --replace  push only: also replace artefacts the Pi already holds. Without
//              it a push carries only what the Pi has never seen, because the Pi
//              scores and rewrites its own and is the record (sync-pi-plan.mjs).
//
// A transferred status-overrides.json does not take effect until the receiving
// server restarts, and until it does the stale copy is actively dangerous.
// `store.ts` caches the overrides per profile and treats that cache as
// authoritative, on the reasoning that the server is the only writer. After a
// sync that is no longer true: the process holds the old record in memory over a
// new file on disk, and the next status the operator sets through that dashboard
// writes the whole stale cache back, silently undoing everything just
// transferred. `push --restart` closes the window on the Pi. After a `pull`
// nothing here can restart the local dev server for you, so it says so loudly.
//
// Environment: SEEKER_PI_HOST (default pi@seeker-host.local) and SEEKER_PI_DIR
// (default /home/pi/seeker-data/sync).
//
// The Pi is the source of truth, so `pull` is the everyday mode. `push` exists
// because the truth has to get up there in the first place, and because a local
// pipeline run produces artefacts the Pi has never seen.
//
// Two deliberate refusals:
//
// Operator-owned files are never overwritten without --force. CLAUDE.md lists
// status-overrides.json, correspondence.json, actions.json, job-meta.json,
// cover-letter-edits.json, contact-state.json, apply-answers.json,
// apply-authorisations.json and apply-accounts.json as the dashboard's own
// record — statuses, emails, ticked actions, notes, edited letter text, the
// answers USER.md withholds, and which applications were authorised. No pipeline
// step can reconstruct any of it, so a sync that clobbers one silently destroys
// the only copy. They are reported as conflicts and skipped instead.
//
// Keeping this set in step with CLAUDE.md's Persistence list is load-bearing. A
// file that belongs here and is missing does not fail loudly: it transfers
// cleanly, overwrites the operator's own record, and the first sign of it is
// being asked to supply something they already supplied.
//
// Nothing is deleted unless --delete is passed. A file present on one side and
// not the other is far more often work the other side has not seen yet than it
// is a deletion that needs propagating.
//
// Transport is tar over ssh rather than rsync: the Pi has rsync but a Windows dev
// box generally does not, and no shell is spawned because `bash` on this box is
// the WSL launcher, whose filesystem view would break every path handed to it.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync, unlinkSync, mkdtempSync } from "node:fs";
import { join, relative, dirname, basename } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { HOST_LOCAL_FILES, inHostLocalDir, isHostLocal, planDeletions, planTransfer } from "./sync-pi-plan.mjs";

const LOCAL_DIR = join(import.meta.dirname, "..", "sync");
const PI_HOST = process.env.SEEKER_PI_HOST ?? "pi@seeker-host.local";
const PI_DIR = process.env.SEEKER_PI_DIR ?? "/home/pi/seeker-data/sync";

/**
 * Files holding the operator's own record rather than pipeline output.
 *
 * Matched on basename because each profile directory carries its own copy.
 */
const OPERATOR_FILES = new Set([
  "status-overrides.json",
  "correspondence.json",
  "actions.json",
  "job-meta.json",
  "cover-letter-edits.json",
  "contact-state.json",
  // The stage timeline: what happened after an application went out, typed in by
  // the operator. Nothing in the pipeline writes it and nothing can rebuild it —
  // an interview date and what was said at it exist nowhere else.
  "stages.json",
  // His debriefs of each interview and assessment (9 November 2026): what was
  // asked, what went well, what to change, as he typed them. Nothing rebuilds
  // them, and a push from a host that saw fewer would delete his notes.
  "debriefs.json",
  // Special requests, as typed on the dashboard (5 October 2026). What somebody
  // asked to be searched exists nowhere else. The results beside it, under
  // special-requests/, are pipeline output and travel like any other.
  "special-requests.json",
  // Which replies the person marked as not a task or dealt with, on the To do
  // page (7 October 2026). A decision only they made; replacing it would bring
  // back every reply they had already dismissed.
  "replies-handled.json",
  // The hand-send queue's "Not sending" marks (9 November 2026). His decision
  // that a role is not worth sending; replacing it would put every role he
  // turned down back in front of him.
  "hand-send-skips.json",
  // The apply panel's three. Added 7 August 2026, and the omission was live for
  // as long as they existed: a pull would have overwritten a salary expectation
  // and a set of application authorisations without reporting a conflict, and
  // the operator would have found out by being asked for them again.
  "apply-answers.json",
  "apply-authorisations.json",
  "apply-accounts.json",
  // The submission ledger. Not the operator's typing, but it belongs here for the
  // same reason: it is the only record that an application was actually sent, it
  // is append-only, and it cannot be regenerated from anything else on disk.
  //
  // A push that overwrote the Pi's copy with this machine's would delete the
  // record of every application the Pi sent while this box was asleep — and the
  // consequence is not a lost file, it is applying to those employers a second
  // time. Seeding a host is a deliberate one-off copy, never a sync.
  "submission-ledger.json",
  // The LinkedIn connections a person imported from their own export (1 October
  // 2026). Other people's names and employers, uploaded by the person they are
  // connected to; each host keeps the copy that person gave it.
  "network.json",
  // The record of approaches (9 November 2026, W18): which notes to recruiters
  // and follow-ups the person says they sent, and who asked not to be written
  // to again. Replacing it would draft again to someone who said stop.
  "outreach.json",
  // The stop switch. Pushing this host's copy over the Pi's would restart an
  // installation the operator had deliberately stopped, which is the one sync
  // mistake that acts on somebody's behalf rather than merely losing data.
  "autopilot-pause.json",
]);

const argv = process.argv.slice(2);
const mode = argv.find((a) => !a.startsWith("--")) ?? "status";
const apply = argv.includes("--apply");
const force = argv.includes("--force");
const withDelete = argv.includes("--delete");
const restart = argv.includes("--restart");
// A push replaces a file the Pi already holds only when asked: see sync-pi-plan.mjs.
const replace = argv.includes("--replace");
const profileArg = argv.indexOf("--profile");
const profile = profileArg !== -1 ? argv[profileArg + 1] : "";

if (!["status", "pull", "push"].includes(mode)) {
  console.error(`unknown mode "${mode}" -- expected status, pull or push`);
  process.exit(2);
}


// The host-local files (HOST_LOCAL_FILES) and the directories that are never
// copied in either direction are listed in sync-pi-plan.mjs (HOST_LOCAL_TOP_DIRS beside the profiles, HOST_LOCAL_DIRS one
// level down inside each), where a test can reach them: this file runs on
// import. The four inside a profile -- applications, research-notes,
// employer-facts, form-answers -- were added with the application pack, and they
// are matched on the second path segment, which the check on `audit` never was.

function isOperatorFile(relPath) {
  const name = basename(relPath);
  return OPERATOR_FILES.has(name) || HOST_LOCAL_FILES.has(name) || inHostLocalDir(relPath);
}

function inProfile(relPath) {
  if (profile === "") return true;
  return relPath === `${profile}` || relPath.startsWith(`${profile}/`);
}

/** Every file under dir, as posix-style paths relative to it. */
/**
 * Files that must never leave the machine that made them.
 *
 * `seek-session.json` is a signed-in SEEK session — a bearer credential. Anyone
 * holding it is signed in as the operator until SEEK expires it. Copying it to
 * the Pi would put a second copy of a live login on a second host, where nothing
 * would ever expire it deliberately and nobody would think to look for it.
 *
 * Excluded from the manifest entirely rather than treated as an operator-owned
 * conflict: a conflict is still transferred with --force, and there is no
 * situation where forcing a credential across is the right call. Each host that
 * needs one runs `--seek-login` and gets its own.
 */
//
// Lock files too. Each names a process on the host that made it; copied, it
// would hold the other host's runs off for up to its stale bound on behalf of a
// process that is not there. `.model-run.lock` (4 October 2026) is written
// during every scoring run, so a push made while one was going would carry it.
const NEVER_SYNC = new Set([
  "seek-session.json",
  "SEEK-SESSION-README.txt",
  ".model-run.lock",
  ".ledger.lock",
  ".autopilot.lock",
  // Held for the moment a paid call is asked about and reserved (spend.ts),
  // at the top of sync/, by every profile on the host.
  ".writing-ceiling.lock",
  // The operator's record of another account's unreadable usage record
  // (spend.ts): it names that account, and is each host's own.
  "usage-record-faults.log",
]);

function walk(dir, base = dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile() && !NEVER_SYNC.has(entry.name)) {
      out.push(relative(base, full).split("\\").join("/"));
    }
  }
  return out;
}

function localManifest() {
  const map = new Map();
  for (const rel of walk(LOCAL_DIR)) {
    if (!inProfile(rel)) continue;
    map.set(rel, createHash("md5").update(readFileSync(join(LOCAL_DIR, rel))).digest("hex"));
  }
  return map;
}

/** Run a command to completion, collecting stdout. Never uses a shell. */
function run(cmd, args, { input = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} exited ${code}: ${err.trim()}`));
    });
    if (input !== null) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function remoteManifest() {
  // GNU md5sum prints "<hash>  <path>"; Windows/Git builds print "<hash> *<path>"
  // for binary mode. Tolerate either so the two sides compare on equal terms.
  const raw = await run("ssh", [
    "-o",
    "BatchMode=yes",
    PI_HOST,
    `cd ${PI_DIR} && find . -type f -exec md5sum {} +`,
  ]);
  const map = new Map();
  for (const line of raw.split("\n")) {
    const match = /^([0-9a-f]{32})[ *]{1,2}(.+)$/.exec(line.trim());
    if (match === null) continue;
    const rel = match[2].replace(/^\.\//, "");
    if (!inProfile(rel)) continue;
    // Filtered on both sides. Excluding it only locally would leave a Pi-side
    // session showing as "only on seeker-host" and pull it down on the next sync,
    // which is the same credential-on-two-hosts problem approached backwards.
    if (NEVER_SYNC.has(rel.split("/").pop())) continue;
    map.set(rel, match[1]);
  }
  return map;
}

/**
 * Stream a tar archive from one command into another.
 *
 * Used both directions: locally-produced archive into `ssh ... tar -x`, or a
 * remotely-produced one into the local tar. Wiring the pipe in Node keeps the
 * shell out of it entirely.
 */
function pipeline(producer, consumer, { input = null } = {}) {
  return new Promise((resolve, reject) => {
    const from = spawn(producer.cmd, producer.args, { stdio: ["pipe", "pipe", "pipe"] });
    const to = spawn(consumer.cmd, consumer.args, { stdio: ["pipe", "pipe", "pipe"] });
    let err = "";
    from.stderr.on("data", (d) => (err += d));
    to.stderr.on("data", (d) => (err += d));
    from.on("error", reject);
    to.on("error", reject);
    from.stdout.pipe(to.stdin);
    let pending = 2;
    const done = (label) => (code) => {
      if (code !== 0) reject(new Error(`${label} exited ${code}: ${err.trim()}`));
      else if (--pending === 0) resolve();
    };
    from.on("close", done("producer"));
    to.on("close", done("consumer"));
    if (input !== null) from.stdin.end(input);
    else from.stdin.end();
  });
}

async function transfer(direction, files) {
  if (files.length === 0) return;
  const scratch = mkdtempSync(join(tmpdir(), "seeker-sync-"));
  const listFile = join(scratch, "files.txt");
  // A trailing newline matters: GNU tar reading -T - drops a final unterminated
  // entry, which would silently skip the last file in the batch.
  writeFileSync(listFile, `${files.join("\n")}\n`, "utf8");
  try {
    if (direction === "push") {
      await pipeline(
        { cmd: "tar", args: ["-cz", "-C", LOCAL_DIR, "-T", listFile, "-f", "-"] },
        { cmd: "ssh", args: ["-o", "BatchMode=yes", PI_HOST, `tar -xzf - -C ${PI_DIR}`] },
      );
    } else {
      await pipeline(
        {
          cmd: "ssh",
          args: ["-o", "BatchMode=yes", PI_HOST, `tar -czf - -C ${PI_DIR} -T -`],
        },
        { cmd: "tar", args: ["-xzf", "-", "-C", LOCAL_DIR] },
        { input: readFileSync(listFile, "utf8") },
      );
    }
  } finally {
    unlinkSync(listFile);
  }
}

/**
 * Longest `rm -f ...` command sent in one ssh invocation, in characters.
 *
 * One command listing every file overflows the argument the ssh client will
 * carry on Windows, and the failure mode is worse than a plain error: the string
 * is truncated mid-path, so the remote shell sees an unterminated quote and dies
 * with "unexpected EOF while looking for matching `''". Nothing is deleted and
 * the reported reason points at quoting rather than at length. Deleting 101
 * files was enough to hit it.
 */
const MAX_RM_COMMAND_CHARS = 4000;

async function removeRemote(files) {
  if (files.length === 0) return;
  const quoted = files.map((f) => `'${PI_DIR}/${f.replace(/'/g, "'\\''")}'`);

  let batch = [];
  let length = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    await run("ssh", ["-o", "BatchMode=yes", PI_HOST, `rm -f ${batch.join(" ")}`]);
    batch = [];
    length = 0;
  };

  for (const path of quoted) {
    // +1 for the joining space. A single path longer than the cap still goes on
    // its own, because splitting one path is never correct.
    if (batch.length > 0 && length + path.length + 1 > MAX_RM_COMMAND_CHARS) await flush();
    batch.push(path);
    length += path.length + 1;
  }
  await flush();
}

function removeLocal(files) {
  for (const rel of files) unlinkSync(join(LOCAL_DIR, rel));
}

function report(title, files) {
  console.log(`${title}: ${files.length}`);
  const byArea = new Map();
  for (const f of files) {
    const area = dirname(f);
    byArea.set(area, (byArea.get(area) ?? 0) + 1);
  }
  for (const [area, count] of [...byArea].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`    ${String(count).padStart(5)}  ${area}`);
  }
}

const local = localManifest();
const remote = await remoteManifest();

const onlyLocal = [...local.keys()].filter((f) => !remote.has(f)).sort();
const onlyRemote = [...remote.keys()].filter((f) => !local.has(f)).sort();
const differing = [...local.keys()].filter((f) => remote.has(f) && remote.get(f) !== local.get(f)).sort();

console.log(`local  ${LOCAL_DIR}  (${local.size} files)`);
console.log(`pi     ${PI_HOST}:${PI_DIR}  (${remote.size} files)`);
if (profile !== "") console.log(`profile filter: ${profile}`);
console.log("");
report("only on local", onlyLocal);
report("only on seeker-host", onlyRemote);
report("differing content", differing);

const conflicts = differing.filter(isOperatorFile);
if (conflicts.length > 0) {
  console.log("");
  console.log("operator-owned files that differ (skipped unless --force):");
  for (const f of conflicts) console.log(`    ${f}`);
}

if (mode === "status") {
  console.log("\nread-only. Re-run with `pull --apply` or `push --apply` to transfer.");
  process.exit(0);
}

const source = mode === "pull" ? remote : local;
const sourceOnly = mode === "pull" ? onlyRemote : onlyLocal;
const destOnly = mode === "pull" ? onlyLocal : onlyRemote;

const plan = planTransfer({ mode, sourceOnly, differing, isOperatorFile, force, replace });
const toTransfer = plan.transfer;
// --delete never removes a host-local file, and an operator-owned one only with
// --force (sync-pi-plan.mjs, planDeletions).
const deletions = planDeletions({ destOnly: withDelete ? destOnly : [], isHostLocal, isOperatorFile, force });
const toDelete = deletions.toDelete;

console.log("");
console.log(`${mode}: ${toTransfer.length} file(s) to transfer, ${toDelete.length} to delete`);
if (conflicts.length > 0 && !force) {
  console.log(`${conflicts.length} operator-owned conflict(s) held back -- pass --force to include them`);
}
if (deletions.heldHostLocal.length > 0) {
  console.log(`${deletions.heldHostLocal.length} host-local file(s) left in place: --delete never removes one`);
}
if (deletions.heldOperator.length > 0) {
  console.log(`${deletions.heldOperator.length} operator-owned file(s) not deleted -- pass --force to include them`);
}
if (plan.heldArtefacts.length > 0) {
  console.log(
    `${plan.heldArtefacts.length} artefact(s) the Pi already holds were left as they are -- ` +
      "the Pi's copy is the record. Pass --replace to overwrite them.",
  );
}

if (!apply) {
  console.log("\ndry run. Add --apply to perform it.");
  process.exit(0);
}

if (source.size === 0) {
  console.error("refusing to sync from an empty source -- check the host and directory");
  process.exit(1);
}

await transfer(mode, toTransfer);
if (toDelete.length > 0) {
  if (mode === "pull") removeLocal(toDelete);
  else await removeRemote(toDelete);
}
console.log(`done. transferred ${toTransfer.length}, deleted ${toDelete.length}`);

// Only an operator-owned file is cached in a way a restart is needed to clear.
// Everything else -- jobs, resumes, letters, contacts -- is read from disk per
// request, so a plain artefact sync needs no bounce.
const movedOperatorFile = [...toTransfer, ...toDelete].some(isOperatorFile);
if (movedOperatorFile) {
  if (mode === "push" && restart) {
    console.log("restarting seeker on the Pi so it reloads the new record...");
    await run("ssh", ["-o", "BatchMode=yes", PI_HOST, "docker restart seeker"]);
    console.log("restarted.");
  } else if (mode === "push") {
    console.log(
      "\nWARNING: an operator-owned file moved. The Pi still holds the old record in\n" +
        "memory and will write it back over this one on the next status change there.\n" +
        `Run: ssh ${PI_HOST} 'docker restart seeker'   (or re-run with --restart)`,
    );
  } else {
    console.log(
      "\nWARNING: an operator-owned file moved. Restart the local dev server before\n" +
        "touching a status in the dashboard, or its cached copy will overwrite this one.",
    );
  }
}
