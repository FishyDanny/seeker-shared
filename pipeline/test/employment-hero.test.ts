// Employment Hero's sitemap and the decision on each posting read from it.
//
// The URLs and the posting shape are from employmenthero.com on 13 October
// 2026. The sitemap mixes live ads with ones closed for years, so the age and
// location checks are what keep a stale page out of the board.

import { ageInDays, rejectPosting, sitemapLocations, slugTitle, MIN_BODY_CHARS } from "../src/employment-hero.js";
import type { ExtractedPosting } from "../src/extract/types.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` - ${extra}` : ""}`);
  }
}

const xml =
  '<?xml version="1.0"?><urlset><url><loc>https://employmenthero.com/jobs/position/softwarescale-ai-empowered-senior-python-engineer-ab12c/</loc>' +
  "<lastmod>2026-10-13T00:15:35+00:00</lastmod></url><url><loc>https://employmenthero.com/jobs/position/brother-of-mine-head-chef/</loc></url></urlset>";
const locs = sitemapLocations(xml);
check("every <loc> is read from a one-line sitemap", locs.length === 2, String(locs.length));
check("the title is spelled out of the URL, id suffix dropped", slugTitle(locs[0]) === "softwarescale ai empowered senior python engineer", slugTitle(locs[0]));
check("a URL with no id suffix keeps its last word", slugTitle(locs[1]) === "brother of mine head chef", slugTitle(locs[1]));

const now = new Date("2026-10-13T00:00:00Z");
check("age is counted in days", ageInDays("2026-10-01", now) === 12);
check("no date is null, not zero", ageInDays(undefined, now) === null);

const base: ExtractedPosting = {
  title: "Graduate Software Engineer",
  company: "Example Pty Ltd",
  location: "Sydney, New South Wales, AU",
  url: "https://employmenthero.com/jobs/position/example-graduate-software-engineer-x1y2z/",
  body: "x".repeat(MIN_BODY_CHARS + 10),
  posted_at: "2026-10-05",
};
const options = { now, maxAgeDays: 30, location: /NSW|New South Wales|Sydney/i, titles: [/\bsoftware\b/i] };
check("a recent NSW posting in a track is written", rejectPosting(base, options) === null);
check("one posted in 2021 is stale", rejectPosting({ ...base, posted_at: "2021-09-07" }, options) === "stale");
check("an undated one is not believed live", rejectPosting({ ...base, posted_at: undefined }, options) === "undated");
check("Perth is elsewhere", rejectPosting({ ...base, location: "Perth, Western Australia, AU" }, options) === "elsewhere");
check("a head chef is off-track once the real title is read", rejectPosting({ ...base, title: "Head Chef" }, options) === "off-track");
check("a teaser is not an ad", rejectPosting({ ...base, body: "Apply now." }, options) === "thin");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
