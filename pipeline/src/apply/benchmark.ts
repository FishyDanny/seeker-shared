// Measure how much of a real application form the matcher fills.
//
// A flag on the tool rather than a script kept beside it, for the reason
// `score.ts --benchmark` is: the number in the docs is a claim about live job
// boards, boards reword their questions, and a measurement nobody can re-run is
// a measurement that quietly stops being true. `npm run apply -- --benchmark`
// re-derives it in a couple of minutes.
//
// It reads public Greenhouse boards, not the operator's queue, because the queue
// on any given night may contain no Greenhouse role at all. Sampling well-known
// boards is what makes the number comparable between runs.

import { deriveAnswerBank } from "./answers.js";
import { locateForm, readGreenhouseForm } from "./fields.js";
import { matchField } from "./match.js";
import { mergeOperatorAnswers, readOperatorAnswers } from "./plan.js";
import type { ApplyAnswer, ApplyAnswerKey } from "./types.js";

/** Boards sampled. Large, public, and using a spread of question styles. */
const BOARDS = ["gitlab", "stripe", "figma", "airtable", "databricks", "asana", "benchling"];

/** Roles per board. Five is enough: forms vary far less within a board than between. */
const ROLES_PER_BOARD = 5;

interface BoardJob {
  id: number;
  absolute_url: string;
}

export interface BenchmarkOptions {
  slug: string;
  sotPath: string;
  answersFile: string;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export async function runBenchmark(options: BenchmarkOptions): Promise<void> {
  const derived = await deriveAnswerBank(options.slug, options.sotPath);
  const bank = mergeOperatorAnswers(derived, await readOperatorAnswers(options.answersFile));

  const lookup = new Map<ApplyAnswerKey, ApplyAnswer>();
  for (const answer of bank.answers) lookup.set(answer.key, answer);

  const missingFromBank = bank.answers
    .filter((a) => a.state !== "answered")
    .map((a) => `${a.label} (${a.state})`);

  let answerable = 0;
  let filled = 0;
  let attachments = 0;
  let roles = 0;
  const reasons = new Map<string, number>();
  const examples = new Map<string, string>();

  for (const board of BOARDS) {
    let jobs: BoardJob[] = [];
    try {
      const response = await fetch(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs`, {
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new Error(`${response.status}`);
      const payload = (await response.json()) as { jobs?: BoardJob[] };
      jobs = (payload.jobs ?? []).slice(0, ROLES_PER_BOARD);
    } catch (err: unknown) {
      console.log(`[benchmark] ${board}: board unreadable (${err instanceof Error ? err.message : "?"})`);
      continue;
    }

    for (const job of jobs) {
      const location = locateForm(job.absolute_url, board);
      if (!location) continue;
      try {
        const form = await readGreenhouseForm(location);
        roles += 1;
        for (const field of form.fields) {
          if (field.input_type === "attachment") {
            attachments += 1;
            continue;
          }
          if (field.input_type === "hidden") continue;
          answerable += 1;
          const result = matchField(field, lookup, bank.domains);
          if (result.value !== undefined) {
            filled += 1;
            continue;
          }
          const reason = result.blocked_by ?? "unknown";
          reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
          if (!examples.has(reason)) examples.set(reason, field.question.slice(0, 90));
        }
      } catch {
        // One unreadable role does not invalidate the sample.
      }
      await sleep(300);
    }
    console.log(`[benchmark] ${board}: sampled`);
  }

  if (answerable === 0) {
    console.log("[benchmark] no forms could be read; nothing measured");
    return;
  }

  console.log(
    `\n[benchmark] profile ${options.slug}: ${roles} roles, ${answerable} answerable fields ` +
      `(+${attachments} document uploads, not counted)`,
  );
  console.log(
    `[benchmark] filled deterministically: ${filled} (${((filled / answerable) * 100).toFixed(0)}%)`,
  );
  for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1])) {
    console.log(`[benchmark]   ${String(count).padStart(4)} ${reason.padEnd(20)} e.g. ${examples.get(reason)}`);
  }

  // The bank's own gaps are printed beside the fill rate because they are the
  // cheapest thing to act on: `answer_unanswered` is not a matcher weakness, it
  // is a fact the profile has not recorded, and the fix is a line in USER.md.
  if (missingFromBank.length > 0) {
    console.log(
      `[benchmark] bank gaps holding this down: ${missingFromBank.join(", ")}`,
    );
  }
}
