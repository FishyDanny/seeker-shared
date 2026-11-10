// Reading a venture fund's portfolio board, and the two ways it could go wrong.
//
// The first is taking the board's word for an ad. A fund's board carries its own
// copy of each description; writing a RawAd from that copy would be writing one
// from a mention, which CLAUDE.md forbids because nothing downstream would notice.
// So the only thing taken from the board is the link, and the ad is whatever the
// employer's own ATS lists under the id in that link -- matched on the id, never
// on the title, because one board holding two "Software Engineer" roles is common.
//
// The second is reading what the site asked not to be read. api.getro.com says
// `Disallow: /` and is not used; the board hosts say `Allow: /` and are.
//
// Fixtures are cut down from pages served on 1 October 2026.

import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  boardJobFromHtml,
  boardJobsFromListingHtml,
  findPosting,
  isDisallowed,
  jobsFromSitemap,
  listingUrl,
  parseRobots,
  postingToken,
} from "../src/extract/getro.js";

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

function nextData(pageProps: unknown): string {
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps },
  })}</script></body></html>`;
}

console.log("\nrobots.txt\n");
{
  const board = parseRobots("User-agent: *\nAllow: /\nSitemap: https://jobs.blackbird.vc/sitemap.xml\nCrawl-delay: 1\n");
  check("the board's crawl delay is read", board.crawlDelaySeconds === 1);
  check("and nothing on it is disallowed", !isDisallowed("/companies/halter/jobs/1-x", board));

  const api = parseRobots("User-agent: *\nDisallow: /\n");
  check("Getro's API disallows everything, and that is honoured", isDisallowed("/api/v2/collections", api));

  const named = parseRobots("User-agent: Googlebot\nDisallow: /companies/\n\nUser-agent: *\nDisallow: /private\n");
  check("a rule for another agent does not bind this one", !isDisallowed("/companies/x", named));
  check("the wildcard group does", isDisallowed("/private/thing", named));

  const wild = parseRobots("User-agent: *\nDisallow: */jobview/\n");
  check("a leading wildcard matches anywhere, as CareerOne writes it", isDisallowed("/jobview/detail/abc", wild));
  check("and nothing else", !isDisallowed("/jobs/software-engineer", wild));
}

console.log("\nThe sitemap\n");
{
  const xml = `<?xml version="1.0"?><urlset>
    <url><loc>https://jobs.blackbird.vc/jobs</loc></url>
    <url><loc>https://jobs.blackbird.vc/companies/kinde</loc></url>
    <url><loc>https://jobs.blackbird.vc/companies/halter/jobs/8096123-general-application-halter</loc></url>
    <url><loc>https://jobs.blackbird.vc/companies/safetyculture/jobs/95300001-software-engineer-ii-backend</loc></url>
    <url><loc>https://jobs.blackbird.vc/companies/safetyculture/jobs/95300001-software-engineer-ii-backend</loc></url>
    <url><loc>https://elsewhere.example/companies/x/jobs/1-other-board</loc></url>
  </urlset>`;
  const jobs = jobsFromSitemap(xml, "jobs.blackbird.vc");
  check("only job pages are taken, once each, on this host", jobs.length === 2, `got ${jobs.length}`);
  check("the board's job id is read", jobs[1]?.boardJobId === "95300001");
  check("the title slug is turned back into words", jobs[1]?.titleWords === "software engineer ii backend");
  check("and the company slug is kept", jobs[1]?.companySlug === "safetyculture");
}

console.log("\nA job page\n");
{
  const page = nextData({
    initialState: {
      jobs: {
        currentJob: {
          id: 95025665,
          title: "Ambassador & Affiliate Marketing Lead",
          url: "https://boards.greenhouse.io/eucalyptus/jobs/4738329005",
          status: "active",
          description: "<p>The board's own copy, which is never used.</p>",
          locations: [{ name: "New South Wales, Australia" }, { name: "Hay, NSW, Australia" }],
          organization: { name: "Eucalyptus", slug: "eucalyptus" },
        },
      },
    },
  });
  const job = boardJobFromHtml(page);
  check("the link to the employer's posting is read", job?.url === "https://boards.greenhouse.io/eucalyptus/jobs/4738329005");
  check("locations are read from their names", job?.locations.join("|") === "New South Wales, Australia|Hay, NSW, Australia");
  check("status and company are read", job?.status === "active" && job.company === "Eucalyptus");
  check("the board's description is not part of what is returned", job !== null && !("description" in job));
  check("a page with no record is null, not an empty role", boardJobFromHtml("<html></html>") === null);
  check(
    "a record with no link is null",
    boardJobFromHtml(nextData({ initialState: { jobs: { currentJob: { title: "x" } } } })) === null,
  );
}

console.log("\nThe filtered listing\n");
{
  const url = listingUrl("jobs.blackbird.vc", "Australia");
  const filter = decodeURIComponent(url.split("filter=")[1] ?? "");
  check(
    "the listing is filtered by place the way the board's own page does it",
    Buffer.from(filter, "base64").toString("utf8") === '{"searchable_locations":["Australia"]}',
  );
  const html = nextData({
    initialState: {
      jobs: {
        found: [
          { id: 1, title: "Pytorch Engineer", url: "https://strongcompute.com/jobs#abc", locations: ["Sydney, NSW, Australia"], organization: { name: "Strong Compute" } },
          { id: 2, title: "", url: "https://jobs.lever.co/x/y" },
        ],
      },
    },
  });
  const listed = boardJobsFromListingHtml(html);
  check("listed roles are read, and one with no title is dropped", listed.length === 1);
  check("string locations are accepted as well as objects", listed[0]?.locations[0] === "Sydney, NSW, Australia");
}

console.log("\nMatching a link to the employer's posting\n");
{
  check("a Greenhouse link's id is its number", postingToken("https://boards.greenhouse.io/eucalyptus/jobs/4738329005") === "4738329005");
  check("a custom-domain Greenhouse link carries it as gh_jid", postingToken("https://careers.example.com/?gh_jid=4738329005") === "4738329005");
  check(
    "an Ashby link's id is its UUID",
    postingToken("https://jobs.ashbyhq.com/halter/cac2085f-19a2-4185-91cf-d08785e63b98") === "cac2085f-19a2-4185-91cf-d08785e63b98",
  );
  check("a link with no id has none", postingToken("https://strongcompute.com/jobs") === null);

  const board = [
    { title: "Software Engineer", url: "https://job-boards.greenhouse.io/eucalyptus/jobs/4738329005" },
    { title: "Software Engineer", url: "https://job-boards.greenhouse.io/eucalyptus/jobs/4738805005" },
  ];
  // The fund links the old host; the ATS reports the new one. Same posting.
  const hit = findPosting(board, "https://boards.greenhouse.io/eucalyptus/jobs/4738805005");
  check("the posting is found by id across the two Greenhouse hosts", hit === board[1]);
  check(
    "two roles with one title are not confused",
    findPosting(board, "https://boards.greenhouse.io/eucalyptus/jobs/4738329005") === board[0],
  );
  check(
    "a link whose posting the ATS no longer lists finds nothing",
    findPosting(board, "https://boards.greenhouse.io/eucalyptus/jobs/9999999999") === null,
  );
  check(
    "and two postings answering to one id is refused rather than picked",
    findPosting([...board, board[0]], "https://boards.greenhouse.io/eucalyptus/jobs/4738329005") === null,
  );
}

console.log("\nThe profile's setting\n");
{
  const root = mkdtempSync(join(tmpdir(), "seeker-vc-"));
  mkdirSync(join(root, "profiles", "a"), { recursive: true });
  mkdirSync(join(root, "profiles", "b"), { recursive: true });
  mkdirSync(join(root, "profiles", "c"), { recursive: true });
  mkdirSync(join(root, "sync"), { recursive: true });
  const base = { prefilter: { discipline: "software", titleAllowlist: "engineer" } };
  writeFileSync(join(root, "profiles", "a", "search.json"), JSON.stringify(base));
  writeFileSync(join(root, "profiles", "b", "search.json"), JSON.stringify({ ...base, vcBoards: { enabled: true } }));
  writeFileSync(
    join(root, "profiles", "c", "search.json"),
    JSON.stringify({ ...base, vcBoards: { enabled: true, hosts: ["not a host"] } }),
  );
  process.env.SEEKER_ROOT = root;
  const { loadProfile } = await import("../src/profile.js");

  const a = await loadProfile("a");
  check("off unless the profile asks for it", a.search.vcBoards?.enabled === false);
  const b = await loadProfile("b");
  check(
    "turned on, it reads the two verified boards",
    b.search.vcBoards?.hosts.join(",") === "jobs.blackbird.vc,jobs.airtree.vc",
  );
  check("and filters to Australia unless told otherwise", b.search.vcBoards?.locationFilter === "Australia" && b.search.vcBoards.place === "Australia");
  let refused = false;
  try {
    await loadProfile("c");
  } catch {
    refused = true;
  }
  check("a malformed host is refused, not skipped", refused);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
