// A push carries what the Pi has never seen; it does not replace the Pi's own.
//
// On 5 October 2026 the workstation's nightly pushed 6,184 files and replaced
// 1,009 evaluations on the Pi, which is the host that scores. Two Omni Recruit
// warehouse roles the autopilot had read at 80 came back at 0.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_LOCAL_DIRS, HOST_LOCAL_FILES, inHostLocalDir, isHostLocal, planDeletions, planTransfer } from "../../scripts/sync-pi-plan.mjs";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const operator = (f: string): boolean => /(?:^|\/)(?:status-overrides|submission-ledger)\.json$/.test(f);
const sourceOnly = ["danny/jobs/new-role.json", "danny/resumes/new-role.txt"];
const differing = [
  "danny/jobs/omni-recruit-warehouse-general-hands-am-shift-998198b6.json",
  "danny/cover-letters/lexisnexis.json",
  "danny/submission-ledger.json",
];

{
  const plan = planTransfer({ mode: "push", sourceOnly, differing, isOperatorFile: operator, force: false, replace: false });
  check("a push carries files the Pi has never seen", sourceOnly.every((f) => plan.transfer.includes(f)), JSON.stringify(plan.transfer));
  check(
    "a push does not replace an evaluation the Pi already holds",
    !plan.transfer.includes("danny/jobs/omni-recruit-warehouse-general-hands-am-shift-998198b6.json"),
  );
  check("nor a letter", !plan.transfer.includes("danny/cover-letters/lexisnexis.json"));
  check("and says how many it left alone", plan.heldArtefacts.length === 2, JSON.stringify(plan.heldArtefacts));
  check("the ledger is still held back without --force", !plan.transfer.includes("danny/submission-ledger.json") && plan.heldOperator.length === 1);
}
{
  const plan = planTransfer({ mode: "push", sourceOnly, differing, isOperatorFile: operator, force: false, replace: true });
  check("--replace replaces artefacts", plan.transfer.includes("danny/cover-letters/lexisnexis.json") && plan.heldArtefacts.length === 0);
  check("--replace does not reach the operator's files", !plan.transfer.includes("danny/submission-ledger.json"));
}
{
  const plan = planTransfer({ mode: "pull", sourceOnly, differing, isOperatorFile: operator, force: false, replace: false });
  check("a pull takes every differing artefact, the Pi being the record", plan.transfer.includes("danny/cover-letters/lexisnexis.json") && plan.heldArtefacts.length === 0);
  check("a pull still holds operator files back without --force", !plan.transfer.includes("danny/submission-ledger.json"));
}

// The application pack's directories are the Pi's alone (Task 18). They sit one
// level below the profile, and the first version of the check looked only at the
// first segment, so listing them there would have held back nothing and said
// nothing about it. Every case below is a file that DIFFERS between the hosts,
// which is the one a push would otherwise replace.
{
  const held = [
    "danny/applications/acme/pack.json",
    "danny/applications/acme/JD.txt",
    "danny/research-notes/acme.json",
    "danny/employer-facts/acme-1a2b3c.json",
    "danny/form-answers/acme.json",
    "audit/service.log",
  ];
  const ordinary = ["danny/jobs/acme.json", "danny/resumes/acme.txt", "danny/cover-letters/acme.json", "danny/research/acme.json"];
  const hostLocal = (f: string): boolean => inHostLocalDir(f);
  for (const mode of ["push", "pull"] as const) {
    const plan = planTransfer({ mode, sourceOnly: [], differing: [...held, ...ordinary], isOperatorFile: hostLocal, force: false, replace: true });
    check(`a ${mode} holds back every differing pack, notes, facts and answer file`, held.every((f) => !plan.transfer.includes(f)), JSON.stringify(plan.transfer));
    check(`and says it did, by name (${mode})`, held.every((f) => plan.heldOperator.includes(f)));
    check(`but carries ordinary artefacts (${mode}, --replace)`, ordinary.every((f) => plan.transfer.includes(f)));
  }
  const forced = planTransfer({ mode: "push", sourceOnly: [], differing: held, isOperatorFile: hostLocal, force: true, replace: false });
  check("--force still reaches them, as it does every held file", held.every((f) => forced.transfer.includes(f)));
  check("the four names are the ones listed", [...HOST_LOCAL_DIRS].sort().join(",") === "applications,employer-facts,form-answers,research-notes");
  check("a file that only shares a name with one is not held", !inHostLocalDir("danny/applications") && !inHostLocalDir("danny/research-notes"));
  check("a name at the wrong depth is not held", !inHostLocalDir("applications/acme/pack.json") && !inHostLocalDir("danny/jobs/applications/x.json"));
}

// The host-local files live in sync-pi-plan.mjs since 22 October 2026, where a
// test can import them: sync-pi.mjs runs on import (it starts an ssh session).
{
  check("the host-local files are the ones a host writes for itself", ["email-signals.json", "ai-usage.jsonl", "prepare-attempts.json", "claude-session.json", "mail-labels.json", "programme-watch.json"].every((f) => HOST_LOCAL_FILES.has(f)));
  check("the programme watch's record is held back on a push and never deleted", isHostLocal("danny/programme-watch.json") && planDeletions({ destOnly: ["danny/programme-watch.json"], isHostLocal, isOperatorFile: () => false, force: true }).toDelete.length === 0);
  check(
    "the speculative targets' record is held back on a push and never deleted",
    HOST_LOCAL_FILES.has("speculative-targets.json") &&
      isHostLocal("danny/speculative-targets.json") &&
      planDeletions({ destOnly: ["danny/speculative-targets.json"], isHostLocal, isOperatorFile: () => false, force: true }).toDelete.length === 0,
  );
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, "..", "..", "scripts", "sync-pi.mjs"), "utf8");
  check("and sync-pi.mjs takes them from there, keeping no copy of its own", /HOST_LOCAL_FILES\s*}\s*from "\.\/sync-pi-plan\.mjs"|HOST_LOCAL_FILES,[^}]*}\s*from "\.\/sync-pi-plan\.mjs"|, HOST_LOCAL_FILES[^}]*}\s*from "\.\/sync-pi-plan\.mjs"/.test(source) && !/const HOST_LOCAL_FILES = new Set/.test(source));

  // His debriefs (9 November 2026) are his own record and nothing rebuilds
  // them, so they are operator-owned: held back in both directions. Read from
  // the set's own lines, comments set aside, because the file runs on import.
  const start = source.indexOf("const OPERATOR_FILES = new Set([");
  const operatorSet = source
    .slice(start, source.indexOf("]);", start))
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  check("debriefs.json is operator-owned in sync-pi.mjs", start !== -1 && /"debriefs\.json"/.test(operatorSet));
  check("and so is stages.json, beside it", /"stages\.json"/.test(operatorSet));
}

// Final review A, finding 15 (22 October 2026): --delete removed every file on
// the destination the source lacked, so a push from a workstation that never
// prepared deleted the Pi's ai-usage.jsonl, which reset that day's ceiling to
// nothing spent, and its prepare-attempts.json. A host-local file is never
// deleted, whatever is passed, and an operator-owned one only with --force, as
// it is only ever replaced with --force.
{
  const operator = (f: string): boolean => /(?:^|\/)(?:status-overrides|submission-ledger)\.json$/.test(f);
  const destOnly = [
    "danny/ai-usage.jsonl",
    "danny/prepare-attempts.json",
    "danny/claude-session.json",
    "danny/research-notes/acme.json",
    "audit/service.log",
    "danny/submission-ledger.json",
    "danny/jobs/gone.json",
  ];
  const plain = planDeletions({ destOnly, isHostLocal, isOperatorFile: operator, force: false });
  check("--delete removes an ordinary artefact the source lacks", plain.toDelete.join() === "danny/jobs/gone.json", JSON.stringify(plain));
  check("never the usage record, the prepare record or the session heartbeat", ["danny/ai-usage.jsonl", "danny/prepare-attempts.json", "danny/claude-session.json"].every((f) => plain.heldHostLocal.includes(f)));
  check("nor a host-local directory's file", plain.heldHostLocal.includes("danny/research-notes/acme.json") && plain.heldHostLocal.includes("audit/service.log"));
  check("nor the operator's record without --force", plain.heldOperator.join() === "danny/submission-ledger.json");
  const forced = planDeletions({ destOnly, isHostLocal, isOperatorFile: operator, force: true });
  check("--force reaches the operator's record", forced.toDelete.includes("danny/submission-ledger.json"));
  check("and still never a host-local file", !forced.toDelete.some((f) => isHostLocal(f)), JSON.stringify(forced.toDelete));
}

// The hand-send queue's skips (9 November 2026) are his own decisions, written
// only by the server: operator-owned, so a push never replaces the Pi's copy
// and a pull only with --force. Not host-local, which would mean a pull never
// brings them at all.
{
  const here = dirname(fileURLToPath(import.meta.url));
  const syncPi = readFileSync(join(here, "..", "..", "scripts", "sync-pi.mjs"), "utf8");
  const start = syncPi.indexOf("const OPERATOR_FILES = new Set([");
  const listed = start === -1 ? "" : syncPi.slice(start, syncPi.indexOf("]);", start));
  check("hand-send-skips.json is one of sync-pi's operator-owned files", /^\s*"hand-send-skips\.json",$/m.test(listed));
  check("and is not host-local", !isHostLocal("danny/hand-send-skips.json"));
  const asOperator = (f: string): boolean => operator(f) || f.endsWith("/hand-send-skips.json");
  const pushed = planTransfer({ mode: "push", sourceOnly: [], differing: ["danny/hand-send-skips.json"], isOperatorFile: asOperator, force: false, replace: true });
  check("so even --replace does not push it over the Pi's", !pushed.transfer.includes("danny/hand-send-skips.json"), JSON.stringify(pushed));
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
