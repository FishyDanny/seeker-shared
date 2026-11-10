// An applicant tracking system's API is read only where its robots.txt allows.
//
// The robots.txt texts below are the ones the vendors served on 21 October 2026.
// SmartRecruiters is the case that matters: its API host disallows every agent
// but LinkedIn's, and Seeker had been reading it for Canva's roles. The others
// are here so the refusal cannot be bought by refusing everything: Greenhouse,
// Lever and Workday allow the paths the adapters use, and Ashby answers its
// robots.txt with 401, which is no file to obey.

import {
  apiRobotsVerdict,
  assertApiAllowed,
  clearRobotsCache,
  RobotsRefusal,
  type RobotsFetcher,
} from "../src/extract/api-robots.js";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean): void {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}`);
  }
}

const SMARTRECRUITERS = "User-agent: LinkedInBot\nAllow: /v1/companies/\nUser-agent: *\nDisallow: /\n";
const GREENHOUSE = "User-agent: *\nDisallow: /embed/\n";
const LEVER = "User-agent: *\nAllow: /\n";
const WORKDAY =
  "User-agent: *\nAllow: /CommBank_Careers/\nAllow: /Bankwest_Careers/\nDisallow: /refreshFacet/\n";

/** A fetcher that answers each origin's robots.txt from a table, and counts requests. */
function table(answers: Record<string, { status: number; text?: string } | Error>): {
  fetcher: RobotsFetcher;
  requests: string[];
} {
  const requests: string[] = [];
  const fetcher: RobotsFetcher = async (url) => {
    requests.push(url);
    const answer = answers[new URL(url).origin];
    if (answer === undefined) throw new Error(`no answer for ${url}`);
    if (answer instanceof Error) throw answer;
    return { status: answer.status, text: answer.text ?? "" };
  };
  return { fetcher, requests };
}

const LIVE = table({
  "https://api.smartrecruiters.com": { status: 200, text: SMARTRECRUITERS },
  "https://boards-api.greenhouse.io": { status: 200, text: GREENHOUSE },
  "https://api.lever.co": { status: 200, text: LEVER },
  "https://cba.wd3.myworkdayjobs.com": { status: 200, text: WORKDAY },
  "https://api.ashbyhq.com": { status: 401 },
});

clearRobotsCache();

{
  const sr = await apiRobotsVerdict(
    "https://api.smartrecruiters.com/v1/companies/Canva/postings?limit=100&offset=0",
    LIVE.fetcher,
  );
  check("SmartRecruiters' postings list is refused", !sr.ok);
  check(
    "the refusal names the host and the path",
    !sr.ok && sr.why.includes("api.smartrecruiters.com") && sr.why.includes("/v1/companies/Canva/postings"),
  );

  const detail = await apiRobotsVerdict(
    "https://api.smartrecruiters.com/v1/companies/Canva/postings/744000",
    LIVE.fetcher,
  );
  check("a SmartRecruiters posting's detail is refused too", !detail.ok);

  let thrown: unknown = null;
  try {
    await assertApiAllowed("https://api.smartrecruiters.com/v1/companies/Canva/postings", LIVE.fetcher);
  } catch (err: unknown) {
    thrown = err;
  }
  check("assertApiAllowed throws a RobotsRefusal for it", thrown instanceof RobotsRefusal);
}

{
  const gh = await apiRobotsVerdict("https://boards-api.greenhouse.io/v1/boards/airbnb/jobs?content=true", LIVE.fetcher);
  check("Greenhouse's board API is allowed", gh.ok);
  const embed = await apiRobotsVerdict("https://boards-api.greenhouse.io/embed/job_board", LIVE.fetcher);
  check("Greenhouse's own disallowed path is still refused", !embed.ok);

  const lever = await apiRobotsVerdict("https://api.lever.co/v0/postings/leverdemo?mode=json", LIVE.fetcher);
  check("Lever's postings API is allowed", lever.ok);

  const workday = await apiRobotsVerdict(
    "https://cba.wd3.myworkdayjobs.com/wday/cxs/cba/CommBank_Careers/jobs",
    LIVE.fetcher,
  );
  check("Workday's search path is allowed", workday.ok);

  const ashby = await apiRobotsVerdict("https://api.ashbyhq.com/posting-api/job-board/xero", LIVE.fetcher);
  check("Ashby's robots.txt answering 401 is no file to obey", ashby.ok);
}

{
  const before = LIVE.requests.filter((u) => u.startsWith("https://api.smartrecruiters.com")).length;
  await apiRobotsVerdict("https://api.smartrecruiters.com/v1/companies/Other/postings", LIVE.fetcher);
  const after = LIVE.requests.filter((u) => u.startsWith("https://api.smartrecruiters.com")).length;
  check("a host's robots.txt is fetched once per run", before === 1 && after === 1);
}

{
  clearRobotsCache();
  const missing = table({ "https://example-ats.test": { status: 404 } });
  check(
    "a 404 robots.txt allows",
    (await apiRobotsVerdict("https://example-ats.test/v1/jobs", missing.fetcher)).ok,
  );

  clearRobotsCache();
  const busy = table({ "https://example-ats.test": { status: 429 } });
  const throttled = await apiRobotsVerdict("https://example-ats.test/v1/jobs", busy.fetcher);
  check("a 429 refuses this run, because not knowing is not permission", !throttled.ok);

  clearRobotsCache();
  const down = table({ "https://example-ats.test": { status: 503 } });
  check("a 5xx refuses this run", !(await apiRobotsVerdict("https://example-ats.test/v1/jobs", down.fetcher)).ok);

  clearRobotsCache();
  const offline = table({ "https://example-ats.test": new Error("ECONNRESET") });
  const unreachable = await apiRobotsVerdict("https://example-ats.test/v1/jobs", offline.fetcher);
  check(
    "an unreachable robots.txt refuses this run and says why",
    !unreachable.ok && unreachable.why.includes("ECONNRESET"),
  );
}

{
  // The adapter itself must ask, so a caller added later cannot read a refused
  // host by forgetting to. ats.ts routes every request through one helper; this
  // pins that no adapter calls the unguarded fetchers directly.
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/extract/ats.ts", import.meta.url), "utf8");
  const direct = source
    .split("\n")
    .filter((line) => /await (fetchJson|postJson)</.test(line));
  check("no ATS adapter calls fetchJson or postJson without the robots check", direct.length === 0);
  check("the guarded helpers ask the robots check", /assertApiAllowed\(url\)/.test(source));
}

clearRobotsCache();
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
