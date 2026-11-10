// The scoring request carries what the Operator Profile records about the
// person's circumstances: work rights, graduation and availability, read as
// the letter writers read them and never composed.
//
// Measured on the Pi on 28 October 2026, on the Claude route: DXC's 2027
// graduate programme scored 26 for "the record does not state citizenship or
// residency" and Mercer's actuarial graduate role 43 for "no evidence of work
// rights", on a USER.md recording "Australian citizen (no sponsorship
// required)" and a December 2025 graduation. The writers had been shown those
// lines since 16 October; the scorer never was.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreRequest } from "../src/ai-score.js";
import { SCORING } from "../src/ai/instructions.js";
import { standingFacts } from "../src/letter-facts.js";
import { loadProfileIndex } from "../src/scoring/profile-index.js";
import { extractRequirements } from "../src/scoring/requirements.js";
import type { RawAd } from "../src/types.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail === "" ? "" : ` -- ${detail}`}`);
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "fixtures", "user-md-real-shape.md");
const SOT = await readFile(FIXTURE, "utf8");
const index = await loadProfileIndex(FIXTURE);

const ad: RawAd = {
  id: "dxc-technology-2027-graduate-program-test",
  job_title: "2027 DXC Technology Graduate Program (AUS)",
  company: "DXC Technology",
  location: "Sydney NSW",
  url: "https://example.test/dxc",
  body:
    "To be eligible you must be an Australian citizen or permanent resident, and have completed " +
    "your degree between November 2024 and February 2027.",
  body_hash: "test",
  scraped_at: "2026-10-28T00:00:00.000Z",
};

console.log("\nThe scoring request, from a USER.md that records the three lines\n");
const request = scoreRequest(ad, index, [], true, SOT);
check(
  "it carries the work-rights line as recorded",
  request.includes("- work rights: Australian citizen (no sponsorship required)."),
  request.split("\n").filter((l) => /work rights/.test(l)).join(" | "),
);
check("it carries the graduation as recorded, its bold answer only", request.includes("- graduation: December 2025.\n"));
check("it carries the availability as recorded", request.includes("- availability: Available to start immediately."));
check("nothing on those lines is NOT RECORDED", !/- (?:work rights|graduation|availability): NOT RECORDED/.test(request));
check(
  "the section SCORING names is the one the request carries",
  SCORING.includes("WHAT THE PERSON HAS RECORDED ABOUT THEIR CIRCUMSTANCES") &&
    request.includes("WHAT THE PERSON HAS RECORDED ABOUT THEIR CIRCUMSTANCES"),
);
check(
  "the circumstances come before the advertisement, and the instructions after it",
  request.indexOf("ABOUT THEIR CIRCUMSTANCES") < request.indexOf("THE ADVERTISEMENT") &&
    request.indexOf("THE ADVERTISEMENT") < request.indexOf("SCORING\n"),
);

console.log("\nA USER.md that records none of them\n");
const bare = ["# Somebody", "", "## Operator Profile", "", "- Name: Somebody", "- Work rights: [WORK_RIGHTS]", ""].join("\n");
const bareRequest = scoreRequest(ad, index, [], true, bare);
check("a placeholder is NOT RECORDED, never a guess", bareRequest.includes("- work rights: NOT RECORDED."), bareRequest);
check("a missing graduation line is NOT RECORDED", bareRequest.includes("- graduation: NOT RECORDED."));
check("a missing availability line is NOT RECORDED", bareRequest.includes("- availability: NOT RECORDED."));
check("no citizenship is stated for somebody whose record states none", !/Australian citizen/.test(bareRequest.split("THE ADVERTISEMENT")[0] ?? ""));
check("an empty USER.md records nothing", JSON.stringify(standingFacts("")) === JSON.stringify({ workRights: null, graduation: null, availability: null }));

console.log("\nThe deterministic estimate does not count eligibility as a missing skill\n");
const terms = (body: string): string[] => extractRequirements(body).map((r) => r.term.toLowerCase());
check(
  "citizenship is not a requirement",
  !terms("Requirements: Must have Australian citizenship or permanent residency. Experience with React.").some((t) =>
    /citizen|residen/.test(t),
  ),
);
check("the right to work is not a requirement", !terms("Must have the right to work in Australia.").some((t) => /right to work/.test(t)));
check("a start date is not a requirement", !terms("Ability to start immediately.").some((t) => /start immediately/.test(t)));
check(
  "a skill beside it still is",
  terms("Must have Australian citizenship. Experience with React.").includes("react"),
);
check(
  "sponsorship work in a marketing ad is still a skill",
  terms("Experience with sponsorship activations and event marketing.").some((t) => /sponsorship activations/.test(t)),
);

console.log("\nThe skill reads the same three lines\n");
const skill = await readFile(join(HERE, "..", "..", ".claude", "skills", "seek-intelligence", "SKILL.md"), "utf8");
check(
  "SKILL.md judges eligibility against the Work rights, Graduation and Availability lines",
  ["`- Work rights:`", "`- Graduation:`", "`- Availability:`"].every((label) => skill.includes(label)) &&
    /eligibility condition is answered by the Operator Profile/.test(skill),
);

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
