// The only writer to USER.md outside the Operator Profile editor, and the
// filename rule for the documents somebody uploads.
//
// These two functions sit in front of two different kinds of damage, so they
// are tested together: one can corrupt a career record, the other can write
// outside a directory. Neither has any other symptom if it breaks.
//
// Three of the assertions here are the shape that passes by accident, and each
// has its opposite asserted beside it:
//
//   - **"a duplicate id is refused"** is satisfied by a `blockIds` that finds
//     no ids at all, because then nothing ever clashes. This is not
//     hypothetical: the first version of `blockIds` matched `id: block:...`, a
//     form that appears in neither real USER.md, so it returned nothing on
//     every live file. The duplicate check passed against an empty set and
//     every correctly-written block was refused as having no id. So the count
//     found in the REAL profiles is asserted first, against a number read off
//     the files themselves, before any refusal is trusted.
//   - **"nothing already in the file changed"** is satisfied by a function that
//     writes nothing. So the appended text is asserted to be present in the
//     same block that asserts the prefix survived.
//   - **"a hostile filename is refused"** is satisfied by a `safeUploadName`
//     that returns null for everything. So an ordinary resume filename is
//     asserted to survive, in the same block.

import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-sot-append-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "sync"), { recursive: true });

const { blockIds, appendBlocks } = await import("../src/sot-append.js");
const { safeUploadName } = await import("../src/uploads.js");
const { lastJsonLine } = await import("../src/pipeline-run.js");

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const SOT = join(ROOT, "profiles", "tester", "USER.md");

// --------------------------------------------------------------------------
// blockIds, against the files it actually has to work on
// --------------------------------------------------------------------------
//
// The real profiles first, where they exist. A fixture written by the same hand
// as the parser agrees with the parser by construction, which is precisely the
// thing that went wrong, so the real files are the stronger evidence and are
// read whenever this checkout has them.
//
// They are gitignored, so a clean worktree and CI never do, and until 21
// October 2026 this test failed there on "the file is not there" -- a red that
// said nothing about the code and that everybody learned to read past. So a
// fixture stands in when they are absent (fixture-profiles/sample/USER.md). It
// copies the shapes measured in the real files that day rather than their
// content, the shapes are asserted present below so an edit cannot quietly
// flatten it, and its ids are compared with pipeline/src/sot.ts's parseBlocks,
// the parser this one must agree with.
console.log("\n-- blockIds, against the real profiles, or the fixture where they are absent --");

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const FIXTURE = join(HERE, "fixture-profiles", "sample", "USER.md");
const { parseBlocks } = await import("../../pipeline/src/sot.js");

interface ProfileSource {
  name: string;
  markdown: string;
}

const sources: ProfileSource[] = [];
const missing: string[] = [];
for (const slug of ["danny", "friend"]) {
  try {
    sources.push({ name: slug, markdown: await readFile(join(REPO, "profiles", slug, "USER.md"), "utf8") });
  } catch {
    missing.push(slug);
  }
}
if (missing.length > 0) {
  console.log(
    `  NOTE  ${missing.join(" and ")} not in this checkout (profiles/ is gitignored); ` +
      "the real-profile checks ran only for what is here, and the fixture runs regardless",
  );
}
const fixtureText = await readFile(FIXTURE, "utf8");
sources.push({ name: "fixture", markdown: fixtureText });
// The same file with Windows line endings: a profile edited on the workstation
// can arrive that way, and both parsers split on \r?\n.
sources.push({ name: "fixture (CRLF)", markdown: fixtureText.replace(/\r?\n/g, "\r\n") });

for (const { name, markdown } of sources) {
  // The denominator, counted independently of the function under test: how many
  // `### block:` headings the file has, by a plain grep-equivalent. If these two
  // ever disagree the function has drifted from the format.
  const headings = markdown
    .split(/\r?\n/)
    .filter((l) => /^#{1,3}\s+block:[a-z0-9-]+\s*$/i.test(l)).length;
  const found = blockIds(markdown);

  check(
    `${name}: the file actually declares blocks (${headings} headings)`,
    headings > 0,
    "a profile with no block headings cannot exercise this at all",
  );
  check(
    `${name}: blockIds finds every one of them`,
    found.length === headings,
    `found ${found.length}, the file has ${headings}`,
  );
  check(
    `${name}: every id it returns looks like an id`,
    found.every((id) => /^block:[a-z0-9-]+$/.test(id)),
    found.filter((id) => !/^block:[a-z0-9-]+$/.test(id)).join(", "),
  );
  const parsed = parseBlocks(markdown).map((b) => b.id);
  check(
    `${name}: blockIds and the pipeline's parseBlocks read the same ids`,
    parsed.length === found.length && parsed.every((id, i) => id === found[i]),
    `blockIds ${found.join(",")} against parseBlocks ${parsed.join(",")}`,
  );
}

// The fixture is only worth something while it keeps the shapes that trip a
// parser. Counted with plain string tests, not with either parser.
const fixtureLines = fixtureText.split(/\r?\n/);
const h3Blocks = fixtureLines.filter((l) => l.startsWith("### block:")).length;
check("the fixture declares its blocks as h3 headings, as the real files do", h3Blocks >= 5, `${h3Blocks}`);
check(
  "the fixture cites ids inside guidance blockquotes",
  fixtureLines.some((l) => l.startsWith(">") && l.includes("block:")),
);
check("the fixture cites ids in backticks", fixtureLines.some((l) => l.includes("`block:")));
check("the fixture cites ids in bold", fixtureLines.some((l) => l.includes("**block:")));
check(
  "the fixture cites an id in an indented continuation line",
  fixtureLines.some((l) => /^\s+\S/.test(l) && l.includes("block:") && !l.trimStart().startsWith("#")),
);
check(
  "the fixture has plain section headings between its blocks",
  fixtureLines.some((l) => /^###\s+(?!block:)\S/.test(l)) && fixtureLines.some((l) => /^##\s+(?!block:)\S/.test(l)),
);
check(
  "every citation in the fixture is of a block it declares, so no mention is mistaken for a missing block",
  [...fixtureText.matchAll(/block:[a-z0-9-]+/g)].every((m) => blockIds(fixtureText).includes(m[0])),
);

// Prose mentions are not declarations. Both real profiles cite block ids inside
// guidance blockquotes, and counting those would refuse every append against a
// file that discusses its own blocks.
check(
  "a block id mentioned in prose is not counted as declared",
  blockIds("> evidence lives in `block:road-safety-ml` and nowhere else.\n").length === 0,
);
check(
  "a heading at any level from h1 to h3 counts",
  blockIds("# block:one\n## block:two\n### block:three\n").length === 3,
);
check(
  "an h4 heading does not, matching pipeline/src/sot.ts",
  blockIds("#### block:four\n").length === 0,
);

// --------------------------------------------------------------------------
// appendBlocks: the guarantee
// --------------------------------------------------------------------------
console.log("\n-- appendBlocks --");

const ORIGINAL = [
  "# Tester",
  "",
  "## Operator Profile",
  "",
  "- Email: tester@example.com",
  "",
  "## Achievement Blocks",
  "",
  "### block:work-first-thing",
  "",
  "- Role: Something Specialist",
  "- Metrics (VERIFIED): 40%",
  "",
].join("\n");

await writeFile(SOT, ORIGINAL, "utf8");

const NEW_BLOCK = [
  "### block:work-second-thing",
  "",
  "- Role: Another Specialist",
  "- Metrics (VERIFIED): 12 things",
].join("\n");

const ok = await appendBlocks("tester", NEW_BLOCK);
check("an ordinary append succeeds", ok.ok === true, ok.problem ?? "");
check(
  "it names the id it added back to the caller",
  ok.ids?.length === 1 && ok.ids[0] === "block:work-second-thing",
  JSON.stringify(ok.ids),
);

const afterText = await readFile(SOT, "utf8");
check(
  "every byte that was there is still there, in order",
  afterText.startsWith(ORIGINAL.replace(/\s*$/, "")),
  "the prefix does not survive",
);
// Asserted in the same breath, because the line above is satisfied by a
// function that writes nothing at all.
check(
  "and the new block is actually in the file",
  afterText.includes("### block:work-second-thing") && afterText.includes("Another Specialist"),
);
check(
  "the original block is still findable by the parser afterwards",
  blockIds(afterText).length === 2,
  blockIds(afterText).join(", "),
);

// --------------------------------------------------------------------------
// appendBlocks: what it refuses
// --------------------------------------------------------------------------
//
// The duplicate case is the one that matters, and it is only meaningful because
// blockIds was proven above to find ids in a real file. Against the broken
// version this test passed for the wrong reason -- there were no ids to clash
// with -- which is why it is ordered after that proof rather than before it.
const dupe = await appendBlocks("tester", NEW_BLOCK);
check("the same block a second time is refused", dupe.problem === "duplicate_id", dupe.problem ?? "ok");
check(
  "and the refusal names the id, so the person can fix it",
  (dupe.detail ?? "").includes("block:work-second-thing"),
  dupe.detail ?? "",
);

// Both parsers match the heading case-insensitively, so an id that is not lower
// case is legal to each and a different string to each comparison afterwards.
// Refused rather than normalised, because normalising means telling somebody one
// id landed while the file says another.
const shouty = await appendBlocks("tester", "### block:Work-Shouty\n\n- Role: X");
check("a block id that is not lower case is refused", shouty.ok === false, JSON.stringify(shouty));
check(
  "and the refusal shows the spelling that would work",
  (shouty.detail ?? "").includes("block:work-shouty"),
  shouty.detail ?? "",
);
// The mirror is exact: blockIds must not normalise, or it would report an id the
// pipeline's own parser never sees.
check(
  "blockIds returns the heading verbatim, as pipeline/src/sot.ts does",
  blockIds("### block:Work-Foo\n")[0] === "block:Work-Foo",
  JSON.stringify(blockIds("### block:Work-Foo\n")),
);


const noId = await appendBlocks("tester", "Some prose about a job I once had.");
check("markdown with no block heading is refused", noId.problem === "no_block_id", noId.problem ?? "ok");
check(
  "and the refusal shows the syntax that would work",
  (noId.detail ?? "").includes("### block:"),
  noId.detail ?? "",
);

const empty = await appendBlocks("tester", "   \n\n  ");
check("an empty append is refused", empty.problem === "empty", empty.problem ?? "ok");

const huge = await appendBlocks("tester", `### block:work-huge\n\n${"x".repeat(70 * 1024)}`);
check("more than 64 KB is refused", huge.problem === "too_long", huge.problem ?? "ok");

const noProfile = await appendBlocks("../../etc", "### block:work-escape\n\nhi");
check(
  "a slug that is not a usable profile is refused",
  noProfile.ok === false,
  JSON.stringify(noProfile),
);

// Nothing any of those refusals touched may have reached the disk.
const stillSame = await readFile(SOT, "utf8");
check(
  "not one refused append wrote anything",
  stillSame === afterText,
  `the file changed by ${stillSame.length - afterText.length} bytes`,
);

// A detail line with no bullet is read by nothing -- and it appends cleanly,
// counts as available, and then produces a talking point with an empty pitch,
// which stops a whole nightly run with a guardrail violation that is not one.
// Found by running the journey end to end; invisible to everything else.
const unbulleted = await appendBlocks(
  "tester",
  "### block:work-nobullets\n\nRole: Engineer\nSection: experience",
);
check("a detail line with no bullet is refused", unbulleted.ok === false, JSON.stringify(unbulleted));
check(
  "and the refusal quotes the line and says what it costs",
  (unbulleted.detail ?? "").includes("Role: Engineer") &&
    /counting for nothing|nothing reads them/i.test(unbulleted.detail ?? ""),
  unbulleted.detail ?? "",
);
// The presence assertion beside it: the same block WITH bullets is accepted,
// so this is not a rule that refuses everything.
const bulleted = await appendBlocks(
  "tester",
  "### block:work-withbullets\n\n- Role: Engineer\n- Section: experience",
);
check("and the same entry with bullets is accepted", bulleted.ok === true, JSON.stringify(bulleted));

// --------------------------------------------------------------------------
// safeUploadName
// --------------------------------------------------------------------------
console.log("\n-- safeUploadName --");

// The ordinary case first. Every assertion below it is an absence, and an
// absence is satisfied by a function that refuses everything.
check(
  "an ordinary resume filename survives",
  safeUploadName("Sam Example Resume 2026.pdf") === "sam-example-resume-2026.pdf",
  String(safeUploadName("Sam Example Resume 2026.pdf")),
);
check("a .txt is allowed", safeUploadName("notes.txt") === "notes.txt");
check("a .md is allowed", safeUploadName("cv.md") === "cv.md");

for (const [label, input] of [
  ["a parent-directory escape", "../../../etc/passwd.pdf"],
  ["a posix path", "/etc/shadow.pdf"],
  ["a windows path", "C:\\Windows\\System32\\evil.pdf"],
  ["a nested path", "sub/dir/file.pdf"],
] as const) {
  const out = safeUploadName(input);
  check(
    `${label} keeps no separator and no dots`,
    out !== null && !out.includes("/") && !out.includes("\\") && !out.includes(".."),
    String(out),
  );
}

check(
  "a double extension keeps only the real one",
  safeUploadName("resume.pdf.exe") === null,
  String(safeUploadName("resume.pdf.exe")),
);
check("an executable is refused", safeUploadName("payload.sh") === null);
check("no extension at all is refused", safeUploadName("resume") === null);
check(
  "a name that is entirely punctuation still produces a filename",
  safeUploadName("---.pdf") === "document.pdf",
  String(safeUploadName("---.pdf")),
);
check(
  "a very long name is truncated rather than refused",
  (safeUploadName(`${"a".repeat(300)}.pdf`) ?? "").length <= 64,
  String((safeUploadName(`${"a".repeat(300)}.pdf`) ?? "").length),
);

// --------------------------------------------------------------------------
// lastJsonLine
// --------------------------------------------------------------------------
//
// The spawn boundary, which draft-blocks.test.mjs cannot see: it calls the
// drafting function directly and never goes through a child process. Everything
// the script says about ITSELF -- no key set, this PDF is a scan -- arrives
// here mixed into whatever the runtime printed on stderr.
console.log("\n-- lastJsonLine --");

const NOISY = [
  "(node:1234) ExperimentalWarning: Type Stripping is an experimental feature",
  '{"ok":false,"problem":"no_key","detail":"Connect Claude over MCP instead."}',
  "(Use `node --trace-warnings ...` to show where the warning was created)",
].join("\n");

const found = lastJsonLine(NOISY);
check(
  "a refusal is found even with a warning printed after it",
  found !== null && (JSON.parse(found) as { problem?: string }).problem === "no_key",
  String(found),
);
check(
  "output with no JSON at all reports null, rather than a wrong object",
  lastJsonLine("could not start draft-blocks.ts: ENOENT") === null,
);
check(
  "a later brace that does not parse does not shadow the real reply",
  lastJsonLine(['{"ok":true,"drafts":[]}', "{ this is not json }"].join("\n")) !== null,
);
check(
  "the LAST reply wins when there are two",
  lastJsonLine(['{"ok":false}', '{"ok":true}'].join("\n")) === '{"ok":true}',
  String(lastJsonLine(['{"ok":false}', '{"ok":true}'].join("\n"))),
);

// --------------------------------------------------------------------------
// The SEEK sign-in blocker, which nothing else can see
// --------------------------------------------------------------------------
//
// `seekLoginBlocker` only returns a message on a host that cannot do it -- a
// container, or a machine with no display. The browser suite runs the server
// from a working tree on a desktop, so it never renders and every check over
// the page walks straight past it. That is a real blind spot, and this is the
// only place the words are checkable at all.
//
// They matter because this is what somebody reads at the moment they discover
// the website cannot do the thing they just switched on. It used to name a
// shell script and point at VNC.
console.log("\n-- what a host that cannot sign in to SEEK says --");

{
  const { seekLoginBlocker } = await import("../src/pipeline-run.js");
  // Forced, because this test host can almost certainly do it. Reading the
  // function on a machine where it returns null would assert nothing.
  const platform = process.platform;
  const hadDisplay = process.env.DISPLAY;
  Object.defineProperty(process, "platform", { value: "linux" });
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;

  const message = seekLoginBlocker();
  check("a host with no screen refuses rather than trying", message !== null, String(message));
  check(
    "and says so without naming a script, a path or a command",
    message !== null &&
      !/\.sh|npm |npx |scripts\/|VNC|SEEKER_/i.test(message),
    String(message),
  );
  check(
    "and names what CAN do it, rather than only what cannot",
    message !== null && /app/i.test(message),
    String(message),
  );
  check(
    "and says plainly that nothing was started",
    message !== null && /nothing was started/i.test(message),
    String(message),
  );

  Object.defineProperty(process, "platform", { value: platform });
  if (hadDisplay !== undefined) process.env.DISPLAY = hadDisplay;
}
// --------------------------------------------------------------------------
await rm(ROOT, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
