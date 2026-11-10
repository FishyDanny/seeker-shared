// The server judges freshness for the desktop worker, and the laptop takes its
// judgement.
//
// Since 21 October 2026 the autopilot on a host that prepares sends only
// documents written from the role's current research. A laptop applying for a
// server's profile holds no key and no resume text, so freshness judged there
// would be an accident of its environment: every role refused if a key happened
// to be in its shell, every old-style letter sent if not. So the server, which
// prepares, judges it when it builds the bundle and hands over only the roles
// whose documents are fresh, with the notes they were written from; the desktop
// writes what it was given and judges nothing (Global Constraint 28: a laptop
// never sends an old-style letter).
//
// The server side is buildWorkerBundle; the app side is the desktop's
// writeApplyBundle, run here outside Electron as it is designed to be.

import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-bundle-research-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
for (const d of ["jobs", "raw", "research-notes", "resumes", "cover-letters"]) await mkdir(join(SYNC, d), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { buildWorkerBundle } = await import("../src/worker-bundle.js");
const { DOCUMENT_STANDARD } = await import("../src/fresh-documents.js");
const { notesDigest } = await import("../../pipeline/src/research/role-notes.js");
const { writeApplyBundle } = await import("../../desktop/src/core/bundle.js");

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

const COMPANY = "Acme Software";
const TITLE = "Graduate Software Engineer";

/** A role whose notes, evaluation, resume and letter were all written from one set of notes. */
async function freshRole(id: string): Promise<Record<string, unknown>> {
  const draft = {
    id,
    company: COMPANY,
    job_title: TITLE,
    standard: DOCUMENT_STANDARD,
    written_at: "2026-10-21T00:00:00.000Z",
    written_by: "api-key:gpt-5.5",
    researchable: false,
    summary: "A graduate role.",
    angle: "The advertisement describes a platform team.",
    angle_fact_ids: [],
    facts: [],
    lead_with: [],
    gaps: [],
    interview_prep: [],
  };
  const digest = notesDigest(draft);
  const notes = { ...draft, digest };
  await writeFile(join(SYNC, "research-notes", `${id}.json`), JSON.stringify(notes));
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url: `https://www.seek.com.au/job/9${id.length}1`, job_title: TITLE, company: COMPANY }));
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify({ id, job_title: TITLE, company: COMPANY, fitness_score: 80, scored_by: "api-key:gpt-4.1", research_digest: digest, documents_standard: DOCUMENT_STANDARD }),
  );
  await writeFile(join(SYNC, "resumes", `${id}.txt`), "Test Person\nGraduate Software Engineer\n");
  await writeFile(join(SYNC, "cover-letters", `${id}.json`), JSON.stringify({ id, paragraphs: ["One."], research_digest: digest, standard: DOCUMENT_STANDARD }));
  return notes;
}

/** A role written before research: an evaluation, a resume and a letter, and no notes. */
async function oldStyleRole(id: string): Promise<void> {
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url: `https://www.seek.com.au/job/8${id.length}2`, job_title: TITLE, company: "Beta Co" }));
  await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify({ id, job_title: TITLE, company: "Beta Co", fitness_score: 85, scored_by: "api-key:gpt-4.1" }));
  await writeFile(join(SYNC, "resumes", `${id}.txt`), "Test Person\n");
  await writeFile(join(SYNC, "cover-letters", `${id}.json`), JSON.stringify({ id, paragraphs: ["Old."] }));
}

const NOTES = await freshRole("researched");
await oldStyleRole("unresearched");
// Fresh once, then its notes edited by hand: the documents no longer match them.
await freshRole("edited-notes");
{
  const path = join(SYNC, "research-notes", "edited-notes.json");
  const notes = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  await writeFile(path, JSON.stringify({ ...notes, summary: "Changed after the documents were written." }));
}

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

console.log("\nA server that does not prepare hands over every role, as before\n");
{
  const bundle = await buildWorkerBundle(dirs, 70, { freshOnly: false, employerCooldownDays: 0 });
  const role = (id: string) => bundle.roles.find((r) => r.id === id);
  check("it says it does not judge freshness", bundle.fresh_only === false && bundle.not_fresh === 0);
  check("every role at or above the minimum is carried", ["researched", "unresearched", "edited-notes"].every((id) => role(id) !== undefined), bundle.roles.map((r) => r.id).join(","));
  check("a role with research notes carries them", JSON.stringify(role("researched")?.research_notes) === JSON.stringify(NOTES), JSON.stringify(role("researched")?.research_notes));
  check("a role with none carries null, not an empty object", role("unresearched")?.research_notes === null, JSON.stringify(role("unresearched")?.research_notes));
}

console.log("\nA server that prepares hands over only fresh roles\n");
{
  const bundle = await buildWorkerBundle(dirs, 70, { freshOnly: true, employerCooldownDays: 0 });
  const ids = bundle.roles.map((r) => r.id);
  check("it says so", bundle.fresh_only === true);
  check("the fresh role is carried, with its notes", ids.includes("researched") && JSON.stringify(bundle.roles.find((r) => r.id === "researched")?.research_notes) === JSON.stringify(NOTES), ids.join(","));
  check("the role written before research is not: no old-style letter reaches the laptop", !ids.includes("unresearched"), ids.join(","));
  check("nor the one whose notes changed after its documents were written", !ids.includes("edited-notes"), ids.join(","));
  check("and the two left out are counted", bundle.not_fresh === 2, String(bundle.not_fresh));

  console.log("\nThe app writes what it was given and judges nothing\n");
  const laptop = join(ROOT, "laptop", "sync", "tester");
  await mkdir(join(laptop, "research-notes"), { recursive: true });
  // A note left from an earlier pull for a role the server no longer hands over.
  await writeFile(join(laptop, "research-notes", "gone.json"), "{}");
  const result = await writeApplyBundle(laptop, {
    fetchBundle: async () => ({ status: 200, body: JSON.stringify(bundle) }),
    fetchResume: async () => Buffer.from("%PDF-1.4"),
  });
  const jobs = (await readdir(join(laptop, "jobs"))).sort();
  const notes = (await readdir(join(laptop, "research-notes"))).sort();
  check("only the fresh role is on the laptop to apply to", jobs.join(",") === "researched.json", jobs.join(","));
  check("with the notes its documents were written from", notes.join(",") === "researched.json", notes.join(","));
  check("notes from an earlier pull are cleared, like the documents", !notes.includes("gone.json"));
  check("the notes are the server's, byte for byte in content", JSON.stringify(JSON.parse(await readFile(join(laptop, "research-notes", "researched.json"), "utf8"))) === JSON.stringify(NOTES));
  check("and the app says how many wait on the server", result.ready === 1 && result.notFresh === 2, JSON.stringify(result));
}

// A notes file that will not parse is no notes: on a server that prepares the
// role is left out, and on one that does not it travels with null.
await writeFile(join(SYNC, "research-notes", "researched.json"), "{ not json");
{
  const open = await buildWorkerBundle(dirs, 70, { freshOnly: false, employerCooldownDays: 0 });
  check("unreadable notes travel as none", open.roles.find((r) => r.id === "researched")?.research_notes === null);
  const fresh = await buildWorkerBundle(dirs, 70, { freshOnly: true, employerCooldownDays: 0 });
  check("and a role with unreadable notes is not fresh", !fresh.roles.some((r) => r.id === "researched") && fresh.not_fresh === 3, String(fresh.not_fresh));
}

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
