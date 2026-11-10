// The verbatim-section editor, tested against the property that makes it safe.
//
// Not "does it write the value" — that is the easy half. What matters is that
// every byte outside the span it names is identical afterwards, because this
// edits a file holding somebody's entire employment history and the failure mode
// is silent: a line-arithmetic slip that shifts an achievement block by one line
// shows up as a wrong resume weeks later.
//
//   npx tsx --test server/test/sot-sections.test.ts

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "seeker-sot-"));
process.env.SEEKER_ROOT = root;

const { readSotSections, setSotSection, SectionEditRefused } = await import("../src/sot-sections.js");

const SLUG = "tester";

const ORIGINAL = `# USER.md — Source of Truth (Test Person)

> Everything here is read by the pipeline.

## Operator Profile

- Name: Test Person
- Email: test@example.com
- Resume summary: A one line summary that already exists.

## Education

[INSTITUTION] — [CITY], [STATE]
[QUALIFICATION_LINE]

## Achievement Blocks

### block:work-somewhere

- Role: Engineer — Somewhere (Jan 2024 - present)
- Section: experience
- Metrics (VERIFIED): shipped 3 things
`;

async function seed(text = ORIGINAL): Promise<void> {
  await mkdir(join(root, "profiles", SLUG), { recursive: true });
  await writeFile(join(root, "profiles", SLUG, "USER.md"), text, "utf8");
}

async function current(): Promise<string> {
  return readFile(join(root, "profiles", SLUG, "USER.md"), "utf8");
}

/** Everything except the lines the edit was allowed to touch. */
function without(text: string, fromMarker: string, toMarker: string): string {
  const lines = text.split("\n");
  const from = lines.findIndex((l) => l.includes(fromMarker));
  const to = lines.findIndex((l, i) => i > from && l.includes(toMarker));
  return [...lines.slice(0, from + 1), ...lines.slice(to)].join("\n");
}

test("reads what is actually in the file, placeholders and all", async () => {
  await seed();
  const view = await readSotSections(SLUG);
  assert.equal(view.education, "[INSTITUTION] — [CITY], [STATE]\n[QUALIFICATION_LINE]");
  assert.equal(view.resumeSummary, "A one line summary that already exists.");
  assert.equal(view.resumeContactLine, "");
});

test("writing education replaces only the education body", async () => {
  await seed();
  await setSotSection(SLUG, "education", "University of Sydney — Sydney, NSW\nBSc, 2021-2024");
  const after = await current();
  assert.match(after, /University of Sydney/);
  assert.doesNotMatch(after, /\[INSTITUTION\]/);
  // Everything outside the section is byte-identical.
  assert.equal(
    without(after, "## Education", "## Achievement Blocks"),
    without(ORIGINAL, "## Education", "## Achievement Blocks"),
  );
  // And the block below it survived intact, which is the thing that matters.
  assert.match(after, /### block:work-somewhere/);
  assert.match(after, /- Metrics \(VERIFIED\): shipped 3 things/);
});

test("the pipeline reads back exactly what was written", async () => {
  await seed();
  await setSotSection(SLUG, "education", "University of Sydney — Sydney, NSW\nBSc, 2021-2024");
  const { loadProfileIndex } = await import("../../pipeline/src/scoring/profile-index.js");
  const index = await loadProfileIndex(join(root, "profiles", SLUG, "USER.md"));
  // The whole point of the editor: what it shows is what renders on a resume.
  assert.deepEqual(index.education, ["University of Sydney — Sydney, NSW", "BSc, 2021-2024"]);
});

test("a contact line is added, and then read back verbatim by the pipeline", async () => {
  await seed();
  await setSotSection(SLUG, "resumeContactLine", "Test Person | test@example.com | Sydney NSW");
  const { loadProfileIndex } = await import("../../pipeline/src/scoring/profile-index.js");
  const index = await loadProfileIndex(join(root, "profiles", SLUG, "USER.md"));
  assert.equal(index.contactLine, "Test Person | test@example.com | Sydney NSW");
  assert.equal(index.contactLineSource, "verbatim");
});

test("editing the contact line twice does not leave two of them", async () => {
  await seed();
  await setSotSection(SLUG, "resumeContactLine", "First | one@example.com");
  await setSotSection(SLUG, "resumeContactLine", "Second | two@example.com");
  const after = await current();
  assert.equal(after.match(/Resume contact line/gi)?.length, 1);
  assert.match(after, /Second \| two@example\.com/);
  assert.doesNotMatch(after, /one@example\.com/);
});

test("the summary is replaced in place, not appended", async () => {
  await seed();
  await setSotSection(SLUG, "resumeSummary", "A different summary.");
  const after = await current();
  assert.equal(after.match(/Resume summary/gi)?.length, 1);
  const { loadProfileIndex } = await import("../../pipeline/src/scoring/profile-index.js");
  const index = await loadProfileIndex(join(root, "profiles", SLUG, "USER.md"));
  assert.equal(index.resumeSummary, "A different summary.");
});

test("a per-family summary written above the general one is left alone", async () => {
  const family = "- Resume summary, for data roles: The data one.\n";
  await seed(ORIGINAL.replace("- Resume summary:", `${family}- Resume summary:`));
  await setSotSection(SLUG, "resumeSummary", "A different summary.");
  const after = await current();
  assert.ok(after.includes(family), "the family line should be untouched");
  const { loadProfileIndex } = await import("../../pipeline/src/scoring/profile-index.js");
  const index = await loadProfileIndex(join(root, "profiles", SLUG, "USER.md"));
  assert.equal(index.resumeSummary, "A different summary.");
  assert.equal(index.resumeSummaries.get("data"), "The data one.");
});

test("clearing the summary removes the bullet and the pipeline omits the section", async () => {
  await seed();
  await setSotSection(SLUG, "resumeSummary", "");
  const after = await current();
  assert.doesNotMatch(after, /Resume summary/i);
  const { loadProfileIndex } = await import("../../pipeline/src/scoring/profile-index.js");
  const index = await loadProfileIndex(join(root, "profiles", SLUG, "USER.md"));
  assert.equal(index.resumeSummary, "");
});

test("a value carrying a heading is refused rather than splitting the file", async () => {
  await seed();
  await assert.rejects(
    () => setSotSection(SLUG, "education", "Fine line\n## Achievement Blocks\nnot fine"),
    (err: unknown) => err instanceof SectionEditRefused,
  );
  assert.equal(await current(), ORIGINAL);
});

test("a newline in a single-line field is refused", async () => {
  await seed();
  await assert.rejects(
    () => setSotSection(SLUG, "resumeSummary", "line one\nline two"),
    (err: unknown) => err instanceof SectionEditRefused,
  );
  assert.equal(await current(), ORIGINAL);
});

test("a backtick in the contact line is refused, because backticks delimit it", async () => {
  await seed();
  await assert.rejects(
    () => setSotSection(SLUG, "resumeContactLine", "Name | `nope`"),
    (err: unknown) => err instanceof SectionEditRefused,
  );
  assert.equal(await current(), ORIGINAL);
});

test("a file with no Education heading is refused rather than restructured", async () => {
  await seed(ORIGINAL.replace("## Education\n", "## Learning\n"));
  await assert.rejects(
    () => setSotSection(SLUG, "education", "anything"),
    (err: unknown) => err instanceof SectionEditRefused,
  );
});

test("CRLF files stay CRLF", async () => {
  await seed(ORIGINAL.replace(/\n/g, "\r\n"));
  await setSotSection(SLUG, "resumeSummary", "Changed.");
  const after = await current();
  assert.ok(after.includes("\r\n"), "the file should still be CRLF");
  assert.ok(!/[^\r]\n/.test(after), "no bare LF should have been introduced");
});
