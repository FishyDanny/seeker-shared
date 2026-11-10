// Speculative letters on the To do page (W18 part 3, 9 November 2026).
//
// What is asserted is what the list must not do: show more than five a week,
// show an employer he can apply to instead, one he wrote to or passed over in
// the last 90 days, one whose people asked him to stop, or one inside the
// employer cooldown; show an address a hand-edited file put there that is not
// on the employer's own domain; record a letter the page was not offering;
// or read a broken file as no targets. And a speculative letter, once sent,
// holds the employer back from the autopilot as an application would.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-speculative-"));
process.env.SEEKER_ROOT = ROOT;
const SLUG = "tester";
const SYNC = join(ROOT, "sync", SLUG);
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", SLUG), { recursive: true });
for (const d of ["jobs", "raw"]) await mkdir(join(SYNC, d), { recursive: true });
await writeFile(join(ROOT, "profiles", SLUG, "USER.md"), "# Tester\n\n## Operator Profile\n\n- Name: Tess Tester\n- Email: tess@example.com\n");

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

// Monday 9 November 2026, 9am in Sydney.
const NOW = new Date("2026-11-08T22:00:00.000Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const dayAgo = (n: number): string => daysAgo(n).slice(0, 10);

function target(name: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const label = name.split(" ")[0]?.toLowerCase() ?? "x";
  const key = name.toLowerCase();
  const to = `careers@${label}.com.au`;
  const parts = [
    [{ kind: "scaffold", text: `Hello ${name} team,` }],
    [{ kind: "scaffold", text: `I am writing to ask whether you would be open to a short conversation about graduate or junior opportunities at ${name}.` }],
    [
      { kind: "scaffold", text: 'Your website says: "' },
      { kind: "employer", text: `We are building a new claims platform at ${name}.`, from: `https://www.${label}.com.au/news` },
      { kind: "scaffold", text: '"' },
    ],
    [{ kind: "scaffold", text: "A little about me: " }, { kind: "record", text: "Actuarial Studies graduate.", from: "Resume summary" }],
    [{ kind: "scaffold", text: "If you'd rather I didn't write again, just say so." }],
  ];
  return {
    employer_key: key,
    employer: name,
    family: "insurance",
    in_field_roles: 1,
    last_seen: daysAgo(3),
    sources: ["board"],
    candidate: true,
    site: { origin: `https://www.${label}.com.au`, host: `www.${label}.com.au`, registered: `${label}.com.au`, from: "employer-facts" },
    checked_at: daysAgo(2),
    pages: [],
    address: { email: to, page_url: `https://www.${label}.com.au/careers`, found_on: dayAgo(2), hiring: true },
    refused_addresses: [],
    quote: null,
    letter: {
      subject: `Graduate and junior opportunities at ${name}`,
      paragraphs: parts.map((p) => p.map((x) => x.text).join("")),
      parts,
      source_of_truth_blocks: [],
    },
    why: null,
    ...over,
  };
}

const NAMES = ["Alpha Insurance", "Bravo Insurance", "Charlie Insurance", "Delta Insurance", "Echo Insurance", "Foxtrot Insurance", "Golf Insurance", "Hotel Insurance", "India Insurance", "Juliet Insurance", "Kilo Insurance"];
const targets: Record<string, unknown>[] = NAMES.map((n) => target(n));
// A hand-edited entry with an address off the employer's domain, one with a
// page off it, and one whose paragraph is not its parts.
targets.push(target("Mallory Insurance", { address: { email: "careers@gmail.com", page_url: "https://www.mallory.com.au/careers", found_on: dayAgo(1), hiring: true } }));
targets.push(target("Oscar Insurance", { address: { email: "careers@oscar.com.au", page_url: "https://www.seek.com.au/job/1", found_on: dayAgo(1), hiring: true } }));
{
  const bad = target("Papa Insurance");
  (bad.letter as { paragraphs: string[] }).paragraphs[1] = "I have ten years of experience in insurance.";
  targets.push(bad);
}
targets.push(target("Quebec Insurance", { candidate: false }));
targets.push(target("Romeo Insurance", { address: null, letter: null, why: "no mailbox" }));
await writeFile(join(SYNC, "speculative-targets.json"), JSON.stringify({ version: 1, generated_at: daysAgo(1), targets }));

// Alpha advertises an in-field role he can apply for; Bravo had one he moved past.
const job = (id: string, company: string, title: string, status = "New Match"): Record<string, unknown> => ({
  id,
  job_title: title,
  company,
  url: `https://www.seek.com.au/job/${id}`,
  date_found: dayAgo(3),
  fitness_score: 70,
  gap_analysis: "",
  talking_points: [],
  resume_path: `${id}.pdf`,
  status,
  source_of_truth_blocks: [],
  scored_by: "api-key:gpt-4.1",
  scraped_at: daysAgo(3),
});
await writeFile(join(SYNC, "jobs", "1.json"), JSON.stringify(job("1", "Alpha Insurance", "Graduate Actuarial Analyst")));
await writeFile(join(SYNC, "jobs", "2.json"), JSON.stringify(job("2", "Bravo Insurance", "Barista")));
await writeFile(join(SYNC, "status-overrides.json"), JSON.stringify({}));
// Charlie: an application inside the cooldown.
await writeFile(
  join(SYNC, "submission-ledger.json"),
  JSON.stringify({ version: 1, entries: [{ id: "e1", company: "Charlie Insurance", company_key: "charlie insurance", title: "Analyst", job_id: "9", board: "seek", submitted_at: daysAgo(3), authorised_by: "policy" }] }),
);
// Delta: written to 40 days ago. Echo: passed over 10 days ago. Foxtrot: someone there asked him to stop.
await writeFile(
  join(SYNC, "outreach.json"),
  JSON.stringify({
    version: 1,
    approaches: [{ kind: "speculative", job_id: null, employer_key: "delta insurance", to: "careers@delta.com.au", person: null, address_source: "employer-site", sent_on: dayAgo(40), recorded_at: daysAgo(40) }],
    opt_outs: [{ address: "jane@foxtrot.com.au", job_id: "77", employer_key: "foxtrot insurance", recorded_on: dayAgo(5), recorded_at: daysAgo(5) }],
    skips: [{ kind: "speculative", employer_key: "echo insurance", recorded_on: dayAgo(10), recorded_at: daysAgo(10) }],
  }),
);

const { profileDirs } = await import("../src/profiles.js");
const { buildSpeculativeView, markSpeculativeSent, markSpeculativeSkipped, markSpeculativeOptOut, SpeculativeRequestError, SpeculativeTargetsUnreadable, sydneyWeekStart, SPECULATIVE_PER_WEEK } = await import(
  "../src/speculative.js"
);
const { employerCooldownOnServer } = await import("../src/employer-cooldown.js");
const { readOutreachRecord } = await import("../src/outreach-record.js");
const { IN_FIELD_FAMILIES } = await import("../src/open-in-field-roles.js");
const { SPECULATIVE_FAMILIES } = await import("../../pipeline/src/speculative-targets.js");
const dirs = profileDirs(SLUG);
if (!dirs) throw new Error("fixture slug did not resolve");

console.log("his four fields, on both sides");
check(
  "the step's candidate fields and the list's advertising fields are the same four",
  JSON.stringify([...SPECULATIVE_FAMILIES].sort()) === JSON.stringify([...IN_FIELD_FAMILIES].sort()),
  `${JSON.stringify(SPECULATIVE_FAMILIES)} ${JSON.stringify([...IN_FIELD_FAMILIES])}`,
);

console.log("which five");
{
  const view = await buildSpeculativeView(dirs, NOW);
  const keys = view.targets.map((t) => t.employer_key);
  check(`at most ${String(SPECULATIVE_PER_WEEK)} a week`, view.targets.length === 5, keys.join(", "));
  check("an employer advertising an in-field role he can apply for is left out: he should apply", !keys.includes("alpha insurance") && view.counts.advertising === 1);
  check("a role he cannot apply for (outside his fields) does not keep an employer off", keys.includes("bravo insurance"));
  check("an employer inside the cooldown is left out", !keys.includes("charlie insurance") && view.counts.cooldown === 1, JSON.stringify(view.counts));
  check("one written to in the last 90 days is left out", !keys.includes("delta insurance") && view.counts.approached === 1);
  check('one he passed over with "Not this one" is left out', !keys.includes("echo insurance") && view.counts.skipped === 1);
  check("one where somebody asked him to stop is left out", !keys.includes("foxtrot insurance") && view.counts.opted_out === 1);
  check("an address off the employer's domain, a page off it, or a paragraph that is not its parts is never shown", !keys.some((k) => /mallory|oscar|papa/.test(k)));
  check("an employer the latest run did not find, or one with no address, is never shown", !keys.some((k) => /quebec|romeo/.test(k)));
  check("the rest wait for next week, counted", view.counts.over_week === 1, JSON.stringify(view.counts));
  const first = view.targets[0];
  check("each card has the address, the page it was found on and the page its quote is on", first !== undefined && first.to.startsWith("careers@") && first.address_page.endsWith("/careers") && first.quote_page?.endsWith("/news") === true);
  check("and a mailto: with the subject and the letter", first?.mailto.startsWith(`mailto:${first.to}?subject=`) === true && first.mailto.includes(encodeURIComponent("Hello ")));
  check("the week starts on Monday in Sydney", sydneyWeekStart(NOW) === "2026-11-09" && sydneyWeekStart(new Date("2026-11-15T12:00:00.000Z")) === "2026-11-09");
}

console.log("what the buttons record");
{
  let refused = false;
  try {
    await markSpeculativeSent(dirs, { employer_key: "alpha insurance" }, NOW);
  } catch (err) {
    refused = err instanceof SpeculativeRequestError;
  }
  check("a letter the page is not offering cannot be recorded as sent", refused);
  const shown = (await buildSpeculativeView(dirs, NOW)).targets[0];
  if (shown === undefined) throw new Error("no target shown");
  const after = await markSpeculativeSent(dirs, { employer_key: shown.employer_key, to: "someone@else.com" }, NOW);
  const record = await readOutreachRecord(dirs);
  const sent = record.approaches.find((a) => a.kind === "speculative" && a.employer_key === shown.employer_key);
  check(
    "I sent it records kind speculative, the address on the page, employer-site, no role, and the day",
    sent !== undefined && sent.to === shown.to && sent.address_source === "employer-site" && sent.job_id === null && sent.sent_on === "2026-11-09",
    JSON.stringify(sent),
  );
  check("and no message body", sent !== undefined && !("body" in sent) && !JSON.stringify(record).includes("I am writing to ask"));
  check("the employer leaves the list and the week has one fewer to offer", !after.targets.some((t) => t.employer_key === shown.employer_key) && after.sent_this_week === 1 && after.targets.length === 4, JSON.stringify(after.counts));
  check("it is listed as sent, for an opt-out later", after.sent.some((s) => s.employer_key === shown.employer_key && !s.opted_out));
  const ledger = JSON.parse(await readFile(join(SYNC, "submission-ledger.json"), "utf8")) as { entries: unknown[] };
  check("the ledger is untouched", ledger.entries.length === 1);
  const cooldown = employerCooldownOnServer([], shown.employer, 14, NOW, [], record.approaches);
  check("and the employer is now inside the cooldown for the autopilot", cooldown.duplicate && /speculative letter/.test(cooldown.reason ?? ""), JSON.stringify(cooldown));

  const next = after.targets[0];
  if (next === undefined) throw new Error("no second target");
  const skipped = await markSpeculativeSkipped(dirs, { employer_key: next.employer_key }, NOW);
  check('"Not this one" takes the employer off and frees its place', !skipped.targets.some((t) => t.employer_key === next.employer_key) && skipped.targets.length === 4);
  const afterSkip = await readOutreachRecord(dirs);
  check("a skip is recorded, and is not an approach", afterSkip.skips.some((s) => s.employer_key === next.employer_key) && !afterSkip.approaches.some((a) => a.employer_key === next.employer_key));
  check("a skip holds nothing back from the autopilot", !employerCooldownOnServer([], next.employer, 14, NOW, [], afterSkip.approaches).duplicate);

  const stopped = await markSpeculativeOptOut(dirs, { employer_key: shown.employer_key }, NOW);
  const afterStop = await readOutreachRecord(dirs);
  check("an opt-out after a speculative letter is recorded for the address it went to, with no role", afterStop.opt_outs.some((o) => o.address === shown.to && o.job_id === null && o.employer_key === shown.employer_key));
  check("and the sent list says so", stopped.sent.some((s) => s.employer_key === shown.employer_key && s.opted_out));
  let noLetter = false;
  try {
    await markSpeculativeOptOut(dirs, { employer_key: "bravo-never-written" }, NOW);
  } catch (err) {
    noLetter = err instanceof SpeculativeRequestError;
  }
  check("an opt-out for an employer no letter went to is refused", noLetter);
  const nextWeek = await buildSpeculativeView(dirs, new Date(NOW.getTime() + 7 * 86_400_000));
  check("next week the count of sent letters starts again", nextWeek.sent_this_week === 0, String(nextWeek.sent_this_week));
}

console.log("a file that will not read");
{
  await writeFile(join(SYNC, "speculative-targets.json"), "{ half");
  let threw = false;
  try {
    await buildSpeculativeView(dirs, NOW);
  } catch (err) {
    threw = err instanceof SpeculativeTargetsUnreadable;
  }
  check("a targets file that will not parse is refused, never read as no targets", threw);
  const other = profileDirs("nobody-yet");
  if (other !== null) {
    await mkdir(other.syncRoot, { recursive: true });
    const never = await buildSpeculativeView(other, NOW);
    check("a profile the step never ran for says so", never.state === "never" && never.targets.length === 0);
  }
}

console.log("the routes");
{
  // resolveDirs is the only place ownership is enforced, and it is not
  // exported, so each route is held to calling it first. The live 404 for
  // another account's profile is asserted in reads.smoke.mjs.
  const here = dirname(fileURLToPath(import.meta.url));
  const source = await readFile(join(here, "..", "src", "index.ts"), "utf8");
  for (const [method, path] of [["get", "/api/speculative"], ["post", "/api/speculative/sent"], ["post", "/api/speculative/skip"], ["post", "/api/speculative/opt-out"]] as const) {
    const pattern = new RegExp(`app\\.${method}\\("${path.replace(/\//g, "\\/")}",\\s*async\\s*\\(req(?::\\s*AuthedRequest)?,\\s*res\\)\\s*=>\\s*\\{\\s*([^\\n]+)\\n\\s*([^\\n]+)`);
    const route = pattern.exec(source);
    check(`${method.toUpperCase()} ${path} exists, once`, route !== null && source.split(`app.${method}("${path}"`).length === 2);
    check(`and its first statement is resolveDirs, so an unowned profile is 404`, route?.[1]?.trim() === "const dirs = await resolveDirs(req, res);" && route?.[2]?.trim() === "if (!dirs) return;", JSON.stringify(route?.slice(1)));
  }
  const module = await readFile(join(here, "..", "src", "speculative.ts"), "utf8");
  check("speculative.ts reads none of his connections and sends nothing", !/network\.js|network\.json|nodemailer|sendMail|smtp/i.test(module));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
