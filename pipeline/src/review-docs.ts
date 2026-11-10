// Record a person's review of the documents a role would send.
//
//   npm run review-docs -- --profile danny --queue [N]        # the next N the autopilot would send
//   npm run review-docs -- --profile danny --queue [N] --show # ...with their documents
//   npm run review-docs -- --profile danny --show <id>
//   npm run review-docs -- --profile danny --approve <id> --note "why they make the case"
//   npm run review-docs -- --profile danny --revoke <id>
//   npm run review-docs -- --profile danny --approve <id> --note "..." --reviewer model:claude-code:<model>
//
// `--reviewer` names the instrument when the reader was not a person, as the
// automatic reviewer records `model:api-key:gpt-5.5`. A Claude Code session
// reviewing on the operator's behalf (21 October 2026) is a model, not Danny,
// so it says so; without the flag the approval reads as his own.
//
// An approval stores a digest of the resume text and the exact letter the
// driver would send, so a document rewritten afterwards is unreviewed again.
// With the policy's `requireReview` on, the autopilot sends nothing else. See
// apply/document-review.ts.
//
// `--queue` reads the autopilot's last run report and lists the roles it
// skipped as unreviewed, in the order it reached them, so an hour of reading
// goes to the applications that will go next rather than to the board at
// large. On the Pi on 7 October 2026 the run reached 216 such roles and sent 2.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { writeFileAtomic } from "./atomic-write.js";
import {
  documentDigest,
  isReviewerInstrument,
  readReviews,
  reviewMatches,
  reviewQueue,
  REVIEWS_FILE,
} from "./apply/document-review.js";
import { loadCoverLetter } from "./apply/letter-text.js";

/** The id pattern land/evaluations.ts accepts; nothing else is joined into a path. */
const SAFE_JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

interface Evaluation {
  job_title?: string;
  company?: string;
  fitness_score?: number;
  scored_by?: string;
  gap_analysis?: string;
}

function valueAfter(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = stripProfileArgs();
  const profile = await loadProfile();
  const syncRoot = dirname(profile.jobsDir);
  const queue = args.includes("--queue");
  const mode = queue ? "--queue" : ["--show", "--approve", "--revoke"].find((f) => args.includes(f));
  const note = valueAfter(args, "--note") ?? "";
  const reviewer = valueAfter(args, "--reviewer");
  if (reviewer !== undefined && !isReviewerInstrument(reviewer)) {
    console.error(`review-docs: --reviewer must name an instrument as model:<route>:<model>, got "${reviewer}"`);
    process.exit(2);
  }
  // The number after --queue is a count, not a job id.
  const queueCount = valueAfter(args, "--queue");
  const ids = args.filter(
    (a, i) =>
      !a.startsWith("--") &&
      args[i - 1] !== "--note" &&
      args[i - 1] !== "--reviewer" &&
      !(args[i - 1] === "--queue" && /^\d+$/.test(a)),
  );
  if (mode === undefined || (mode !== "--queue" && ids.length === 0)) {
    console.error(
      "usage: review-docs --profile <slug> --queue [N] [--show]\n" +
        "       review-docs --profile <slug> (--show | --approve | --revoke) <id> [<id>...] [--note <text>] [--reviewer <instrument>]",
    );
    process.exit(2);
  }
  for (const id of ids) {
    if (!SAFE_JOB_ID.test(id)) {
      console.error(`review-docs: refused "${id}": not a job id`);
      process.exit(2);
    }
  }

  const reviews = await readReviews(syncRoot);

  if (mode === "--queue") {
    const limit = queueCount !== undefined && /^\d+$/.test(queueCount) ? Number(queueCount) : 10;
    const q = await reviewQueue(syncRoot, reviews, limit);
    if (q.run_file === null) {
      console.log(
        "review-docs: no autopilot run has been recorded for this profile, so there is no queue to read. " +
          "Run the autopilot (a --dry-run will do) first.",
      );
      return;
    }
    console.log(
      `review-docs: ${String(q.waiting)} role(s) the run of ${q.run_started_at ?? q.run_file} reached and skipped as ` +
        `unreviewed are still waiting. The next ${String(q.next.length)}, in the autopilot's own order:`,
    );
    for (const [i, row] of q.next.entries()) {
      console.log(`  ${String(i + 1).padStart(2)}. ${String(row.score).padStart(3)}  ${row.company} | ${row.title}  (${row.job_id})`);
    }
    if (q.next.length > 0) {
      console.log(`approve one with: npm run review-docs -- --profile ${profile.slug} --approve <id> --note "what was checked"`);
    }
    if (!args.includes("--show")) return;
    ids.splice(0, ids.length, ...q.next.map((r) => r.job_id));
  }

  if (mode === "--show" || mode === "--queue") {
    for (const id of ids) {
      const job = JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as Evaluation;
      const digest = await documentDigest(syncRoot, id);
      const resume = await readFile(join(syncRoot, "resumes", `${id}.txt`), "utf8").catch(() => "(no resume text)");
      const letter = (await loadCoverLetter(syncRoot, id)) ?? "(no letter)";
      console.log(`\n=== ${job.company ?? "?"} | ${job.job_title ?? "?"} | ${String(job.fitness_score)} ${job.scored_by ?? ""} | ${id}`);
      console.log(`review: ${reviewMatches(reviews, id, digest) ? `approved ${reviews[id]?.reviewed_at.slice(0, 10)}` : reviews[id] ? "stale (documents changed)" : "none"}`);
      console.log(`gaps: ${job.gap_analysis ?? ""}`);
      console.log(`--- resume\n${resume}\n--- letter\n${letter}`);
    }
    return;
  }

  for (const id of ids) {
    if (mode === "--revoke") {
      delete reviews[id];
      console.log(`review-docs: revoked ${id}`);
      continue;
    }
    const digest = await documentDigest(syncRoot, id);
    if (digest === null) {
      console.error(`review-docs: ${id} has no resume text; nothing to approve`);
      process.exit(1);
    }
    if (note.trim() === "") {
      console.error("review-docs: --approve needs --note saying what was checked");
      process.exit(2);
    }
    reviews[id] = {
      digest,
      reviewed_at: new Date().toISOString(),
      note: note.trim(),
      ...(reviewer === undefined ? {} : { reviewer }),
    };
    console.log(`review-docs: approved ${id} (${digest})${reviewer === undefined ? "" : ` as ${reviewer}`}`);
  }
  await writeFileAtomic(join(syncRoot, REVIEWS_FILE), `${JSON.stringify(reviews, null, 2)}\n`);
}

main().catch((err: unknown) => {
  console.error("review-docs failed:", err);
  process.exit(1);
});
