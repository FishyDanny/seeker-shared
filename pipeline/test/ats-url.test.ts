// Turning an advertisement's URL back into the board it was read from.
//
// This is the one place in the repository that derives an ATS slug rather than
// taking one from the operator, and the distinction is worth asserting rather
// than only arguing: every URL below came out of a board Seeker already read
// using a slug the operator already confirmed, so this is a record of where an
// ad was found rather than a guess about where one might be.
//
// The reason it exists: the whole `employer` intake tier is invisible to the
// liveness DOM check, because Workday and Ashby render on the client and leave
// `innerText` empty. Measured across the roles with a stale artefact on
// 20 August 2026 — 49 of 140 unreadable, 38 Workday and 11 Ashby.

import { atsFromUrl, normaliseTitle } from "../src/extract/ats-url.js";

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

console.log("\nReading a board out of an advertisement's URL\n");

// --- the two that produced the finding ---------------------------------------
{
  // Verbatim from sync/danny/raw. Note it is truncated before the requisition
  // id, which is exactly why the liveness match is by title and not by URL.
  const workday = atsFromUrl(
    "https://cba.wd3.myworkdayjobs.com/CommBank_Careers/job/Sydney-CBD-Area",
  );
  check(
    "a Workday url yields host/site, which is the slug its adapter takes",
    workday?.provider === "workday" &&
      workday.slug === "cba.wd3.myworkdayjobs.com/CommBank_Careers",
    JSON.stringify(workday),
  );

  const ashby = atsFromUrl("https://jobs.ashbyhq.com/canva/abc-123");
  check(
    "an Ashby url yields the organisation",
    ashby?.provider === "ashby" && ashby.slug === "canva",
    JSON.stringify(ashby),
  );
}

// --- the others the repository has adapters for -------------------------------
{
  const cases: Array<[string, string, string]> = [
    ["https://boards.greenhouse.io/someorg/jobs/456", "greenhouse", "someorg"],
    ["https://job-boards.greenhouse.io/someorg/jobs/456", "greenhouse", "someorg"],
    ["https://jobs.lever.co/someorg/uuid", "lever", "someorg"],
    ["https://careers.smartrecruiters.com/SomeOrg/744000", "smartrecruiters", "SomeOrg"],
  ];
  for (const [url, provider, slug] of cases) {
    const got = atsFromUrl(url);
    check(
      `${provider} is recognised`,
      got?.provider === provider && got.slug === slug,
      `${url} -> ${JSON.stringify(got)}`,
    );
  }
}

// --- what must NOT be recognised ---------------------------------------------
//
// The presence assertions above are what stop these being vacuous: a function
// that returned null for everything would pass every line here and nothing else.
{
  check("a SEEK url is not a board this can list", atsFromUrl("https://www.seek.com.au/job/1") === null);
  check("nor is Jora", atsFromUrl("https://au.jora.com/job/x-123") === null);
  check(
    "nor is Workable, which has its own path and must not be caught here",
    atsFromUrl("https://jobs.workable.com/view/abc/x") === null,
  );
  check("a string that is not a url yields nothing", atsFromUrl("not a url") === null);
  check("and an empty one does too", atsFromUrl("") === null);
  check(
    "a recognised host with no path segment yields nothing rather than a bare slug",
    atsFromUrl("https://jobs.ashbyhq.com/") === null,
  );
  check(
    "and a Workday host with no site segment does the same",
    atsFromUrl("https://cba.wd3.myworkdayjobs.com/") === null,
  );
}

// --- title matching -----------------------------------------------------------
//
// Deliberately loose. Both strings come from the same board at different times,
// and the failure that matters is a false MISS, which reads as a role having
// closed. A false match reads as still open, which costs a wasted look.
{
  check(
    "case and punctuation do not separate the same role",
    normaliseTitle("Senior Software Engineer - AI Powered Engineering") ===
      normaliseTitle("senior software engineer   ai powered engineering"),
  );
  check(
    "an en dash and a hyphen are the same",
    normaliseTitle("Principal Data Scientist – Financial Crime") ===
      normaliseTitle("Principal Data Scientist - Financial Crime"),
  );
  check(
    "but two genuinely different roles stay different",
    normaliseTitle("Senior Software Engineer") !== normaliseTitle("Staff Software Engineer"),
  );
  check("and nothing normalises to nothing", normaliseTitle("   ") === "");
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
