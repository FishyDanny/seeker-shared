// A fact about an employer is kept only from the employer's own site, or from a
// site the advertisement itself links.
//
// Final review A, finding 3 (22 October 2026): a quote was verified on a page,
// and nothing asked whether the page was about this employer. An ad from one
// "Insignia" and a search that cited a namesake's press release would put the
// namesake's acquisition in the letter, and the 30-day cache would hand it to
// every role at any company sharing the key. The ruling reuses the rule
// research-company.ts already applies to the linked site: the page's host
// carries a distinctive word of the employer's name, or the advertisement
// links that site. One rule, in one place (`pageAboutEmployer`).
//
// Held here three ways: the rule itself, the research step (a page on another
// site is dropped by name and never fetched), and the notes step (a fact cached
// before the rule existed is not shown to the notes model or kept in the notes).

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubModel, type StubRequest } from "./helpers/model-stub.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-research-host-"));
process.env.SEEKER_ROOT = root;

const { employerSiteFromAd, pageAboutEmployer, readEmployerSite } = await import("../src/research-company.js");
const { researchEmployer } = await import("../src/research/employer-facts.js");
const { notesForRole } = await import("../src/research/role-notes.js");
const { setUsageContext } = await import("../src/ai/usage.js");
type RawAd = import("../src/types.js").RawAd;
type JobOpportunity = import("../src/types.js").JobOpportunity;
type EmployerFacts = import("../src/research/types.js").EmployerFacts;
type ModelRoute = import("../src/model-route.js").ModelRoute;

const BODY = [
  "About Insignia Financial",
  "Insignia Financial helps Australians plan for their retirement with superannuation and advice.",
  "",
  "Find our history on our website at https://www.ioof.com.au/about-us, or see https://www.seek.com.au/companies/insignia.",
].join("\n");

console.log("\nThe rule, round 2: a whole label, never a substring or a shared platform\n");
{
  // Final review A re-review, N1 (22 October 2026): the rule matched a
  // substring of the whole host, and any host the ad printed.
  const page = (url: string, company: string, body = ""): boolean => pageAboutEmployer(url, company, body);
  check("atlassian.com is not Atlas's", !page("https://www.atlassian.com/blog/announcing", "Atlas"));
  check("xerox.com is not Xero's", !page("https://www.xerox.com/en-au/news", "Xero"));
  check("xero.wordpress.com is not Xero's: a shared platform", !page("https://xero.wordpress.com/2026/10/news", "Xero"));
  check("westpac.com.au.evil.com is not Westpac's", !page("https://westpac.com.au.evil.com/news", "Westpac"));
  check("recordpoint.com is RecordPoint's", page("https://www.recordpoint.com/about-us", "RecordPoint"));
  check("westpac.com.au is Westpac's", page("https://www.westpac.com.au/about-westpac/media/", "Westpac Banking Corporation"));
  check("xero.com is Xero's", page("https://www.xero.com/au/media-releases/", "Xero"));
  check("and so is careers.xero.com", page("https://careers.xero.com/teams", "Xero Limited"));
  check("the name's words joined are a label too", page("https://www.insigniafinancial.com.au/news", "Insignia Financial") && page("https://acme-software.example/news", "Acme Software"));
  const printed = [
    "Read our engineering blog at https://medium.com/xero-engineering and see https://github.com/canva.",
    "Send your CV to xerojobs@gmail.com.",
    "Read the story at https://www.abc.net.au/news/2026-10-01/xero-results.",
  ].join("\n");
  check("a medium page the ad prints is not the employer's", !page("https://medium.com/some-other-company/post", "Xero", printed) && !page("https://medium.com/xero-engineering/post", "Xero", printed));
  check("nor a github page", !page("https://github.com/someone-else", "Xero", printed));
  check("nor a gmail address's host", !page("https://gmail.com/", "Xero", printed));
  check("nor a news site the ad merely links", !page("https://www.abc.net.au/news/2026-10-02/other", "Xero", printed));
  const own = "Find our history on our website at https://www.ioof.com.au/about-us.";
  check("a site the ad presents as the employer's own qualifies", page("https://www.ioof.com.au/news/2026", "Insignia Financial", own));
  check("the same site printed without saying it is theirs does not", !page("https://www.ioof.com.au/news/2026", "Insignia Financial", "See https://www.ioof.com.au/news for the market report."));
}

console.log("\nThe rule, round 3: one label qualifies only by the whole name, its acronym or its first distinctive word\n");
{
  // Final review A re-review, N11 (22 October 2026): a label equal to ONE
  // distinctive word qualified, so queensland.com was Bank of Queensland's and
  // bank.com.au National Australia Bank's.
  const page = (url: string, company: string): boolean => pageAboutEmployer(url, company, "");
  check("queensland.com is not Bank of Queensland's", !page("https://www.queensland.com/about", "Bank of Queensland"));
  check("bank.com.au is not National Australia Bank's", !page("https://www.bank.com.au/news", "National Australia Bank"));
  check("pacific.com is not Pacific Hydro's", !page("https://www.pacific.com/news", "Pacific Hydro"));
  check("national.com.au is not National Storage's", !page("https://www.national.com.au/news", "National Storage"));
  check("banking.com is not Westpac Banking Corporation's", !page("https://www.banking.com/news", "Westpac Banking Corporation"));
  check("nab.com.au is National Australia Bank's: its acronym", page("https://www.nab.com.au/about-us", "National Australia Bank"));
  check("boq.com.au is Bank of Queensland's: its acronym", page("https://www.boq.com.au/about-us", "Bank of Queensland"));
  check("the name's words joined are", page("https://www.bankofqueensland.com.au/news", "Bank of Queensland") && page("https://www.bankqueensland.com/news", "Bank of Queensland"));
  check("a two-letter acronym is not a label", !page("https://www.ey.com/en_au", "Ernst Young") && !page("https://www.if.com/news", "Insignia Financial"));
  check("an unusual first word still is: xero.com, westpac.com.au, recordpoint.com", page("https://www.xero.com/au", "Xero Limited") && page("https://www.westpac.com.au/about", "Westpac Banking Corporation") && page("https://recordpoint.com/about", "RecordPoint"));
  check("and careers.xero.com", page("https://careers.xero.com/teams", "Xero"));
  check("a name of two unusual words is reached by its first", page("https://www.atlassian.com/company", "Atlassian Pty Ltd") && page("https://www.acme.com/about", "Acme Software"));
}

console.log("\nThe rule, round 3: an ad's printed site is the employer's only when it says so\n");
{
  // Final review A re-review, N10: "presented as our own site" matched any line
  // with a pronoun and a word like "visit" or "learn more", so a recruiter's
  // client or a press link read as the employer's.
  const page = (url: string, line: string): boolean => pageAboutEmployer(url, "Insignia Financial", line);
  check("'our website' qualifies", page("https://www.ioof.com.au/news", "Learn about us on our website: https://www.ioof.com.au/about"));
  check("'our site' qualifies", page("https://www.ioof.com.au/news", "More on our site at https://www.ioof.com.au."));
  check("'visit us at' qualifies", page("https://www.ioof.com.au/news", "Visit us at https://www.ioof.com.au for more."));
  check("a line with a client in it does not: a recruiter's", !page("https://www.clientco.com.au/news", "Visit our client's website at https://www.clientco.com.au to learn more about our client."));
  check("nor 'our clients' website'", !page("https://www.clientco.com.au/news", "See our clients' website: https://www.clientco.com.au"));
  check("nor a press link in a line that says 'we' and 'read more'", !page("https://www.afr.com/news", "We were featured, read more at https://www.afr.com/news/insignia."));
  check("nor 'learn more' with no site named", !page("https://www.ioof.com.au/news", "Learn more about us at https://www.ioof.com.au/about."));
  check(
    "a client sentence does not spoil the employer's next one",
    page("https://www.ioof.com.au/news", "Our client is hiring. Visit us at https://www.ioof.com.au for the story."),
  );
}

console.log("\nA site that redirects away is not read (A-N9)\n");
{
  // Final review A re-review, N9: readSite read the text of wherever the
  // employer's homepage redirected to, and kept it as the employer's own words.
  type Reply = [number, string, string?];
  const replies = new Map<string, Reply>([
    ["https://www.acme-home.test/robots.txt", [404, ""]],
    ["https://www.acme-home.test/", [301, "", "https://www.another-firm.test/"]],
    ["https://www.another-firm.test/robots.txt", [404, ""]],
    ["https://www.another-firm.test/", [200, '<html><head><meta name="description" content="Another Firm builds payroll software for hospitals around the country."></head><body></body></html>']],
    ["https://www.acme.test/robots.txt", [404, ""]],
    ["https://www.acme.test/", [301, "", "https://acme.test/"]],
    ["https://acme.test/robots.txt", [404, ""]],
    ["https://acme.test/", [200, '<html><head><meta name="description" content="Acme builds payroll software for hospitals around the country."></head><body></body></html>']],
  ]);
  const deps = {
    lookup: async (): Promise<Array<{ address: string }>> => [{ address: "93.184.216.34" }],
    fetch: (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const reply = replies.get(url);
      if (reply === undefined) return new Response("", { status: 404 });
      return new Response(reply[1], { status: reply[0], ...(reply[2] === undefined ? {} : { headers: { location: reply[2] } }) });
    }) as typeof fetch,
  };
  const away = await readEmployerSite("https://www.acme-home.test/", "Acme Home", "", deps);
  check("a homepage that redirects to another company's yields nothing", away.sentences.length === 0, JSON.stringify(away));
  check("and says where it landed", /another-firm/.test(away.outcome) && /not the employer's/.test(away.outcome), away.outcome);
  const same = await readEmployerSite("https://www.acme.test/", "Acme", "", deps);
  check("one that lands on the employer's own host is read", same.sentences.some((s) => /payroll software/.test(s)), JSON.stringify(same));
}

console.log("\nThe rule\n");
{
  check("a page whose host carries a distinctive word of the name is the employer's", pageAboutEmployer("https://www.insigniafinancial.com.au/news/1", "Insignia Financial", ""));
  check("a page on a site the ad links is too, though its host carries no word of the name", pageAboutEmployer("https://www.ioof.com.au/news/2026", "Insignia Financial", BODY));
  check("with or without www", pageAboutEmployer("https://ioof.com.au/news/2026", "Insignia Financial", BODY));
  check("a news site about the employer is not", !pageAboutEmployer("https://www.afr.com/companies/insignia-deal", "Insignia Financial", BODY));
  check("nor a job board, even one the ad links", !pageAboutEmployer("https://www.seek.com.au/companies/insignia", "Insignia Financial", BODY));
  check("nor a social site carrying the name in its path", !pageAboutEmployer("https://au.linkedin.com/company/insignia-financial", "Insignia Financial", BODY));
  check(
    "research-company.ts's own linked-site rule is the same strict one",
    employerSiteFromAd("Visit https://www.atlassian.com/careers", "Atlas") === null && employerSiteFromAd("Visit https://xero.wordpress.com", "Xero") === null,
  );
  check("a name of only generic words is matched by an ad link alone", !pageAboutEmployer("https://www.australianservicesgroup.com.au/", "Australian Services Group", ""));
  check("something that is not a web address is not a page", !pageAboutEmployer("not a url", "Insignia Financial", BODY));
  check(
    "the linked-site rule is the one employerSiteFromAd already used",
    employerSiteFromAd(BODY, "Insignia Financial") === null && employerSiteFromAd("See https://www.insigniafinancial.com.au/", "Insignia Financial") === "https://www.insigniafinancial.com.au/",
  );
}

const QUOTE_OWN = "Insignia Financial completed the sale of its Australian master trust business to a new owner this year.";
const QUOTE_LINKED = "IOOF was founded in 1846 as the Independent Order of Odd Fellows, a friendly society in Victoria.";
const QUOTE_NEWS = "Insignia Financial agreed to acquire a United States wealth platform for an undisclosed sum.";
const OWN_URL = "https://www.insigniafinancial.com.au/news/master-trust";
const LINKED_URL = "https://www.ioof.com.au/about-us/history";
const NEWS_URL = "https://www.afr.com/companies/insignia-deal";
const SOCIAL_URL = "https://au.linkedin.com/company/insignia-financial";
// N4: a page on the employer's own host that redirects to another company's page.
const MOVED_URL = "https://www.insigniafinancial.com.au/news/moved";
const ELSEWHERE_URL = "https://www.another-wealth-firm.example/news/acquisition";
const QUOTE_ELSEWHERE = "Another Wealth Firm agreed to acquire a platform business from a United States owner this week.";
const PAGES = new Map<string, string>([
  [OWN_URL, `<html><body><p>${QUOTE_OWN}</p></body></html>`],
  [LINKED_URL, `<html><body><p>${QUOTE_LINKED}</p></body></html>`],
  [NEWS_URL, `<html><body><p>${QUOTE_NEWS}</p></body></html>`],
  [SOCIAL_URL, `<html><body><p>${QUOTE_NEWS}</p></body></html>`],
  [ELSEWHERE_URL, `<html><body><p>${QUOTE_ELSEWHERE}</p></body></html>`],
]);

const AD: RawAd = {
  id: "insignia-1",
  source: "seek",
  job_title: "Graduate Data Analyst",
  company: "Insignia Financial",
  location: "Melbourne VIC",
  url: "https://www.seek.com.au/job/1",
  body: BODY,
  body_hash: "x",
  scraped_at: "2026-10-22T00:00:00Z",
};

const notesRequests: StubRequest[] = [];
const stub = stubModel(
  {
    research: {
      facts: [
        { url: OWN_URL, claim: "Insignia Financial sold its master trust business.", quote: QUOTE_OWN, published: "2026-03" },
        { url: LINKED_URL, claim: "IOOF began as a friendly society.", quote: QUOTE_LINKED, published: null },
        { url: NEWS_URL, claim: "Insignia Financial agreed to buy a US wealth platform.", quote: QUOTE_NEWS, published: "2026-05" },
        { url: SOCIAL_URL, claim: "Insignia Financial agreed to buy a US wealth platform.", quote: QUOTE_NEWS, published: null },
        { url: MOVED_URL, claim: "Insignia Financial agreed to acquire a platform business.", quote: QUOTE_ELSEWHERE, published: null },
      ],
    },
    notes: (request: StubRequest) => {
      notesRequests.push(request);
      return { summary: "A graduate data role.", angle: "Insignia Financial is reshaping its business.", angle_fact_ids: [], lead_with: [], gaps: [], interview_prep: [] };
    },
    resume: "",
    letter: {},
    review: {},
  },
  PAGES,
);
const route: ModelRoute = { kind: "api-key", url: "https://api.openai.com/v1/chat/completions", apiKey: "test-key-not-real", model: "gpt-5.5" };

try {
  setUsageContext({ profile: "t", step: "score" });

  console.log("\nResearch keeps facts only from the employer's pages\n");
  // The employer's page answers with a redirect to another company's.
  const deps = {
    lookup: stub.research.deps.lookup,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === MOVED_URL) return new Response("", { status: 301, headers: { location: ELSEWHERE_URL } });
      return stub.research.deps.fetch(input, init);
    }) as typeof fetch,
  };
  const found = await researchEmployer(route, AD, deps, stub.research.throttle);
  if ("problem" in found) {
    check("research succeeded", false, JSON.stringify(found));
  } else {
    const web = found.facts.filter((f) => f.source === "web");
    check("the employer's own page is kept", web.some((f) => f.url === OWN_URL && f.quote === QUOTE_OWN), JSON.stringify(web));
    check("so is the page on the site the ad links", web.some((f) => f.url === LINKED_URL && f.quote === QUOTE_LINKED), JSON.stringify(web));
    check("the news site's page is not, though its quote is on it", !web.some((f) => f.url === NEWS_URL), JSON.stringify(web));
    check("nor the social site's", !web.some((f) => f.url === SOCIAL_URL), JSON.stringify(web));
    const why = (url: string): string => found.dropped.find((d) => d.url === url)?.why ?? "";
    check("each is dropped by name, saying why", /not the employer's/.test(why(NEWS_URL)) && /not the employer's/.test(why(SOCIAL_URL)), JSON.stringify(found.dropped));
    check("and neither page was fetched", !stub.calls.includes(`page ${NEWS_URL}`) && !stub.calls.includes(`page ${SOCIAL_URL}`), stub.calls.join(","));
    check("a page of the employer's that redirects to another company's is not kept", !web.some((f) => f.quote === QUOTE_ELSEWHERE), JSON.stringify(web));
    check("and is dropped saying where it landed", /another-wealth-firm/.test(why(MOVED_URL)) && /not the employer's/.test(why(MOVED_URL)), why(MOVED_URL));
  }

  console.log("\nA fact cached before the rule is not used\n");
  const cached: EmployerFacts = {
    company: "Insignia Financial",
    key: "insignia financial",
    researched_at: "2026-10-20T00:00:00Z",
    researched_by: "api-key:gpt-5.5",
    researchable: true,
    facts: [
      { id: "F1", claim: "Insignia Financial sold its master trust business.", quote: QUOTE_OWN, url: OWN_URL, title: "News", published: null, source: "web" },
      { id: "F2", claim: "Insignia Financial agreed to buy a US wealth platform.", quote: QUOTE_NEWS, url: NEWS_URL, title: "AFR", published: null, source: "web" },
    ],
    dropped: [],
  };
  const job = { id: "insignia-1", company: "Insignia Financial", job_title: "Graduate Data Analyst" } as JobOpportunity;
  const draft = await notesForRole(route, { ad: AD, job, facts: cached, blocks: [{ id: "block:work-x", role: "Analyst", text: "Did analysis." }] });
  if ("problem" in draft) {
    check("the notes were written", false, JSON.stringify(draft));
  } else {
    check("the employer's own fact is in the notes", draft.facts.some((f) => f.id === "F1"), JSON.stringify(draft.facts));
    check("the news site's fact is not", !draft.facts.some((f) => f.id === "F2"), JSON.stringify(draft.facts));
    const asked = notesRequests[notesRequests.length - 1]?.user ?? "";
    check("and the notes model was never shown it", asked.includes(QUOTE_OWN) && !asked.includes(QUOTE_NEWS), asked.slice(0, 600));
  }
} finally {
  stub.restore();
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
