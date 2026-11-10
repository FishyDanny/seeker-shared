// Which files a sync moves. Kept apart from sync-pi.mjs, which runs on import,
// so the rule can be tested without a Pi.
//
// The Pi is the source of truth, and since late September it is also the host
// that scores, writes and rewrites. A push used to transfer every artefact whose
// content differed, so the workstation's nightly replaced the Pi's own work with
// its older or worse copies: on 5 October 2026 it overwrote 1,009 evaluations,
// 3,386 resumes and 198 letters, and 25 roles the autopilot had read at 60 or
// more (St Vincent de Paul at 100, two Omni Recruit warehouse roles at 80) came
// back below 60 from the workstation's gpt-4o-mini, out of the autopilot's reach.
//
// So a push carries what the Pi has never seen. A file the Pi already holds is
// replaced only when the caller says --replace, and is otherwise reported as
// held back. A pull still takes every differing file: the Pi is the truth.
// Operator-owned files keep their own rule and need --force either way.
//
// The host-local files live here too, since 22 October 2026, so the deletion
// rule below can be tested: sync-pi.mjs runs on import.

import { basename } from "node:path";

/**
 * @param {{
 *   mode: "push" | "pull",
 *   sourceOnly: string[],
 *   differing: string[],
 *   isOperatorFile: (relPath: string) => boolean,
 *   force: boolean,
 *   replace: boolean,
 * }} input
 * @returns {{ transfer: string[], heldOperator: string[], heldArtefacts: string[] }}
 */
export function planTransfer({ mode, sourceOnly, differing, isOperatorFile, force, replace }) {
  const heldOperator = differing.filter((f) => isOperatorFile(f) && !force);
  const artefacts = differing.filter((f) => !isOperatorFile(f));
  const heldArtefacts = mode === "push" && !replace ? artefacts : [];
  const transfer = [
    ...sourceOnly,
    ...differing.filter((f) => (isOperatorFile(f) ? force : mode === "pull" || replace)),
  ].sort();
  return { transfer, heldOperator, heldArtefacts };
}

/**
 * Directories beside the profile directories, under sync/ itself, that are never
 * copied in either direction.
 *
 * `audit/` is the record of every request made by something reading a profile
 * its own account does not own -- the service token, and an administrator
 * viewing somebody else's dashboard. Each host keeps its own, and the reason to
 * hold it back is stronger than for anything else: overwriting one host's copy
 * with another's would not lose a file, it would erase evidence, and the
 * evidence is the entire reason the file exists.
 *
 * Matched on the first path segment: sync/audit/...
 */
export const HOST_LOCAL_TOP_DIRS = new Set(["audit"]);

/**
 * Directories inside a profile's directory (sync/<slug>/<dir>/...) that only
 * the Pi writes, so a copy from anywhere else can only be an older one.
 *
 *   applications/   a role's pack of files, made on request and held for the
 *                   person until they say they sent it
 *   research-notes/ per-role notes, each carrying the digest the documents
 *                   written from them are judged against
 *   employer-facts/ checked facts about an employer, kept 30 days
 *   form-answers/   a written why-this-role answer, tied to its notes' digest
 *
 * A push of any of these from a host that did not write them would replace the
 * Pi's file with an older one: notes whose digest no longer matches the
 * documents beside them, or a pack older than the one the person is holding.
 *
 * Matched on the SECOND path segment. `audit` is matched on the first, which
 * is where it lives; these live one level down, so adding their names to that
 * check would have held back nothing and said nothing about it.
 */
export const HOST_LOCAL_DIRS = new Set(["applications", "employer-facts", "research-notes", "form-answers"]);

/** Whether a path relative to sync/ sits in a directory no sync carries over. */
export function inHostLocalDir(relPath) {
  const parts = relPath.split("/");
  // A third segment must exist: the second is then a directory, and a file that
  // happens to share one of these names is not held back by it.
  return HOST_LOCAL_TOP_DIRS.has(parts[0]) || (parts.length > 2 && HOST_LOCAL_DIRS.has(parts[1]));
}

/**
 * Pipeline output that each host produces for itself.
 *
 * Not the operator's record, and not a credential — a third category, and it
 * needs its own because the reason to hold it back is different. These files are
 * regenerated in full, from a source both hosts can reach, by a step both hosts
 * run. Copying one across therefore transfers nothing that the receiving host
 * could not produce itself, and can only ever move it backwards in time.
 *
 * `email-signals.json` became one on 10 August 2026, when Himalaya went into the
 * pipeline image and the Pi started reading the mailbox on its own. Before that
 * only the workstation could produce it and pushing it was the only way the
 * dashboard ever saw it. Now the Pi scans nightly whether or not the laptop is
 * awake, so a push from a workstation that last scanned on Tuesday would replace
 * Friday's signals with Tuesday's — silently, since the file is the same shape
 * either way and neither host would report a conflict.
 */
// run-status.json and run-steps.jsonl: each host records its own runs under
// its own key, and pushing one host's copy over the other's replaces the
// receiving host's record of its own nights with the sender's.
//
// ai-usage.jsonl: what each host's model calls cost, appended as they happen.
// It is billing data for the shared key. A push would replace the receiving
// host's record of the calls it made with the sender's, which undercharges by
// exactly the calls that were lost -- the same shape as the ledger, for money.
//
// vc-board-links.json: what each fund board's job pages said, cached so the
// next night reads only new roles. Regenerable from the boards by either host,
// so a push can only replace a fresher cache with an older one.
export const HOST_LOCAL_FILES = new Set([
  "email-signals.json",
  // Derived from email-signals.json, so it is host-local for the same reason.
  "outcome-lessons.json",
  "vc-board-links.json",
  // What each Employment Hero job page said, for the same reason.
  "employment-hero-pages.json",
  // What each link on UNSW's employability job list led to, for the same reason.
  "unsw-list-links.json",
  "run-status.json",
  "run-steps.jsonl",
  "ai-usage.jsonl",
  // What the mail labeller (step 9d) decided and applied to each message. Only
  // the Pi runs it, and the record is what stops it touching a message twice:
  // a push from a host that never labelled anything would replace it with an
  // older copy, and every message since would be labelled again, including
  // the ones somebody had un-labelled.
  "mail-labels.json",
  // What Glassdoor's alerts printed about employers (step 9e). Its record of
  // which alerts were read is what stops a re-read, and only the Pi reads the
  // mailbox for it, so a push could only replace it with an older copy.
  "employer-ratings.json",
  // The roles prepare worked on today and could not finish (documents the doors
  // refused, a reviewer that would not approve). It is what stops one role being
  // researched and written for again and again in a day; only the Pi prepares,
  // and a push of another host's copy would make it forget those attempts and
  // pay for them again.
  "prepare-attempts.json",
  // When the operator's Claude Code session last sat (judgement-route.ts). A
  // pushed copy could make a host believe a session is on duty when none is,
  // and stop its key fallback for as long as the copy looked fresh.
  "claude-session.json",
  // What each watched graduate programme's page said (step 1k), and when its
  // state last changed. Each host reads the pages for itself once a day; a
  // pushed copy could only be older, and replacing a newer one would make a
  // programme that opened this morning "turn open" again tomorrow, or never.
  "programme-watch.json",
  // The employers worth a speculative letter, the address each published, and
  // when each site was last read (speculative-targets.ts, W18 part 3). Its
  // 30-day memory is what stops a site being read again early; a pushed copy
  // could only be older, and would send this host back to sites it read last
  // week. Each host reads the sites for itself.
  "speculative-targets.json",
]);

/** Whether a path relative to sync/ is a file or directory each host keeps for itself. */
export function isHostLocal(relPath) {
  return HOST_LOCAL_FILES.has(basename(relPath)) || inHostLocalDir(relPath);
}

/**
 * Which of the destination's files --delete removes.
 *
 * Final review A, finding 15 (22 October 2026): it removed every file the
 * source lacked, so a push from a workstation that never prepared deleted the
 * Pi's ai-usage.jsonl (resetting the day's ceiling to nothing spent) and its
 * prepare-attempts.json. A host-local file is never deleted, with or without
 * --force: the receiving host made it and nothing else can. An operator-owned
 * file is deleted only with --force, as it is only ever replaced with it.
 *
 * @param {{
 *   destOnly: string[],
 *   isHostLocal: (relPath: string) => boolean,
 *   isOperatorFile: (relPath: string) => boolean,
 *   force: boolean,
 * }} input
 * @returns {{ toDelete: string[], heldHostLocal: string[], heldOperator: string[] }}
 */
export function planDeletions({ destOnly, isHostLocal: hostLocal, isOperatorFile, force }) {
  const heldHostLocal = destOnly.filter((f) => hostLocal(f));
  const heldOperator = destOnly.filter((f) => !hostLocal(f) && isOperatorFile(f) && !force);
  const toDelete = destOnly.filter((f) => !hostLocal(f) && (!isOperatorFile(f) || force));
  return { toDelete, heldHostLocal, heldOperator };
}
