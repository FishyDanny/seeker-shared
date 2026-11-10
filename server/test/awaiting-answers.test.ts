// "Waiting for your answer": the questions holding prepared applications back,
// and the one write that answers a fact the record lacks.
//
// The assertions are the ways it could mislead or overreach: a question asked
// of him that no rule could use, a declaration offered for an answer, a
// targeting refusal dressed as a question, a role sent since still shown as
// held, a refusal older than the honesty memory listed, a line written that
// the list did not offer, an empty answer written as an established fact, a
// line of his own words overwritten, anything outside the Operator Profile
// moved, and an email carrying an action or a second link. Every refusal is
// paired with the ordinary case succeeding, so a function that refused
// everything could not pass.

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-awaiting-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
const RUNS = join(SYNC, "apply-runs");
const USER = join(ROOT, "profiles", "tester", "USER.md");
await mkdir(RUNS, { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "config"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const awaiting = await import("../src/awaiting-answers.js");
const { answerAwaiting, AwaitingRequestError, awaitingDigestLines, buildAwaitingAnswers, loadAwaitingAnswers, questionKey } = awaiting;
type AwaitingDeps = import("../src/awaiting-answers.js").AwaitingDeps;
type BankAnswer = import("../src/awaiting-answers.js").BankAnswer;
type AwaitingView = import("../src/awaiting-answers.js").AwaitingView;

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

async function refusal(fn: () => Promise<unknown>): Promise<{ refused: boolean; status: number | null; message: string }> {
  try {
    await fn();
    return { refused: false, status: null, message: "" };
  } catch (err) {
    if (err instanceof AwaitingRequestError) return { refused: true, status: err.status, message: err.message };
    return { refused: true, status: null, message: err instanceof Error ? err.message : String(err) };
  }
}

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

// 18:00 in Sydney on 9 November 2026.
const NOW = new Date("2026-11-09T07:00:00.000Z");
const DAY = 86_400_000;
const daysAgo = (d: number): string => new Date(NOW.getTime() - d * DAY).toISOString();
const runName = (iso: string): string => `autopilot-${iso.slice(0, 16).replace("T", "-").replace(":", "-")}.json`;

const SQL_LABEL = 'SQL experience, for "how many years" application questions';
const ABOVE = [
  "# USER.md -- Source of Truth (tester)",
  "",
  "> A note above the profile that must never move.",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "- Preferred name: Tess. Supplied by Tess on 7 August 2026.",
  "- Security clearance: [CLEARANCE]",
  "- Driver's licence: Whether she holds one is still unconfirmed.",
  "  Never guess this one.",
  "- Motivation, for data roles: I like finding what a dataset says.",
  "",
];
const BELOW = ["## Achievement Blocks", "", "### block:work-example", "- Metrics (VERIFIED): 12 dashboards for 3 teams", ""];
await writeFile(USER, [...ABOVE, ...BELOW].join("\n"), "utf8");

// The policy sends software and data roles; only data has a reason recorded.
await writeFile(
  join(ROOT, "config", "auto-apply-policy.json"),
  JSON.stringify({ version: 1, profiles: { tester: { enabled: false, onlyFamilies: ["software", "data"] } } }),
);

const SQL_Q = "How many years' experience do you have using SQL queries?";
const CLEARANCE_Q = "Do you hold Australian Security Clearance?";
const LICENCE_Q = "Do you hold a current driver's licence?";
const WHY_Q = "Why are you interested to work for EXAMPLEPAY?";
const CRIME_Q = "Do you have any criminal convictions?";
const COLOUR_Q = "What is your favourite colour?";
const OLD_Q = "Which office would you prefer?";
const SALARY_Q = "Expected salary";
const NOTICE_Q = "Notice period";

const unanswered = (question: string, key: string) => ({ code: "unresolved_field", question, detail: "the profile has not established this fact", answer_key: key, blocked_by: "answer_unanswered" });

// Eight days ago: outside the window.
await writeFile(
  join(RUNS, runName(daysAgo(8))),
  JSON.stringify({
    started_at: daysAgo(8),
    outcomes: [{ job_id: "old-1", company: "Oldco", title: "Data Analyst", outcome: "skipped_honesty", refusals: [unanswered("What is your star sign?", "security_clearance")], refused_at: daysAgo(8) }],
  }),
);
// Two days ago: the read that refused most of them.
await writeFile(
  join(RUNS, runName(daysAgo(2))),
  JSON.stringify({
    started_at: daysAgo(2),
    outcomes: [
      { job_id: "h-1", company: "Acme Insurance", title: "Graduate Data Analyst", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [unanswered(SQL_Q, "years_experience_sql"), { code: "role_years_under_one", question: "How many years' experience do you have as a data analyst?", detail: "targeting" }] },
      { job_id: "w-1", company: "Northwind", title: "Junior Data Engineer", outcome: "skipped_honesty", refused_at: daysAgo(1.9), refusals: [unanswered("how many years' experience do you have using SQL queries ?*", "years_experience_sql")] },
      { job_id: "a-1", company: "Contoso", title: "Graduate Software Engineer", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [unanswered(CLEARANCE_Q, "security_clearance")] },
      { job_id: "d-1", company: "Drivers Co", title: "Graduate Data Analyst", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [unanswered(LICENCE_Q, "drivers_licence")] },
      { job_id: "m-1", company: "EXAMPLEPAY", title: "Graduate Software Engineer", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [{ code: "unresolved_field", question: WHY_Q, detail: "only you can answer this one", answer_key: null, blocked_by: "operator_only" }] },
      { job_id: "c-1", company: "Crimeco", title: "Data Analyst", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [{ code: "unresolved_field", question: CRIME_Q, detail: "only you can answer this one", answer_key: null, blocked_by: "operator_only" }] },
      { job_id: "n-1", company: "Colourco", title: "Graduate Developer", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [{ code: "unresolved_field", question: COLOUR_Q, detail: "no rule covers this question", answer_key: null, blocked_by: "no_matching_answer" }] },
      { job_id: "o-1", company: "Oldformat", title: "Data Analyst", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [{ code: "unresolved_field", question: OLD_Q, detail: "no rule covers this question" }] },
      { job_id: "s-1", company: "Salaryco", title: "Data Analyst", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [{ code: "unresolved_field", question: SALARY_Q, detail: "withheld", answer_key: "salary_expectation", blocked_by: "answer_withheld" }] },
      { job_id: "p-1", company: "Pickco", title: "Data Analyst", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [{ code: "unresolved_field", question: NOTICE_Q, detail: "none of the choices", options: ["1 week", "2 weeks"], answer_key: "notice_period", blocked_by: "no_matching_option" }] },
      { job_id: "t-1", company: "Targetco", title: "Senior Data Analyst", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [{ code: "seniority_overstatement", question: "What level are you?", detail: "level" }, { code: "years_gate_beyond_record", detail: "years" }] },
      { job_id: "sent-1", company: "Sentco", title: "Data Analyst", outcome: "skipped_honesty", refused_at: daysAgo(2), refusals: [unanswered("Do you speak Klingon?", "security_clearance")] },
    ],
  }),
);
// Yesterday: one of them was sent since, and one was remembered (its original read date kept).
await writeFile(
  join(RUNS, runName(daysAgo(1))),
  JSON.stringify({
    started_at: daysAgo(1),
    outcomes: [
      { job_id: "sent-1", company: "Sentco", title: "Data Analyst", outcome: "submitted", reason: "sent" },
      { job_id: "a-1", company: "Contoso", title: "Graduate Software Engineer", outcome: "skipped_honesty", reason: "remembered", refused_at: daysAgo(2), refusals: [unanswered(CLEARANCE_Q, "security_clearance")] },
    ],
  }),
);
await writeFile(join(RUNS, "autopilot-2026-11-08-23-59.json"), "{ not json");

// The bank, as `apply.ts --answers` would report it, read from USER.md as it stands.
let bankCalls = 0;
let bankBroken = false;
async function fakeBank(): Promise<{ answers: BankAnswer[] }> {
  bankCalls += 1;
  if (bankBroken) throw new Error("no pipeline on this host");
  const text = await readFile(USER, "utf8");
  const state = (label: string): BankAnswer["state"] => {
    const line = text.split(/\r?\n/).find((l) => l.toLowerCase().startsWith(`- ${label.toLowerCase()}:`));
    return line !== undefined && /\*\*.+\*\*/.test(line) ? "answered" : "unanswered";
  };
  return {
    answers: [
      { key: "years_experience_sql", state: state(SQL_LABEL), source: "source-of-truth", source_label: SQL_LABEL },
      { key: "security_clearance", state: state("Security clearance"), source: "source-of-truth", source_label: "Security clearance" },
      { key: "drivers_licence", state: "unanswered", source: "source-of-truth", source_label: "Driver's licence" },
      { key: "salary_expectation", state: "withheld", source: "operator" },
      { key: "notice_period", state: "answered", source: "source-of-truth", source_label: "Notice period" },
    ],
  };
}
const deps: AwaitingDeps = { readBank: fakeBank, readOnlyFamilies: async () => ["software", "data"] };

// ------------------------------------------------------------------ the list
console.log("the list");
let view: AwaitingView = await loadAwaitingAnswers(dirs, NOW, deps);
const keys = (items: AwaitingView["answer"]): string[] => items.map((i) => i.question_key);
const sqlKey = questionKey(SQL_Q);
const sql = view.answer.find((i) => i.question_key === sqlKey);

check("the run records were read", view.state === "read" && view.bank === "read");
check("a report that will not parse is counted, not read as nothing", view.unreadable_runs === 1, String(view.unreadable_runs));
check("a fact the record lacks asks for an answer", sql?.kind === "fact" && sql.offered === true, JSON.stringify(sql));
check("under the bank's own USER.md label", sql?.label === SQL_LABEL);
check("one question, however a form punctuates it", sql?.count === 2 && sql.employers.join("|") === "Northwind|Acme Insurance", JSON.stringify(sql?.roles));
check("in the form's own words, from the newest read", sql?.question === "how many years' experience do you have using SQL queries ?*");
check("a fact has no draft", sql !== undefined && !("draft" in sql));
const clearance = view.answer.find((i) => i.question_key === questionKey(CLEARANCE_Q));
check("a remembered refusal counts its role once", clearance?.count === 1 && clearance.roles[0]?.job_id === "a-1", JSON.stringify(clearance));
check("a line holding only a placeholder may be answered", clearance?.offered === true);
const licence = view.answer.find((i) => i.question_key === questionKey(LICENCE_Q));
check("a line in his own words is not offered for overwriting", licence?.kind === "fact" && licence.offered === false && /Settings page/.test(licence.not_offered_reason ?? ""), JSON.stringify(licence));
const motivation = view.answer.find((i) => i.question_key === "motivation:software");
check("a family the policy sends with no reason recorded asks for one", motivation?.kind === "motivation" && motivation.offered && motivation.label === "Motivation, for software roles", JSON.stringify(motivation));
check("with the held why-question role beside it", motivation?.count === 1 && motivation.roles[0]?.job_id === "m-1");
check("and no draft, since none is on file", motivation?.draft === null);
check("a family with a reason recorded asks for nothing", !keys(view.answer).includes("motivation:data"));
check("missing reasons come first, then the facts", view.answer[0]?.kind === "motivation" && view.answer.slice(1).every((i) => i.kind === "fact"), keys(view.answer).join(" | "));
check("a declaration is listed for the form itself", view.on_the_form.length === 1 && view.on_the_form[0]?.question === CRIME_Q && !view.on_the_form[0].offered, JSON.stringify(view.on_the_form));
check("and the why-question a motivation line reaches is not listed twice", !view.on_the_form.some((i) => i.question === WHY_Q));
check("no rule covers these, and nothing is asked", view.no_rule.map((i) => i.question).sort().join("|") === [COLOUR_Q, OLD_Q].sort().join("|") && view.no_rule.every((i) => !i.offered), JSON.stringify(view.no_rule));
check("a refusal recorded before the fields existed reads as no rule", view.no_rule.some((i) => i.question === OLD_Q));
check("a withheld key is answered elsewhere, never offered", view.elsewhere.some((i) => i.kind === "withheld" && i.question === SALARY_Q && !i.offered));
check("a recorded answer the choices miss is answered elsewhere, with the choices", view.elsewhere.some((i) => i.kind === "no_option" && i.options?.join("|") === "1 week|2 weeks"));
const everything = [...view.answer, ...view.on_the_form, ...view.elsewhere, ...view.no_rule];
check("targeting refusals are left off", !everything.some((i) => /what level are you|as a data analyst/i.test(i.question)) && !everything.some((i) => i.roles.some((r) => r.job_id === "t-1")));
check("a role sent since is not held", !everything.some((i) => i.roles.some((r) => r.job_id === "sent-1")));
check("a refusal older than the honesty memory is not listed", !everything.some((i) => i.roles.some((r) => r.job_id === "old-1")));
check("the window is the honesty memory's", view.window_days === 7);

// The record decides, not a model: the same records give the same list.
const again = await loadAwaitingAnswers(dirs, NOW, deps);
check("the same records give the same list", JSON.stringify(again) === JSON.stringify(view));

// No bank on this host: facts are listed and not offered.
bankBroken = true;
const noBank = await loadAwaitingAnswers(dirs, NOW, deps);
bankBroken = false;
check("without the bank a fact is still listed", noBank.bank === "unavailable" && noBank.answer.some((i) => i.question_key === sqlKey));
check("but not offered, and says why", noBank.answer.filter((i) => i.kind === "fact").every((i) => !i.offered && /answer bank could not be read/.test(i.not_offered_reason ?? "")));

// A quiet week reads no bank at all.
{
  const before = bankCalls;
  const quiet = buildAwaitingAnswers({ runs: [], bank: new Map(), onlyFamilies: [], entries: [], now: NOW, bankNeeded: false });
  check("nothing held is an empty list", quiet.answer.length === 0 && quiet.no_rule.length === 0 && quiet.bank === "not_needed");
  const none = await loadAwaitingAnswers(profileDirs("nobody") ?? dirs, NOW, { readBank: fakeBank, readOnlyFamilies: async () => [] });
  check("a profile with no run records says so", none.state === "never" && bankCalls === before, `${none.state} ${bankCalls - before}`);
}

// ----------------------------------------------------------------- the write
console.log("the write");
const before = await readFile(USER, "utf8");
const notOnList = await refusal(() => answerAwaiting(dirs, { question_key: "do you own a boat", value: "Yes" }, NOW, deps));
check("a question the list does not hold is refused", notOnList.refused && notOnList.status === 409, notOnList.message);
const crime = await refusal(() => answerAwaiting(dirs, { question_key: questionKey(CRIME_Q), value: "No" }, NOW, deps));
check("a declaration is never answered from here", crime.refused && crime.status === 409 && /not answered from here/.test(crime.message), crime.message);
const colour = await refusal(() => answerAwaiting(dirs, { question_key: questionKey(COLOUR_Q), value: "Blue" }, NOW, deps));
check("nor a question no rule covers", colour.refused && colour.status === 409);
const salary = await refusal(() => answerAwaiting(dirs, { question_key: questionKey(SALARY_Q), value: "$95,000" }, NOW, deps));
check("nor a key USER.md withholds", salary.refused && salary.status === 409);
const own = await refusal(() => answerAwaiting(dirs, { question_key: questionKey(LICENCE_Q), value: "Yes" }, NOW, deps));
check("nor a line already in his own words", own.refused && own.status === 409 && /Settings page/.test(own.message), own.message);
const empty = await refusal(() => answerAwaiting(dirs, { question_key: sqlKey, value: "   " }, NOW, deps));
check("an empty answer is refused", empty.refused && empty.status === 400 && /empty answer/.test(empty.message), empty.message);
const broken = await refusal(() => answerAwaiting(dirs, { question_key: sqlKey, value: "one\nyear" }, NOW, deps));
check("an answer of two lines is refused", broken.refused && broken.status === 400);
const starred = await refusal(() => answerAwaiting(dirs, { question_key: sqlKey, value: "**four years**" }, NOW, deps));
check("an answer carrying the file's own markers is refused", starred.refused && starred.status === 400);
const placeholder = await refusal(() => answerAwaiting(dirs, { question_key: sqlKey, value: "[SQL_YEARS]" }, NOW, deps));
check("an answer that is a placeholder is refused", placeholder.refused && placeholder.status === 400);
const extra = await refusal(() => answerAwaiting(dirs, { question_key: sqlKey, value: "Under one year", label: "Name" }, NOW, deps));
check("a body naming its own label is refused", extra.refused && extra.status === 400 && /Unknown field/.test(extra.message), extra.message);
const noKey = await refusal(() => answerAwaiting(dirs, { value: "Under one year" }, NOW, deps));
check("a body with no question is refused", noKey.refused && noKey.status === 400);
check("and none of those wrote anything", (await readFile(USER, "utf8")) === before);

const written = await answerAwaiting(dirs, { question_key: sqlKey, value: "  Under one year  " }, NOW, deps);
const after = await readFile(USER, "utf8");
const expected = `- ${SQL_LABEL}: **Under one year** Supplied by Tess on 9 November 2026, answering "how many years' experience do you have using SQL queries ?".`;
check("an offered fact is written in the existing lines' format", written.line === expected && after.includes(`${expected}\n`), written.line);
check("inside the Operator Profile, after its last line", after.indexOf(expected) > after.indexOf("- Motivation, for data roles") && after.indexOf(expected) < after.indexOf("## Achievement Blocks"));
const aboveText = ABOVE.slice(0, 5).join("\n");
const belowText = BELOW.join("\n");
check("nothing above the Operator Profile moved", after.startsWith(aboveText));
check("nothing below it moved", after.endsWith(belowText));
check("and only the one line was added", after.split("\n").length === before.split("\n").length + 1);
check("the bank reads it as answered", written.answered === true);
view = await loadAwaitingAnswers(dirs, NOW, deps);
check("and the question leaves the list", !view.answer.some((i) => i.question_key === sqlKey));
const twice = await refusal(() => answerAwaiting(dirs, { question_key: sqlKey, value: "Four years" }, NOW, deps));
check("a second answer to it is refused", twice.refused && twice.status === 409);

const clearanceWritten = await answerAwaiting(dirs, { question_key: questionKey(CLEARANCE_Q), value: "No" }, NOW, deps);
const afterClearance = await readFile(USER, "utf8");
check(
  "a placeholder line is answered in place",
  afterClearance.includes(`- Security clearance: **No** Supplied by Tess on 9 November 2026, answering "${CLEARANCE_Q}".\n- Driver's licence:`) && !afterClearance.includes("[CLEARANCE]"),
  clearanceWritten.line,
);
check("its neighbour's own notes are untouched", afterClearance.includes("- Driver's licence: Whether she holds one is still unconfirmed.\n  Never guess this one.\n"));

const motive = await answerAwaiting(dirs, { question_key: "motivation:software", value: "I want to build software that people rely on." }, NOW, deps);
const afterMotive = await readFile(USER, "utf8");
check("a motivation line is written as he typed it", motive.line === "- Motivation, for software roles: I want to build software that people rely on." && afterMotive.includes(`${motive.line}\n`));
check("and has no key for the bank to read", motive.answered === null);
view = await loadAwaitingAnswers(dirs, NOW, deps);
check("and the family leaves the list", !view.answer.some((i) => i.kind === "motivation"));
check("the why-question is not then offered for an answer", !view.answer.some((i) => i.question === WHY_Q) && view.on_the_form.some((i) => i.question === WHY_Q));
check("still nothing outside the Operator Profile moved", afterMotive.startsWith(aboveText) && afterMotive.endsWith(belowText));

bankBroken = true;
const blind = await refusal(() => answerAwaiting(dirs, { question_key: questionKey(LICENCE_Q), value: "Yes" }, NOW, deps));
bankBroken = false;
check("without the bank no fact is written", blind.refused && blind.status === 409);

// ------------------------------------------------------------------ the email
console.log("the email");
await writeFile(USER, [...ABOVE, ...BELOW].join("\n"), "utf8");
view = await loadAwaitingAnswers(dirs, NOW, deps);
const lines = awaitingDigestLines(view);
const text = lines.join("\n");
check("the section has its heading", /^  Waiting for your answer/.test(lines[0] ?? ""), lines[0]);
check("each question asking for an answer is one line, in the form's own words", text.includes(`"${CLEARANCE_Q}" (1 role: Contoso)`) && text.includes('"how many years\' experience do you have using SQL queries ?*" (2 roles: Northwind, Acme Insurance)'), text);
check("a missing reason is named by its family, and comes first", (lines[1] ?? "").includes("No reason recorded for wanting software roles"), lines[1]);
check("the rest are counts", /1 question only you can answer, on the form itself\./.test(text) && /2 questions Seeker has no rule for yet/.test(text) && /2 questions answered on the role's application panel/.test(text), text);
check("no link and nothing to click in it", !/https?:\/\//.test(text));
check("nothing waiting adds nothing", awaitingDigestLines(buildAwaitingAnswers({ runs: [], bank: new Map(), onlyFamilies: [], entries: [], now: NOW })).length === 0);
check("an unreadable record says so", awaitingDigestLines(awaiting.awaitingUnreadable()).join(" ").includes("could not be read"));

// ------------------------------------------------------------------ the route
console.log("the route");
const here = dirname(fileURLToPath(import.meta.url));
const index = await readFile(join(here, "..", "src", "index.ts"), "utf8");
const route = /app\.post\("\/api\/todo\/answers"[\s\S]*?\n\}\);/.exec(index)?.[0] ?? "";
check("the route exists", route !== "");
check("it resolves its profile through resolveDirs first, so another account's profile is 404", route.indexOf("await resolveDirs(req, res)") > 0 && route.indexOf("await resolveDirs(req, res)") < route.indexOf("principal"));
check("it takes a signed-in session only", /principal\.via !== "session"/.test(route) && /403/.test(route));
check("it is rate limited, with Retry-After", /answerLimiter\.take\(/.test(route) && /Retry-After/.test(route) && /429/.test(route));
check("it writes through answerAwaiting and nothing else", /answerAwaiting\(dirs, req\.body\)/.test(route) && !/setOperatorEntry|writeFile/.test(route));

check("it has the Settings editor's extra lock where SEEKER_ADMIN_TOKEN is set", /adminAllowed\(req, res\)/.test(route) && route.indexOf("adminAllowed(req, res)") < route.indexOf("answerAwaiting("));

// The question is the employer's text and lands in USER.md (security review, 9 November 2026).
const hostile = awaiting.quotedQuestion('How many **years** of `SQL`? [PLACEHOLDER] <b>x</b> | # _y_ ~z~ \\ "q"*');
check("an employer's question loses every markup character before it reaches USER.md", !/[*`_~<>|#\\[\]"]/.test(hostile), hostile);
check("and keeps its words", /How many years of SQL\?/.test(hostile), hostile);
check("a finished line with one bold span is accepted", awaiting.oneBoldSpan('**Three years.** Supplied by Sam Example on 9 November 2026, answering "How many years?".'));
check("a line with a second bold span is refused", !awaiting.oneBoldSpan('**Three years.** Supplied by Sam Example, answering "**No**".'));

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
