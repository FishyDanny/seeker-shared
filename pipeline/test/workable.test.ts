// The Workable adapter's parsing, against the payload the probe returned.
//
// The row below is a real one from `GET jobs.workable.com/api/v1/jobs?location=
// australia` on 20 August 2026, trimmed only in the description's length — every
// key, every nesting level and every value shape is as the endpoint served it.
// That is the rule CLAUDE.md sets for an adapter: written against the payload
// that came back, because one written against an imagined schema returns
// nothing, and nothing is indistinguishable from an employer who is not hiring.

import { companyName, locationOf, isAdvertisement, MIN_BODY_CHARS } from "../src/workable.js";
import type { WorkableJob } from "../src/workable.js";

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

/** A real row, with the description shortened but still over the floor. */
const REAL: WorkableJob = {
  department: "Metroll",
  id: "84c37f33-900d-4101-945c-2d1f9e4e096d",
  title: "Customer Service Representative",
  state: "published",
  description: `<h3><strong>Customer Service Representative | Metroll Minto</strong></h3><p>${"x".repeat(900)}</p>`,
  employmentType: "Full-time",
  url: "https://jobs.workable.com/view/hoSazBsSbQeoicyJcJ1XEn/customer-service-representative-in-minto-at-kg-talent",
  language: "en",
  locations: ["Minto, New South Wales, Australia"],
  location: { city: "Minto", subregion: "New South Wales", countryName: "Australia" },
  created: "2026-08-20T04:02:56.416Z",
  company: { id: "4431c3ff-32ea-43c9-8d29-39fee46bdf29", title: "KG Talent" },
  workplace: "on_site",
};

console.log("\nThe Workable adapter, against a real row\n");

// --- naming ------------------------------------------------------------------
check("the employer's own name is read from the nested company object", companyName(REAL) === "KG Talent", companyName(REAL));
check(
  "the department is NOT used as the employer, though it reads like one here",
  companyName(REAL) !== "Metroll",
  "Metroll is the brand on the ad; KG Talent is who published it",
);
check("a row with no company object yields nothing rather than a guess", companyName({}) === "");
check(
  "and so does one whose company has no title",
  companyName({ company: { id: "x" } }) === "",
);

// --- location ----------------------------------------------------------------
check(
  "the first stated location is taken verbatim",
  locationOf(REAL) === "Minto, New South Wales, Australia",
  locationOf(REAL),
);
check("an empty locations array yields nothing", locationOf({ locations: [] }) === "");
check("a missing locations key yields nothing", locationOf({}) === "");
check(
  "a non-array locations value does not throw",
  locationOf({ locations: "Sydney" } as WorkableJob) === "",
);

// --- the mention rule --------------------------------------------------------
//
// The one that matters most. A body under the floor is a teaser, and a RawAd
// built from a teaser satisfies the schema, passes validate.ts, earns a score
// and produces a tailored resume about a paragraph of marketing copy.
check("a real body is accepted", isAdvertisement(REAL), String((REAL.description as string).length));
check(
  `a body under ${MIN_BODY_CHARS} characters is refused`,
  !isAdvertisement({ ...REAL, description: "<p>Great opportunity!</p>" }),
);
check(
  "an Adzuna-shaped 500-character ellipsised snippet is refused",
  !isAdvertisement({ ...REAL, description: `${"x".repeat(497)}...` }),
);
check("a missing description is refused", !isAdvertisement({ ...REAL, description: undefined }));
check(
  "and the floor sits above Adzuna's 500-character cap, which is why it is 600",
  MIN_BODY_CHARS > 500,
  String(MIN_BODY_CHARS),
);

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
