// A link whose query names the posting keeps that part of the query. On 24
// October 2026 fifteen Macquarie postings were ingested with `?jobId=` stripped:
// every one hashed alike, three Software Engineer roles became one id, and the
// stored link opened no job. Every id a scraper already wrote must not move.

import { buildAdId, canonicaliseLinkUrl, canonicaliseUrl } from "../src/extract/identity.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

const macquarie = (jobId: string, tail = ""): string =>
  `https://recruitment.macquarie.com/en_US/careers/JobDetail?jobId=${jobId}${tail}`;
const linkId = (url: string): string => buildAdId("Macquarie Group", "Software Engineer", url, canonicaliseLinkUrl);

console.log("a query that names the posting");
const ids = ["23521", "24082", "24231"].map((jobId) => linkId(macquarie(jobId)));
check("three jobIds are three ids", new Set(ids).size === 3, JSON.stringify(ids));
check(
  "the stored link still opens the job",
  canonicaliseLinkUrl(macquarie("23521")) === "https://recruitment.macquarie.com/en_US/careers/JobDetail?jobId=23521",
  canonicaliseLinkUrl(macquarie("23521")),
);
check(
  "tracking around it changes nothing",
  linkId(macquarie("23521", "&utm_source=joraau&utm_medium=organic#apply")) === ids[0] &&
    linkId("https://recruitment.macquarie.com/en_US/careers/JobDetail?utm_campaign=x&jobId=23521") === ids[0],
  linkId(macquarie("23521", "&utm_source=joraau&utm_medium=organic#apply")),
);
check(
  "keys are kept in one order whatever order they came in",
  canonicaliseLinkUrl("https://example.com/job?reqId=7&jobId=3") === canonicaliseLinkUrl("https://example.com/job?jobId=3&reqId=7"),
  canonicaliseLinkUrl("https://example.com/job?reqId=7&jobId=3"),
);

console.log("every id already written stays where it was");
for (const url of [
  "https://www.seek.com.au/job/95081252?type=standard&ref=search-standalone&origin=cardTitle",
  "https://au.jora.com/job/Pricing-Analyst-3fa64b688053a78d1dff2285157da737?sp=serp&sponsored=false&tk=abc&sr=1",
  "https://jobs.lever.co/deputy/b2e9023a-e9f1-4a54-9f01-17c13290b4b8",
  "https://aia.wd3.myworkdayjobs.com/en-US/External/job/Sydney/Analyst_JR-70260-1?utm_source=x",
  "https://job-boards.anz.greenhouse.io/quantium/jobs/4005587201",
]) {
  check(
    `a link with no posting key keeps its id: ${new URL(url).host}`,
    buildAdId("Co", "Role", url, canonicaliseLinkUrl) === buildAdId("Co", "Role", url) &&
      canonicaliseLinkUrl(url) === canonicaliseUrl(url),
    `${canonicaliseLinkUrl(url)} vs ${canonicaliseUrl(url)}`,
  );
}
check("text that is no URL comes back as it was", canonicaliseLinkUrl("pasted:abcd1234") === canonicaliseUrl("pasted:abcd1234"));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
