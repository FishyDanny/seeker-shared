// The note to the recruiter and the one follow-up (9 November 2026, W18).
//
// What is asserted is mostly what these drafts must NOT do: go to an address a
// naming pattern or a provider produced, go to anyone because they are in the
// person's imported connections, say anything about him beyond one verbatim
// talking point and his own Operator Profile lines, or come back once he has
// recorded sending one or someone asked him to stop. And the record of
// approaches never reads a broken file as empty.

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-outreach-"));
process.env.SEEKER_ROOT = ROOT;
const SLUG = "tester";
const SYNC = join(ROOT, "sync", SLUG);
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", SLUG), { recursive: true });
for (const d of ["jobs", "contacts", "cover-letters", "resumes"]) await mkdir(join(SYNC, d), { recursive: true });

await writeFile(
  join(ROOT, "profiles", SLUG, "USER.md"),
  [
    "# Test Person",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "- Phone: 0400 111 222",
    "- Email: test.person@example.test",
    "- Location: Ashfield NSW",
    "- Work rights: Australian citizen",
    "",
    "## Skills",
    "",
    "- TypeScript",
    "",
  ].join("\n"),
);

const NOW = new Date("2026-11-09T02:00:00.000Z");
const hoursAgo = (h: number): string => new Date(NOW.getTime() - h * 3_600_000).toISOString();

/** A pitch with a full stop inside it, as the `role — metric` construction sometimes has. */
const PITCH = "Software Engineer — built the Harbourline Tax portal. Shipped 5 integrations in 9 weeks";
const LONG_TITLE = `Graduate ${"Software and Data Platform Engineering ".repeat(4).trim()} Programme`.slice(0, 150);

function evaluation(id: string, company: string, title: string, points = true): Record<string, unknown> {
  return {
    id,
    job_title: title,
    company,
    url: `https://www.seek.com.au/job/${id.replace(/\D/g, "") || "1"}`,
    date_found: "2026-11-08",
    fitness_score: 75,
    gap_analysis: "",
    talking_points: points ? [{ pain_point: "Ships", evidence_block_id: "block:work-harbourline-tax", pitch: PITCH }] : [],
    resume_path: `${id}.pdf`,
    status: "New Match",
    source_of_truth_blocks: ["block:work-harbourline-tax"],
    scored_by: "api-key:gpt-4.1",
    scraped_at: "2026-11-08T00:00:00.000Z",
  };
}

interface Cand {
  id: string;
  email: string;
  source: string;
  name?: string;
  generic?: boolean;
}

function report(jobId: string, company: string, candidates: Cand[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    job_id: jobId,
    company,
    domains: [],
    attempted: [],
    generated_at: hoursAgo(1),
    provider: "none",
    candidates: candidates.map((c) => ({
      domain: c.email.split("@")[1],
      confidence: 90,
      verification: "mx_ok",
      evidence: { summary: "printed in the ad body", quote: `Contact ${c.name ?? "us"} at ${c.email}.` },
      found_at: hoursAgo(1),
      ...c,
    })),
    ...extra,
  };
}

const roles: [string, string, string, number][] = [
  // [id, company, title, sent hours ago]
  ["acme-grad", "Acme Pty Ltd", "Graduate Software Engineer", 3],
  ["guess-dev", "Guessco", "Junior Developer", 3],
  ["friend-co", "Friendly Bank", "Data Analyst", 3],
  ["old-role", "Oldco", "Graduate Analyst", 72],
  ["rejected-addr", "Rejectco", "Junior Analyst", 3],
  ["agency-phone", "Hays Recruitment", "Junior Data Analyst", 5],
  ["named-only", "Namedco", LONG_TITLE, 6],
  ["unread-role", "Unreadco", "Graduate Engineer", 2],
  ["acme-repost", "Acme Pty Ltd", "Graduate Software Engineer", 4],
];
for (const [id, company, title] of roles) await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify(evaluation(id, company, title)));
await writeFile(
  join(SYNC, "submission-ledger.json"),
  JSON.stringify({
    version: 1,
    entries: roles.map(([id, company, title, h]) => ({ id: `e-${id}`, company, title, job_id: id, board: "seek", submitted_at: hoursAgo(h), authorised_by: "policy" })),
  }),
);
const contacts: Record<string, Record<string, unknown>> = {
  "acme-grad": report("acme-grad", "Acme Pty Ltd", [{ id: "c1", email: "Jane.Smith@acme.com.au", source: "ad", name: "Jane Smith" }]),
  "acme-repost": report("acme-repost", "Acme Pty Ltd", [{ id: "c1b", email: "jane.smith@acme.com.au", source: "ad", name: "Jane Smith" }]),
  "guess-dev": report("guess-dev", "Guessco", [
    { id: "c2", email: "john.doe@guessco.com.au", source: "pattern", name: "John Doe" },
    { id: "c3", email: "careers@guessco.com.au", source: "pattern", generic: true },
    { id: "c4", email: "jdoe@guessco.com.au", source: "provider", name: "John Doe" },
  ]),
  // The ad printed nobody; the person happens to know someone there.
  "friend-co": report("friend-co", "Friendly Bank", []),
  "old-role": report("old-role", "Oldco", [{ id: "c5", email: "hr@oldco.com.au", source: "ad", generic: true }]),
  "rejected-addr": report("rejected-addr", "Rejectco", [{ id: "c6", email: "wrong@rejectco.com.au", source: "ad", name: "Wrong Person" }]),
  "agency-phone": report("agency-phone", "Hays Recruitment", [], {
    phones: [{ number: "0412 345 678", name: "Sam Lee", quote: "Call Sam Lee on 0412 345 678 for a confidential chat." }],
    people: [{ name: "Sam Lee", role_title: "Senior Consultant", quote: "Call Sam Lee on 0412 345 678 for a confidential chat." }],
    recruiter_posted: true,
  }),
  "named-only": report("named-only", "Namedco", [], { people: [{ name: "Priya Patel", quote: "Questions to Priya Patel." }], phones: [] }),
};
for (const [id, body] of Object.entries(contacts)) await writeFile(join(SYNC, "contacts", `${id}.json`), JSON.stringify(body));
await writeFile(join(SYNC, "contact-state.json"), JSON.stringify({ "rejected-addr": { verdicts: { c6: { state: "rejected", at: hoursAgo(1) } }, manual: [] } }));
await writeFile(
  join(SYNC, "network.json"),
  JSON.stringify({ imported_at: hoursAgo(100), connections: [{ name: "Alex Friend", company: "Friendly Bank", position: "Analyst", url: "https://www.linkedin.com/in/alex" }] }),
);

const { profileDirs } = await import("../src/profiles.js");
const { buildOutreachView, buildLinkedInNote, markOptedOut, markOutreachSent, OPT_OUT_LINE, OutreachRequestError, LINKEDIN_LIMIT } = await import(
  "../src/outreach-drafts.js"
);
const { OutreachRecordUnreadable } = await import("../src/outreach-record.js");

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

const dirs = profileDirs(SLUG);
if (!dirs) throw new Error("fixture slug did not resolve");

const view = await buildOutreachView(dirs, NOW);
const byId = new Map(view.notes.map((n) => [n.job_id, n]));

console.log("who gets a note");
{
  check("a role sent today whose ad printed a person's address gets a note", byId.has("acme-grad"), JSON.stringify([...byId.keys()]));
  check("a role whose report holds only pattern and provider addresses gets none", !byId.has("guess-dev"));
  check("a connection at the employer, with nothing printed in the ad, gets none", !byId.has("friend-co"));
  check("a send outside the two days gets none", !byId.has("old-role"));
  check("an address the person rejected gets none", !byId.has("rejected-addr"));
  check("two listings of one role printing the same address make one note", Number(byId.has("acme-repost")) + Number(byId.has("acme-grad")) === 1);
  check("a sent role with no contacts report is listed as not yet read", view.unread.some((r) => r.job_id === "unread-role"));
  const everyTo = view.notes.map((n) => n.to).filter((t): t is string => t !== null);
  check("no note is addressed to a constructed or provider address", !everyTo.some((t) => t.includes("guessco")), JSON.stringify(everyTo));
}

console.log("the note itself");
{
  const note = byId.get("acme-grad");
  const draft = note?.draft;
  check("it is addressed to the printed address, lower case", note?.to === "jane.smith@acme.com.au" && note?.reach === "email");
  check("it greets the person the ad named", draft?.paragraphs[0] === "Hi Jane,");
  check("the pitch is reproduced byte for byte, full stop and all", draft?.paragraphs.includes(PITCH) === true, JSON.stringify(draft?.paragraphs));
  check("at most four sentence parts", (draft?.sentences.length ?? 99) <= 4, String(draft?.sentences.length));
  check("it says he applied today", draft?.sentences[0] === "I applied for the Graduate Software Engineer role at Acme Pty Ltd today.");
  check("it carries the opt-out line", draft?.sentences.includes(OPT_OUT_LINE) === true);
  const signOff = draft?.paragraphs.at(-1) ?? "";
  check("it is signed with the Operator Profile's name, phone and email, and nothing else", signOff === "Kind regards,\nTest Person\n0400 111 222\ntest.person@example.test", signOff);
  const whole = draft?.paragraphs.join("\n\n") ?? "";
  check("no other Operator Profile fact appears", !whole.includes("Ashfield") && !whole.includes("citizen"));
  check("it cites the block behind the pitch", JSON.stringify(note?.source_of_truth_blocks) === JSON.stringify(["block:work-harbourline-tax"]));
  const mailto = note?.mailto ?? "";
  check("the mailto goes to the printed address with a subject and a body only", mailto.startsWith("mailto:jane.smith@acme.com.au?subject=") && mailto.includes("&body=") && !/[?&](cc|bcc|attach)/i.test(mailto), mailto.slice(0, 80));
  check("the LinkedIn version is under 200 characters and names the role", (note?.linkedin?.length ?? 999) < LINKEDIN_LIMIT && note?.linkedin?.includes("Graduate Software Engineer") === true, note?.linkedin ?? "");
  check("and carries no talking point", note?.linkedin?.includes("Harbourline Tax") === false);
}

console.log("a number, and a name with no address");
{
  const agency = byId.get("agency-phone");
  check("an agency ad printing a number gets a note to ring", agency?.reach === "phone" && agency?.phone?.number === "0412 345 678" && agency?.recruiter_posted === true, JSON.stringify(agency));
  check("with no email draft, since no address was printed", agency?.draft === null && agency?.mailto === null);
  const named = byId.get("named-only");
  check("a person named with no address is shown by name, to find on LinkedIn", named?.reach === "linkedin" && named?.recipient_name === "Priya Patel");
  check("their short version fits under 200 characters with a 150-character title", (named?.linkedin?.length ?? 999) < LINKEDIN_LIMIT, String(named?.linkedin?.length));
  const facts = { job_title: "x".repeat(195), company: "Co", sent_on: "2026-11-09", today: "2026-11-09", recipient_name: "Al Ng", sender: { name: "Test Person", phone: "", email: "" } };
  check("a title too long for any version gives none rather than a cut one", buildLinkedInNote(facts) === null);
}

console.log("I sent it, and they asked me to stop");
{
  const after = await markOutreachSent(dirs, { kind: "recruiter-note", job_id: "acme-grad" }, NOW);
  check("a sent note leaves the list", !after.notes.some((n) => n.job_id === "acme-grad"));
  const record = JSON.parse(await readFile(join(SYNC, "outreach.json"), "utf8")) as { approaches: Record<string, unknown>[] };
  const approach = record.approaches[0];
  check("the record holds who, when and where it came from", approach?.kind === "recruiter-note" && approach?.to === "jane.smith@acme.com.au" && approach?.address_source === "ad" && approach?.sent_on === "2026-11-09", JSON.stringify(approach));
  check("and never the message", !JSON.stringify(record).includes(PITCH) && !JSON.stringify(record).includes("Kind regards"));
  await markOutreachSent(dirs, { kind: "recruiter-note", job_id: "acme-grad" }, NOW).catch(() => null);
  const twice = JSON.parse(await readFile(join(SYNC, "outreach.json"), "utf8")) as { approaches: unknown[] };
  check("pressing again records nothing more", twice.approaches.length === 1);

  let refused = false;
  try {
    await markOutreachSent(dirs, { kind: "recruiter-note", job_id: "guess-dev" }, NOW);
  } catch (err) {
    refused = err instanceof OutreachRequestError;
  }
  check("a note the page is not offering cannot be recorded", refused);

  let unknownRefused = false;
  try {
    await markOptedOut(dirs, { job_id: "acme-grad", address: "someone.else@acme.com.au" }, NOW);
  } catch (err) {
    unknownRefused = err instanceof OutreachRequestError;
  }
  check("an opt-out for an address no draft went to is refused", unknownRefused);
  await markOptedOut(dirs, { job_id: "acme-grad", address: "jane.smith@acme.com.au" }, NOW);
  const stopped = JSON.parse(await readFile(join(SYNC, "outreach.json"), "utf8")) as { opt_outs: { address: string }[] };
  check("an opt-out is accepted after the note left the list, for the address it went to", stopped.opt_outs.some((o) => o.address === "jane.smith@acme.com.au"));
  // The repost of the same role, which shares the address, now has no note either.
  const later = await buildOutreachView(dirs, NOW);
  check("every later draft to that address is suppressed", !later.notes.some((n) => n.to === "jane.smith@acme.com.au"), JSON.stringify(later.notes.map((n) => n.to)));
}

console.log("the follow-ups step 9f wrote, less what the record has settled");
{
  const item = (job_id: string, to: string, source: string, due: string, until: string): Record<string, unknown> => ({
    key: job_id,
    job_id,
    job_ids: [job_id],
    company: "Followco",
    title: "Junior Analyst",
    family: "data",
    in_field: true,
    first_sent: "2026-11-01",
    due,
    until,
    overdue: true,
    to,
    recipient_name: null,
    address_source: source,
    draft: { subject: "Junior Analyst application", body: `Hello,\n\nI applied.\n\n${OPT_OUT_LINE}\n\nKind regards,\nTest Person` },
  });
  await writeFile(
    join(SYNC, "followups.json"),
    JSON.stringify({
      generated_at: hoursAgo(5),
      printed: [
        item("due-one", "talent@followco.com.au", "ad", "2026-11-08", "2026-11-15"),
        item("not-yet", "hr@followco.com.au", "ad", "2026-11-12", "2026-11-19"),
        item("passed", "old@followco.com.au", "ad", "2026-10-20", "2026-10-27"),
        item("constructed", "jane@followco.com.au", "pattern", "2026-11-08", "2026-11-15"),
        item("stopped", "jane.smith@acme.com.au", "ad", "2026-11-08", "2026-11-15"),
      ],
    }),
  );
  const v = await buildOutreachView(dirs, NOW);
  const ids = v.followups.map((f) => f.job_id);
  check("a follow-up inside its window is listed", ids.includes("due-one"), JSON.stringify(ids));
  check("one not yet due is not", !ids.includes("not-yet"));
  check("one past day 14 is not", !ids.includes("passed"));
  check("a constructed address in the file is dropped, whoever wrote it", !ids.includes("constructed"));
  check("an address that asked to stop gets no follow-up", !ids.includes("stopped"));
  const after = await markOutreachSent(dirs, { kind: "follow-up", job_id: "due-one" }, NOW);
  check("once sent, it is gone: one per application", !after.followups.some((f) => f.job_id === "due-one"));
}

console.log("a record that will not read stops everything");
{
  await writeFile(join(SYNC, "outreach.json"), "{ not json");
  let viewStopped = false;
  try {
    await buildOutreachView(dirs, NOW);
  } catch (err) {
    viewStopped = err instanceof OutreachRecordUnreadable;
  }
  check("the view refuses rather than drafting to people who said stop", viewStopped);
  let writeStopped = false;
  try {
    await markOutreachSent(dirs, { kind: "recruiter-note", job_id: "agency-phone" }, NOW);
  } catch (err) {
    writeStopped = err instanceof OutreachRecordUnreadable;
  }
  check("and a write is refused too", writeStopped);
  check("the broken file is left as it was", (await readFile(join(SYNC, "outreach.json"), "utf8")) === "{ not json");
}

console.log("nothing here reads the network or writes the ledger");
{
  const source = await readFile(new URL("../src/outreach-drafts.ts", import.meta.url), "utf8");
  check("outreach-drafts.ts does not import the network or name its file in code", !/from "\.\/network\.js"/.test(source) && !/["']network\.json["']/.test(source));
  const ledger = JSON.parse(await readFile(join(SYNC, "submission-ledger.json"), "utf8")) as { entries: unknown[] };
  check("the ledger is untouched by recording a note", ledger.entries.length === roles.length);
  // Since W18 part 3 the cooldown counts a speculative letter, and still not
  // a note or a follow-up: both are about an application the ledger counts.
  const { employerCooldownOnServer } = await import("../src/employer-cooldown.js");
  const today = new Date().toISOString().slice(0, 10);
  const notes = [
    { kind: "recruiter-note" as const, employer_key: "acme", sent_on: today },
    { kind: "follow-up" as const, employer_key: "acme", sent_on: today },
  ];
  const quiet = employerCooldownOnServer([], "Acme", 14, new Date(), [], notes);
  check("the employer cooldown does not count a note to a recruiter or a follow-up", !quiet.duplicate, JSON.stringify(quiet));
  const loud = employerCooldownOnServer([], "Acme", 14, new Date(), [], [...notes, { kind: "speculative", employer_key: "acme", sent_on: today }]);
  check("and does count a speculative letter", loud.duplicate, JSON.stringify(loud));
}

console.log("a contact-state file that will not parse is not read as no verdicts");
{
  const { readContactStateStrict, ContactStateUnreadable } = await import("../src/contacts.js");
  const scratch = await mkdtemp(join(tmpdir(), "contact-state-"));
  const file = join(scratch, "contact-state.json");
  const dirsLike = { contactStateFile: file } as unknown as Parameters<typeof readContactStateStrict>[0];
  const none = await readContactStateStrict(dirsLike, "any");
  check("a missing file is no verdicts", Object.keys(none.verdicts).length === 0);
  await writeFile(file, "{ not json");
  let threw = false;
  try {
    await readContactStateStrict(dirsLike, "any");
  } catch (err) {
    threw = err instanceof ContactStateUnreadable;
  }
  check("a broken file throws, so a rejected address is never drafted to", threw);
  await rm(scratch, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
