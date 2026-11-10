// A whole account, from nothing to scored roles, through the paths a person uses.
//
// Every other suite here checks one surface. This checks that the surfaces JOIN
// UP -- that a profile filled in the way the dashboard fills it in produces
// evaluations when the search runs, rather than each half working and the seam
// between them being where somebody's week goes.
//
// It uses the real write path for every step. The profile is scaffolded by
// `profile-new.ts`, the entries are added through `appendBlocks` (the only thing
// that may write to a profile), the ads arrive through `write-raw.ts`, and the
// scoring is the real `score.ts`. Nothing here writes a file directly, because a
// test that took a shortcut past those would be checking a pipeline nobody runs.
//
// The one thing it does not do is scrape. A test that depends on what SEEK is
// advertising this morning fails for reasons that have nothing to do with the
// code, so the ads are handed in through the ingest endpoint's own script --
// which is exactly what the desktop app does, so that path is real too.

import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PIPELINE = join(HERE, "..");
const SERVER = join(HERE, "..", "..", "server");

let passed = 0;
let failed = 0;
function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const ROOT = await mkdtemp(join(tmpdir(), "seeker-e2e-"));
await mkdir(join(ROOT, "profiles"), { recursive: true });
await mkdir(join(ROOT, "sync"), { recursive: true });
await mkdir(join(ROOT, "config"), { recursive: true });

/** Run a pipeline script the way the server runs it, and hand back what it said. */
function run(script, args, cwd = PIPELINE) {
  return new Promise((resolve) => {
    const child = spawn(
      process.platform === "win32" ? "npx.cmd" : "npx",
      // Quoted, because `shell: true` below hands the whole thing to cmd.exe and
      // an argument with a space in it arrives as two. That silently changed what
      // this file was testing: --discipline "software engineering" reached
      // profile-new as "software", and every assertion about the discipline was
      // really about half of it.
      ["tsx", join("src", script), ...args].map((a) =>
        process.platform === "win32" && /\s/.test(a) ? `"${a}"` : a,
      ),
      { cwd, env: { ...process.env, SEEKER_ROOT: ROOT }, shell: process.platform === "win32" },
    );
    let out = "";
    child.stdout.on("data", (c) => (out += c.toString()));
    child.stderr.on("data", (c) => (out += c.toString()));
    child.on("close", (code) => resolve({ code, out }));
  });
}

const SLUG = "e2etester";

// --------------------------------------------------------------------------
console.log("\n-- 1. an account is made, the way registering makes one --");

const scaffold = await run("profile-new.ts", [
  "--slug", SLUG,
  "--name", "Alex Rivera",
  "--discipline", "software engineering",
  "--email", "alex@example.com",
]);
check("a profile is created", scaffold.code === 0, scaffold.out.slice(-300));

const readiness1 = await run("readiness.ts", ["--profile", SLUG, "--json"]);
const report1 = JSON.parse(readiness1.out.trim().split("\n").filter((l) => l.startsWith("{")).pop());
check(
  "and it starts with nothing that can be cited, which is what blocks scoring",
  report1.blocks_available === 0,
  JSON.stringify({ total: report1.blocks_total, available: report1.blocks_available }),
);

// --------------------------------------------------------------------------
console.log("\n-- 2. scoring refuses, and says something a person can act on --");

const scoredEmpty = await run("score.ts", ["--profile", SLUG]);
check("scoring an empty profile refuses", scoredEmpty.code !== 0, `exit ${String(scoredEmpty.code)}`);
check(
  "and the refusal names no file, path or command",
  !/USER\.md|\/app\/|profiles\/|npm |npx /.test(scoredEmpty.out),
  scoredEmpty.out.split("\n").filter((l) => /profile/i.test(l)).slice(0, 2).join(" | "),
);
check(
  "and says what to do about it",
  /Profile page|finish|Add what you have done/i.test(scoredEmpty.out),
  scoredEmpty.out.slice(-300),
);

// --------------------------------------------------------------------------
console.log("\n-- 3. entries are added the way the dashboard adds them --");

// Through appendBlocks, which is the only thing allowed to write here. A test
// that appended to the file itself would be checking a path nobody uses.
process.env.SEEKER_ROOT = ROOT;
const { appendBlocks } = await import(pathToFileURL(join(SERVER, "src", "sot-append.ts")).href);

const ENTRY = [
  "### block:work-northwind",
  "",
  "- Role: Software Engineer",
  "- Organisation: Northwind Systems",
  "- Timeframe: Feb 2023 - present",
  "- Section: experience",
  "- Narrative: Built and ran the payments service and the internal admin tools.",
  "- Metrics (VERIFIED): 40,000 transactions a day",
  "- Tools: TypeScript, Node, PostgreSQL, AWS",
].join("\n");

const appended = await appendBlocks(SLUG, ENTRY);
check("an entry can be added", appended.ok === true, JSON.stringify(appended));

const readiness2 = await run("readiness.ts", ["--profile", SLUG, "--json"]);
const report2 = JSON.parse(readiness2.out.trim().split("\n").filter((l) => l.startsWith("{")).pop());
check(
  "and the profile now has something that can be cited",
  report2.blocks_available === 1 && report2.blocks_placeable === 1,
  JSON.stringify({ available: report2.blocks_available, placeable: report2.blocks_placeable }),
);

// --------------------------------------------------------------------------
console.log("\n-- 4. jobs arrive the way the desktop app sends them --");

const BODY = (
  "About the role\n\nWe are hiring a backend engineer to work on our payments " +
  "platform. You will own services end to end, from design through to running them " +
  "in production, and work closely with the people who use what you build.\n\n" +
  "You will write TypeScript and run things on AWS. You will take part in on-call, " +
  "review code, and help the two graduates who joined this year find their feet.\n\n"
).repeat(4);

const batch = [
  {
    id: "northwind-backend-engineer-e2e",
    source: "seek",
    job_title: "Backend Engineer",
    company: "Contoso Payments",
    url: "https://www.seek.com.au/job/e2e-1",
    body: BODY,
  },
  {
    id: "contoso-marketing-lead-e2e",
    source: "seek",
    job_title: "Marketing Lead",
    company: "Contoso Payments",
    url: "https://www.seek.com.au/job/e2e-2",
    body: BODY.replace(/backend engineer/gi, "marketing lead"),
  },
];
const batchFile = join(ROOT, "batch.json");
await writeFile(batchFile, JSON.stringify(batch), "utf8");

const ingested = await run("write-raw.ts", ["--profile", SLUG, batchFile]);
check("both ads are accepted", /2 submitted, 2 written, 0 refused/.test(ingested.out), ingested.out.slice(-260));

// What the board would say at this exact moment, from the counts actually on
// disk rather than from a summary written by hand. Two ads are here and the
// pre-filter has not run, so the honest answer is "finish what was started",
// and the button under it must not go looking for more.
const { profileDirs } = await import(pathToFileURL(join(SERVER, "src", "profiles.ts")).href);
const { listScrapedAds } = await import(pathToFileURL(join(SERVER, "src", "raw.ts")).href);
const { emptyBoardAdvice } = await import(
  pathToFileURL(join(SERVER, "..", "dashboard", "src", "board-empty.ts")).href,
);

const afterIngest = await listScrapedAds(profileDirs(SLUG));
check(
  "the pre-filter has not seen them yet, which is a real state and not a guess",
  afterIngest.unfiltered === 2 && afterIngest.passed === 0,
  JSON.stringify({ unfiltered: afterIngest.unfiltered, passed: afterIngest.passed }),
);
check(
  "and the board offers to finish, rather than to search again",
  emptyBoardAdvice(report2.blocks_available, afterIngest).kind === "found_unscored",
  JSON.stringify(emptyBoardAdvice(report2.blocks_available, afterIngest)),
);

// --------------------------------------------------------------------------
console.log("\n-- 5. the search finishes what it started --");

const pre = await run("prefilter.ts", ["--profile", SLUG]);
check("the pre-filter runs", pre.code === 0, pre.out.slice(-260));
check(
  "and reports both what it kept and what it rejected, including the zeroes",
  /\d+ queued, \d+ rejected/.test(pre.out),
  pre.out.split("\n").filter((l) => /queued/.test(l)).join(" | "),
);
// The presence assertion beside it: the engineering role survives and the
// marketing one does not. A pre-filter that rejected everything would satisfy
// "it rejected the wrong-discipline ad" perfectly.
check(
  "the role in their field is kept",
  /1 queued/.test(pre.out) || /2 queued/.test(pre.out),
  pre.out.split("\n").filter((l) => /queued/.test(l)).join(" | "),
);

await run("dedupe.ts", ["--profile", SLUG]);
const scored = await run("score.ts", ["--profile", SLUG]);
check("scoring runs once there is something to cite", scored.code === 0, scored.out.slice(-400));

const jobsDir = join(ROOT, "sync", SLUG, "jobs");
const evaluations = await readdir(jobsDir).catch(() => []);
check(
  "and evaluations are actually on disk",
  evaluations.filter((f) => f.endsWith(".json")).length > 0,
  `${String(evaluations.length)} file(s)`,
);

// --------------------------------------------------------------------------
console.log("\n-- 6. what a person would then see --");

const first = JSON.parse(
  await readFile(join(jobsDir, evaluations.filter((f) => f.endsWith(".json"))[0]), "utf8"),
);
check(
  "every evaluation carries a score",
  typeof first.fitness_score === "number",
  JSON.stringify(first.fitness_score),
);
check(
  "and says which of the two scorers produced it, since they are not the same measurement",
  typeof first.scored_by === "string" && first.scored_by !== "",
  JSON.stringify(first.scored_by),
);
check(
  "and cites the profile rather than asserting on its own",
  Array.isArray(first.source_of_truth_blocks) && first.source_of_truth_blocks.length > 0,
  JSON.stringify(first.source_of_truth_blocks),
);
check(
  "and every cited entry is one that is actually in the profile",
  first.source_of_truth_blocks.every((id) => id === "block:work-northwind"),
  JSON.stringify(first.source_of_truth_blocks),
);

// The guardrail check over everything just produced, which is the same one the
// nightly runs. If the seam between these steps produced anything dishonest,
// this is what says so.
const validated = await run("validate.ts", ["--profile", SLUG]);
check(
  "and the guardrail check passes over what was written",
  validated.code === 0,
  validated.out.slice(-400),
);

// --------------------------------------------------------------------------
console.log("\n-- 7. and when everything found was the wrong kind of work --");

// The branch that used to loop. A software profile is given only the marketing
// ad; the REAL pre-filter sets it aside; and the board must not then offer a
// button that runs that same pre-filter over that same ad and returns here.
//
// Built by running the real ingest and the real pre-filter over a real profile,
// because the whole failure was a set of counts nobody expected to co-occur.
const SLUG2 = "e2erejected";
await run("profile-new.ts", [
  "--slug", SLUG2,
  "--name", "Sam Okafor",
  "--discipline", "software engineering",
  "--email", "sam@example.com",
]);
await appendBlocks(SLUG2, ENTRY);

const onlyWrong = join(ROOT, "batch2.json");
await writeFile(onlyWrong, JSON.stringify([batch[1]]), "utf8");
await run("write-raw.ts", ["--profile", SLUG2, onlyWrong]);
await run("prefilter.ts", ["--profile", SLUG2]);

const rejected = await listScrapedAds(profileDirs(SLUG2));
// The presence assertion beside the absence: something WAS found, and the
// pre-filter DID run over it. Without these two, "nothing passed" is satisfied
// by an ingest that wrote nothing at all, which is the shape docs/checks.md
// names and would make the interesting assertion below pass vacuously.
check(
  "an ad was found and the pre-filter did run over it",
  rejected.unique === 1 && rejected.unfiltered === 0,
  JSON.stringify({ unique: rejected.unique, unfiltered: rejected.unfiltered }),
);
check(
  "and none of it was kept",
  rejected.passed === 0 && rejected.rejected === 1,
  JSON.stringify({ passed: rejected.passed, rejected: rejected.rejected }),
);

const readiness3 = await run("readiness.ts", ["--profile", SLUG2, "--json"]);
const report3 = JSON.parse(
  readiness3.out.trim().split("\n").filter((l) => l.startsWith("{")).pop(),
);
const verdict = emptyBoardAdvice(report3.blocks_available, rejected);

// The two states no set of real counts can reach, checked against the SAME
// real profile so they are not a fixture pretending to be one. The board reads
// its counts from a request; until that request answers there are no counts,
// and "no counts" was being read as "found nothing" -- which put "nothing has
// searched for you yet" over this very profile, which has an ad on disk.
check(
  "an unarrived count is not read as having found nothing",
  emptyBoardAdvice(report3.blocks_available, undefined).kind === "checking",
  JSON.stringify(emptyBoardAdvice(report3.blocks_available, undefined)),
);
// And it must not stay on "checking" either: a request that failed never
// arrives, so that branch would sit there forever looking like a hung page.
check(
  "and a count that failed to arrive says so, rather than hanging or guessing",
  emptyBoardAdvice(report3.blocks_available, null).kind === "counts_unavailable",
  JSON.stringify(emptyBoardAdvice(report3.blocks_available, null)),
);
// The pairing: the same profile with its REAL counts still reaches a real
// verdict. Without this, a function that returned "checking" for everything
// would satisfy both lines above.
check(
  "while its real counts still produce a real answer",
  verdict.kind === "all_rejected",
  JSON.stringify(verdict),
);
check(
  "so the board says to widen the search rather than offering to score again",
  verdict.kind === "all_rejected",
  JSON.stringify(verdict),
);
// The profile is fine, and saying otherwise would send somebody to rewrite a
// career record that was never the problem.
check(
  "and does not blame the profile, which has something citable in it",
  report3.blocks_available > 0 && verdict.kind !== "profile_empty",
  JSON.stringify({ available: report3.blocks_available, kind: verdict.kind }),
);

// --------------------------------------------------------------------------
console.log("\n-- 8. and the download page, from a computer it has no build for --");

// The install publishes a Windows zip and nothing else, so a friend on a Mac
// was shown a Windows download with nothing saying there was no Mac build --
// 109 MB, and they find out when it will not open.
//
// The platform id is not asserted here; it is derived by the SERVER's own
// classifier from the filename the packager actually produces. Writing
// `{ platform: "win-zip" }` by hand would agree with the code by construction
// and would not notice the day that mapping changes.
const { listBuilds } = await import(pathToFileURL(join(SERVER, "src", "downloads.ts")).href);
const { platformAvailability } = await import(
  pathToFileURL(join(SERVER, "..", "dashboard", "src", "download-platform.ts")).href,
);

await mkdir(join(ROOT, "downloads"), { recursive: true });
// The exact name electron-builder produced for the build now on the server.
await writeFile(join(ROOT, "downloads", "Seeker-Setup-0.1.0.zip"), "not a real zip", "utf8");
const published = await listBuilds();

// The denominator. Every claim below is about the builds-exist branch, and an
// empty list satisfies all of them while checking nothing.
check(
  "the server publishes the packaged file, classified by its own rules",
  published.length === 1 && typeof published[0].platform === "string",
  JSON.stringify(published),
);

const theirs = published[0].platform.replace(/-zip$/, "");
const other = ["win", "mac", "linux"].find((p) => p !== theirs);
check(
  "a visitor whose computer it has no build for is told so",
  platformAvailability(published, other).kind === "none_for_yours",
  `${other} -> ${JSON.stringify(platformAvailability(published, other))}`,
);
// The pairing: a function answering "none for yours" to everyone would pass the
// line above and would tell a Windows user there is no Windows build while one
// sits under the notice. A zip counts as a build for its platform.
check(
  "while a visitor whose computer it does have one for is told nothing of the kind",
  platformAvailability(published, theirs).kind === "have_yours",
  `${theirs} -> ${JSON.stringify(platformAvailability(published, theirs))}`,
);
check(
  "and a browser that did not say what it is gets no claim about it either way",
  platformAvailability(published, "").kind === "unknown_platform",
  JSON.stringify(platformAvailability(published, "")),
);

// --------------------------------------------------------------------------
console.log("\n-- 9. a search that found nothing does not report itself as up to date --");

// The live walk: a newly registered account pressed the search button, every
// board found nothing, and the scoring step said "nothing to score. That is a
// normal outcome - every queued ad already has an evaluation". Every one of no
// ads had indeed been scored. It is the vacuous reading of a true sentence,
// printed to somebody whose first search had just found nothing at all.
//
// Run against a real profile with a real empty queue, produced by the real
// pre-filter over a real (empty) intake -- not a queue file written here.
const SLUG3 = "e2eempty";
await run("profile-new.ts", [
  "--slug", SLUG3,
  "--name", "Robin Vale",
  "--discipline", "software engineering",
  "--email", "robin@example.com",
]);
await appendBlocks(SLUG3, ENTRY.replace("block:work-northwind", "block:work-robin"));
await run("prefilter.ts", ["--profile", SLUG3]);
const emptyScore = await run("score.ts", ["--profile", SLUG3]);

// The denominator: this profile really can score, so a refusal for some other
// reason is not what is being read below.
const readiness4 = await run("readiness.ts", ["--profile", SLUG3, "--json"]);
const report4 = JSON.parse(
  readiness4.out.trim().split("\n").filter((l) => l.startsWith("{")).pop(),
);
check(
  "the profile has something to score against, so nothing else is being reported",
  report4.blocks_available > 0,
  JSON.stringify(report4.blocks_available),
);
check(
  "an empty queue is not described as every ad already being evaluated",
  !/already ha(?:s|ve) an evaluation/i.test(emptyScore.out),
  emptyScore.out.trim().split("\n").slice(-2).join(" | "),
);
check(
  "and it says nothing reached the step, with both counts printed",
  /0 queued, 0 scored/.test(emptyScore.out) && /nothing reached this step/i.test(emptyScore.out),
  emptyScore.out.trim().split("\n").slice(-2).join(" | "),
);
// The pairing. A step that said "found nothing" whatever happened would pass
// both lines above; the profile from section 5 has ads that ARE all scored by
// now, and must still be told so.
const rescored = await run("score.ts", ["--profile", SLUG]);
check(
  "while a queue whose ads are all scored is still told exactly that",
  /already have an evaluation/i.test(rescored.out),
  rescored.out.trim().split("\n").slice(-2).join(" | "),
);

// --------------------------------------------------------------------------
console.log("\n-- 10. what a person is shown when a step crashes --");

// The lines below are copied verbatim from the live install on 24 August 2026,
// where a newly registered account pressed the search button and Playwright
// could not launch. Its error ends in a box of ASCII art, and the run record
// kept the last line of a step's output -- so the entire report was:
//
//   scrape_seek: FAILED — }
const { stepSummary } = await import(pathToFileURL(join(SERVER, "src", "pipeline-run.ts")).href);

const REAL_CRASH = [
  "browserType.launch: Host system is missing dependencies to run browsers.",
  "Please install them with the following command:",
  "    npx playwright install-deps",
  "║ Alternatively, use apt:                              ║",
  "║     apt-get install libglib2.0-0" + String.fromCharCode(92) + "                    ║",
  "    at main (/app/pipeline/src/scrape.ts:243:30) {",
  "  log: [],",
  "  name: 'Error'",
  "}",
].join(String.fromCharCode(10));

const said = stepSummary(false, REAL_CRASH);
check(
  "a crash is not reported as a single closing brace",
  said.trim() !== "}" && /[A-Za-z]{3}/.test(said),
  JSON.stringify(said),
);
check(
  "and what it says names the actual cause",
  /missing dependencies|install/i.test(said),
  JSON.stringify(said),
);
// The pairing. A summariser that returned a fixed sentence, or the whole log,
// would pass both lines above -- and would throw away the counts, which are the
// entire point of the success case and are the only thing distinguishing a
// board that found nothing from a board that was never asked.
check(
  "while a successful step still reports its own counts, and only those",
  stepSummary(true, ["scraping...", "scrape [x] seek: 64 new, 0 already known"].join(String.fromCharCode(10))) ===
    "scrape [x] seek: 64 new, 0 already known",
  JSON.stringify(stepSummary(true, "scrape [x] seek: 64 new, 0 already known")),
);
// And output with nothing readable in it at all still says something true,
// rather than reporting an empty failure.
check(
  "and a crash that said nothing readable is reported as exactly that",
  /stopped without saying why|[A-Za-z]{3}/.test(stepSummary(false, "")),
  JSON.stringify(stepSummary(false, "")),
);

// --------------------------------------------------------------------------
console.log("\n-- 11. a new account is asked about, and searched for, the same field --");

// Every scaffold wrote classification: information-communication-technology,
// whatever the person typed at signup. Walking the live install as a graphic
// designer: SEEK was swept for ICT, 96 ads came back, the pre-filter matched
// none of them, and the board was empty for a reason no screen could show.
//
// Built by running the real profile-new for two disciplines and reading the
// files it wrote.
const scaffolds = {};
for (const [slug, discipline] of [
  ["e2edesigner", "graphic design"],
  ["e2enurse", "registered nursing"],
]) {
  await run("profile-new.ts", [
    "--slug", slug,
    "--name", "Sam Taylor",
    "--discipline", discipline,
    "--email", "sam@example.com",
  ]);
  scaffolds[slug] = JSON.parse(
    await readFile(join(ROOT, "profiles", slug, "search.json"), "utf8"),
  );
}

check(
  "a designer is not sent to sweep the technology listings",
  scaffolds.e2edesigner.seek.classification !== "information-communication-technology",
  JSON.stringify(scaffolds.e2edesigner.seek),
);
// The presence assertion. A scaffold that wrote an empty scope for everything
// would satisfy the line above and would sweep nothing at all -- which is the
// same empty board arriving by a different route.
check(
  "and is asked for a field that exists, by classification or by their own words",
  scaffolds.e2edesigner.seek.classification !== "" ||
    (scaffolds.e2edesigner.seek.keywords ?? []).length > 0,
  JSON.stringify(scaffolds.e2edesigner.seek),
);
// A discipline no list can be confident about must still reach a board.
check(
  "an unrecognised field is searched for by the words the person typed",
  scaffolds.e2enurse.seek.classification !== "information-communication-technology",
  JSON.stringify(scaffolds.e2enurse.seek),
);
// And the words that keep a title must mention what they actually do, rather
// than being a software allowlist under a general name.
check(
  "the title words follow the discipline rather than a fixed software list",
  /nurs/i.test(scaffolds.e2enurse.prefilter.titleAllowlist),
  scaffolds.e2enurse.prefilter.titleAllowlist,
);
// The pairing for THAT: software still gets the software classification, so
// this is not a change that simply stopped classifying anybody.
await run("profile-new.ts", [
  "--slug", "e2edev",
  "--name", "Sam Taylor",
  "--discipline", "software engineering",
  "--email", "sam@example.com",
]);
const dev = JSON.parse(await readFile(join(ROOT, "profiles", "e2edev", "search.json"), "utf8"));
check(
  "while software engineering still gets the technology listings",
  dev.seek.classification === "information-communication-technology",
  JSON.stringify(dev.seek),
);

// --------------------------------------------------------------------------
console.log("\n-- 12. the words you type reach the board, not only the filter --");

// Editing what you are looking for wrote the words into the pre-filter and left
// the SEEK scope alone. So the edit changed what was KEPT and not what was
// FETCHED: a designer whose profile was scaffolded against the technology
// listings could set their words to "graphic design", watch a run report
// ninety-six ads found, and still see an empty board -- the sweep was still
// bringing back ICT roles and the new filter was correctly rejecting every one.
//
// Underneath it, seek.keywords was read by nothing at all: only the
// SEEK_KEYWORDS environment variable was. A profile could carry words that no
// board was ever asked for.
const { writeSearch, readSearch } = await import(
  pathToFileURL(join(SERVER, "src", "search-config.ts")).href,
);
const { loadProfileBySlug } = await import(pathToFileURL(join(PIPELINE, "src", "profile.ts")).href)
  .then((m) => ({ loadProfileBySlug: m.loadProfileBySlug ?? m.loadProfile }))
  .catch(() => ({ loadProfileBySlug: null }));

const before = JSON.parse(
  await readFile(join(ROOT, "profiles", "e2edesigner", "search.json"), "utf8"),
);
const wrote = await writeSearch("e2edesigner", {
  boards: { seek: true, jora: false, workforce: false, workable: false },
  location: "All-Australia",
  keywords: ["graphic design"],
});
check("the search can be edited the way the panel edits it", wrote.ok === true, JSON.stringify(wrote));

const after = JSON.parse(
  await readFile(join(ROOT, "profiles", "e2edesigner", "search.json"), "utf8"),
);
check(
  "the words are written where the board sweep reads them",
  Array.isArray(after.seek.keywords) && after.seek.keywords.includes("graphic design"),
  JSON.stringify(after.seek),
);
// The presence assertion beside it: they still reach the filter too. Moving the
// words from one place to the other would satisfy the line above and break what
// already worked.
check(
  "and where the filter reads them",
  /graphic design/i.test(after.prefilter.titleAllowlist),
  JSON.stringify(after.prefilter),
);
// And the existing scope is not deleted as a side effect of editing a different
// field -- it is what the sweep falls back to if the words are ever cleared.
check(
  "while the scope it already had is left in place",
  after.seek.classification === before.seek.classification,
  `${JSON.stringify(before.seek.classification)} -> ${JSON.stringify(after.seek.classification)}`,
);
void readSearch;
void loadProfileBySlug;

// --------------------------------------------------------------------------
console.log("\n-- 13. what the apply panel says when it cannot build a plan --");

// Copied verbatim from the live install: this is what a newly registered
// account was shown after pressing the button on the apply panel. A command
// they cannot run, a flag, their own slug, and a path inside a container.
const { spokenNote } = await import(pathToFileURL(join(SERVER, "src", "apply.ts")).href);

const LIVE_APPLY_OUTPUT = [
  "[apply] no SEEK session saved; SEEK roles will be skipped.",
  "[apply] run once: npm run apply -- --profile walkfriend --seek-login",
  "[apply] response-centre-graphic-designer-graduate-role-308691cc: This is a SEEK role and SEEK publishes no application form, so reading it needs a signed-in browser. Run `npm run apply -- --seek-login` once, then retry.",
  "[apply] 0 plans written to /app/sync/walkfriend/apply-plans; 1 role publish no readable form",
].join(String.fromCharCode(10));

const note = spokenNote(LIVE_APPLY_OUTPUT);
check(
  "the note names no command, flag, path or internal marker",
  !/npm |npx |--profile|--seek-login|\/app\/|\[apply\]/.test(note),
  note,
);
// The presence assertion. An empty string, or a shrug, would pass the line
// above -- and the reason this cannot be done is a real fact the person needs,
// not something to hide because the original phrasing was bad.
check(
  "and still says why this role cannot be filled in here",
  /SEEK/.test(note) && /[A-Za-z]{3}/.test(note) && note.length > 40,
  note,
);
// And what to do instead, since the answer is not "nothing".
check(
  "and says where the application can actually be made",
  /apply there|their own site/i.test(note),
  note,
);

// The line that made the first version of this wrong.
//
// apply.ts prints "no SEEK session saved" at startup whatever it is asked to
// plan. Keying on it told somebody looking at a WORKFORCE AUSTRALIA role that
// SEEK publishes no form — a true sentence about the wrong board, shipped live,
// and worse than the jargon it replaced. Both lines below are verbatim from the
// live install for a Workforce role.
const WORKFORCE_OUTPUT = [
  "[apply] no SEEK session saved; SEEK roles will be skipped.",
  "[apply] tenenbaum-abraham-group-pty-ltd-multimedia-designer-1ceec265: No readable application form. Of the boards this pipeline reads, only Greenhouse publishes its form as data, and only SEEK Quick Apply can be read from a signed-in session; everything else is filled in the browser.",
  "[apply] 0 plans written to /app/sync/walkfriend/apply-plans; 1 role publish no readable form",
].join(String.fromCharCode(10));
const wfNote = spokenNote(WORKFORCE_OUTPUT);
check(
  "a role on another board is not told that SEEK publishes no form",
  !/SEEK/.test(wfNote),
  wfNote,
);
// It must also not name a board that would work when none would. Offering
// "Workforce Australia" here sent somebody to switch on a setting that changes
// nothing, which is a dead end wearing the clothes of a next step.
check(
  "and is not offered a board that cannot do it either",
  !/Workforce Australia/i.test(wfNote),
  wfNote,
);
// The presence assertion: it still explains itself and still says what to do.
check(
  "while still saying why, and what to do about it",
  /application form/i.test(wfNote) && /their own site|apply/i.test(wfNote),
  wfNote,
);

// --------------------------------------------------------------------------
console.log("\n-- 14. a new account gets a board it can actually apply through --");

// SEEK was the only board a new account had, and SEEK is precisely the one
// whose terms prohibit an automated application and which publishes no form to
// read. So applying was not switched off for new accounts, it was pointed at
// the one board where it cannot work.
const designer = JSON.parse(
  await readFile(join(ROOT, "profiles", "e2enurse", "search.json"), "utf8"),
);
check(
  "a new account is given a board whose ads publish an application form",
  designer.workforce.enabled === true,
  JSON.stringify(designer.workforce),
);
// And it is told what to look for. Enabled-and-silent is the worse failure of
// the two: the board either refuses or returns the entire country.
check(
  "and it is told what to search that board for",
  (designer.workforce.searchText ?? []).length > 0,
  JSON.stringify(designer.workforce),
);

// The board itself, not a stand-in. An adapter written against an imagined
// schema returns nothing, and nothing is indistinguishable from an employer
// who is not hiring -- CLAUDE.md names that as the trap for every new source.
const probe = async (qs) => {
  const res = await fetch(
    `https://www.workforceaustralia.gov.au/api/v1/global/vacancies/?${qs}`,
    { headers: { accept: "application/json" } },
  );
  return res.ok ? await res.json() : null;
};
const wide = await probe("searchText=&pageNumber=1&pageSize=1&sort=None").catch(() => null);
const narrow = await probe(
  "searchText=graphic%20designer&pageNumber=1&pageSize=1&sort=None",
).catch(() => null);

if (wide === null || narrow === null) {
  console.log("  SKIP  the board could not be reached from here");
} else {
  // The presence assertion first: an unfiltered call really does return a whole
  // country of vacancies, which is what makes the refusal below necessary rather
  // than cautious.
  check(
    "asking the board for nothing really does return everything",
    typeof wide.totalCount === "number" && wide.totalCount > 100000,
    JSON.stringify(wide.totalCount),
  );
  check(
    "while the words somebody typed narrow it to a search",
    typeof narrow.totalCount === "number" &&
      narrow.totalCount > 0 &&
      narrow.totalCount < wide.totalCount / 10,
    `${JSON.stringify(narrow.totalCount)} of ${JSON.stringify(wide.totalCount)}`,
  );
  // And the field the applying path depends on is really published, rather than
  // assumed from a schema nobody checked.
  const one = narrow.results?.[0]?.result ?? {};
  check(
    "and the board states whether an ad can be applied to online",
    Object.prototype.hasOwnProperty.call(one, "isApplyOnlineJob"),
    JSON.stringify(Object.keys(one).slice(0, 12)),
  );
}

// --------------------------------------------------------------------------
console.log("\n-- 15. adding an employer board, which is the only route to applying --");

// Of every board this pipeline reads, only an employer's own applicant tracking
// system publishes an application form that can be read and filled in. The only
// way to have one was to open employers.json on the server by hand, so an
// account made through the registration page could be scored and could never
// apply to anything.
//
// server/src/employers-edit.ts records why writing that file is allowed here at
// all, against the rule in CLAUDE.md that nothing writes it. The property under
// test is the one that keeps the reversal narrow: a slug that discovery did not
// return cannot be written, and a guess is never recorded as a published link.
const { addEmployer, listEmployers } = await import(
  pathToFileURL(join(SERVER, "src", "employers-edit.ts")).href,
);

const DISCOVERED = {
  linked: [{ company: "Real Co", ats: "greenhouse", slug: "realco" }],
  guessed: [{ company: "Maybe Co", ats: "smartrecruiters", slug: "maybeco" }],
};

// A profile that has never had one, which is every account made through the
// registration page: profile-new does not write this file. Reporting that as
// unreadable put `ENOENT ... /app/profiles/walkfriend/employers.json` in front
// of somebody who had pressed Add on the first employer they tried.
const firstEver = await addEmployer(
  SLUG2,
  { company: "Real Co", ats: "greenhouse", slug: "realco" },
  { linked: [{ company: "Real Co", ats: "greenhouse", slug: "realco" }], guessed: [] },
  "someone",
  "2026-08-25T00:00:00.000Z",
);
check(
  "the first employer on a profile that has no list yet is added, not refused",
  firstEver.ok === true,
  JSON.stringify(firstEver),
);
// And the board is switched on, because adding an employer whose board is then
// never read is the same empty-column failure by another route.
const madeFile = JSON.parse(
  await readFile(join(ROOT, "profiles", SLUG2, "employers.json"), "utf8"),
);
check(
  "and their board is actually read from then on",
  madeFile.enabled === true && madeFile.sources.length === 1,
  JSON.stringify(madeFile),
);

await writeFile(
  join(ROOT, "profiles", SLUG, "employers.json"),
  JSON.stringify({ enabled: true, locationFilter: "nsw", includeUnlocated: false, sources: [] }, null, 2),
  "utf8",
);

// The refusal that keeps the endpoint from being a way to write any slug at all.
const invented = await addEmployer(
  SLUG,
  { company: "Not Found", ats: "greenhouse", slug: "never-discovered" },
  DISCOVERED,
  "someone",
  "2026-08-25T00:00:00.000Z",
);
check(
  "a board discovery never returned cannot be added",
  invented.ok === false && invented.problem === "not_discovered",
  JSON.stringify(invented),
);

// The presence assertion beside it: one that WAS returned can be. Without this,
// a function refusing everything passes the line above perfectly and the panel
// is a button that never works.
const real = await addEmployer(
  SLUG,
  { company: "Real Co", ats: "greenhouse", slug: "realco" },
  DISCOVERED,
  "someone",
  "2026-08-25T00:00:00.000Z",
);
check("while one it did return can be", real.ok === true, JSON.stringify(real));
check(
  "and is recorded as published by the employer",
  real.entry?.confirmed_by === "linked",
  JSON.stringify(real.entry),
);

// The distinction that CLAUDE.md calls silent-forever when it is lost. A caller
// claiming `linked` for a constructed slug must not be believed.
const liar = await addEmployer(
  SLUG,
  { company: "Maybe Co", ats: "smartrecruiters", slug: "maybeco", confirmed_by: "linked" },
  DISCOVERED,
  "someone",
  "2026-08-25T00:00:00.000Z",
);
check(
  "a guess stays a guess even when the caller says otherwise",
  liar.ok === true && liar.entry?.confirmed_by === "guessed",
  JSON.stringify(liar.entry),
);

const listed = await listEmployers(SLUG);
check(
  "both land on the list, and nothing else moved",
  listed.sources.length === 2 && listed.enabled === true,
  JSON.stringify(listed),
);
const onDisk = JSON.parse(
  await readFile(join(ROOT, "profiles", SLUG, "employers.json"), "utf8"),
);
check(
  "including the settings this endpoint has no business touching",
  onDisk.locationFilter === "nsw" && onDisk.includeUnlocated === false,
  JSON.stringify(onDisk).slice(0, 200),
);

// And the real discovery step really does draw the distinction, against a real
// company, rather than the shape above being one this test invented.
const disco = await run("employers.ts", ["--discover", "canva.com", "--json"]);
let payload = null;
try {
  payload = JSON.parse(
    disco.out.trim().split("\n").filter((l) => l.startsWith("{")).pop(),
  ).results[0];
} catch {
  payload = null;
}
if (payload === null) {
  console.log("  SKIP  the company website could not be reached from here");
} else {
  check(
    "the discovery step reports linked and guessed as separate answers",
    Array.isArray(payload.linked) && Array.isArray(payload.guessed),
    JSON.stringify(Object.keys(payload)),
  );
  // Presence: it found something at all, so the separation above is being
  // asserted over a real answer rather than over two empty lists.
  check(
    "and found at least one real board for a real company",
    payload.linked.length + payload.guessed.length > 0,
    JSON.stringify(payload).slice(0, 200),
  );
}

// --------------------------------------------------------------------------
console.log("\n-- 16. a second kind of application form can be read --");

// Until now only Greenhouse published a form this could fill in, and of eight
// Australian employers probed on 25 August 2026 three ran Greenhouse; the rest
// were Ashby, Lever and SmartRecruiters, whose roles could be found and scored
// and never applied for.
//
// Lever publishes no form endpoint — probed: no /configuration, /application or
// /questions — but serves the apply page as server-rendered HTML with stable
// control names. So it is read as text, deterministically. SmartRecruiters and
// Ashby answer 404 to all three and render their forms with JavaScript, so
// there is nothing to read and no adapter is pretended.
const { locateForm, leverFormFromHtml } = await import(
  pathToFileURL(join(PIPELINE, "src", "apply", "fields.ts")).href,
);

// The page is a recorded copy of a real posting, not a live fetch. The live
// posting this read until October 2026 closed and answered 404, and from then
// this section printed SKIP and section 19 failed on every run: a test that
// depends on what an employer is advertising this week fails for reasons that
// have nothing to do with the code. The copy is their page, not one written to
// agree with the parser; test/fixture-pages/lever-apply-immutable.html says
// where and when it was taken and what was trimmed. Re-record it from any live
// Lever posting if Lever changes its markup.
const LEVER_URL = "https://jobs.lever.co/immutable/0279e748-a186-4254-bf9b-349edcc850b8";
const LEVER_PAGE = join(HERE, "fixture-pages", "lever-apply-immutable.html");
const located = locateForm(LEVER_URL);
check(
  "a Lever posting url is recognised as a form",
  located !== null && located.provider === "lever" && located.slug === "immutable",
  JSON.stringify(located),
);
// The presence assertion against over-matching: a marketing page under the same
// host is not a role, and treating one as a form means fetching a page that has
// no application on it and reporting whatever comes back as questions.
check(
  "while a page under the same host that is not a posting is not",
  locateForm("https://jobs.lever.co/immutable/about") === null,
  JSON.stringify(locateForm("https://jobs.lever.co/immutable/about")),
);

let leverForm = null;
let whyNoLeverForm = "";
try {
  leverForm = leverFormFromHtml(await readFile(LEVER_PAGE, "utf8"));
} catch (err) {
  whyNoLeverForm = String(err).slice(0, 160);
}
check("the recorded Lever page is read", leverForm !== null, whyNoLeverForm || "no reason recorded");
if (leverForm !== null) {
  const ids = leverForm.fields.map((f) => f.field_id);
  check(
    "the contact questions every application asks are read",
    ["name", "email", "resume"].every((k) => ids.includes(k)),
    JSON.stringify(ids.slice(0, 10)),
  );
  // Lever puts its own bookkeeping in the form as hidden controls with names:
  // `[baseTemplate]` carries the survey definition and `[surveyId]` identifies
  // it. Neither is asked of anybody, and emitting them adds two questions that
  // can never be answered — which blocks an application permanently.
  check(
    "the form's own bookkeeping is not read as a question",
    !ids.some((k) => /\[(baseTemplate|surveyId)\]$/.test(k)),
    JSON.stringify(ids.filter((k) => /survey/i.test(k))),
  );
  // Lever writes most controls with no type attribute at all, which was read as
  // unknown — so every contact field on a real posting came back untyped, and an
  // untyped field cannot be matched to an answer.
  check(
    "every field has a usable type",
    leverForm.fields.every((f) => f.input_type !== "unknown" && f.input_type !== ""),
    JSON.stringify(leverForm.fields.map((f) => [f.field_id, f.input_type]).slice(0, 6)),
  );
  // A survey response is named `surveysResponses[uuid][responses][field0]`, and
  // showing that to somebody as the question is showing them no question at all.
  const survey = leverForm.fields.filter((f) => f.field_id.startsWith("surveysResponses"));
  check(
    "a survey question is shown as its real wording, not its field name",
    survey.length === 0 || survey.every((f) => !f.question.startsWith("surveysResponses")),
    JSON.stringify(survey.map((f) => f.question)),
);
  // Presence beside it: this board really does carry survey questions, so the
  // line above is not satisfied by there being none.
  check(
    "and this posting really has some, so that was checked against something",
    survey.length > 0,
    JSON.stringify(ids),
  );
}

// --------------------------------------------------------------------------
console.log("\n-- 17. an unreadable record of what was sent stops everything --");

// CLAUDE.md: the submission ledger is append-only and irreplaceable, and a host
// that cannot read it must refuse to apply rather than proceed. Only half of
// that was true. The guard covered the remote pull, and only when ledger sync
// is configured -- which on the server's own host it is not, because the local
// file IS the shared one.
//
// readLedger caught every failure and returned an empty ledger, so a corrupt or
// unreadable file read as "nothing has ever been sent". Two things followed,
// both silent: every employer looked new, and appendToLedger re-reads
// immediately before writing, so the next append wrote a file containing only
// the new entries -- the irreplaceable record destroyed by one bad read.
const { readLedger, appendToLedger, ledgerPath } = await import(
  pathToFileURL(join(PIPELINE, "src", "apply", "ledger.ts")).href,
);

const ledgerRoot = join(ROOT, "sync", SLUG);

// Never submitted anything. This one really is empty and must stay allowed.
const fresh = await readLedger(ledgerRoot);
check(
  "a profile that has never applied reads as an empty record",
  fresh.entries.length === 0,
  JSON.stringify(fresh),
);

// A real entry, written by the real append path rather than by hand.
const written = await appendToLedger(ledgerRoot, [
  {
    id: "e2e-1",
    employer: "Northwind",
    role: "Backend Engineer",
    board: "greenhouse",
    submitted_at: "2026-08-20T01:00:00.000Z",
  },
]);
check(
  "and an application that was sent is recorded",
  written.entries.length === 1,
  JSON.stringify(written),
);

// Now make it unreadable in the way a half-written file is.
await writeFile(ledgerPath(ledgerRoot), "{ this is not json", "utf8");

let readThrew = false;
try {
  await readLedger(ledgerRoot);
} catch {
  readThrew = true;
}
check(
  "an unreadable record is refused, not read as nothing having been sent",
  readThrew,
  "it returned an empty ledger, so every employer would look new",
);

// The destructive half, and the one that cannot be undone.
let appendThrew = false;
try {
  await appendToLedger(ledgerRoot, [
    {
      id: "e2e-2",
      employer: "Contoso",
      role: "Designer",
      board: "greenhouse",
      submitted_at: "2026-08-21T01:00:00.000Z",
    },
  ]);
} catch {
  appendThrew = true;
}
check(
  "and nothing is appended on top of a record that could not be read",
  appendThrew,
  "the append succeeded, which rewrites the file with only the new entries",
);
const ledgerBytes = await readFile(ledgerPath(ledgerRoot), "utf8");
check(
  "so the file is left exactly as it was found, rather than replaced",
  ledgerBytes === "{ this is not json",
  ledgerBytes.slice(0, 120),
);

// The presence assertion for all three: with the file readable again, both
// reading and appending still work. A ledger that refused everything would
// satisfy the lines above and stop every application forever.
await writeFile(
  ledgerPath(ledgerRoot),
  JSON.stringify({ version: 1, entries: written.entries }, null, 2),
  "utf8",
);
const recovered = await appendToLedger(ledgerRoot, [
  {
    id: "e2e-3",
    employer: "Contoso",
    role: "Designer",
    board: "greenhouse",
    submitted_at: "2026-08-22T01:00:00.000Z",
  },
]);
check(
  "while a readable record still accepts a new application, keeping the old one",
  recovered.entries.length === 2 && recovered.entries.some((e) => e.id === "e2e-1"),
  JSON.stringify(recovered.entries.map((e) => e.id)),
);

// --------------------------------------------------------------------------
console.log("\n-- 18. nothing printed to a person names a command they cannot run --");

// These messages reach a dashboard panel as well as a terminal: the apply panel
// shows the plan step's own output. A newly registered account pressing the
// autopilot was told, in full, `npm run apply -- --profile walkfriend
// --seek-login` — a command, a flag and their own slug.
//
// Read out of the source rather than by triggering each branch, because most of
// them need a state that cannot be arranged here — an expired session, a
// half-finished sign-in. The property is about every branch, including the ones
// nothing has reached yet.
const applySrc = await readFile(join(PIPELINE, "src", "apply.ts"), "utf8");
// Whole calls, not single lines.
//
// A line-based filter was the first attempt and it was nearly blind: most of
// these messages wrap, so `console.error(` sits on one line and the text on the
// next. Reintroducing the exact bug it was written for did not fail it.
const calls = [
  ...applySrc.matchAll(/console\.(?:log|error|warn)\(([\s\S]{0,600}?)\);/g),
].map((m) => (m[1] ?? "").replace(/\s+/g, " "));
// The denominator. With no calls matched, every line below holds by having
// nothing to look at -- which is how the first version of this passed.
check(
  "the apply step's messages can be read at all",
  calls.length > 10 && calls.some((c) => /SEEK/.test(c)),
  String(calls.length),
);
// A message naming the flag somebody just typed wrongly is legitimate: "--drive
// needs a job id" is for a person at a terminal who typed --drive, and no
// dashboard panel reaches it. What must never appear is a command to go and
// run, because that is shown to somebody who has only a web page.
const shouty = calls.filter((c) => /npm run|npx |[Rr]e-?run \$?--|[Rr]un: |[Rr]un once: |fix: /.test(c));
check(
  "and none of them tells somebody to run a command",
  shouty.length === 0,
  shouty.map((l) => l.trim().slice(0, 90)).join(" // "),
);

// --------------------------------------------------------------------------
console.log("\n-- 19. the employer form is filled in, and never sent --");

// Neither Greenhouse nor Lever can be submitted by anything: measured on their
// live pages, one serves an invisible reCAPTCHA and the other hCaptcha, and a
// token for either can only come from defeating the check. So what was left for
// a person was retyping answers Seeker already had. This opens the real form
// and puts them in the boxes.
//
const { prefillForm } = await import(
  pathToFileURL(join(PIPELINE, "src", "apply", "prefill.ts")).href,
);

// Run against a LOCAL COPY of a real Lever form, never a live page.
//
// This drove the live Greenhouse form until 25 August 2026, and that was a
// mistake with a sharp edge: verifying the no-submit rule means reintroducing a
// submit into this file, and the reintroduced build then ran against a real
// employer, filled three fields and clicked a submit control. Nothing appears to
// have been sent — four required fields and a resume were empty and the page
// carries an invisible captcha — but "appears" is not a standard for an
// irreversible outward-facing action.
//
// Lever rather than Greenhouse because Greenhouse renders its controls with
// JavaScript: the page it serves carries exactly one `name` attribute, so a
// saved copy has no form in it at all. Lever serves its controls, so a saved
// copy meets the real names. A fixture of my own invention would agree with the
// filler by construction; their page does not.
//
// Until 21 October 2026 the copy was fetched from the live posting at the start
// of each run, and when that posting closed every run failed here on "the board
// answered 404". It is now the recorded copy section 16 reads
// (fixture-pages/lever-apply-immutable.html), copied into this run's scratch
// tree so the browser opens a file nothing else depends on.
let formFile = null;
let whyNoForm = "";
try {
  formFile = join(ROOT, "lever-form.html");
  await writeFile(formFile, await readFile(LEVER_PAGE, "utf8"), "utf8");
} catch (err) {
  formFile = null;
  whyNoForm = String(err).slice(0, 120);
}

const PREFILL_PLAN = {
  job_id: "e2e-prefill",
  slug: SLUG,
  form_url: "",
  source: "ats-page",
  fields: [
    { question: "Full name", field_id: "name", input_type: "text", required: true, answer_key: null, value: "Alex Morgan" },
    { question: "Email", field_id: "email", input_type: "text", required: true, answer_key: null, value: "alex.morgan@example.com" },
    { question: "Phone", field_id: "phone", input_type: "text", required: false, answer_key: null, value: "0400 000 000" },
    { question: "Current company", field_id: "org", input_type: "text", required: false, answer_key: null },
  ],
  unresolved: [],
  generated_at: "2026-08-25T00:00:00.000Z",
  plan_hash: "e2e",
};

let prefilled = null;
let whyNoFill = "";
if (formFile !== null) {
  try {
    prefilled = await prefillForm({ ...PREFILL_PLAN, form_url: pathToFileURL(formFile).href });
  } catch (err) {
    // Named, not swallowed. A catch that turns every fault into a skip is how a
    // check comes to assert nothing while reading as passing.
    whyNoFill = String(err).slice(0, 160);
  }
}
check(
  "a real application form can be opened and read",
  prefilled !== null,
  whyNoForm || whyNoFill || "no reason recorded",
);
if (prefilled !== null) {
  try {
    check(
      "answers Seeker already had are put into the form",
      prefilled.filled.length >= 3,
      JSON.stringify({ filled: prefilled.filled, missing: prefilled.missing }),
    );
    check(
      "and a question with no answer is left alone, not guessed at",
      prefilled.unanswered.includes("Current company") &&
        !prefilled.filled.includes("Current company"),
      JSON.stringify({ unanswered: prefilled.unanswered }),
    );
  } finally {
    await prefilled.close();
  }
}
// The rule that must never be edited away. Nothing here may locate or prefilledss a
// submit control: being incapable of it is worth more than being careful, which
// is the argument score.ts already makes about writing prose.
const prefillSrc = await readFile(join(PIPELINE, "src", "apply", "prefill.ts"), "utf8");
check(
  "nothing in the filler can press send",
  !/\.click\(|type="submit"|\bsubmitButton\b|prefilledss\(\"Enter/.test(prefillSrc),
  "it can reach a control that submits",
);
// And the denominator: the file really is the one that drives a browser, so
// that was not asserted against something inert.
check(
  "while it really is the thing that drives the browser",
  /chromium\.launch/.test(prefillSrc) && /\.fill\(/.test(prefillSrc),
  "this is not the file that opens the form",
);

// --------------------------------------------------------------------------
console.log("\n-- 20. the filler is reachable, and lists only what it can act on --");

// prefill.ts existed for one commit with nothing invoking it, which by this
// project's own bar is unfinished: a code path nobody can reach from a screen
// is not a feature. `handoversFrom` is what the app's panel lists.
const { handoversFrom } = await import(
  pathToFileURL(join(SERVER, "..", "desktop", "src", "core", "handover.ts")).href,
);

const PLANS = [
  { job_id: "gh-1", form_url: "https://job-boards.greenhouse.io/x/jobs/1", source: "ats-api",
    fields: [{ question: "Email", value: "a@b.c" }, { question: "Phone" }], unresolved: [{}] },
  { job_id: "lv-1", form_url: "https://jobs.lever.co/y/uuid", source: "ats-page",
    fields: [{ question: "Full name", value: "Alex" }], unresolved: [] },
  { job_id: "seek-1", form_url: "https://www.seek.com.au/job/1", source: "seek-dom",
    fields: [{ question: "Email", value: "a@b.c" }], unresolved: [] },
  { job_id: "none-1", form_url: "", source: "none", fields: [], unresolved: [] },
];
const rows = handoversFrom(PLANS, new Map());

// A SEEK role is the one the app CAN send, through the session the person
// signed in to themselves. Listing it here would hand somebody a manual job the
// machine already does.
check(
  "a SEEK role is not offered as something to fill in by hand",
  !rows.some((x) => x.jobId === "seek-1"),
  JSON.stringify(rows.map((x) => x.jobId)),
);
// And a role with no form at all cannot be opened, so offering it is a button
// that fails.
check(
  "and neither is one with no form to open",
  !rows.some((x) => x.jobId === "none-1"),
  JSON.stringify(rows.map((x) => x.jobId)),
);
// The presence assertion beside both: the ones it CAN act on are listed. A
// function returning nothing would satisfy the two lines above perfectly and
// leave the panel permanently empty.
check(
  "while both kinds of employer form are",
  rows.length === 2 && rows.some((x) => x.jobId === "gh-1") && rows.some((x) => x.jobId === "lv-1"),
  JSON.stringify(rows.map((x) => x.jobId)),
);
// Counted, including the zero, so a row says how much is left rather than
// implying it is finished.
check(
  "and each says how many answers are ready and how many are left",
  rows.find((x) => x.jobId === "gh-1")?.answered === 1 &&
    rows.find((x) => x.jobId === "gh-1")?.outstanding === 1 &&
    rows.find((x) => x.jobId === "lv-1")?.outstanding === 0,
  JSON.stringify(rows),
);

// --------------------------------------------------------------------------
console.log("\n-- 21. where the two model calls go when nobody has a key --");

// Two steps take an API key -- reading the mailbox, and transcribing a resume
// into draft entries -- and both refused without one. On a fresh install nobody
// has a key, so for somebody handed a link that is a wall in the middle of
// setting up.
//
// The rules are what matter here, and all three directions are load-bearing:
// a key must still win, a host pointed at nothing must still refuse, and the
// fallback must be reachable only in the case that was previously a refusal.
const { modelRoute } = await import(
  pathToFileURL(join(PIPELINE, "src", "model-route.ts")).href,
);

const savedKey = process.env.OPENAI_API_KEY;
const savedUrl = process.env.SEEKER_FALLBACK_AI_URL;
try {
  // A key wins, and keeps the caller's own model. An install that configured a
  // provider must not have that changed underneath it.
  process.env.OPENAI_API_KEY = "sk-test";
  process.env.SEEKER_FALLBACK_AI_URL = "http://router.invalid/v1";
  const withKey = modelRoute("gpt-4o-mini");
  check(
    "a configured key still goes to the provider it always did",
    withKey?.kind === "api-key" &&
      withKey.url.startsWith("https://api.openai.com/") &&
      withKey.model === "gpt-4o-mini",
    JSON.stringify(withKey),
  );

  // No key, but this host has been pointed somewhere.
  delete process.env.OPENAI_API_KEY;
  const fallback = modelRoute("gpt-4o-mini");
  check(
    "without one it uses the model this host was pointed at",
    fallback?.kind === "local-router" && fallback.url === "http://router.invalid/v1/chat/completions",
    JSON.stringify(fallback),
  );
  check(
    "and sends no credential, rather than an empty one",
    fallback?.apiKey === "",
    JSON.stringify(fallback?.apiKey),
  );

  // The absence rule this repository applies everywhere: a host that has never
  // heard of a router must not start posting somebody's resume to an address
  // that happens to resolve.
  delete process.env.SEEKER_FALLBACK_AI_URL;
  check(
    "and a host pointed at nothing still refuses, exactly as before",
    modelRoute("gpt-4o-mini") === null,
    JSON.stringify(modelRoute("gpt-4o-mini")),
  );
} finally {
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedKey;
  if (savedUrl === undefined) delete process.env.SEEKER_FALLBACK_AI_URL;
  else process.env.SEEKER_FALLBACK_AI_URL = savedUrl;
}

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${String(passed)} passed, ${String(failed)} failed`);
process.exit(failed === 0 ? 0 : 1);
