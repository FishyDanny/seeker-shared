// Employer facts, per-role research notes, the door they land through, and the
// Markdown they are rendered to.
//
// Nothing here touches the network. The model is `globalThis.fetch`, stubbed and
// restored, and answers from the payload `probe-web-search.ts` saved on 20 October
// 2026 (`fixtures/web-search-prose-response.json`, the search call; the structuring
// call has no measured payload and is built here in the same Responses shape).
// The pages a model cites are served by an injected `FetchDeps`, so "the quote is
// on the page" is decided by this install reading text this test controls.
//
// What is held here, beyond the brief's snippets:
//
// - a fact is kept only when its quote is on the page that was cited, and the
//   rest are dropped by name: a quote the page lacks, a URL the search never
//   cited, a claim that states a figure its quote does not, the first person;
// - a search that cited nothing is a legitimate empty answer, costs no second
//   call, and does not stop the advertisement's own sentences being facts;
// - an employer there is nothing to research (nameless, agency) costs no call
//   and no fetch, and a route that cannot search, or a profile with no ceiling,
//   is refused before anything is sent;
// - at most one fetch per host per second, robots.txt included;
// - nothing about the applicant is in a request;
// - the door refuses by name and writes nothing, the digest covers content only
//   and not the order of its keys, and the Markdown composes headings only.

import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Before any date is read, so the local day is Sydney's on every host.
process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const HERE = dirname(fileURLToPath(import.meta.url));
const root = await mkdtemp(join(tmpdir(), "seeker-research-notes-"));
process.env.SEEKER_ROOT = root;
const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
await mkdir(profileDir, { recursive: true });
await mkdir(join(syncDir, "jobs"), { recursive: true });
await writeFile(
  join(profileDir, "USER.md"),
  [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "- Leave off resumes and letters: block:work-leftoff.",
    "",
    "## Achievement Blocks",
    "",
    "### block:work-harbourlinetax",
    "",
    "- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW",
    "- Section: experience",
    "- Started: 1 June 2026 – 5 August 2026",
    "- Metrics (VERIFIED): Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events.",
    "",
    "### block:study-capstone",
    "",
    "- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
    "- Section: projects",
    "- Metrics (VERIFIED): Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage.",
    "",
    "### block:work-leftoff",
    "",
    "- Role: Packer — Somewhere (Dec 2022 – Feb 2023)",
    "- Section: experience",
    "- Metrics (VERIFIED): Packed orders.",
    "",
  ].join("\n"),
  "utf8",
);
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }),
  "utf8",
);

const { loadProfile } = await import("../src/profile.js");
const { localDay, setUsageContext } = await import("../src/ai/usage.js");
const { DOCUMENT_STANDARD, UNRESEARCHED_BY } = await import("../src/research/types.js");
const {
  employerResearchable,
  researchEmployer,
  loadEmployerFacts,
  saveEmployerFacts,
  speaksInFirstPerson,
  throttledPerHost,
} = await import("../src/research/employer-facts.js");
const { notesDigest, notesForRole, researchNotesProblems } = await import("../src/research/role-notes.js");
const { renderResearchNotes } = await import("../src/research/notes-markdown.js");
const { landResearchNotes, loadResearchNotes } = await import("../src/land/research-notes.js");
const { BatchRefused } = await import("../src/land/evaluations.js");
const { extractNumbers } = await import("../src/sot.js");
type ModelRoute = import("../src/model-route.js").ModelRoute;
type FetchDeps = import("../src/extract/guarded-fetch.js").FetchDeps;
type RawAd = import("../src/types.js").RawAd;
type JobOpportunity = import("../src/types.js").JobOpportunity;
type EmployerFact = import("../src/research/types.js").EmployerFact;
type EmployerFacts = import("../src/research/types.js").EmployerFacts;
type NotesDraft = import("../src/research/role-notes.js").NotesDraft;

const profile = await loadProfile("t");
const route: ModelRoute = { kind: "api-key", url: "https://api.openai.com/v1/chat/completions", apiKey: "test-key-not-real", model: "gpt-5.5" };

// --- the model, stubbed ------------------------------------------------------------

interface ModelCall {
  url: string;
  body: Record<string, unknown>;
  searched: boolean;
}

/** A completed Responses payload holding only an answer, as the structuring call returns one. */
function answerPayload(text: string): Record<string, unknown> {
  return {
    status: "completed",
    output: [{ type: "message", phase: "final_answer", content: [{ type: "output_text", text, annotations: [] }] }],
    usage: { input_tokens: 400, output_tokens: 150 },
  };
}

async function fixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(HERE, "fixtures", name), "utf8")) as unknown;
}

/** Replace `globalThis.fetch` with a model that answers by what was asked, never by call order. */
async function withModel<T>(
  answer: (call: ModelCall) => unknown,
  work: (calls: ModelCall[]) => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  const calls: ModelCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const call: ModelCall = { url, body, searched: Array.isArray(body.tools) && body.tools.length > 0 };
    calls.push(call);
    if (!url.startsWith("https://api.openai.com/v1/responses")) throw new Error(`unexpected request to ${url}`);
    return new Response(JSON.stringify(answer(call)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    return await work(calls);
  } finally {
    globalThis.fetch = original;
  }
}

// --- the pages, served ---------------------------------------------------------------

const ABOUT_SENTENCE =
  "RecordPoint makes enterprise data and records-management software that helps organisations discover, govern and control data for compliance, efficiency and risk reduction.";
const CUSTOMERS_SENTENCE = "Customers use RecordPoint to manage records across their organisations.";
const ABOUT_URL = "https://www.recordpoint.com/about-us";
const LINKEDIN_URL = "https://au.linkedin.com/company/recordpoint";

const PAGES = new Map<string, string>([
  [ABOUT_URL, `<html><body><h1>About RecordPoint</h1><p>${ABOUT_SENTENCE}</p><p>${CUSTOMERS_SENTENCE}</p></body></html>`],
  [LINKEDIN_URL, "<html><body><p>RecordPoint | LinkedIn. A software company in Sydney.</p></body></html>"],
]);

interface Fetched {
  url: string;
  host: string;
  at: number;
}

interface World {
  deps: FetchDeps;
  fetched: Fetched[];
  /** What the throttle waited, in order. */
  slept: number[];
  options: { sleep: (ms: number) => Promise<void>; clock: () => number; now: () => Date };
}

/** Injected pages and a virtual clock the throttle sleeps on, so nothing waits for real. */
function world(pages: Map<string, string> = PAGES): World {
  const clock = { t: 1_000_000 };
  const fetched: Fetched[] = [];
  const slept: number[] = [];
  return {
    fetched,
    slept,
    deps: {
      lookup: async () => [{ address: "93.184.216.34" }],
      fetch: (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        fetched.push({ url, host: new URL(url).hostname, at: clock.t });
        if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
        const page = pages.get(url);
        return page === undefined ? new Response("", { status: 404 }) : new Response(page, { status: 200, headers: { "content-type": "text/html" } });
      }) as typeof fetch,
    },
    options: {
      sleep: async (ms: number) => {
        slept.push(ms);
        clock.t += ms;
      },
      clock: () => clock.t,
      now: () => new Date("2026-10-18T01:00:00Z"),
    },
  };
}

const AD: RawAd = {
  id: "acme",
  job_title: "Graduate Software Engineer",
  company: "RecordPoint",
  location: "Sydney NSW",
  url: "https://jobs.example.com/recordpoint/1",
  body: [
    "About RecordPoint",
    "RecordPoint is a data and records management software company that serves large organisations across Australia.",
    "",
    "Responsibilities",
    "- Build and test services",
    "",
    "Requirements",
    "- Three years of experience",
  ].join("\n"),
  body_hash: "x",
  scraped_at: "2026-10-18T00:00:00Z",
};

/**
 * The lines for answers. A call under the ceiling also writes a reservation
 * before it is sent (since 22 October 2026); `ceiling-accounting.test.ts`
 * holds those, and here they are left out.
 */
async function usageLines(slug: string): Promise<Array<Record<string, unknown>>> {
  try {
    const raw = await readFile(join(root, "sync", slug, "ai-usage.jsonl"), "utf8");
    return raw
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.reserved_usd === undefined);
  } catch {
    return [];
  }
}

// --- 1. who is researched ------------------------------------------------------------

console.log("\nWho there is to research\n");
{
  check("Private Advertiser is not researched", !employerResearchable("Private Advertiser", "x").researchable);
  check("nor is Confidential, nor a blank name", !employerResearchable("Confidential", "x").researchable && !employerResearchable("  ", "x").researchable);
  check("a nameless advertiser with a suffix is still nameless", !employerResearchable("Private Advertiser Pty Ltd", "x").researchable);
  check(
    "an agency for an unnamed client is not",
    !employerResearchable("Talent International", "on behalf of our client, a major bank").researchable,
  );
  const phrased = ["Our client is a leading bank.", "Our client, a major insurer, is hiring.", "We are recruiting on behalf of a global software company.", "I am hiring for my client."];
  check(
    "however the agency words it, an unnamed client is not researched",
    phrased.every((body) => !employerResearchable("Acme Software", body).researchable),
    phrased.filter((b) => employerResearchable("Acme Software", b).researchable).join(" | "),
  );
  check("a recruitment business by its name is not researched either", !employerResearchable("Hays Recruitment", "x").researchable);
  check(
    "an employer who says 'our client base' or 'our clients' is a named employer",
    employerResearchable("Acme Software", "Our client base has grown, and our clients love what we build.").researchable,
  );
  check("an ordinary employer is researched", employerResearchable("Xero", "Xero is hiring a graduate engineer in Melbourne.").researchable);
  check("and the reason is given either way", employerResearchable("Xero", "x").why !== "" && employerResearchable("Confidential", "x").why !== "");

  check("'I' is first person", speaksInFirstPerson("I built their search"));
  check("so are I'm and my", speaksInFirstPerson("I'm drawn to it") && speaksInFirstPerson("my team built it"));
  check(
    "the employer's own 'we' and 'our' are not",
    !speaksInFirstPerson("We help Australian businesses close their books") && !speaksInFirstPerson("Our mission is to make records simple"),
  );
  check("ME Bank and IT are not first person", !speaksInFirstPerson("ME Bank raised capital for its IT team"));
}

// --- 2. researching an employer ------------------------------------------------------

console.log("\nResearching an employer: only what the page holds is kept\n");
{
  setUsageContext({ profile: "t", step: "score" });
  const prose = await fixture("web-search-prose-response.json");
  const proposals = {
    facts: [
      { url: ABOUT_URL, claim: "RecordPoint makes records-management software for compliance.", quote: ABOUT_SENTENCE, published: "2025-06" },
      { url: ABOUT_URL, claim: "Customers use RecordPoint to manage their records.", quote: CUSTOMERS_SENTENCE, published: "2999-01" },
      {
        url: LINKEDIN_URL,
        claim: "RecordPoint has its headquarters in Bellevue, Washington.",
        quote: "Its listed headquarters is in Bellevue, Washington, with Australian offices including Sydney and Melbourne.",
        published: null,
      },
      { url: "https://example.org/made-up", claim: "RecordPoint won an award.", quote: "RecordPoint won the national records management award this year.", published: null },
      { url: ABOUT_URL, claim: "RecordPoint serves 500 customers worldwide.", quote: CUSTOMERS_SENTENCE, published: null },
      { url: ABOUT_URL, claim: "I think RecordPoint is a good fit for me.", quote: CUSTOMERS_SENTENCE, published: null },
      { url: ABOUT_URL, claim: "RecordPoint does records management.", quote: "records management", published: null },
      { url: ABOUT_URL, claim: "Customers use RecordPoint to manage records.", quote: CUSTOMERS_SENTENCE.toUpperCase(), published: null },
    ],
  };

  const w = world();
  const result = await withModel(
    (call) => (call.searched ? prose : answerPayload(JSON.stringify(proposals))),
    async (calls) => {
      const facts = await researchEmployer(route, AD, w.deps, w.options);
      check("two model calls: a search, then a structuring call with no tool", calls.length === 2 && calls[0]?.searched === true && calls[1]?.searched === false);
      check(
        "the structuring call is in JSON mode and sees the cited pages and the first answer",
        JSON.stringify(calls[1]?.body.text) === JSON.stringify({ format: { type: "json_object" } }) &&
          String(calls[1]?.body.input).includes(`[1] ${ABOUT_URL}`) &&
          String(calls[1]?.body.input).includes("RecordPoint makes enterprise data"),
      );
      check(
        "nothing about the applicant is in either request",
        calls.every((c) => !/Test Person|Danny/i.test(JSON.stringify(c.body))),
      );
      check(
        "the request names the employer, the role, the place and nothing else",
        String(calls[0]?.body.input) === "Employer: RecordPoint\nRole being advertised: Graduate Software Engineer\nLocation: Sydney NSW",
        String(calls[0]?.body.input),
      );
      return facts;
    },
  );

  if ("problem" in result) {
    check("research succeeded", false, JSON.stringify(result));
  } else {
    const web = result.facts.filter((f) => f.source === "web");
    check("only facts whose quote is on the page are kept", web.length > 0 && web.every((f) => PAGES.get(f.url)?.includes(f.quote) === true));
    check(
      "two web facts were kept, from the about page",
      web.length === 2 && web.every((f) => f.url === ABOUT_URL) && web[0]?.quote === ABOUT_SENTENCE && web[1]?.quote === CUSTOMERS_SENTENCE,
      JSON.stringify(web.map((f) => f.quote)),
    );
    // Until 22 October 2026 this page was fetched, and the fact dropped only
    // because its quote was not there. A page on another site is now not the
    // employer's whatever it holds (research-host.test.ts has the rule).
    check("a page on another site is dropped by name as not the employer's", result.dropped.some((d) => /not the employer's/.test(d.why) && d.url === LINKEDIN_URL), JSON.stringify(result.dropped));
    check("and is never fetched", !w.fetched.some((f) => f.url === LINKEDIN_URL), JSON.stringify(w.fetched.map((f) => f.url)));
    check(
      "a URL the search never cited is dropped as one the model wrote",
      result.dropped.some((d) => d.url === "https://example.org/made-up" && /did not cite/.test(d.why)),
    );
    check("and was never fetched", !w.fetched.some((f) => f.host === "example.org"));
    check("a claim that states a figure its quote does not is dropped", result.dropped.some((d) => /500/.test(d.why) && /does not/.test(d.why)));
    check("a fact in the first person is dropped", result.dropped.some((d) => /first person/.test(d.why)));
    check("a quote too short to prove anything is dropped", result.dropped.some((d) => /too short/.test(d.why)));
    check(
      "a repeat of a kept quote, differing only in capitals, is dropped as the same quote",
      !result.facts.some((f) => f.quote === CUSTOMERS_SENTENCE.toUpperCase()) &&
        result.dropped.some((d) => /same quote/.test(d.why)),
    );
    check("a date that is not yet is no date, and a real one is kept as a label", web[0]?.published === "2025-06" && web[1]?.published === null);

    const ad = result.facts.filter((f) => f.source === "ad");
    check(
      "the advertisement's own about-us sentence joins as a fact checked against the ad body",
      ad.length === 1 && ad[0]?.url === AD.url && ad[0]?.quote === ad[0]?.claim && AD.body.includes(ad[0]?.quote ?? "?"),
      JSON.stringify(ad),
    );
    check("ids are assigned in order by code", result.facts.map((f) => f.id).join(",") === "F1,F2,F3", result.facts.map((f) => f.id).join(","));
    check("the employer, its key and the instrument are recorded", result.company === "RecordPoint" && result.key === "recordpoint" && result.researched_by === "api-key:gpt-5.5" && result.researchable);
    check("the time is the injected one", result.researched_at === "2026-10-18T01:00:00.000Z");
  }

  const lines = await usageLines("t");
  check("both calls are filed under research", lines.length === 2 && lines.every((l) => l.step === "research"), JSON.stringify(lines.map((l) => l.step)));
  check("the search is metered with its searches and the structuring call without", lines[0]?.web_search_calls === 1 && lines[1]?.web_search_calls === null);

  const byHost = new Map<string, number[]>();
  for (const f of w.fetched) byHost.set(f.host, [...(byHost.get(f.host) ?? []), f.at]);
  const spaced = [...byHost.values()].every((times) => times.every((t, i) => i === 0 || t - (times[i - 1] ?? 0) >= 1000));
  check("no host was fetched twice inside a second, robots.txt included", spaced && w.fetched.length > 2, JSON.stringify([...byHost.entries()]));
  check("and the throttle had to wait to keep that", w.slept.length > 0 && w.slept.every((ms) => ms > 0 && ms <= 1000));
  check("robots.txt was read before the pages", w.fetched.length > 0 && w.fetched[0]?.url.endsWith("/robots.txt") === true);
}

console.log("\nA quote the employer's page does not hold is dropped by name\n");
{
  setUsageContext({ profile: "t", step: "score" });
  const prose = await fixture("web-search-prose-response.json");
  const offered = {
    facts: [{ url: ABOUT_URL, claim: "RecordPoint opened an office in Perth.", quote: "RecordPoint opened a new office in Perth to serve customers in Western Australia.", published: null }],
  };
  const w = world();
  await withModel(
    (call) => (call.searched ? prose : answerPayload(JSON.stringify(offered))),
    async () => {
      const result = await researchEmployer(route, AD, w.deps, w.options);
      if ("problem" in result) {
        check("research succeeded", false, JSON.stringify(result));
        return;
      }
      check("the page was read", w.fetched.some((f) => f.url === ABOUT_URL));
      check("and the fact dropped as not on it", result.dropped.some((d) => /not on the page/.test(d.why) && d.url === ABOUT_URL), JSON.stringify(result.dropped));
      check("no web fact is kept", !result.facts.some((f) => f.source === "web"));
    },
  );
}

console.log("\nWhat a model offers is bounded, and the malformed are named\n");
{
  setUsageContext({ profile: "t", step: "score" });
  const prose = await fixture("web-search-prose-response.json");
  const valid = { url: ABOUT_URL, claim: "RecordPoint makes records-management software.", quote: ABOUT_SENTENCE, published: null };
  const other = { url: ABOUT_URL, claim: "Customers use RecordPoint to manage records.", quote: CUSTOMERS_SENTENCE, published: null };
  const offered = {
    facts: [
      { claim: "A fact with no page.", quote: "There is no page for this fact, so nothing can check it." },
      "a string, not a fact",
      valid,
      valid,
      valid,
      valid,
      valid,
      valid,
      other,
      other,
    ],
  };
  const w = world();
  await withModel(
    (call) => (call.searched ? prose : answerPayload(JSON.stringify(offered))),
    async () => {
      const result = await researchEmployer(route, AD, w.deps, w.options);
      check("it is not a failure", !("problem" in result), JSON.stringify(result));
      if (!("problem" in result)) {
        const web = result.facts.filter((f) => f.source === "web");
        check("an incomplete fact is dropped, not guessed at", result.dropped.some((d) => /incomplete/.test(d.why)));
        check("so is something that is not a fact at all", result.dropped.filter((d) => /incomplete/.test(d.why)).length === 2);
        check("a repeat is dropped as the same quote", result.dropped.filter((d) => /same quote/.test(d.why)).length === 5);
        check(
          "no more than eight are looked at: the ninth and tenth are not read, and the record says so once",
          result.dropped.filter((d) => /more than 8 facts were offered; 2 were not read/.test(d.why)).length === 1,
        );
        check("so the quote only they held is never kept", web.length === 1 && web[0]?.quote === ABOUT_SENTENCE, JSON.stringify(web.map((f) => f.quote)));
      }
    },
  );
}

console.log("\nThe advertisement's own sentences are checked against the advertisement\n");
{
  const { factsFromAdvertisement } = await import("../src/research/employer-facts.js");
  const GOOD_SENTENCE = "RecordPoint is a data and records management software company that serves large organisations across Australia.";
  const FIRST_PERSON = "I founded RecordPoint in the early days and I still run the engineering team today.";
  const SHORT = "We build software.";
  const MISSING = "RecordPoint is opening a new office in Dublin next year to serve European customers.";
  const ad: RawAd = { ...AD, body: `About RecordPoint\n${GOOD_SENTENCE} ${FIRST_PERSON} ${SHORT}\n` };
  const dropped: EmployerFacts["dropped"] = [];
  const facts = factsFromAdvertisement(ad, new Set(), dropped, [GOOD_SENTENCE, FIRST_PERSON, SHORT, MISSING, GOOD_SENTENCE]);
  check("a sentence in the body is a fact", facts.length === 1 && facts[0]?.quote === GOOD_SENTENCE && facts[0]?.source === "ad" && facts[0]?.url === AD.url);
  check("one the body does not hold is dropped by name", dropped.some((d) => /not in the advertisement/.test(d.why) && d.claim.startsWith("RecordPoint is opening")), JSON.stringify(dropped));
  check("one in the first person is dropped", dropped.some((d) => /first person/.test(d.why)));
  check("one too short to prove anything is dropped", dropped.some((d) => /too short/.test(d.why)));
  check("a sentence already held is not a second fact", facts.length === 1 && dropped.length === 3);
  const web = new Set([GOOD_SENTENCE.toLowerCase()]);
  check("nor is one a web fact already quotes", factsFromAdvertisement(ad, web, [], [GOOD_SENTENCE]).length === 0);
}

console.log("\nA search that cites nothing is an empty answer, not an error\n");
{
  setUsageContext({ profile: "t", step: "score" });
  const uncited = await fixture("web-search-response.json");
  const w = world();
  await withModel(
    () => uncited,
    async (calls) => {
      const result = await researchEmployer(route, AD, w.deps, w.options);
      check("one call was made, because nothing it said can be checked", calls.length === 1, String(calls.length));
      check("and it is not a failure", !("problem" in result));
      if (!("problem" in result)) {
        check("the advertisement's sentence is still a fact", result.facts.length === 1 && result.facts[0]?.source === "ad" && result.facts[0]?.id === "F1");
        check("the empty search is on the record", result.dropped.some((d) => /no url_citation/.test(d.why)), JSON.stringify(result.dropped));
        check("and still researchable", result.researchable);
      }
      check("no page was fetched", w.fetched.length === 0);
    },
  );
}

console.log("\nNothing is sent when nothing may be\n");
{
  setUsageContext({ profile: "t", step: "score" });
  const before = (await usageLines("t")).length;
  const w = world();
  const nobody: RawAd = { ...AD, company: "Private Advertiser" };
  await withModel(
    () => {
      throw new Error("no call expected");
    },
    async (calls) => {
      const result = await researchEmployer(route, nobody, w.deps, w.options);
      check("a nameless advertiser costs no call", calls.length === 0 && !("problem" in result) && !result.researchable && result.facts.length === 0);
      check("and says why", !("problem" in result) && /identifies nobody/.test(result.why_not ?? ""), JSON.stringify(result));
      check("and names no instrument, with the constant a consumer compares against", !("problem" in result) && result.researched_by === UNRESEARCHED_BY && UNRESEARCHED_BY === "none");
      const agency = await researchEmployer(route, { ...AD, company: "Acme Software", body: "On behalf of our client, a major bank, we seek an engineer." }, w.deps, w.options);
      check("an agency's unnamed client costs no call either", calls.length === 0 && !("problem" in agency) && !agency.researchable);

      const router: ModelRoute = { kind: "local-router", url: "http://router.local/v1/chat/completions", apiKey: "", model: "auto/best-fast" };
      const routed = await researchEmployer(router, AD, w.deps, w.options);
      check("the local router cannot search, so research is refused", "problem" in routed && routed.problem === "no_route" && calls.length === 0, JSON.stringify(routed));

      setUsageContext(null);
      const unattributed = await researchEmployer(route, AD, w.deps, w.options);
      check("with no profile on the usage context nothing is sent", "problem" in unattributed && unattributed.problem === "no_profile" && calls.length === 0);

      await mkdir(join(root, "sync", "broke"), { recursive: true });
      const spent = Array.from({ length: 12 }, () =>
        JSON.stringify({ at: localDay(new Date()), profile: "broke", step: "research", route: "api-key", model: "unknown-model", prompt_tokens: null, completion_tokens: null, ok: true, web_search_calls: null }),
      );
      await writeFile(join(root, "sync", "broke", "ai-usage.jsonl"), `${spent.join("\n")}\n`, "utf8");
      setUsageContext({ profile: "broke", step: "score" });
      const broke = await researchEmployer(route, AD, w.deps, w.options);
      check("a spent ceiling stops the research before a call", "problem" in broke && broke.problem === "over_budget" && calls.length === 0, JSON.stringify(broke));
      check("and no page was fetched for any of these", w.fetched.length === 0);
      // The ceiling is the host's: taken away again, or every profile after
      // this would be stopped by "broke"'s spending too.
      await rm(join(root, "sync", "broke", "ai-usage.jsonl"));
    },
  );
  setUsageContext({ profile: "t", step: "score" });
  check("and nothing was recorded for them", (await usageLines("t")).length === before);
}

console.log("\nThe fetch limit\n");
{
  const clock = { t: 5_000 };
  const starts: Array<{ host: string; at: number }> = [];
  const slept: number[] = [];
  const inner: FetchDeps = {
    lookup: async () => [{ address: "93.184.216.34" }],
    fetch: (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      starts.push({ host: new URL(url).hostname, at: clock.t });
      return new Response("ok");
    }) as typeof fetch,
  };
  const limited = throttledPerHost(inner, { sleep: async (ms) => { slept.push(ms); clock.t += ms; }, clock: () => clock.t });
  await limited.fetch("https://a.example/robots.txt");
  await limited.fetch("https://a.example/page");
  await limited.fetch("https://b.example/page");
  await Promise.all([limited.fetch("https://a.example/x"), limited.fetch("https://a.example/y")]);
  const a = starts.filter((s) => s.host === "a.example").map((s) => s.at);
  check("two fetches to one host start a second apart", a.length === 4 && a.every((t, i) => i === 0 || t - (a[i - 1] ?? 0) >= 1000), JSON.stringify(a));
  check("another host does not wait for it", starts.find((s) => s.host === "b.example")?.at === (a[1] ?? 0));
  check("two in flight at once are queued, not started together", (a[3] ?? 0) - (a[2] ?? 0) >= 1000);
}

// --- 3. keeping what was found -------------------------------------------------------

console.log("\nKeeping an employer's facts for 30 days\n");
{
  const kept: EmployerFacts = {
    company: "RecordPoint Pty Ltd",
    key: "recordpoint",
    researched_at: "2026-10-01T00:00:00.000Z",
    researched_by: "api-key:gpt-5.5",
    researchable: true,
    facts: [{ id: "F1", claim: "A claim.", quote: ABOUT_SENTENCE, url: ABOUT_URL, title: "About", published: "2025-06", source: "web" }],
    dropped: [{ claim: "x", url: "", why: "y" }],
  };
  await saveEmployerFacts(syncDir, kept);
  const files = await readdir(join(syncDir, "employer-facts"));
  check("they are saved under the employer's file name", files.length === 1 && files[0] === "recordpoint.json", files.join(","));
  const fresh = await loadEmployerFacts(syncDir, "RecordPoint", new Date("2026-10-20T00:00:00Z"));
  check("and read back inside the 30 days, by any spelling of the employer", fresh !== null && JSON.stringify(fresh) === JSON.stringify(kept));
  check("after 30 days they are not believed", (await loadEmployerFacts(syncDir, "RecordPoint", new Date("2026-11-05T00:00:00Z"))) === null);
  check("another employer has none", (await loadEmployerFacts(syncDir, "Somebody Else", new Date("2026-10-20T00:00:00Z"))) === null);
  await writeFile(join(syncDir, "employer-facts", "garbled.json"), "{not json", "utf8");
  check("a file that will not parse is no facts, to be found again", (await loadEmployerFacts(syncDir, "Garbled", new Date())) === null);
  await writeFile(join(syncDir, "employer-facts", "shape.json"), JSON.stringify({ company: "Shape", facts: "no" }), "utf8");
  check("so is one that is not an EmployerFacts", (await loadEmployerFacts(syncDir, "Shape", new Date())) === null);
  const leftovers = (await readdir(join(syncDir, "employer-facts"))).filter((n) => n.endsWith(".tmp"));
  check("no temporary file is left behind", leftovers.length === 0);
}

// --- 4. the notes' door --------------------------------------------------------------

const FACT: EmployerFact = {
  id: "F1",
  claim: "RecordPoint processes 15 million data transactions a day.",
  quote: "RecordPoint processes 15 million data transactions a day for its customers.",
  url: ABOUT_URL,
  title: "About RecordPoint",
  published: "2025-06",
  source: "web",
};
const GOOD: NotesDraft = {
  id: "acme",
  company: "RecordPoint",
  job_title: "Graduate Software Engineer",
  standard: DOCUMENT_STANDARD,
  written_at: "2026-10-18T01:00:00Z",
  written_by: "api-key:gpt-5.5",
  researchable: true,
  summary: "A graduate engineering role at a records-management software company; the recorded evidence fits the build-and-test work.",
  angle: "RecordPoint runs records at scale, so a graduate who has shipped tested software is useful to its platform team.",
  angle_fact_ids: ["F1"],
  facts: [FACT],
  lead_with: ["block:work-harbourlinetax", "block:study-capstone"],
  gaps: ["Kubernetes is asked for and no block records it."],
  interview_prep: ["Be ready to explain how the 100% test coverage was reached."],
};
const CTX = {
  writableBlockIds: new Set(["block:work-harbourlinetax", "block:study-capstone"]),
  personName: "Test Person",
  sotNumbers: new Set(["100", "2026", "2025", "5", "1"]),
  adNumbers: new Set<string>(),
};
const problemsOf = (notes: NotesDraft): string[] => researchNotesProblems(notes, CTX);

// 25 October 2026, `score:ai --prepare` on the Pi (claude-cli, sonnet): three
// roles were each lost for the day at this door. Two gaps repeated a figure the
// role's own advertisement printed, and a gap is what the advertisement asks
// for, so the door was too narrow there. The third answered every lead_with id
// without its "block:" prefix, because the request listed a block as
// "block:road-safety-ml: Role": the door was right, and the request changed.
const FERRERO_AD = "Join our Revenue & Trade Management team for a paid, full-time internship from December 2026 to mid-February 2027.";
const OCHRE_AD = "How to apply\n\nApplications close: Wednesday 21 October 2026.";
/** Five gaps with no figure, so the line under test is the sixth, as Ferrero's was. */
const FIGURELESS_GAPS = [
  "Power BI is asked for and no block records it.",
  "SAP is asked for and no block records it.",
  "Trade promotion analysis is asked for and no block records it.",
  "Fast-moving consumer goods experience is asked for and no block records it.",
  "Revenue management is asked for and no block records it.",
];
const FERRERO_GAP = "The internship is full-time from December 2026 to mid-February 2027, and no block records availability over that summer.";
const OCHRE_GAP = "Applications closed on Wednesday 21 October 2026, so the advertisement may no longer be open.";
const ASX_LEAD_WITH = ["study-teacher-shortage", "road-safety-ml", "super-compare", "trading-system", "study-econometrics-climate-growth", "temp-gateway"];

console.log("\nThe door's checks\n");
{
  check("good notes have no problems", problemsOf(GOOD).length === 0, problemsOf(GOOD).join(" | "));
  check("a first-person fact is refused", researchNotesProblems({ ...GOOD, facts: [{ ...FACT, claim: "I built their search" }] }, CTX).length > 0);
  check("so is a first-person quote", problemsOf({ ...GOOD, facts: [{ ...FACT, quote: "I joined RecordPoint because it processes 15 million data transactions a day." }] }).some((p) => /first person/.test(p)));
  check("a fact naming the person is refused", problemsOf({ ...GOOD, facts: [{ ...FACT, claim: "Test Person contributed to RecordPoint's 15 million data transactions." }] }).some((p) => /names Test Person/.test(p)));
  check("the employer's own 'we' is not first person", problemsOf({ ...GOOD, facts: [{ ...FACT, quote: "We process 15 million data transactions a day for our customers." }] }).length === 0);
  check("a fact with no url is refused", problemsOf({ ...GOOD, facts: [{ ...FACT, url: "" }] }).some((p) => /no url/.test(p)));
  check("a web fact whose url is not a web page is refused", problemsOf({ ...GOOD, facts: [{ ...FACT, url: "file:///etc/passwd" }] }).some((p) => /not a web page/.test(p)));
  check("a fact with no quote is refused", problemsOf({ ...GOOD, facts: [{ ...FACT, quote: "  " }] }).some((p) => /no quote/.test(p)));
  check("two facts with one id are refused", problemsOf({ ...GOOD, facts: [FACT, { ...FACT }] }).some((p) => /used twice/.test(p)));
  check("an angle resting on an id that is not a fact is refused", problemsOf({ ...GOOD, angle_fact_ids: ["F9"] }).some((p) => /F9/.test(p)));
  check("an unknown lead_with block is refused", researchNotesProblems({ ...GOOD, lead_with: ["block:nope"] }, CTX).length > 0);
  check(
    "a block on the leave-off list is not a block to lead with",
    problemsOf({ ...GOOD, lead_with: ["block:work-leftoff"] }).some((p) => /block:work-leftoff/.test(p)),
  );
  check("a gap stating a figure that is nowhere is refused", problemsOf({ ...GOOD, gaps: ["The ad asks for 7 years of Kubernetes."] }).some((p) => /gap 1 states 7/.test(p)));
  check("a preparation line stating one is refused", problemsOf({ ...GOOD, interview_prep: ["Say you led a team of 12."] }).some((p) => /preparation line 1 states 12/.test(p)));
  check("so is an angle with one", problemsOf({ ...GOOD, angle: "RecordPoint has 400 staff, so it is stable." }).some((p) => /angle states 400/.test(p)));
  // The angle is about the employer and is what a writer reads, so it takes its
  // figures from the quotes of the facts it rests on and from nothing else. Each
  // of the review's probe strings is here, and each was accepted before.
  const DATED: EmployerFact = { ...FACT, published: "2024-03-17" };
  const ctx40 = { ...CTX, sotNumbers: new Set([...CTX.sotNumbers, "40"]) };
  const angleProblems = (angle: string, over: Partial<NotesDraft> = {}, ctx = ctx40): string[] =>
    researchNotesProblems({ ...GOOD, facts: [DATED], angle, ...over }, ctx);
  check("a year read only from a fact's date is not a source for the angle", angleProblems("RecordPoint launched the product in 2024.").some((p) => /the angle states 2024/.test(p)));
  check("nor is the day of it", angleProblems("RecordPoint now has 17 product teams.").some((p) => /the angle states 17/.test(p)));
  check("nor is a figure that is only in USER.md", angleProblems("RecordPoint grew 40% last year.").some((p) => /the angle states 40/.test(p)));
  check("nor one from the applicant's own blocks, in a sentence about the employer", angleProblems("RecordPoint reached 100% uptime.").some((p) => /the angle states 100/.test(p)));
  check("the quote of a fact the angle rests on is a source", angleProblems("RecordPoint handles 15 million transactions a day.").length === 0);
  const OTHER: EmployerFact = { ...FACT, id: "F2", claim: "RecordPoint has 99 offices.", quote: "RecordPoint has 99 offices across the region, said its chief executive." };
  const twoFacts = { facts: [FACT, OTHER] };
  check(
    "a fact's quote is a source only if the angle cites that fact",
    angleProblems("RecordPoint has 99 offices.", { ...twoFacts, angle_fact_ids: ["F1"] }).some((p) => /the angle states 99/.test(p)) &&
      angleProblems("RecordPoint has 99 offices.", { ...twoFacts, angle_fact_ids: ["F1", "F2"] }).length === 0,
  );
  check("a date is no source in a gap or a preparation line either", [
    researchNotesProblems({ ...GOOD, facts: [DATED], gaps: ["The platform launched in 2024, so it is young."] }, CTX).some((p) => /gap 1 states 2024/.test(p)),
    researchNotesProblems({ ...GOOD, facts: [DATED], interview_prep: ["Ask about the 17 teams."] }, CTX).some((p) => /preparation line 1 states 17/.test(p)),
  ].every(Boolean));
  check(
    "nor is a claim: only the quote is, so a figure the model added to a claim is not allowed",
    researchNotesProblems({ ...GOOD, facts: [{ ...FACT, claim: "RecordPoint has 12 offices." }], gaps: ["Ask about the 12 offices."] }, CTX).some((p) => /gap 1 states 12/.test(p)),
  );

  check("an angle in the first person is refused", angleProblems("I am drawn to RecordPoint because I care about records.", { facts: [FACT] }).some((p) => /the angle is written in the first person/.test(p)));
  check("so is I'm, and my", angleProblems("I'm sure RecordPoint suits my work.", { facts: [FACT] }).some((p) => /first person/.test(p)));
  check("an angle naming the applicant is refused", angleProblems("Test Person built a similar platform at Harbourline Tax, which RecordPoint needs.", { facts: [FACT] }).some((p) => /the angle names Test Person/.test(p)));
  const danny = { ...CTX, personName: "Sam Example" };
  check(
    "so is the first name alone, with an apostrophe or without",
    angleProblems("Sam's platform at Harbourline Tax would suit RecordPoint.", { facts: [FACT] }, danny).some((p) => /the angle names Sam Example/.test(p)) &&
      angleProblems("RecordPoint would hire Sam for the platform team.", { facts: [FACT] }, danny).some((p) => /the angle names Sam Example/.test(p)) &&
      angleProblems("Sam Example built it.", { facts: [FACT] }, danny).some((p) => /the angle names Sam Example/.test(p)),
  );
  check(
    "the full name is checked on its own, for a first name too short to match alone",
    angleProblems("Al Li built a similar platform at Harbourline Tax.", { facts: [FACT] }, { ...CTX, personName: "Al Li" }).some((p) => /the angle names Al Li/.test(p)),
  );
  check(
    "a first name that is also a word is refused only when written as a name",
    angleProblems("RecordPoint will mark its anniversary with a release.", { facts: [FACT] }, { ...CTX, personName: "Mark Smith" }).length === 0 &&
      angleProblems("Mark's platform would suit RecordPoint.", { facts: [FACT] }, { ...CTX, personName: "Mark Smith" }).some((p) => /the angle names/.test(p)),
  );
  check(
    "an angle that addresses the applicant is refused",
    ["You want to work on records governance, and RecordPoint is where that work is.", "Your background suits a records platform.", "You're the kind of engineer RecordPoint hires."].every((angle) =>
      angleProblems(angle, { facts: [FACT] }).some((p) => /the angle addresses the applicant/.test(p)),
    ),
  );
  check("young and youth are not 'you'", angleProblems("RecordPoint is a young company with a youth programme.", { facts: [FACT] }).length === 0);
  check("a clean angle passes, for either applicant", problemsOf(GOOD).length === 0 && researchNotesProblems(GOOD, danny).length === 0);
  check("the summary, written to the applicant, is not held to the angle's rules", problemsOf({ ...GOOD, summary: "You may find the fit weaker than the ad suggests." }).length === 0);

  check("a figure in USER.md is allowed in a gap", problemsOf({ ...GOOD, gaps: ["No block shows the 100% coverage being held on a larger system."] }).length === 0);
  check("a figure in a fact is allowed, in the angle too", problemsOf({ ...GOOD, angle: "RecordPoint handles 15 million transactions a day, so scale matters." }).length === 0);
  check("a figure in the advertised title is allowed", problemsOf({ ...GOOD, job_title: "2027 Graduate Engineer", gaps: ["The 2027 intake is the one to apply for."] }).length === 0);
  check("a fact id written into a line is not a figure", problemsOf({ ...GOOD, interview_prep: ["Know the claim in F1 well."] }).length === 0);
  check("an unsafe id is refused", problemsOf({ ...GOOD, id: "../../victim/x" }).some((p) => /not a job id/.test(p)));
  check("empty prose is refused", problemsOf({ ...GOOD, angle: " " }).some((p) => /angle is empty/.test(p)) && problemsOf({ ...GOOD, summary: "" }).some((p) => /summary is empty/.test(p)));
  check(
    "a list that is not a list of strings is refused, not crashed on",
    problemsOf({ ...GOOD, gaps: "none" as unknown as string[] }).some((p) => /gaps must be a list/.test(p)),
  );
  check("an unresearchable role with no facts and no angle ids is clean", problemsOf({ ...GOOD, researchable: false, facts: [], angle_fact_ids: [] }).length === 0);
}

console.log("\nThe refusals of 25 October 2026\n");
{
  const ferrero: NotesDraft = { ...GOOD, job_title: "Business Intelligence Intern: Revenue & Trade Management", gaps: [...FIGURELESS_GAPS, FERRERO_GAP] };
  const ferreroAd = { ...CTX, adNumbers: extractNumbers(FERRERO_AD) };
  check(
    "reproduced: with no advertisement to read, Ferrero's sixth gap is refused as it was on the Pi",
    researchNotesProblems(ferrero, CTX).some((p) => /^gap 6 states 2027,/.test(p)),
    researchNotesProblems(ferrero, CTX).join(" | "),
  );
  check(
    "Ferrero: a figure the role's advertisement prints is a source for a gap",
    researchNotesProblems(ferrero, ferreroAd).length === 0,
    researchNotesProblems(ferrero, ferreroAd).join(" | "),
  );

  const ochre: NotesDraft = { ...GOOD, job_title: "Software Engineer", gaps: [...FIGURELESS_GAPS, "Remote work is not offered and no block says where the applicant can work.", OCHRE_GAP] };
  const ochreAd = { ...CTX, adNumbers: extractNumbers(OCHRE_AD) };
  check("reproduced: Ochre's seventh gap is refused as it was on the Pi", researchNotesProblems(ochre, CTX).some((p) => /^gap 7 states 21,/.test(p)));
  check("Ochre: its closing date, printed in its advertisement, is a source for that gap", researchNotesProblems(ochre, ochreAd).length === 0, researchNotesProblems(ochre, ochreAd).join(" | "));

  check(
    "a figure the advertisement does not print is still refused in a gap, and the refusal names the advertisement among the sources",
    researchNotesProblems({ ...GOOD, gaps: ["The internship needs 3 days a week in the office."] }, ferreroAd).some(
      (p) => /^gap 1 states 3, which is in none of USER\.md, the advertisement, a fact's quote and the advertised title$/.test(p),
    ),
  );
  check(
    "the advertisement is no source for a preparation line",
    researchNotesProblems({ ...GOOD, interview_prep: ["Be ready to confirm you can work until mid-February 2027."] }, ferreroAd).some(
      (p) => /^preparation line 1 states 2027, which is in none of USER\.md, a fact's quote and the advertised title$/.test(p),
    ),
  );
  check(
    "nor for the angle, which takes its figures from the quotes it rests on",
    researchNotesProblems({ ...GOOD, angle: "RecordPoint runs its internship until mid-February 2027, so it plans ahead." }, ferreroAd).some((p) => /the angle states 2027/.test(p)),
  );

  const asxBlocks = { ...CTX, writableBlockIds: new Set(ASX_LEAD_WITH.map((id) => `block:${id}`)) };
  const asx = researchNotesProblems({ ...GOOD, lead_with: ASX_LEAD_WITH }, asxBlocks);
  check(
    "ASX: a lead_with id without its block: prefix is still refused, every one by name",
    ASX_LEAD_WITH.every((id) => asx.includes(`lead_with names "${id}", which is not a block a document may be written from`)),
    asx.join(" | "),
  );
  check(
    "and the same blocks named by their exact ids pass",
    researchNotesProblems({ ...GOOD, lead_with: ASX_LEAD_WITH.map((id) => `block:${id}`) }, asxBlocks).length === 0,
  );
}

console.log("\nLanding notes\n");
{
  // Final review B, finding 9 (22 October 2026): the door kept whatever facts
  // it was handed. Its only caller copied them from the verified store, but the
  // quotes are exactly what lets an employer figure through guardrail 5, so a
  // later caller could land a quote no page ever held. Every fact must now be
  // one the store holds, id, quote and page alike.
  const refusedWith = async (notes: NotesDraft): Promise<string> =>
    landResearchNotes(profile, notes).then(
      () => "",
      (err: unknown) => (err instanceof BatchRefused ? err.message : `not a BatchRefused: ${String(err)}`),
    );
  // The door reads whose notes these are from the role itself, its evaluation
  // or else its advertisement (security review of 217eaa5), so every role
  // landed below is advertised on disk by the employer its notes name.
  await mkdir(join(syncDir, "raw"), { recursive: true });
  await mkdir(join(syncDir, "jobs"), { recursive: true });
  const advertise = async (id: string, company: string): Promise<void> =>
    writeFile(join(syncDir, "raw", `${id}.json`), JSON.stringify({ ...AD, id, company }), "utf8");
  for (const id of ["acme", "s1", "s2", "s3", "s4", "l1", "l2", ...Array.from({ length: 12 }, (_, i) => `r${String(i + 1)}`)]) await advertise(id, "RecordPoint");
  await advertise("s5", "Nobody Pty Ltd");
  await advertise("s7", "Nobody Pty Ltd");
  await advertise("s6", "Agency Co");
  // Section 3 left a RecordPoint store whose F1 is another quote.
  const otherQuote = await refusedWith({ ...GOOD, id: "s1" });
  check("a fact whose quote the verified store does not hold is refused", /F1/.test(otherQuote) && /verified/.test(otherQuote), otherQuote.slice(0, 300));
  const STORE: EmployerFacts = {
    company: "RecordPoint",
    key: "recordpoint",
    researched_at: "2026-09-01T00:00:00.000Z",
    researched_by: "api-key:gpt-5.5",
    researchable: true,
    facts: [FACT],
    dropped: [],
  };
  await saveEmployerFacts(syncDir, STORE);
  const unknownId = await refusedWith({ ...GOOD, id: "s2", facts: [FACT, { ...FACT, id: "F2" }], angle_fact_ids: ["F1"] });
  check("a fact id the store does not have is refused", /F2/.test(unknownId) && /verified/.test(unknownId), unknownId.slice(0, 300));
  const otherPage = await refusedWith({ ...GOOD, id: "s3", facts: [{ ...FACT, url: "https://www.recordpoint.com/elsewhere" }] });
  check("so is the right quote on another page", /F1/.test(otherPage), otherPage.slice(0, 300));
  const adFact = await refusedWith({ ...GOOD, id: "s4", facts: [FACT, { ...FACT, id: "F2", source: "ad", url: AD.url, quote: "RecordPoint is hiring graduates into its platform team this year." }] });
  check("an advertisement's fact is checked the same way", /F2/.test(adFact), adFact.slice(0, 300));
  const noStore = await refusedWith({ ...GOOD, id: "s5", company: "Nobody Pty Ltd" });
  check("notes with facts for an employer with no store on file are refused", /Nobody/.test(noStore) && /verified/.test(noStore), noStore.slice(0, 300));
  await saveEmployerFacts(syncDir, { ...STORE, company: "Agency Co", key: "agency co", researchable: false, why_not: "an agency" });
  const unresearched = await refusedWith({ ...GOOD, id: "s6", company: "Agency Co" });
  check("a store that says the employer was not researched vouches for no fact", /F1/.test(unresearched), unresearched.slice(0, 300));
  const factless = await refusedWith({ ...GOOD, id: "s7", company: "Nobody Pty Ltd", researchable: false, facts: [], angle_fact_ids: [] });
  check("control: notes with no facts need no store", factless === "", factless.slice(0, 300));
  const stamped = (await readdir(join(syncDir, "research-notes"))).filter((n) => /^s[1-6]\.json$/.test(n));
  check("and nothing refused was written", stamped.length === 0, stamped.join(","));

  // Security review of 217eaa5: the store was found by the draft's own
  // `company`, so a caller could name another employer whose store holds facts
  // and land them under this role. The role names its employer now.
  const OTHER_FACT: EmployerFact = { ...FACT, quote: "Other Employer processes 15 million data transactions a day for its customers.", claim: "Other Employer processes 15 million data transactions a day.", url: "https://www.other.example/about" };
  await saveEmployerFacts(syncDir, { ...STORE, company: "Other Employer", key: "other employer", facts: [OTHER_FACT] });
  const laundered = await refusedWith({ ...GOOD, id: "l1", company: "Other Employer", facts: [OTHER_FACT] });
  check(
    "laundering refused: notes naming another employer, whose store holds the facts, for a role RecordPoint advertises",
    /advertised by "RecordPoint"/.test(laundered) && /F1/.test(laundered),
    laundered.slice(0, 400),
  );
  await writeFile(join(syncDir, "raw", "l2.json"), JSON.stringify({ ...AD, id: "l2", company: "Other Employer" }), "utf8");
  await writeFile(join(syncDir, "jobs", "l2.json"), JSON.stringify({ id: "l2", company: "RecordPoint", job_title: "Graduate Software Engineer" }), "utf8");
  const byEvaluation = await refusedWith({ ...GOOD, id: "l2", company: "Other Employer", facts: [OTHER_FACT] });
  check("the evaluation names the employer before the advertisement does", /advertised by "RecordPoint"/.test(byEvaluation), byEvaluation.slice(0, 400));
  const unread = await refusedWith({ ...GOOD, id: "l3" });
  check("a role that cannot be read refuses, and the draft's own company is never used instead", /role l3 cannot be read/.test(unread), unread.slice(0, 400));
  const launderedWritten = (await readdir(join(syncDir, "research-notes"))).filter((n) => /^l\d\.json$/.test(n));
  check("and none of them was written", launderedWritten.length === 0, launderedWritten.join(","));

  // The figures a gap may repeat are read from the role's own stored
  // advertisement (25 October 2026), so they cannot come from the draft or from
  // another role.
  await writeFile(join(syncDir, "raw", "g1.json"), JSON.stringify({ ...AD, id: "g1", company: "RecordPoint", body: `${AD.body ?? ""}\n\n${FERRERO_AD}` }), "utf8");
  await advertise("g2", "RecordPoint");
  await advertise("g3", "RecordPoint");
  const ferreroGap = { ...GOOD, gaps: [FERRERO_GAP] };
  const fromItsAd = await refusedWith({ ...ferreroGap, id: "g1" });
  check("a gap repeating a figure the role's stored advertisement prints lands", fromItsAd === "", fromItsAd.slice(0, 300));
  const notItsAd = await refusedWith({ ...ferreroGap, id: "g2" });
  check("the same gap for a role whose advertisement does not print it is refused", /gap 1 states 2027/.test(notItsAd), notItsAd.slice(0, 300));
  const carried = await refusedWith({ ...ferreroGap, id: "g3", body: FERRERO_AD } as NotesDraft);
  check("and a draft carrying the advertisement's text itself widens nothing", /gap 1 states 2027/.test(carried), carried.slice(0, 300));
  const gWritten = (await readdir(join(syncDir, "research-notes"))).filter((n) => /^g\d\.json$/.test(n));
  check("only the one that passed was written", gWritten.join(",") === "g1.json", gWritten.join(","));

  const landed = await landResearchNotes(profile, GOOD);
  check("landing stamps a 16-hex digest", /^[0-9a-f]{16}$/.test(landed.digest), landed.digest);
  check("facts the store holds land, from a store older than the 30 days research is reused for", landed.facts.length === 1 && landed.facts[0]?.id === "F1");
  const onDisk = JSON.parse(await readFile(join(syncDir, "research-notes", "acme.json"), "utf8")) as { digest?: string; id?: string };
  check("and writes sync/<slug>/research-notes/<id>.json", onDisk.id === "acme" && onDisk.digest === landed.digest);
  check("the digest ignores the id and the time", notesDigest({ ...GOOD, id: "other", written_at: "2027-01-01T00:00:00Z" }) === landed.digest);
  check("and who wrote it", notesDigest({ ...GOOD, written_by: "api-key:another-model" }) === landed.digest);
  check("but not what it says", notesDigest({ ...GOOD, angle: `${GOOD.angle} More.` }) !== landed.digest);
  check("or the facts behind it", notesDigest({ ...GOOD, facts: [{ ...FACT, quote: `${FACT.quote} Also.` }] }) !== landed.digest);
  const reordered = JSON.parse(
    JSON.stringify({
      interview_prep: GOOD.interview_prep,
      facts: [{ source: FACT.source, published: FACT.published, title: FACT.title, url: FACT.url, quote: FACT.quote, claim: FACT.claim, id: FACT.id }],
      gaps: GOOD.gaps,
      lead_with: GOOD.lead_with,
      angle_fact_ids: GOOD.angle_fact_ids,
      angle: GOOD.angle,
      summary: GOOD.summary,
      researchable: GOOD.researchable,
      standard: GOOD.standard,
      job_title: GOOD.job_title,
      company: GOOD.company,
      written_by: "x",
      written_at: "y",
      id: "z",
    }),
  ) as NotesDraft;
  check("the digest does not depend on the order of the keys", notesDigest(reordered) === landed.digest);
  const counted = (await readdir(join(syncDir, "research-notes"))).filter((n) => n.endsWith(".tmp"));
  check("no temporary file is left behind", counted.length === 0);

  const loaded = await loadResearchNotes(syncDir, "acme");
  check("loadResearchNotes reads them back", loaded !== null && JSON.stringify(loaded) === JSON.stringify(landed));
  check("an unknown role has none", (await loadResearchNotes(syncDir, "nobody")) === null);
  check("an id that is not a job id is none, and joins no path", (await loadResearchNotes(syncDir, "../acme")) === null);

  const edited = { ...landed, angle: "Edited by hand." };
  await writeFile(join(syncDir, "research-notes", "edited.json"), JSON.stringify({ ...edited, id: "edited" }), "utf8");
  const reread = await loadResearchNotes(syncDir, "edited");
  check("notes edited after landing carry the digest of what they now say", reread !== null && reread.digest !== landed.digest && reread.digest === notesDigest({ ...edited, id: "edited" }));
  await writeFile(join(syncDir, "research-notes", "garbled.json"), "{nope", "utf8");
  check("a file that will not parse is no notes", (await loadResearchNotes(syncDir, "garbled")) === null);
  await writeFile(join(syncDir, "research-notes", "wrongid.json"), JSON.stringify({ ...landed, id: "someone-else" }), "utf8");
  check("notes filed under another role's id are no notes", (await loadResearchNotes(syncDir, "wrongid")) === null);

  const refusals: Array<[string, NotesDraft, RegExp]> = [
    ["a first-person fact", { ...GOOD, id: "r1", facts: [{ ...FACT, claim: "I built their search" }] }, /first person/],
    ["an unknown block", { ...GOOD, id: "r2", lead_with: ["block:nope"] }, /block:nope/],
    ["a left-off block", { ...GOOD, id: "r3", lead_with: ["block:work-leftoff"] }, /block:work-leftoff/],
    ["a stray figure", { ...GOOD, id: "r4", gaps: ["Needs 9 certifications."] }, /gap 1 states 9/],
    ["an angle on no fact", { ...GOOD, id: "r5", angle_fact_ids: ["F7"] }, /F7/],
    ["an unsafe id", { ...GOOD, id: "../r6" }, /not a job id/],
    ["an angle stating a figure that is only in USER.md", { ...GOOD, id: "r8", angle: "RecordPoint reached 100% uptime, so scale matters." }, /the angle states 100/],
    ["an angle in the first person", { ...GOOD, id: "r9", angle: "I am drawn to RecordPoint because I care about records." }, /the angle is written in the first person/],
    ["an angle naming the applicant", { ...GOOD, id: "r10", angle: "Test Person built a similar platform at Harbourline Tax, which RecordPoint needs." }, /the angle names Test Person/],
    ["an angle addressing the applicant", { ...GOOD, id: "r11", angle: "You want to work on records governance, and RecordPoint is where that work is." }, /the angle addresses the applicant/],
    ["an angle whose only figure is a fact's date", { ...GOOD, id: "r12", facts: [{ ...FACT, published: "2024-03-17" }], angle: "RecordPoint launched the product in 2024." }, /the angle states 2024/],
  ];
  for (const [name, notes, pattern] of refusals) {
    let refused = "";
    try {
      await landResearchNotes(profile, notes);
    } catch (err: unknown) {
      refused = err instanceof BatchRefused ? err.message : `not a BatchRefused: ${String(err)}`;
    }
    const written = (await readdir(join(syncDir, "research-notes"))).filter((n) => /^r\d+\.json$/.test(n));
    check(`${name} is refused by name with BatchRefused`, pattern.test(refused), refused.slice(0, 200));
    check(`and nothing is written for it`, written.length === 0, written.join(","));
  }
  const twoProblems = await landResearchNotes(profile, { ...GOOD, id: "r7", lead_with: ["block:nope"], gaps: ["Needs 9 certifications."] }).then(
    () => "",
    (err: unknown) => String(err),
  );
  check("every problem is named, not only the first", /block:nope/.test(twoProblems) && /gap 1 states 9/.test(twoProblems), twoProblems.slice(0, 300));
}

// --- 5. writing the notes ------------------------------------------------------------

console.log("\nWriting the notes\n");
{
  setUsageContext({ profile: "t", step: "score" });
  const job = {
    id: "acme",
    job_title: "Graduate Software Engineer",
    company: "RecordPoint",
    url: AD.url,
    date_found: "2026-10-18",
    fitness_score: 72,
    gap_analysis: "",
    talking_points: [],
    resume_path: "acme.pdf",
    source_of_truth_blocks: ["block:work-harbourlinetax"],
  } as unknown as JobOpportunity;
  const employer: EmployerFacts = {
    company: "RecordPoint",
    key: "recordpoint",
    researched_at: "2026-10-18T01:00:00.000Z",
    researched_by: "api-key:gpt-5.5",
    researchable: true,
    facts: [FACT],
    dropped: [],
  };
  const blocks = [
    { id: "block:work-harbourlinetax", role: "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW", text: "Built harbourline.example, a client-facing platform." },
    { id: "block:study-capstone", role: "UNSW Capstone Project", text: "Delivered a scheduling system that reached 100% test coverage." },
  ];
  const judgement = {
    summary: "A graduate engineering role at a records-management company.",
    angle: "RecordPoint runs records at scale, so tested software matters to it.",
    angle_fact_ids: ["F1"],
    lead_with: ["block:work-harbourlinetax"],
    gaps: ["Kubernetes is not recorded."],
    interview_prep: ["Explain the capstone's testing."],
    facts: [{ id: "F9", claim: "A fact the model made up.", quote: "invented", url: "https://invented.example/", title: "x", published: null, source: "web" }],
  };
  const now = (): Date => new Date("2026-10-18T01:00:00Z");

  await withModel(
    () => answerPayload(JSON.stringify(judgement)),
    async (calls) => {
      const notes = await notesForRole(route, { ad: AD, job, facts: employer, blocks }, { now });
      check("notes come back for the role", !("problem" in notes) && notes.id === "acme" && notes.standard === DOCUMENT_STANDARD, JSON.stringify(notes));
      if (!("problem" in notes)) {
        check("with the model's judgement", notes.angle === judgement.angle && notes.lead_with[0] === "block:work-harbourlinetax" && notes.gaps[0] === "Kubernetes is not recorded.");
        check("and the facts it was given, not any it wrote", notes.facts.length === 1 && notes.facts[0]?.id === "F1" && notes.facts[0]?.quote === FACT.quote);
        check("written by the instrument that answered, at the injected time", notes.written_by === "api-key:gpt-5.5" && notes.written_at === "2026-10-18T01:00:00.000Z");
        check("researchable follows the facts", notes.researchable);
        check("they pass the door", problemsOf(notes).length === 0, problemsOf(notes).join(" | "));
      }
      const sent = JSON.stringify(calls[0]?.body);
      check("one JSON-mode call with no tool, so no search is paid for", calls.length === 1 && calls[0]?.searched === false && /json_object/.test(sent));
      check(
        "it is shown the facts with their ids and quotes, and the blocks with theirs",
        sent.includes("F1 [2025-06] RecordPoint processes 15 million") && sent.includes(FACT.quote) && sent.includes("id: block:study-capstone") && sent.includes("role: UNSW Capstone Project"),
      );
      check(
        "a block's id is on a labelled line of its own, never written as \"block:x: Role\", which read as a label (ASX, 25 October 2026)",
        !sent.includes("block:study-capstone: UNSW") && !sent.includes("block:work-harbourlinetax: Software"),
      );
      check(
        "and lead_with is told to copy each id whole from that line, prefix included",
        /copied whole from its .{0,4}id:.{0,4} line/.test(sent) && /including the .{0,4}block:.{0,4} prefix/.test(sent),
      );
      check(
        "a gap may repeat the advertisement's figures and a preparation line may not, as the door holds them",
        /A gap may also repeat a figure the advertisement states/.test(sent) && /a preparation line may not/.test(sent),
      );
      check("and the advertisement", sent.includes("Graduate Software Engineer") && sent.includes("Three years of experience"));
      check("and is told to state no reason the applicant wants the job, and to leave gaps out of letters", /State no reason the applicant wants this job/.test(sent) && /never go in a letter/.test(sent));
      check("and to write no figure it was not given", /Write no figure/.test(sent));
      check("the applicant's name is not sent: only the blocks are", !/Test Person/.test(sent));
    },
  );
  const lines = await usageLines("t");
  check("the call is filed under research", lines[lines.length - 1]?.step === "research" && lines[lines.length - 1]?.web_search_calls === null);

  await withModel(
    () => answerPayload(JSON.stringify(judgement)),
    async (calls) => {
      const none = await notesForRole(route, { ad: AD, job, facts: null, blocks }, { now });
      const sent = JSON.stringify(calls[0]?.body);
      check("with no facts it is told to argue from the advertisement alone", /Argue from the advertisement alone/.test(sent) && !sent.includes(FACT.quote));
      check("and the notes carry no facts", !("problem" in none) && none.facts.length === 0 && none.researchable);

      const anon = await notesForRole(
        route,
        { ad: { ...AD, company: "Private Advertiser" }, job: { ...job, company: "Private Advertiser" }, facts: employer, blocks },
        { now },
      );
      check("an employer that is not researched gets none of the facts it was handed", !("problem" in anon) && anon.facts.length === 0 && !anon.researchable);
      check("and the model is told so", /not researched/.test(JSON.stringify(calls[1]?.body)));
    },
  );

  await withModel(
    () => answerPayload(JSON.stringify({ summary: "x", angle: "y", angle_fact_ids: "F1", lead_with: [], gaps: [], interview_prep: [] })),
    async () => {
      const bad = await notesForRole(route, { ad: AD, job, facts: employer, blocks }, { now });
      check("an answer that is not the notes' shape is a failure, mended by nobody", "problem" in bad && bad.problem === "unparseable", JSON.stringify(bad));
    },
  );
  await withModel(
    () => answerPayload("this is not json"),
    async () => {
      const bad = await notesForRole(route, { ad: AD, job, facts: employer, blocks }, { now });
      check("an answer that is not JSON is the client's failure", "problem" in bad && bad.problem === "unparseable");
    },
  );
  const router: ModelRoute = { kind: "local-router", url: "http://router.local/v1/chat/completions", apiKey: "", model: "auto/best-fast" };
  await withModel(
    () => {
      throw new Error("no call expected");
    },
    async (calls) => {
      const refused = await notesForRole(router, { ad: AD, job, facts: employer, blocks }, { now });
      check("a route that is not a provider key is refused before anything is sent", "problem" in refused && refused.problem === "no_route" && calls.length === 0);
      setUsageContext(null);
      const unattributed = await notesForRole(route, { ad: AD, job, facts: employer, blocks }, { now });
      check("so is a call with no profile to file it under", "problem" in unattributed && unattributed.problem === "no_profile" && calls.length === 0);
      setUsageContext({ profile: "t", step: "score" });
    },
  );
}

// --- 6. his Markdown -----------------------------------------------------------------

console.log("\nThe Markdown\n");
{
  const landed = (await loadResearchNotes(syncDir, "acme")) ?? ({ ...GOOD, digest: notesDigest(GOOD) } as const);
  const md = renderResearchNotes(landed, { otherRoles: [], blockRoles: new Map(), applyAt: "https://jobs.lever.co/x" });
  for (const h of ["## The company", "## The angle for this application", "## Evidence to lead with", "## Gaps (for you; never in the letter)", "## Interview preparation", "## How to apply"]) {
    check(`notes carry "${h}"`, md.includes(h));
  }
  check("the title is company, role and the day the notes were written", md.startsWith("# RecordPoint - Graduate Software Engineer - research notes (18 October 2026)\n"), md.split("\n")[0]);
  check("the judgement is bold", md.includes(`**${GOOD.summary}**`));
  check("a dated fact is a dated bullet", md.includes(`- **June 2025:** ${FACT.claim}`));
  check("sources follow the facts as links", md.includes("- Sources:\n  - [About RecordPoint](https://www.recordpoint.com/about-us)"));
  check("the angle, gaps and preparation are the notes' own words", md.includes(GOOD.angle) && md.includes(`- ${GOOD.gaps[0] ?? "?"}`) && md.includes(`- ${GOOD.interview_prep[0] ?? "?"}`));
  check("the apply link is the one given", md.includes("## How to apply\n- https://jobs.lever.co/x"));
  check("with no other roles the section is left out", !md.includes("roles Seeker has seen"));
  check("and it ends with one newline", md.endsWith("\n") && !md.endsWith("\n\n"));

  const withContext = renderResearchNotes(landed, {
    otherRoles: [{ id: "b", title: "Data Analyst", status: "New Match", score: 66, sent: false }, { id: "c", title: "Platform Engineer", status: "Applied", score: 80, sent: true }],
    blockRoles: new Map([["block:work-harbourlinetax", "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW"]]),
    applyAt: "",
  });
  check("other roles at the employer are listed with what became of them", withContext.includes("## Other RecordPoint roles Seeker has seen\n- Data Analyst - New Match, fit 66, not sent\n- Platform Engineer - Applied, fit 80, sent"));
  check("a block is shown by its Role line and id", withContext.includes("- Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW (block:work-harbourlinetax)"));
  check("a block with no Role line is shown by its id", withContext.includes("- block:study-capstone\n"));
  check("no apply link leaves that section out", !withContext.includes("## How to apply"));

  const bare = renderResearchNotes(
    { ...landed, researchable: false, facts: [], angle_fact_ids: [], gaps: [], interview_prep: [], lead_with: [] },
    { otherRoles: [], blockRoles: new Map(), applyAt: "" },
  );
  check("an employer that is not researched says so and invents nothing", bare.includes("## The company\n- This employer is not researched (an agency, or an advertiser who is not named)."));
  check("empty lists say none recorded rather than nothing", (bare.match(/- None recorded\./g) ?? []).length === 3);
  const unfound = renderResearchNotes({ ...landed, facts: [], angle_fact_ids: [] }, { otherRoles: [], blockRoles: new Map(), applyAt: "" });
  check("a researchable employer with no facts says none were found", unfound.includes("- No facts about this employer were found that could be checked."));

  const hostile = renderResearchNotes(
    { ...landed, facts: [{ ...FACT, title: "A [bad] title", url: "https://x.example/a b(c)", published: "not a date" }] },
    { otherRoles: [], blockRoles: new Map(), applyAt: "" },
  );
  check("a link's text and address cannot break out of it", hostile.includes("  - [A bad title](https://x.example/a%20b%28c%29)"));
  check("a date that is not a date is not printed", hostile.includes(`- ${FACT.claim}\n`));
}

setUsageContext(null);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
