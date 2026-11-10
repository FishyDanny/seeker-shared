// The one place in this repository that writes a RawAd it did not gather itself.
//
// CLAUDE.md calls accepting a snippet here "the worst failure available in this
// pipeline because nothing downstream catches it" -- it satisfies the schema,
// passes validate.ts, earns a fitness_score, and produces a tailored resume and
// a cover letter about a paragraph of marketing copy. So this suite is mostly
// about what must NOT land.
//
// Which makes it the vacuous shape in its purest form: "a snippet is refused" is
// satisfied completely by a script that refuses everything, and a worker whose
// every ad is silently rejected looks exactly like a night with nothing
// advertised. So a real ad is asserted to land in the same run as every refusal,
// and the counts are compared against the number submitted.
//
// The refused fixtures are not invented. The 109-character one is a real body
// out of danny's store -- a Jora scrape that captured the agency's boilerplate
// instead of the advertisement, which was scored and tailored for, and which is
// the reason the floor exists at all.

import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PIPELINE = join(HERE, "..");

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

const ROOT = await mkdtemp(join(tmpdir(), "seeker-writeraw-"));
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "sync", "tester"), { recursive: true });
await writeFile(join(ROOT, "profiles", "tester", "USER.md"), "# Tester\n", "utf8");
await writeFile(
  join(ROOT, "profiles", "tester", "search.json"),
  JSON.stringify({ name: "Tester", prefilter: { discipline: "x", titleAllowlist: "(engineer)" } }),
  "utf8",
);
await mkdir(join(ROOT, "config"), { recursive: true });

/** A body long enough and ordinary enough to be a real advertisement. */
const REAL_BODY =
  "About the role\n\nWe are looking for a software engineer to join our platform team. " +
  "You will work across our API, our data pipelines and the internal tools the rest of the " +
  "business runs on. This is a hands-on role with real ownership.\n\n" +
  "What you will do\n\n" +
  "Design, build and operate services in TypeScript and Go. Take part in on-call. " +
  "Work with product to shape what gets built rather than only how. Review code and " +
  "mentor the two graduates who joined this year.\n\n".repeat(12) +
  "What we offer\n\nFlexible hours, a genuine hybrid arrangement, and a training budget.\n";

function ad(overrides) {
  return {
    id: "acme-software-engineer-1",
    source: "seek",
    job_title: "Software Engineer",
    company: "Acme",
    url: "https://www.seek.com.au/job/1",
    body: REAL_BODY,
    ...overrides,
  };
}

function run(batch) {
  return new Promise(async (resolve) => {
    const dir = await mkdtemp(join(tmpdir(), "seeker-batch-"));
    const path = join(dir, "batch.json");
    await writeFile(path, JSON.stringify(batch), "utf8");
    const child = spawn(
      process.platform === "win32" ? "npx.cmd" : "npx",
      ["tsx", join("src", "write-raw.ts"), "--profile", "tester", path],
      { cwd: PIPELINE, env: { ...process.env, SEEKER_ROOT: ROOT }, shell: process.platform === "win32" },
    );
    let out = "";
    child.stdout.on("data", (c) => (out += c.toString()));
    child.stderr.on("data", (c) => (out += c.toString()));
    child.on("close", (code) => resolve({ code, out }));
  });
}

async function rawFiles() {
  try {
    return (await readdir(join(ROOT, "sync", "tester", "raw"))).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
}

// --------------------------------------------------------------------------
console.log("\n-- a real ad lands, asserted first --");

let r = await run([ad({})]);
check("an ordinary ad is accepted", /1 submitted, 1 written, 0 refused/.test(r.out), r.out.slice(-300));
check("and the file is actually on disk", (await rawFiles()).includes("acme-software-engineer-1.json"), (await rawFiles()).join(", "));

const landed = JSON.parse(await readFile(join(ROOT, "sync", "tester", "raw", "acme-software-engineer-1.json"), "utf8"));
check("the body survived intact", landed.body === REAL_BODY);
check("a body_hash was computed", typeof landed.body_hash === "string" && landed.body_hash.length === 64, landed.body_hash);
check("scraped_at was stamped", typeof landed.scraped_at === "string" && landed.scraped_at.endsWith("Z"), landed.scraped_at);

// --------------------------------------------------------------------------
console.log("\n-- what a client cannot assert --");

r = await run([ad({ id: "hash-liar", body_hash: "0".repeat(64), scraped_at: "1999-01-01T00:00:00.000Z" })]);
const liar = JSON.parse(await readFile(join(ROOT, "sync", "tester", "raw", "hash-liar.json"), "utf8"));
check(
  "a supplied body_hash is replaced with the real one",
  liar.body_hash !== "0".repeat(64) && liar.body_hash.length === 64,
  liar.body_hash,
);
check(
  "a supplied scraped_at is replaced with now",
  !liar.scraped_at.startsWith("1999"),
  liar.scraped_at,
);

// --------------------------------------------------------------------------
console.log("\n-- the snippets, which are the whole point --");

// Real, out of danny's store. A Jora scrape that took the agency's boilerplate.
const BOILERPLATE =
  "Our team of recruitment revolutionaries are on a mission to connect exceptional people with great businesses.";

const SNIPPETS = [
  ["the real 109-character boilerplate from the store", BOILERPLATE],
  ["an Adzuna body at exactly 500 characters", "a".repeat(500)],
  ["a body ending in an ellipsis", `${"Some genuine sounding advertisement copy. ".repeat(40)}…`],
  ["a body ending in three dots", `${"Some genuine sounding advertisement copy. ".repeat(40)}...`],
  ["a body ending in a link-out phrase", `${"Some genuine sounding advertisement copy. ".repeat(40)} Read more`],
  ["an empty body", "   "],
];

for (const [label, body] of SNIPPETS) {
  const res = await run([ad({ id: "snippet-under-test", body })]);
  check(`${label} is refused`, /0 written, 1 refused/.test(res.out), res.out.slice(-260));
  check(
    `  and the refusal says why, not just that`,
    /REFUSED snippet-under-test.*: .{12,}/.test(res.out),
    res.out.slice(-260),
  );
  check(
    `  and nothing was written for it`,
    !(await rawFiles()).includes("snippet-under-test.json"),
  );
}

// --------------------------------------------------------------------------
console.log("\n-- structural refusals --");

for (const [label, over] of [
  ["a made-up source", { id: "bad-source", source: "indeed" }],
  ["no source at all", { id: "no-source", source: undefined }],
  ["an id that would escape the directory", { id: "../../etc/passwd" }],
  ["no job title", { id: "no-title", job_title: "" }],
  ["no company", { id: "no-company", company: "" }],
  ["a url that is not http", { id: "bad-url", url: "javascript:alert(1)" }],
]) {
  const res = await run([ad(over)]);
  check(`${label} is refused`, /0 written, 1 refused/.test(res.out), res.out.slice(-260));
}

// --------------------------------------------------------------------------
console.log("\n-- a mixed batch keeps the good ads --");
//
// The difference from an evaluation batch, and the reason it is worth asserting:
// a night's scraping covers several boards, and one employer publishing a
// truncated body is not a reason to discard the other hundred and forty.

r = await run([
  ad({ id: "mixed-good-one" }),
  ad({ id: "mixed-bad", body: BOILERPLATE }),
  ad({ id: "mixed-good-two" }),
]);
check("three submitted, two written, one refused", /3 submitted, 2 written, 1 refused/.test(r.out), r.out.slice(-300));
const after = await rawFiles();
check("both good ads landed", after.includes("mixed-good-one.json") && after.includes("mixed-good-two.json"), after.join(", "));
check("the bad one did not", !after.includes("mixed-bad.json"));

// --------------------------------------------------------------------------
console.log("\n-- an ad already held keeps the day it was first seen --");

{
  const path = join(ROOT, "sync", "tester", "raw", "acme-software-engineer-1.json");
  const before = JSON.parse(await readFile(path, "utf8"));
  r = await run([ad({})]);
  check("a second push of the same ad is counted as known", /0 written, 0 refused, 1 already known/.test(r.out), r.out.slice(-300));
  check("and is not a failure", r.code === 0, `exit ${String(r.code)}`);
  const again = JSON.parse(await readFile(path, "utf8"));
  check("scraped_at did not move", again.scraped_at === before.scraped_at, `${before.scraped_at} -> ${again.scraped_at}`);
  r = await run([ad({}), ad({ id: "brand-new-one" })]);
  check("a new ad beside a known one still lands", /2 submitted, 1 written, 0 refused, 1 already known/.test(r.out), r.out.slice(-300));
}

// --------------------------------------------------------------------------
console.log("\n-- a batch where nothing landed is not a success --");

r = await run([ad({ id: "all-bad", body: BOILERPLATE })]);
check("it exits non-zero", r.code !== 0, `exit ${String(r.code)}`);

r = await run([ad({ id: "fine-again" })]);
check("and a good batch exits zero, so that is not just always failing", r.code === 0, `exit ${String(r.code)}`);

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
