// Duplicate detection, against the shapes that actually occur.
//
//   cd pipeline && npx tsx test/dedupe.test.ts
//
// Every case here was found in the corpus of 2188 scraped ads before it was
// written down. A duplicate rule tested against invented input is a rule that
// agrees with whoever invented the input.

import { findDuplicates } from "../src/dedupe.js";
import type { RawAd } from "../src/types.js";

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

let seq = 0;
function ad(company: string, title: string, body: string, hash?: string): RawAd {
  seq += 1;
  return {
    id: `ad-${seq}`,
    source: "seek",
    job_title: title,
    company,
    location: "Sydney NSW",
    url: `https://example.com/${seq}`,
    body,
    body_hash: hash ?? `hash-of-${body.length}-${body.slice(0, 12)}`,
    scraped_at: new Date(Date.UTC(2026, 7, 1 + seq)).toISOString(),
  } as RawAd;
}

/** Every id in the same group as `id`, including it. */
function groupOf(groups: ReturnType<typeof findDuplicates>, id: string): string[] {
  for (const g of groups) {
    const ids = [g.primary, ...g.copies];
    if (ids.includes(id)) return ids;
  }
  return [id];
}

console.log("\nduplicate detection\n");

const LONG =
  "We are looking for a graduate software engineer to join our platform team. " +
  "You will work in TypeScript and Go across services that move real freight. " +
  "You will be paired with a senior engineer for the first six months.";

// --- suffix variants of one employer --------------------------------------
// "ELMO Software" and "ELMO Software Limited" in the corpus. Plain
// normalisation treated these as two employers.
{
  const ads = [
    ad("ELMO Software", "Senior Software Engineer", LONG),
    ad("ELMO Software Limited", "Senior Software Engineer", LONG),
  ];
  const groups = findDuplicates(ads);
  check(
    "a company suffix does not make a second employer",
    groupOf(groups, ads[0].id).length === 2,
    JSON.stringify(groups),
  );
}

// "JobAdder" and "JobAdder Pty Ltd", six copies in the corpus.
{
  const ads = [
    ad("JobAdder", "Software Engineer", LONG),
    ad("JobAdder Pty Ltd", "Software Engineer", LONG),
    ad("JobAdder Pty Ltd", "Software Engineer", LONG),
  ];
  const groups = findDuplicates(ads);
  check("three copies across two spellings become one group", groupOf(groups, ads[0].id).length === 3);
}

// --- the same ad under two employer names ---------------------------------
// "Dematic" and "KION Group" posted byte-identical bodies. No amount of
// suffix-stripping relates those names; the bytes do.
{
  const shared = "identical-body-hash";
  const ads = [
    ad("Dematic", "Graduate Software Engineer", LONG, shared),
    ad("KION Group", "Graduate Software Engineer", LONG, shared),
  ];
  const groups = findDuplicates(ads);
  check(
    "identical body text groups two unrelated employer names",
    groupOf(groups, ads[0].id).length === 2,
    JSON.stringify(groups),
  );
}

// A board's own label is not an employer, and cannot be normalised into one.
{
  const shared = "westpac-program-body";
  const ads = [
    ad("SEEK Grad", "2027 Technology Engineering Graduate Program", LONG, shared),
    ad("Westpac Bank", "2027 Technology Engineering Graduate Program", LONG, shared),
  ];
  const groups = findDuplicates(ads);
  check("a board label and the real employer group on the body", groupOf(groups, ads[0].id).length === 2);
}

// --- what must stay apart --------------------------------------------------

{
  const ads = [
    ad("Acme", "Software Engineer", LONG),
    ad("Acme", "Senior Software Engineer", LONG),
  ];
  const groups = findDuplicates(ads);
  check(
    "seniority is not collapsed: Engineer and Senior Engineer stay apart",
    groupOf(groups, ads[0].id).length === 1,
    JSON.stringify(groups),
  );
}

{
  const ads = [
    ad("Acme", "Software Engineer", "Build our billing service in Go. Five years of experience."),
    ad("Acme", "Software Engineer", "Maintain a React front end. Graduate welcome, no experience needed."),
  ];
  const groups = findDuplicates(ads);
  check(
    "one title, two genuinely different roles, stay apart",
    groupOf(groups, ads[0].id).length === 1,
    JSON.stringify(groups),
  );
}

{
  // Different bodies on purpose: this is testing the COMPANY key, and giving
  // them the same body would group them by the body path and prove nothing
  // about suffix stripping.
  const ads = [
    ad("Australia Post", "Software Engineer", "Deliver parcels software. Java and Oracle."),
    ad("Post", "Software Engineer", "A completely different role at a different place. Rust."),
  ];
  const groups = findDuplicates(ads);
  check(
    "suffix stripping never empties a name into a collision",
    groupOf(groups, ads[0].id).length === 1,
    JSON.stringify(groups),
  );
}

// --- degenerate input ------------------------------------------------------

{
  check("no ads produce no groups", findDuplicates([]).length === 0);
}

{
  // Two ads with no body hash at all must not group on the empty string, which
  // is the classic way a key-based grouping collapses everything into one.
  const a = ad("Acme", "Engineer", "one body", "");
  const b = ad("Other Company", "Different Role", "another body", "");
  const groups = findDuplicates([a, b]);
  check("an empty body hash is not a key", groupOf(groups, a.id).length === 1, JSON.stringify(groups));
}

// --- a primary that is not in the work list -------------------------------
// Every consumer of `duplicates` skips a copy on the stated premise that the
// primary "is already in the work list". Nothing enforced that premise, and on
// the live profile it was false for all 524 groups: the primary was always an
// older ad that had dropped out of the queue, so all 770 copies were orphaned.
// applyability.ts then checked 4 SEEK ads instead of 514, found no quick-apply
// ad at all, and the autopilot had an empty universe with nothing on screen
// saying why.
{
  const older = ad("Northmark", "Platform Engineer", LONG);
  const queued = ad("Northmark", "Platform Engineer", LONG);
  // The older copy is the scored one, which used to win outright.
  const groups = findDuplicates([older, queued], new Set([older.id]), new Set([queued.id]));
  check(
    "a cluster with a queued member makes that member the primary",
    groups.length === 1 && groups[0].primary === queued.id,
    groups.length === 1 ? `primary was ${groups[0].primary}` : `${groups.length} group(s)`,
  );
  check(
    "and the copy outside the work list is the one skipped",
    groups.length === 1 && groups[0].copies.includes(older.id),
  );
}

{
  // With no work list supplied, behaviour is unchanged: a scored copy still
  // wins. The new rule only breaks the ties the old one got wrong.
  const scored = ad("Kelp", "Data Engineer", LONG);
  const fresh = ad("Kelp", "Data Engineer", LONG);
  const groups = findDuplicates([scored, fresh], new Set([scored.id]));
  check(
    "with no work list, a scored copy is still the primary",
    groups.length === 1 && groups[0].primary === scored.id,
    groups.length === 1 ? `primary was ${groups[0].primary}` : `${groups.length} group(s)`,
  );
}


console.log(`
  ${passed} passed, ${failed} failed
`);
process.exit(failed === 0 ? 0 : 1);
