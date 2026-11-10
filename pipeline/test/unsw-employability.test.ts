// The job list on UNSW's employability site: the page that names it, the CSV,
// and what each row's link is read as.
//
// The rows below are from the list as served on 3 November 2026
// (`2026-10-job-opportunities-degree-choices-v3.csv`), header and quoting as
// served, with a byte-order mark as the file begins. Only the number of rows
// is cut down.

import type { ExtractedPosting } from "../src/extract/types.js";
import {
  adFromPagePosting,
  closingDate,
  isLasting,
  listCsvUrl,
  listRows,
  parseCsv,
  rejectPosting,
  routeFor,
  sydneyToday,
  wantsRead,
  MIN_BODY_CHARS,
} from "../src/unsw-employability.js";
import type { LinkRecord, ListRow } from "../src/unsw-employability.js";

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

const CSV =
  "﻿Employer,Role,Closing Date,Opportunity link,Name,Code,Course_link,Opportunity label\r\n" +
  "Reitsma Constructions,Construction Cadet,2/11/2026,https://www.reitsmaconstructions.com.au/about/careers/cadet-program/,Construction Cadet,JOB-001,https://www.reitsmaconstructions.com.au/about/careers/cadet-program/,View opportunity\r\n" +
  "Dandy,Business Development Representative,6/11/2026,https://www.meetdandy.com/careers/?ashby_jid=98ec8176-c1ed-46f5-8001-f08a7a4383b0,Business Development Representative,JOB-004,https://www.meetdandy.com/careers/?ashby_jid=98ec8176-c1ed-46f5-8001-f08a7a4383b0,View opportunity\r\n" +
  'Matrix Education,"Casual Maths Teachers | Regular weekly hours",8/11/2026,https://www.matrix.edu.au/careers/,"Casual Maths Teachers | Regular weekly hours",JOB-007,https://www.matrix.edu.au/careers/,View opportunity\r\n' +
  '"PricewaterhouseCoopers Hong Kong","Consulting - Management Consulting (Including Strategy & Business Operations, Finance Transformation, Workforce Transformation, etc.) - HK Winter Placement",31/12/2026,https://app.mokahr.com/su/kDVy7,x,JOB-060,https://app.mokahr.com/su/kDVy7,View opportunity\r\n' +
  "Flow Traders,Graduate Trader,30/11/2026,https://job-boards.greenhouse.io/flowtraders/jobs/4782837?gh_src=5586dcee1us,Graduate Trader,JOB-040,https://job-boards.greenhouse.io/flowtraders/jobs/4782837?gh_src=5586dcee1us,View opportunity\r\n";

console.log("\nThe page names its list\n");
{
  const page = '<div class="cmp-job-listing" data-api-url="/content/dam/pdfs/employability/jobs-listing/2026-10-job-opportunities-degree-choices-v3.csv" data-search-url="x">';
  check(
    "the CSV path in data-api-url is read as a file on the site",
    listCsvUrl(page) === "https://www.unsw.edu.au/content/dam/pdfs/employability/jobs-listing/2026-10-job-opportunities-degree-choices-v3.csv",
  );
  check("another host is never taken", listCsvUrl('data-api-url="https://evil.example/x.csv"') === null);
  check("a path outside /content/dam/ is not taken", listCsvUrl('data-api-url="/api/jobs.csv"') === null);
  check("a path climbing out is not taken", listCsvUrl('data-api-url="/content/dam/../secret.csv"') === null);
  check("something that is not a CSV is not taken", listCsvUrl('data-api-url="/content/dam/x.json"') === null);
  check("a page with no list is null", listCsvUrl("<html></html>") === null);
}

console.log("\nThe CSV\n");
{
  const table = parseCsv(CSV);
  check("the byte-order mark is not part of the first header", table[0][0] === "Employer");
  check("a quoted field keeps its commas", table[4][1].includes("Strategy & Business Operations, Finance Transformation"));
  check("CRLF rows are split", table.length === 6, String(table.length));
  check('a doubled quote is one quote', parseCsv('a,"say ""hi"""\n')[0][1] === 'say "hi"');
  check("a blank trailing line is no row", parseCsv("a,b\n\n").length === 1);

  const list = listRows(CSV);
  const rows = "rows" in list ? list.rows : [];
  check("five rows are read", rows.length === 5, String(rows.length));
  check("a row's fields come from their columns", rows[1]?.employer === "Dandy" && rows[1].role === "Business Development Representative");
  check("its closing date is read day first", rows[1]?.closes === "2026-11-06", rows[1]?.closes);
  const broken = listRows("Employer,Role\nX,Y\n");
  check("a file missing a column says which", "missing" in broken && broken.missing.includes("Opportunity link") && broken.missing.includes("Closing Date"));
}

console.log("\nDates\n");
{
  check("d/m/yyyy is read", closingDate("2/11/2026") === "2026-11-02");
  check("a two-digit day and month are read", closingDate("31/12/2026") === "2026-12-31");
  check("a month past twelve is no date", closingDate("12/31/2026") === "");
  check("text is no date", closingDate("Ongoing") === "");
  check("today is Sydney's calendar date", sydneyToday(new Date("2026-11-02T14:30:00.000Z")) === "2026-11-03");
}

console.log("\nWhere each link leads\n");
{
  check("a SEEK ad is left to SEEK's own step", routeFor("https://au.seek.com/job/95112301").kind === "no-reader");
  check("LinkedIn is not read", routeFor("https://www.linkedin.com/jobs/view/4475753091/").kind === "no-reader");
  const gh = routeFor("https://job-boards.greenhouse.io/flowtraders/jobs/4782837?gh_src=5586dcee1us");
  check("a Greenhouse link is read through its board", gh.kind === "ats" && gh.ats.provider === "greenhouse" && gh.ats.slug === "flowtraders", JSON.stringify(gh));
  const wd = routeFor("https://pwc.wd3.myworkdayjobs.com/Global_Campus_Careers/job/Singapore/General-Assurance_735994WD");
  check("a Workday link is read through its board", wd.kind === "ats" && wd.ats.provider === "workday");
  check("an employer's own page is read as a page", routeFor("https://coronation.com.au/careers").kind === "page");
  check("a mailto is not a web address", routeFor("mailto:jobs@example.com").kind === "bad-link");
  check("text is not a link", routeFor("see website").kind === "bad-link");
}

console.log("\nWhat is followed again\n");
{
  const now = new Date("2026-11-03T05:00:00.000Z");
  const loc = /NSW|New South Wales|Sydney/i;
  const rec = (status: LinkRecord["status"], days: number, extra: Partial<LinkRecord> = {}): LinkRecord => ({
    checked_at: new Date(now.getTime() - days * 86_400_000).toISOString(),
    status,
    ...extra,
  });
  check("a link never followed is", wantsRead(undefined, now, loc));
  check("a link that was written never is again", !wantsRead(rec("written", 30), now, loc));
  check("a page with no posting read two days ago is not", !wantsRead(rec("no-posting", 2), now, loc));
  check("and is a week on", wantsRead(rec("no-posting", 8), now, loc));
  check("elsewhere is followed at once when the filter would now keep it", wantsRead(rec("elsewhere", 1, { location: "Sydney, NSW" }), now, loc));
  check("and not while it still would not", !wantsRead(rec("elsewhere", 1, { location: "Hong Kong" }), now, loc));
  check("a 404 is remembered", isLasting("HTTP 404"));
  check("a refusal by robots.txt is remembered", isLasting("robots.txt disallows /careers"));
  check("a redirect loop is remembered", isLasting("too many redirects"));
  check("a timeout is not, so it is tried again", !isLasting("request failed: AbortError: The operation was aborted"));
  check("a server error is not", !isLasting("HTTP 503"));
  check("robots.txt that would not load for a moment is not", !isLasting("robots.txt unreadable (request failed: AbortError)"));
}

console.log("\nA posting read off the employer's page\n");
{
  const body = "We are hiring a graduate data analyst for our Sydney office. ".repeat(12);
  const posting: ExtractedPosting = {
    title: "Graduate Data Analyst",
    company: "Coronation",
    location: "Sydney, NSW, Australia",
    url: "https://coronation.com.au/careers/graduate-data-analyst",
    body,
    posted_at: "2026-10-20",
    closes_at: "2026-11-15T13:00:00.000Z",
    employment_type: "FULL_TIME",
    tier: "json-ld",
  };
  const loc = /NSW|New South Wales|Sydney/i;
  check("a located posting with a real body is kept", rejectPosting(posting, loc) === null);
  check("one stating no location is named, not guessed at", rejectPosting({ ...posting, location: undefined }, loc) === "unlocated");
  check("one in Hong Kong is elsewhere", rejectPosting({ ...posting, location: "Hong Kong" }, loc) === "elsewhere");
  check("Remote is elsewhere unless the filter says so", rejectPosting({ ...posting, location: "Remote" }, loc) === "elsewhere");
  check("a body under the floor is thin", rejectPosting({ ...posting, body: "x".repeat(MIN_BODY_CHARS - 1) }, loc) === "thin");

  const row: ListRow = { employer: "Coronation Fixed Income", role: "Investment Analyst", closes: "2026-11-20", link: "https://coronation.com.au/careers/graduate-data-analyst?utm_source=unsw" };
  const ad = adFromPagePosting(posting, row, row.link, new Date("2026-11-03T05:00:00.000Z"));
  check("its source is the employer", ad.source === "employer");
  check("its company is the posting's own", ad.company === "Coronation");
  check("its url drops the tracking query", ad.url === "https://coronation.com.au/careers/graduate-data-analyst", ad.url);
  check("the posting's closing date wins over the list's", ad.closes_at === "Closes 2026-11-15", ad.closes_at);
  check("no apply mode is claimed for a page", ad.apply_mode === undefined);
  const unnamed = adFromPagePosting({ ...posting, company: "Unknown", closes_at: undefined }, row, row.link, new Date());
  check("a posting naming no employer takes the list's", unnamed.company === "Coronation Fixed Income");
  check("and the list's closing date when the posting states none", unnamed.closes_at === "Closes 2026-11-20");
}

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
