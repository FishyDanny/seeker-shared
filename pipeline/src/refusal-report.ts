// Which form questions keep stopping the autopilot, and whose job each one is.
//
//   npm run refusals -- --profile danny            every apply run on disk
//   npm run refusals -- --profile danny --since 2026-09-01
//   npm run refusals -- --profile danny --json     the same, as data
//
// ## What it answers
//
// Every `skipped_honesty` row in sync/<slug>/apply-runs/autopilot-*.json names
// the question that stopped it. Read one at a time they are noise; grouped by
// wording they are a to-do list with three different owners:
//
//   - **would now resolve** -- a rule added since (commit a867b30 added
//     tick-lists, remote work, relocation and "do you have X experience") keys
//     the question and the bank answers it. Nothing to do; it clears on the
//     next cycle.
//   - **needs an answer from the person** -- the rule keys it and the profile
//     has not established the fact, or holds it back deliberately, or the
//     form's choices do not carry the recorded answer, or NEVER_MATCH holds it
//     back by design. A rule cannot fix any of these. The answer is typed in
//     the dashboard or into USER.md by the person it is about.
//   - **no rule** -- the current matcher has no rule for this wording. Whether
//     USER.md already records the fact is the reader's call, so the report
//     lists the keys the bank answers beside the question rather than
//     deciding.
//
// ## What it never does
//
// It answers nothing and writes nothing. A question in the third bucket is a
// rule somebody may write, with a test from the employer's own wording; a
// question in the second is the person's to answer. This tool sorts; it does
// not supply. Anything NEVER_MATCH holds back stays there, and is shown as
// held back rather than as a gap.
//
// The question is re-run through today's matcher with the real bank, and with
// the field as the plan on disk recorded it (its options and input type),
// because "Are you willing to relocate?" with a Yes/No and the same words with
// a free-text box resolve differently. A refusal whose plan is gone is
// re-run with the wording alone and says so.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { deriveAnswerBank } from "./apply/answers.js";
import { matchField } from "./apply/match.js";
import { mergeOperatorAnswers, readOperatorAnswers } from "./apply/plan.js";
import type { ApplyAnswer, ApplyAnswerBank, ApplyAnswerKey, ApplyPlan, PlannedField } from "./apply/types.js";

interface RunShape {
  started_at?: string;
  outcomes?: Array<{
    job_id?: string;
    company?: string;
    title?: string;
    outcome?: string;
    refusals?: Array<{ code?: string; question?: string; detail?: string }>;
  }>;
}

export interface RefusalGroup {
  /** The wording as the first form put it. */
  question: string;
  /** Distinct roles it stopped. */
  roles: number;
  /** Runs it appeared in. */
  runs: number;
  first_seen: string;
  last_seen: string;
  /** The refusal details recorded at the time, distinct. */
  details: string[];
  /** One role and its employer, for the reader. */
  example: { job_id: string; company: string; title: string };
  job_ids: string[];
}

function normalise(question: string): string {
  return question.toLowerCase().replace(/\s+/g, " ").replace(/[?:.]+$/g, "").trim();
}

/** Every skipped_honesty question across the runs, grouped by wording. Pure. */
export function groupRefusals(runs: Array<{ name: string; run: RunShape }>, since?: string): RefusalGroup[] {
  const groups = new Map<string, RefusalGroup & { runNames: Set<string>; roleIds: Set<string> }>();
  for (const { name, run } of runs) {
    const started = typeof run.started_at === "string" ? run.started_at : name;
    if (since !== undefined && started.slice(0, 10) < since) continue;
    for (const outcome of run.outcomes ?? []) {
      if (outcome.outcome !== "skipped_honesty") continue;
      for (const refusal of outcome.refusals ?? []) {
        const question = (refusal.question ?? "").trim();
        if (question === "") continue;
        const key = normalise(question);
        let group = groups.get(key);
        if (group === undefined) {
          group = {
            question,
            roles: 0,
            runs: 0,
            first_seen: started,
            last_seen: started,
            details: [],
            example: { job_id: outcome.job_id ?? "", company: outcome.company ?? "", title: outcome.title ?? "" },
            job_ids: [],
            runNames: new Set(),
            roleIds: new Set(),
          };
          groups.set(key, group);
        }
        group.runNames.add(name);
        if (outcome.job_id !== undefined) group.roleIds.add(outcome.job_id);
        if (started < group.first_seen) group.first_seen = started;
        if (started > group.last_seen) group.last_seen = started;
        const detail = (refusal.detail ?? "").trim();
        if (detail !== "" && !group.details.includes(detail)) group.details.push(detail);
      }
    }
  }
  return [...groups.values()]
    .map(({ runNames, roleIds, ...g }) => ({ ...g, roles: roleIds.size, runs: runNames.size, job_ids: [...roleIds].sort() }))
    .sort((a, b) => b.roles - a.roles || b.runs - a.runs || a.question.localeCompare(b.question));
}

export type Owner = "would_now_resolve" | "needs_person" | "no_rule";

export interface Classified extends RefusalGroup {
  owner: Owner;
  /** The key today's matcher assigns, or null. */
  answer_key: ApplyAnswerKey | null;
  /** Why, in a sentence for the reader. */
  why: string;
  /** Whether the field's options and type came from a plan on disk. */
  from_plan: boolean;
}

/**
 * Run one question through today's matcher against the real bank. Pure given
 * the field, so the test drives it with a bank it builds.
 */
export function classifyQuestion(
  group: RefusalGroup,
  field: PlannedField,
  fromPlan: boolean,
  lookup: Map<ApplyAnswerKey, ApplyAnswer>,
  bank: ApplyAnswerBank,
): Classified {
  const matched = matchField({ ...field, answer_key: null, value: undefined, blocked_by: undefined }, lookup, bank.domains);
  const base = { ...group, answer_key: matched.answer_key, from_plan: fromPlan };
  if (matched.value !== undefined && matched.value !== "") {
    return {
      ...base,
      owner: "would_now_resolve",
      why: `today's matcher keys it to ${matched.answer_key ?? "?"} and the bank answers it; it clears on the next cycle`,
    };
  }
  switch (matched.blocked_by) {
    case "operator_only":
      return { ...base, owner: "needs_person", why: "held back by NEVER_MATCH on purpose: a declaration, self-identification, consent or essay. Stays with you." };
    case "answer_unanswered":
      return { ...base, owner: "needs_person", why: `keyed to ${matched.answer_key ?? "?"}, which USER.md has not established. Record it there.` };
    case "answer_withheld":
      return { ...base, owner: "needs_person", why: `keyed to ${matched.answer_key ?? "?"}, which USER.md deliberately withholds. Type it into the dashboard.` };
    case "no_matching_option":
      return {
        ...base,
        owner: "needs_person",
        why: `keyed to ${matched.answer_key ?? "?"} and answered, but none of the form's choices carry the recorded answer${fromPlan ? ` (${(field.options ?? []).join(" / ")})` : ""}. Pick one, or a mapping rule with a test.`,
      };
    default:
      return {
        ...base,
        owner: "no_rule",
        why:
          "no rule keys this wording. If USER.md records the fact, a rule with a test from these words closes it; " +
          "if it does not, it is yours to answer",
      };
  }
}

async function readRuns(dir: string): Promise<Array<{ name: string; run: RunShape }>> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.startsWith("autopilot-") && n.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const out: Array<{ name: string; run: RunShape }> = [];
  for (const name of names) {
    try {
      out.push({ name, run: JSON.parse(await readFile(join(dir, name), "utf8")) as RunShape });
    } catch {
      // An unreadable run is reported by count below, not silently skipped.
      out.push({ name, run: {} });
    }
  }
  return out;
}

/** The field as the plan on disk recorded it, so options and input type are real. */
async function fieldFromPlan(profile: Profile, group: RefusalGroup): Promise<{ field: PlannedField; fromPlan: boolean }> {
  for (const id of group.job_ids) {
    try {
      const plan = JSON.parse(await readFile(join(profile.applyPlansDir, `${id}.json`), "utf8")) as ApplyPlan;
      const field = plan.fields.find((f) => normalise(f.question) === normalise(group.question));
      if (field) return { field, fromPlan: true };
    } catch {
      // Try the next role's plan.
    }
  }
  return {
    field: { question: group.question, input_type: "select", required: true, options: ["Yes", "No"], answer_key: null },
    fromPlan: false,
  };
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const argv = stripProfileArgs();
  const profile = await loadProfile();
  const syncRoot = join(profile.jobsDir, "..");
  const since = flag(argv, "since");
  const runs = await readRuns(join(syncRoot, "apply-runs"));
  const unreadable = runs.filter((r) => r.run.outcomes === undefined && r.run.started_at === undefined).length;
  const groups = groupRefusals(runs, since);

  const derived = await deriveAnswerBank(profile.slug, profile.sotPath);
  const bank = mergeOperatorAnswers(derived, await readOperatorAnswers(profile.applyAnswersFile));
  const lookup = new Map<ApplyAnswerKey, ApplyAnswer>();
  for (const answer of bank.answers) lookup.set(answer.key, answer);
  const answered = bank.answers.filter((a) => a.state === "answered").map((a) => a.key).sort();

  const classified: Classified[] = [];
  for (const group of groups) {
    const { field, fromPlan } = await fieldFromPlan(profile, group);
    classified.push(classifyQuestion(group, field, fromPlan, lookup, bank));
  }

  if (argv.includes("--json")) {
    process.stdout.write(JSON.stringify({ slug: profile.slug, runs: runs.length, unreadable, since: since ?? null, answered_keys: answered, questions: classified }, null, 2) + "\n");
    return;
  }

  console.log(`refusals [${profile.slug}]: ${runs.length} apply run(s) read${since ? ` since ${since}` : ""}, ${groups.length} distinct question(s)` + (unreadable > 0 ? `, ${unreadable} run file(s) unreadable` : ""));
  if (runs.length === 0) {
    console.log("  NO RUNS EXAMINED. No apply-runs/ for this profile: a fresh profile, a wrong slug, or a sync that did not arrive. Not a clean bill.");
    return;
  }
  if (groups.length === 0) {
    console.log(`  no skipped_honesty refusal in ${runs.length} run(s). Nothing was blocked on a question.`);
    return;
  }
  const sections: Array<[Owner, string]> = [
    ["no_rule", "NO RULE -- decide: a rule with a test if USER.md records the fact, otherwise yours to answer"],
    ["needs_person", "NEEDS AN ANSWER FROM YOU -- nothing here may supply it"],
    ["would_now_resolve", "WOULD NOW RESOLVE -- a rule added since keys it and the bank answers it"],
  ];
  for (const [owner, heading] of sections) {
    const rows = classified.filter((c) => c.owner === owner);
    console.log("");
    console.log(`  ${heading} (${rows.length})`);
    for (const row of rows) {
      console.log(`    ${String(row.roles).padStart(3)} role(s), ${row.runs} run(s), ${row.first_seen.slice(0, 10)} to ${row.last_seen.slice(0, 10)}: "${row.question}"`);
      console.log(`         ${row.why}${row.from_plan ? "" : " (no plan on disk; re-run as a Yes/No)"}`);
      console.log(`         e.g. ${row.example.company} -- ${row.example.title} (${row.example.job_id})`);
      if (row.details.length > 0) console.log(`         recorded at the time: ${row.details.join(" | ")}`);
    }
  }
  console.log("");
  console.log(`  keys the bank answers today (${answered.length}): ${answered.join(", ")}`);
}

if (process.argv[1] && /refusal-report\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("refusal-report failed:", err);
    process.exit(1);
  });
}
