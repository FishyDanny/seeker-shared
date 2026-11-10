// A refusal is remembered only under the same digest, only for a week from the
// read itself, and a remembered skip re-recorded by a later run does not renew it.

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerBankDigest, rememberedRefusals } from "../src/apply/honesty-memory.js";

let failures = 0;
function check(name: string, ok: boolean): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}

const dir = await mkdtemp(join(tmpdir(), "honesty-memory-"));
const runs = join(dir, "apply-runs");
const { mkdir } = await import("node:fs/promises");
await mkdir(runs);

const refusal = { code: "unresolved_field", detail: "no rule covers this question", question: "Title:" };
await writeFile(
  join(runs, "autopilot-2026-09-30-02-00.json"),
  JSON.stringify({
    started_at: "2026-09-30T02:00:00.000Z",
    outcomes: [
      { job_id: "a", outcome: "skipped_honesty", reason: "1 refused", refusals: [refusal], bank_digest: "D1", refused_at: "2026-09-30T02:10:00.000Z" },
      { job_id: "b", outcome: "skipped_honesty", reason: "1 refused", refusals: [refusal], bank_digest: "OLD" },
      { job_id: "c", outcome: "skipped_honesty", reason: "1 refused", refusals: [refusal] },
      { job_id: "d", outcome: "submitted", reason: "sent", bank_digest: "D1" },
    ],
  }),
);
// A later run that remembered "e" carries the original read date forward.
await writeFile(
  join(runs, "autopilot-2026-10-08-02-00.json"),
  JSON.stringify({
    started_at: "2026-10-08T02:00:00.000Z",
    outcomes: [
      { job_id: "e", outcome: "skipped_honesty", reason: "remembered", refusals: [refusal], bank_digest: "D1", refused_at: "2026-09-29T00:00:00.000Z" },
    ],
  }),
);

const oct1 = await rememberedRefusals(runs, "D1", new Date("2026-10-01T03:00:00.000Z"));
check("same digest within a week is remembered", oct1.has("a"));
check("a different digest is forgotten", !oct1.has("b"));
check("a report written before digests existed remembers nothing", !oct1.has("c"));
check("only refusals are remembered", !oct1.has("d"));

// A remembered skip's reason carries a prefix per run that remembered it; the
// memory hands back the read's own reason (nine copies on 16 October 2026).
await writeFile(
  join(runs, "autopilot-2026-10-09-02-00.json"),
  JSON.stringify({
    started_at: "2026-10-09T02:00:00.000Z",
    outcomes: [
      {
        job_id: "f",
        outcome: "skipped_honesty",
        reason:
          "form read on 2026-10-08 and refused; nothing that answers questions has changed since. " +
          "form read on 2026-10-08 and refused; nothing that answers questions has changed since. " +
          '1 question(s) refused. First: "Word" -- no rule covers this question',
        refusals: [refusal],
        bank_digest: "D1",
        refused_at: "2026-10-08T00:00:00.000Z",
      },
    ],
  }),
);
const oct9f = await rememberedRefusals(runs, "D1", new Date("2026-10-09T03:00:00.000Z"));
check("a remembered reason does not grow a prefix per run", oct9f.get("f")?.reason.startsWith("1 question(s) refused.") === true);

const oct9 = await rememberedRefusals(runs, "D1", new Date("2026-10-09T03:00:00.000Z"));
check("a week after the read it is read again", !oct9.has("a"));
check("re-recording a remembered skip does not renew it", !oct9.has("e"));

const sot = join(dir, "USER.md");
await writeFile(sot, "one");
const answers = join(dir, "apply-answers.json");
const first = await answerBankDigest(sot, answers);
check("a missing answer bank still gives a digest", first !== null);
await writeFile(sot, "two");
const second = await answerBankDigest(sot, answers);
check("editing USER.md changes the digest", first !== second);
await writeFile(answers, "{}");
check("editing the answer bank changes the digest", (await answerBankDigest(sot, answers)) !== second);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
