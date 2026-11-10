// The refusal report sorts blocked questions by owner and supplies nothing.
//
// Every skipped_honesty in apply-runs/ names a question. Grouped by wording and
// re-run through today's matcher with the real bank, each is one of three:
// would now resolve (a rule added since), needs the person (unanswered,
// withheld, no matching option, or NEVER_MATCH by design), or no rule. The
// third is the only bucket a matcher rule can close, and only when USER.md
// records the fact -- which is the reader's call, not this tool's.

import { groupRefusals, classifyQuestion } from "../src/refusal-report.js";
import type { ApplyAnswer, ApplyAnswerBank, ApplyAnswerKey, PlannedField } from "../src/apply/types.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

console.log("\nrefusal report\n");

// --- grouping -----------------------------------------------------------------------
const runs = [
  {
    name: "autopilot-2026-09-20-13-10.json",
    run: {
      started_at: "2026-09-20T03:10:00Z",
      outcomes: [
        { job_id: "a", company: "Lynxx", title: "Developer", outcome: "skipped_honesty", refusals: [{ code: "unresolved_field", question: "What are your pronouns?", detail: "only you can answer this one" }] },
        { job_id: "b", company: "FDM", title: "Graduate", outcome: "skipped_honesty", refusals: [{ code: "unresolved_field", question: "What are your pronouns? ", detail: "only you can answer this one" }, { code: "unresolved_field", question: "Are you willing to relocate?", detail: "no rule covers this question" }] },
        { job_id: "c", company: "Red Dirt", title: "Engineer", outcome: "skipped_duplicate", reason: "already applied" },
      ],
    },
  },
  {
    name: "autopilot-2026-09-25-19-10.json",
    run: {
      started_at: "2026-09-25T09:10:00Z",
      outcomes: [
        { job_id: "b", company: "FDM", title: "Graduate", outcome: "skipped_honesty", refusals: [{ code: "unresolved_field", question: "what are your pronouns", detail: "only you can answer this one" }] },
        { job_id: "d", company: "Acme", title: "Engineer", outcome: "skipped_honesty", refusals: [{ code: "unresolved_field", question: "Do you hold a current RSA certificate?", detail: "no rule covers this question" }] },
        { job_id: "e", company: "Acme", title: "Engineer", outcome: "skipped_honesty", refusals: [{ code: "empty_plan", detail: "the plan has no fields at all" }] },
      ],
    },
  },
];
const groups = groupRefusals(runs);
check("questions are grouped by wording, ignoring case, spacing and punctuation", groups.length === 3, JSON.stringify(groups.map((g) => g.question)));
check("most roles first", groups[0].question === "What are your pronouns?" && groups[0].roles === 2 && groups[0].runs === 2, JSON.stringify(groups[0]));
check("a role counted once however many runs refused it", groups[0].job_ids.join(",") === "a,b");
check("first and last seen span the runs", groups[0].first_seen.startsWith("2026-09-20") && groups[0].last_seen.startsWith("2026-09-25"));
check("a refusal with no question is not a question", !groups.some((g) => g.question === ""));
check("--since drops earlier runs", groupRefusals(runs, "2026-09-25").every((g) => g.first_seen.startsWith("2026-09-25")) && groupRefusals(runs, "2026-09-25").length === 2);
check("no runs means no groups, not a crash", groupRefusals([]).length === 0);

// --- classification against today's matcher -------------------------------------
function answer(key: ApplyAnswerKey, state: "answered" | "unanswered" | "withheld", value?: string): ApplyAnswer {
  return { key, label: key, state, source: "source-of-truth", ...(value === undefined ? {} : { value }) } as ApplyAnswer;
}
const bank: ApplyAnswerBank = {
  slug: "tester",
  answers: [answer("relocation", "answered", "Sydney only."), answer("notice_period", "unanswered"), answer("salary_expectation", "withheld"), answer("car_access", "answered", "Yes")],
  domains: [{ name: "AWS DevOps", terms: ["aws devops"], has: true, provenance: "" }],
  unmapped: [],
};
const lookup = new Map<ApplyAnswerKey, ApplyAnswer>(bank.answers.map((a) => [a.key, a]));
const yesNo = (question: string): PlannedField => ({ question, input_type: "select", required: true, options: ["Yes", "No"], answer_key: null });
const group = (question: string) => ({ question, roles: 1, runs: 1, first_seen: "", last_seen: "", details: [], example: { job_id: "x", company: "", title: "" }, job_ids: ["x"] });

const relocate = classifyQuestion(group("Are you willing to relocate?"), yesNo("Are you willing to relocate?"), true, lookup, bank);
check("a question a rule added since now answers: would now resolve", relocate.owner === "would_now_resolve" && relocate.answer_key === "relocation", JSON.stringify(relocate));

const pronouns = classifyQuestion(group("What are your pronouns?"), yesNo("What are your pronouns?"), true, lookup, bank);
check("a NEVER_MATCH question needs the person, and says it is by design", pronouns.owner === "needs_person" && /NEVER_MATCH/.test(pronouns.why), JSON.stringify(pronouns));

const notice = classifyQuestion(group("What is your notice period?"), { question: "What is your notice period?", input_type: "text", required: true, answer_key: null }, true, lookup, bank);
check("a keyed question the profile has not established needs the person, naming the key", notice.owner === "needs_person" && notice.answer_key === "notice_period" && /not established/.test(notice.why), JSON.stringify(notice));

const salary = classifyQuestion(group("What are your salary expectations?"), { question: "What are your salary expectations?", input_type: "text", required: true, answer_key: null }, true, lookup, bank);
check("a withheld answer needs the person, and points at the dashboard", salary.owner === "needs_person" && /withholds/.test(salary.why), JSON.stringify(salary));

const car = classifyQuestion(group("Do you have access to a car?"), { question: "Do you have access to a car?", input_type: "select", required: true, options: ["Own car", "Public transport"], answer_key: null }, true, lookup, bank);
check("a recorded answer the form's choices do not carry needs the person, with the choices shown", car.owner === "needs_person" && /Own car \/ Public transport/.test(car.why), JSON.stringify(car));

const nv1 = classifyQuestion(group("Do you hold a current RSA certificate?"), yesNo("Do you hold a current RSA certificate?"), false, lookup, bank);
check("a question no rule keys is a gap for the reader to decide", nv1.owner === "no_rule" && nv1.answer_key === null && !nv1.from_plan, JSON.stringify(nv1));

const exposure = classifyQuestion(group("Do you have AWS DevOps experience?"), yesNo("Do you have AWS DevOps experience?"), true, lookup, bank);
check("a declared domain exposure resolves through the domains, not the keys", exposure.owner === "would_now_resolve", JSON.stringify(exposure));

check("nothing classified carries a supplied value", [relocate, pronouns, notice, salary, car, nv1, exposure].every((c) => !("value" in c)));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
