// Matching what Glassdoor's alerts said to a role, exactly or not at all.
//
// A wrong rating on a role's page reads as Glassdoor's verdict on that
// employer, and another listing's pay reads as this role's, so the tests that
// matter are the ones where nothing should be shown.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { employerRatingFor, readEmployerRatings, type EmployerObservation } from "../src/employer-ratings.js";
import type { ProfileDirs } from "../src/profiles.js";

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

function seen(over: Partial<EmployerObservation>): EmployerObservation {
  return {
    message: "mid:<1@glassdoor.com>",
    message_date: "2026-10-19",
    read_on: "2026-10-20",
    subject: "Graduate Software Engineer at RecordPoint and 12 more jobs",
    company: "RecordPoint",
    title: "Graduate Software Engineer",
    ...over,
  };
}

const observations: EmployerObservation[] = [
  seen({ rating: 3.9, rating_text: "3.9 ★", message_date: "2026-09-01" }),
  seen({ rating: 4.1, rating_text: "4.1 ★", salary_text: "A$78K - A$100K (Glassdoor est.)", salary_basis: "glassdoor-estimate" }),
  seen({ title: "Associate Software Engineer", salary_text: "A$70K - A$90K (Employer est.)", salary_basis: "employer-estimate" }),
  seen({ company: "Global Talent Solutions", title: "Web Developer", rating: 4.5, rating_text: "4.5 ★" }),
];

const found = employerRatingFor(observations, "RecordPoint Pty Ltd", "Graduate Software Engineer");
check("an exact employer key matches, company suffixes aside", found.state === "found" && found.rating?.text === "4.1 ★", JSON.stringify(found));
check("the newest alert wins", found.rating?.date === "2026-10-19", found.rating?.date);
check("the pay shown is this role's listing", found.pay?.text === "A$78K - A$100K (Glassdoor est.)" && found.pay.basis === "glassdoor-estimate");

const otherRole = employerRatingFor(observations, "RecordPoint", "Senior Data Engineer");
check("another role at the employer gets the rating", otherRole.rating?.text === "4.1 ★");
check("another role at the employer never gets a listing's pay", otherRole.pay === undefined, JSON.stringify(otherRole.pay));

const titled = employerRatingFor(observations, "RecordPoint", "Associate Software Engineer - Sydney");
check("a title tail like the city is not a different role", titled.pay?.text === "A$70K - A$90K (Employer est.)", JSON.stringify(titled.pay));

const near = employerRatingFor(observations, "RecordPoint Software USA LLC", "Graduate Software Engineer");
check("a near name is not the employer", near.state === "none" && near.rating === undefined, JSON.stringify(near));

const generic = employerRatingFor(observations, "Global Talent Solutions", "Web Developer");
check("an employer named only in generic words matches nothing", generic.state === "none", JSON.stringify(generic));

check("no record is said to be no record", employerRatingFor(null, "RecordPoint", "Graduate Software Engineer").state === "not-collected");
check("a record with nothing for this employer is none", employerRatingFor([], "RecordPoint", "Graduate Software Engineer").state === "none");

// ------------------------------------------------------------------ reading

const root = await mkdtemp(join(tmpdir(), "employer-ratings-server-"));
const dirs = { slug: "danny", syncRoot: root } as ProfileDirs;
check("no file reads as not collected", (await readEmployerRatings(dirs)) === null);

await writeFile(
  join(root, "employer-ratings.json"),
  JSON.stringify({
    version: 1,
    slug: "danny",
    read: {},
    observations: [
      observations[1],
      { ...observations[1], rating: 9, rating_text: "9 ★" },
      { ...observations[1], rating_text: "four stars" },
      { ...observations[1], salary_text: "x".repeat(200) },
      { company: "No date" },
    ],
  }),
);
const read = await readEmployerRatings(dirs);
check("malformed observations are left out, not shown", read?.length === 1, String(read?.length));

const other = await mkdtemp(join(tmpdir(), "employer-ratings-server-"));
await mkdir(other, { recursive: true });
await writeFile(join(other, "employer-ratings.json"), "{ not json");
let threw = false;
try {
  await readEmployerRatings({ slug: "danny", syncRoot: other } as ProfileDirs);
} catch {
  threw = true;
}
check("a record that will not parse is an error, not an empty answer", threw);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
