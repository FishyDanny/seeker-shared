// A letter keeps the digests of the paragraphs it replaced, so an edit that
// still holds a letter's earlier generated paragraphs is never read as his.
//
// Final review B, round 4 (R3-6, 22 October 2026). The dashboard's Save sends
// every field of a letter, its paragraphs untouched among them, when he fixes
// only the greeting. Round 3 compared those paragraphs with the letter on file
// and so read them as "not his" while the letter stood; then prepare,
// --rewrite-failing or a review revision wrote the letter again, the saved
// paragraphs no longer matched, and the role read as his: fresh, unchecked at
// send, never rewritten, and `apply/letter-text.ts` typed the pre-research
// paragraphs into the form. Each letter now carries `generated_history`, the
// digests of its earlier generated paragraphs, written by the one door every
// rewrite lands through (land/cover-letters.ts), and an edit is his only when
// its paragraphs are neither the current generated ones nor any in that
// history. What prints follows the same reading: an edit's paragraphs print
// only when they are his. Nothing here writes cover-letter-edits.json; this
// test writes it as the dashboard would.

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-letter-history-"));
process.env.SEEKER_ROOT = root;
const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
await mkdir(profileDir, { recursive: true });
await mkdir(join(syncDir, "jobs"), { recursive: true });
await mkdir(join(syncDir, "cover-letters"), { recursive: true });
await writeFile(
  join(profileDir, "USER.md"),
  [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "",
    "## Achievement Blocks",
    "",
    "### block:work-somewhere",
    "",
    "- Role: Analyst — Somewhere (Jan 2024 - present)",
    "- Section: experience",
    "- Metrics (VERIFIED): built three reports",
    "",
  ].join("\n"),
  "utf8",
);
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "data", titleAllowlist: "analyst" } }),
  "utf8",
);
for (const id of ["acme", "acme2", "acme3", "acme4"]) {
  await writeFile(
    join(syncDir, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: "Data Analyst",
      company: "Acme Analytics",
      url: `https://example.com/${id}`,
      date_found: "2026-10-02",
      fitness_score: 70,
      gap_analysis: "none",
      talking_points: [],
      resume_path: `${id}.pdf`,
      status: "New Match",
      source_of_truth_blocks: ["block:work-somewhere"],
      scored_by: "api-key:gpt-4.1",
    }),
    "utf8",
  );
}

const { loadProfile } = await import("../src/profile.js");
const { landCoverLetters } = await import("../src/land/cover-letters.js");
const { slotCount } = await import("../src/letter-shapes.js");
const { editedLetters, replacedParagraphs, paragraphsDigest } = await import("../src/research/fresh.js");
const { loadCoverLetter } = await import("../src/apply/letter-text.js");
const { mergeLetter, readRecord, readEdits } = await import("../src/cover-letter.js");
const profile = await loadProfile("t");
const slots = slotCount("direct-match") ?? 4;

/** A letter's paragraphs, the middle ones naming `tag` so each version differs. */
function version(tag: string): string[] {
  return [
    `This application is for the Data Analyst role at Acme Analytics (${tag}).`,
    ...Array.from({ length: slots - 2 }, (_, i) => `At Somewhere I built three reports, section ${"abcdefgh".charAt(i)} of the ${tag} draft.`),
    "I would welcome the chance to talk about the role.",
  ];
}

async function land(id: string, paragraphs: string[], extra: Record<string, unknown> = {}): Promise<void> {
  await landCoverLetters(profile, [
    {
      id,
      sender: { name: "Test Person", contact: "t@example.com" },
      greeting: "Dear Hiring Manager,",
      paragraphs,
      sign_off: "Kind regards,",
      source_of_truth_blocks: ["block:work-somewhere"],
      shape: "direct-match",
      ...extra,
    },
  ]);
}
async function onDisk(id: string): Promise<{ paragraphs: string[]; generated_history?: unknown }> {
  return JSON.parse(await readFile(join(syncDir, "cover-letters", `${id}.json`), "utf8")) as { paragraphs: string[]; generated_history?: unknown };
}
async function saveEdit(edit: Record<string, unknown>): Promise<void> {
  await writeFile(join(syncDir, "cover-letter-edits.json"), JSON.stringify({ acme: edit }), "utf8");
}
const history = async (id: string): Promise<string[]> => {
  const h = (await onDisk(id)).generated_history;
  return Array.isArray(h) ? (h as string[]) : [];
};

const v1 = version("first");
const v2 = version("second");
const v3 = version("third");

console.log("\nThe door records what it replaces\n");
await land("acme", v1);
check("a first letter has no history", (await history("acme")).length === 0, JSON.stringify(await history("acme")));
await land("acme", v1);
check("landing the same paragraphs again adds nothing", (await history("acme")).length === 0, JSON.stringify(await history("acme")));
await land("acme", v2);
check("a rewrite records the digest of the paragraphs it replaced", JSON.stringify(await history("acme")) === JSON.stringify([paragraphsDigest(v1)]), JSON.stringify(await history("acme")));
check("the digest reads paragraphs as an edit is compared (white space, empty paragraphs)", paragraphsDigest(v1) === paragraphsDigest([...v1.map((p) => `  ${p.replace(/ /g, "  ")}\n`), ""]));

console.log("\nAn edit holding the earlier generated paragraphs is not his\n");
// The dashboard's Save, made over v1: every field, the paragraphs untouched.
await saveEdit({ greeting: "Dear Jo,", paragraphs: v1, sign_off: "Kind regards," });
check("not his after the rewrite (editedLetters)", !(await editedLetters(syncDir)).has("acme"));
check("and replacedParagraphs reads the history", !replacedParagraphs({ paragraphs: v1 }, v2, [paragraphsDigest(v1)]) && replacedParagraphs({ paragraphs: v1 }, v2, []));
{
  const sent = (await loadCoverLetter(syncDir, "acme")) ?? "";
  check("what is typed into a form is the current letter's paragraphs", sent.includes("second draft") && !sent.includes("first draft"), sent.slice(0, 300));
  check("with the greeting he typed", sent.startsWith("Dear Jo,"), sent.slice(0, 80));
  const record = await readRecord(profile.coverLettersDir, "acme");
  const edits = await readEdits(profile.coverLetterEditsFile);
  const merged = record === null ? null : mergeLetter(record, edits.acme);
  check(
    "and what renders is the same",
    merged !== null && merged.content.paragraphs.join(" ").includes("second draft") && merged.content.greeting === "Dear Jo,",
    JSON.stringify(merged?.content.paragraphs ?? null).slice(0, 200),
  );
}
await saveEdit({ paragraphs: v1.map((p) => ` ${p}  `) });
check("the earlier paragraphs with white space changed are not his either", !(await editedLetters(syncDir)).has("acme"));
await saveEdit({ paragraphs: v2 });
check("nor the current ones", !(await editedLetters(syncDir)).has("acme"));

console.log("\nParagraphs he wrote are his, and print\n");
const mine = ["My own opening.", "My own middle paragraph.", "My own close."];
await saveEdit({ greeting: "Dear Jo,", paragraphs: mine });
check("his own paragraphs are his", (await editedLetters(syncDir)).has("acme"));
{
  const sent = (await loadCoverLetter(syncDir, "acme")) ?? "";
  check("and they are what is typed", sent.includes("My own middle paragraph.") && !sent.includes("second draft"), sent.slice(0, 200));
}

console.log("\nHistory comes from the disk, never from a batch\n");
await land("acme", v3, { generated_history: [paragraphsDigest(mine)] });
{
  const h = await history("acme");
  check("a batch cannot stamp a digest of his paragraphs", !h.includes(paragraphsDigest(mine)), JSON.stringify(h));
  check("and the history keeps every version it replaced", h.includes(paragraphsDigest(v1)) && h.includes(paragraphsDigest(v2)) && h.length === 2, JSON.stringify(h));
}
check("his paragraphs stay his after another rewrite", (await editedLetters(syncDir)).has("acme"));
await land("acme", v1);
{
  const h = await history("acme");
  check("an earlier version written again is not listed twice", h.filter((d) => d === paragraphsDigest(v1)).length === 1 && h.includes(paragraphsDigest(v3)), JSON.stringify(h));
}

console.log("\nA carried letter keeps the history it was carried with\n");
{
  const from = await onDisk("acme");
  await landCoverLetters(profile, [{ ...from, id: "acme2", carried_from: "acme", date: "22 October 2026" }], { carried: true });
  const h = await history("acme2");
  check("carried: the old ad's history comes with it", JSON.stringify(h) === JSON.stringify(await history("acme")), JSON.stringify(h));
}

console.log("\nAn edit saved before the letter's current generation is not his (the timestamp rule)\n");
// The dashboard stamps `updated_at` on every Save and the letter door stamps
// `generated_at` on every write. A Save made before the letter was last
// written was made over an older generation, so for the current letter it is
// not his, whether or not the letter kept a history of what it replaced: the
// letters rewritten before 22 October 2026 have none, and the digest rule
// cannot see them. A greeting or a sign-off he typed stays his whatever its
// age. Fixed timestamps throughout: the rule reads the stamps, never the clock.
{
  const PAST = "2020-01-01T00:00:00.000Z";
  const FUTURE = "2999-01-01T00:00:00.000Z";
  const WRITTEN = "2026-10-22T10:00:00.000Z";
  const BEFORE = "2026-10-21T09:00:00.000Z";
  const AFTER = "2026-10-22T11:00:00.000Z";
  async function saveEditFor(id: string, edit: Record<string, unknown>): Promise<void> {
    await writeFile(join(syncDir, "cover-letter-edits.json"), JSON.stringify({ [id]: edit }), "utf8");
  }
  /** A letter as one written before the history field existed: no `generated_history`, and a stamp we choose. */
  async function writeOldLetter(id: string, paragraphs: string[], generatedAt: string): Promise<void> {
    await writeFile(
      join(syncDir, "cover-letters", `${id}.json`),
      JSON.stringify({
        id,
        sender: { name: "Test Person", contact: "t@example.com" },
        recipient: "",
        company: "Acme Analytics",
        job_title: "Data Analyst",
        date: "22 October 2026",
        greeting: "Dear Hiring Manager,",
        paragraphs,
        sign_off: "Kind regards,",
        source_of_truth_blocks: ["block:work-somewhere"],
        generated_at: generatedAt,
        template: "classic",
        shape: "direct-match",
      }),
      "utf8",
    );
  }
  const hisAfter = async (id: string, edit: Record<string, unknown>): Promise<boolean> => {
    await saveEditFor(id, edit);
    return (await editedLetters(syncDir)).has(id);
  };

  // The reading itself, over the fourth argument.
  check("replacedParagraphs: saved before the letter was written is not his", !replacedParagraphs({ paragraphs: mine, updated_at: BEFORE }, v2, [], WRITTEN));
  check("saved after it is his", replacedParagraphs({ paragraphs: mine, updated_at: AFTER }, v2, [], WRITTEN));
  check("saved at the same instant is his (earlier is strict)", replacedParagraphs({ paragraphs: mine, updated_at: WRITTEN }, v2, [], WRITTEN));
  check("no updated_at keeps round 4: his", replacedParagraphs({ paragraphs: mine }, v2, [], WRITTEN));
  check("no generated_at keeps round 4: his", replacedParagraphs({ paragraphs: mine, updated_at: BEFORE }, v2, []) && replacedParagraphs({ paragraphs: mine, updated_at: BEFORE }, v2, [], ""));
  check("an unreadable updated_at keeps round 4: his", replacedParagraphs({ paragraphs: mine, updated_at: "last week" }, v2, [], WRITTEN));
  check("an unreadable generated_at keeps round 4: his", replacedParagraphs({ paragraphs: mine, updated_at: BEFORE }, v2, [], "yesterday"));
  check("and with no letter to compare against the paragraphs are his whatever the stamps", replacedParagraphs({ paragraphs: mine, updated_at: BEFORE }, null, [], WRITTEN));

  // A letter written once, with no history, after a Save: the failing case of the ruling.
  await writeOldLetter("acme4", v2, WRITTEN);
  check("a letter rewritten after a Save, with no history, reads as not his (editedLetters)", !(await hisAfter("acme4", { paragraphs: mine, updated_at: BEFORE })));
  check("the same Save made after the letter is his", await hisAfter("acme4", { paragraphs: mine, updated_at: AFTER }));
  check("a Save with no updated_at is judged as in round 4: his", await hisAfter("acme4", { paragraphs: mine }));

  // What prints: the greeting and sign-off stay his, the paragraphs are the current letter's.
  await saveEditFor("acme4", { greeting: "Dear Jo,", paragraphs: mine, sign_off: "Warm regards,", updated_at: BEFORE });
  {
    const sent = (await loadCoverLetter(syncDir, "acme4")) ?? "";
    check("a stale Save types the current paragraphs", sent.includes("second draft") && !sent.includes("My own middle paragraph."), sent.slice(0, 300));
    check("with the greeting and sign-off he typed, whatever their age", sent.startsWith("Dear Jo,") && sent.endsWith("Warm regards,"), sent.slice(0, 80));
    const record = await readRecord(profile.coverLettersDir, "acme4");
    const edits = await readEdits(profile.coverLetterEditsFile);
    const merged = record === null ? null : mergeLetter(record, edits.acme4);
    check(
      "and the renderer prints the same",
      merged !== null && merged.content.paragraphs.join(" ").includes("second draft") && merged.content.greeting === "Dear Jo," && merged.content.sign_off === "Warm regards,",
      JSON.stringify(merged?.content.paragraphs ?? null).slice(0, 200),
    );
    check("and the letter is edited, by the greeting", merged !== null && merged.edited);
    const paragraphsOnly = record === null ? null : mergeLetter(record, { paragraphs: mine, updated_at: BEFORE });
    check("a stale Save of paragraphs alone is no edit", paragraphsOnly !== null && !paragraphsOnly.edited && paragraphsOnly.content.paragraphs.join(" ").includes("second draft"));
  }
  await saveEditFor("acme4", { greeting: "Dear Jo,", paragraphs: mine, updated_at: AFTER });
  {
    const sent = (await loadCoverLetter(syncDir, "acme4")) ?? "";
    check("a Save made after the letter types his paragraphs", sent.includes("My own middle paragraph.") && !sent.includes("second draft"), sent.slice(0, 200));
  }

  // Through the door, with the stamp it writes: a Save from long ago is older than any letter landed now.
  await land("acme3", v1);
  check("the door stamps generated_at", Number.isFinite(Date.parse((await onDisk("acme3") as { generated_at?: string }).generated_at ?? "")));
  check("a letter the door has just written reads a Save from 2020 as not his", !(await hisAfter("acme3", { paragraphs: mine, updated_at: PAST })));
  check("and a Save dated far ahead as his", await hisAfter("acme3", { paragraphs: mine, updated_at: FUTURE }));
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
