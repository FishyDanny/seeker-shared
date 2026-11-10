// W18 part 3: the employers worth a speculative letter, the address each
// published for hiring, and the letter, built from his record and the
// employer's own words.
//
// What is asserted is what must not go wrong: an address on another domain,
// or a person's, kept; a robots.txt refusal or a failed fetch read as "no
// address" without saying so; a site read twice inside 30 days or more than
// twenty a run; a host constructed from a name; a sentence in a letter that
// is neither scaffolding nor his record nor the employer's own words; a
// figure from anywhere else; a placeholder printed. Nothing here touches the
// network: `FetchDeps` is injected and records every URL it was asked for.

import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBlockingTells } from "../src/ai-tells.js";
import type { FetchDeps } from "../src/extract/guarded-fetch.js";
import { extractNumbers } from "../src/sot.js";
import type { EmployerFacts } from "../src/research/types.js";
import { loadProfileIndex } from "../src/scoring/profile-index.js";
import { senderFromProfile } from "../src/followups.js";
import {
  MAX_EMPLOYERS_PER_RUN,
  buildSpeculativeLetter,
  candidatesFrom,
  findAddress,
  judgeAddress,
  mailtoAddresses,
  parseTargetsRecord,
  quoteFor,
  ranRecently,
  readTargetsRecord,
  recordLinesFor,
  runTargets,
  scaffolding,
  siteFor,
  type Candidate,
  type SpeculativeLetter,
  type TargetsRecord,
} from "../src/speculative-targets.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

async function rejects(promise: Promise<unknown>, pattern: RegExp): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch (err) {
    return pattern.test(err instanceof Error ? err.message : String(err));
  }
}

const NOW = new Date("2026-11-09T22:00:00Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();

/** A fake web: every name public, each URL answering what the table says, and a log of what was asked. */
function fakeWeb(pages: Record<string, { status: number; body?: string; location?: string }>): { deps: FetchDeps; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    deps: {
      lookup: async () => [{ address: "93.184.216.34" }],
      fetch: (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        asked.push(url);
        const page = pages[url];
        if (page === undefined) return new Response("not here", { status: 404 });
        const headers = new Headers(page.location === undefined ? {} : { location: page.location });
        return new Response(page.status >= 300 && page.status < 400 ? null : (page.body ?? ""), { status: page.status, headers });
      }) as typeof fetch,
    },
  };
}

// ---------------------------------------------------------------------------
console.log("\nWhich addresses may be written to\n");
{
  const ok = judgeAddress("careers@acme.com.au", "acme.com.au");
  check("a careers mailbox on the employer's own domain is kept, as a hiring one", ok.ok && ok.hiring);
  const sub = judgeAddress("graduates@jobs.acme.com.au", "acme.com.au");
  check("one on a subdomain of the employer's domain is kept", sub.ok && sub.hiring);
  const general = judgeAddress("hello@acme.com.au", "acme.com.au");
  check("a general mailbox is kept, and is not a hiring one", general.ok && !general.hiring);
  check("talent-acquisition and people.and.culture read as hiring", [judgeAddress("talent-acquisition@acme.com.au", "acme.com.au"), judgeAddress("people.and.culture@acme.com.au", "acme.com.au")].every((v) => v.ok && v.hiring));
  for (const [email, why] of [
    ["careers@acmecareers.com", "another domain"],
    ["careers@notacme.com.au", "a domain that only ends in the employer's name"],
    ["careers@acme.com.au.evil.com", "the employer's domain inside another"],
    ["careers@gmail.com", "a mail provider"],
  ] as const) {
    const v = judgeAddress(email, "acme.com.au");
    check(`${why} is refused (${email})`, !v.ok && /not the employer's own domain/.test(v.why), JSON.stringify(v));
  }
  for (const email of ["jane.smith@acme.com.au", "jsmith@acme.com.au", "jane@acme.com.au", "j.smith@acme.com.au", "au@acme.com.au"]) {
    const v = judgeAddress(email, "acme.com.au");
    check(`a personal-looking address is refused (${email})`, !v.ok && /person/.test(v.why), JSON.stringify(v));
  }
  const plus = judgeAddress("careers+grad@acme.com.au", "acme.com.au");
  check("a plus-tagged address is refused", !plus.ok && /plus/.test(plus.why));
}

console.log("\nOnly mailto links count\n");
{
  const html = `<p>Write to jane@acme.com.au</p>
    <a href="mailto:Careers@Acme.com.au?subject=Hello">Careers</a>
    <a href='mailto:graduates%40acme.com.au'>Grads</a>
    <a href="mailto:hello@acme.com.au,info@acme.com.au">Us</a>
    <a href="mailto:careers@acme.com.au">again</a>`;
  const found = mailtoAddresses(html);
  check(
    "each mailto address, lower case, decoded, each once, and no address from the text",
    JSON.stringify(found) === JSON.stringify(["careers@acme.com.au", "graduates@acme.com.au", "hello@acme.com.au", "info@acme.com.au"]),
    JSON.stringify(found),
  );
}

// ---------------------------------------------------------------------------
console.log("\nReading the site\n");
{
  const site = { origin: "https://www.acme.com.au", host: "www.acme.com.au", registered: "acme.com.au", from: "employer-facts" as const };
  const web = fakeWeb({
    "https://www.acme.com.au/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /careers\n" },
    "https://www.acme.com.au/": { status: 200, body: '<a href="mailto:hello@acme.com.au">x</a><a href="mailto:jane.citizen@acme.com.au">y</a>' },
    "https://www.acme.com.au/contact": { status: 500 },
    "https://www.acme.com.au/contact-us": { status: 301, location: "https://www.othersite.com/contact" },
    "https://www.othersite.com/contact": { status: 200, body: '<a href="mailto:careers@othersite.com">x</a>' },
  });
  const found = await findAddress(site, "Acme Insurance", web.deps, NOW);
  const byPath = new Map(found.pages.map((p) => [new URL(p.url).pathname, p]));
  check("the home page is read", byPath.get("/")?.outcome === "read");
  check("a robots.txt refusal is recorded as the reason, not as no address", byPath.get("/careers")?.outcome === "robots" && /disallows/.test(byPath.get("/careers")?.why ?? ""), JSON.stringify(byPath.get("/careers")));
  check("a failed fetch is recorded as the reason", byPath.get("/contact")?.outcome === "failed" && /HTTP 500/.test(byPath.get("/contact")?.why ?? ""), JSON.stringify(byPath.get("/contact")));
  check("a redirect off the employer's site is recorded and not read", byPath.get("/contact-us")?.outcome === "left-site", JSON.stringify(byPath.get("/contact-us")));
  check("the disallowed page was never fetched", !web.asked.includes("https://www.acme.com.au/careers"), web.asked.join(" "));
  check("robots.txt was fetched once for four pages", web.asked.filter((u) => u.endsWith("/robots.txt")).length === 1, web.asked.join(" "));
  check("the general mailbox is kept when no hiring one is linked", found.address?.email === "hello@acme.com.au" && found.address.hiring === false && found.address.page_url === "https://www.acme.com.au/");
  check("the personal address is listed as refused, with why", found.refused.some((r) => r.email === "jane.citizen@acme.com.au" && /person/.test(r.why)));
}
{
  const site = { origin: "https://acme.com.au", host: "acme.com.au", registered: "acme.com.au", from: "employer-facts" as const };
  const web = fakeWeb({
    "https://acme.com.au/robots.txt": { status: 404 },
    "https://acme.com.au/": { status: 200, body: '<a href="mailto:info@acme.com.au">x</a>' },
    "https://acme.com.au/careers": { status: 200, body: '<a href="mailto:careers@acme.com.au">x</a>' },
  });
  const found = await findAddress(site, "Acme Insurance", web.deps, NOW);
  check("a hiring mailbox wins over a general one, and reading stops there", found.address?.email === "careers@acme.com.au" && found.pages.length === 2, JSON.stringify(found.pages));
  check("the day it was found is recorded", found.address?.found_on === "2026-11-10");
}
{
  const site = { origin: "https://acme.com.au", host: "acme.com.au", registered: "acme.com.au", from: "employer-facts" as const };
  const web = fakeWeb({ "https://acme.com.au/robots.txt": { status: 503 } });
  const found = await findAddress(site, "Acme Insurance", web.deps, NOW);
  check("an unreadable robots.txt refuses every page and fetches none of them", found.pages.every((p) => p.outcome === "robots") && web.asked.every((u) => u.endsWith("/robots.txt")), web.asked.join(" "));
}

// ---------------------------------------------------------------------------
console.log("\nWhose site it is\n");
const FACTS: EmployerFacts = {
  company: "Acme Insurance",
  key: "acme insurance",
  researched_at: "2026-10-30T00:00:00.000Z",
  researched_by: "claude-cli:sonnet",
  researchable: true,
  facts: [
    { id: "F1", claim: "x", quote: "Acme Insurance grew its claims team by 40 people this year to serve customers faster.", url: "https://www.acme.com.au/news/one", title: "t", published: null, source: "web" },
    { id: "F2", claim: "x", quote: "We are building a new claims platform so that customers in regional New South Wales are paid sooner.", url: "https://www.acme.com.au/news/two", title: "t", published: null, source: "web" },
    { id: "F3", claim: "x", quote: "Acme Insurance was named the best insurer to work for by the newspaper this spring.", url: "https://www.dailynews.com.au/story", title: "t", published: null, source: "web" },
    { id: "F4", claim: "x", quote: "Acme Insurance is hiring graduates into its pricing and data teams across Sydney.", url: "https://www.seek.com.au/job/1", title: "t", published: null, source: "ad" },
  ],
  dropped: [],
};
const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  key: "acme insurance",
  employer: "Acme Insurance",
  family: "insurance",
  in_field_roles: 2,
  last_seen: daysAgo(3),
  sources: ["board"],
  domain: null,
  programme_url: null,
  ...over,
});
{
  const site = siteFor(candidate(), FACTS);
  check("the host research verified a quote on is the site", site?.host === "www.acme.com.au" && site.registered === "acme.com.au" && site.from === "employer-facts", JSON.stringify(site));
  check("no facts and no list naming a domain is no site: nothing is built from the name", siteFor(candidate(), null) === null);
  const onlyNews = { ...FACTS, facts: FACTS.facts.filter((f) => f.id === "F3" || f.id === "F4") };
  check("a news site or the ad's own page is never the site", siteFor(candidate(), onlyNews) === null);
  check("a domain employers.json gives is used when it names the employer", siteFor(candidate({ domain: "acme.com.au" }), null)?.from === "employers.json");
  check("and refused when it does not", siteFor(candidate({ domain: "insurancejobs.com.au" }), null) === null);
  check("a programme page's host is used when it names the employer", siteFor(candidate({ programme_url: "https://careers.acme.com.au/graduates" }), null)?.host === "careers.acme.com.au");
}

console.log("\nWho is a candidate\n");
{
  const list = candidatesFrom({
    board: [
      { company: "Acme Insurance", job_title: "Graduate Actuarial Analyst", first_seen: daysAgo(10) },
      { company: "Acme Insurance", job_title: "Pricing Analyst", first_seen: daysAgo(80) },
      { company: "Acme Insurance Pty Ltd", job_title: "Data Analyst", first_seen: daysAgo(5) },
      { company: "Oldco Software", job_title: "Graduate Software Engineer", first_seen: daysAgo(120) },
      { company: "Bakery Bros", job_title: "Barista", first_seen: daysAgo(2) },
      { company: "Hays Recruitment", job_title: "Software Engineer", first_seen: daysAgo(2) },
      { company: "Private Advertiser", job_title: "Data Analyst", first_seen: daysAgo(2) },
      { company: "Group Services", job_title: "Software Engineer", first_seen: daysAgo(2) },
    ],
    employers: [{ company: "Canva", domain: null }],
    programmes: [{ employer: "Taylor Fry", programme: "Graduate program", url: "https://www.taylorfry.com.au/graduates/" }],
    now: NOW,
  });
  const keys = list.map((c) => c.key);
  const acme = list.find((c) => c.key === "acme insurance");
  check("an employer with in-field roles in the window is a candidate, under one key for two spellings", acme !== undefined && acme.in_field_roles === 3 && acme.sources.includes("board"), JSON.stringify(acme));
  check("its family is the one most of its roles are in", acme?.family === "insurance" || acme?.family === "data", String(acme?.family));
  check("a role older than 90 days does not make a candidate", !keys.some((k) => k.startsWith("oldco")));
  check("a role outside his fields does not", !keys.some((k) => k.startsWith("bakery")));
  check("a recruitment business, a nameless advertiser and a generic name are nobody to write to", !keys.some((k) => /hays|private|group services/.test(k)), keys.join(", "));
  check("employers.json and programmes.json employers are candidates", keys.includes("canva") && keys.some((k) => k.startsWith("taylor fry")), keys.join(", "));
}

// ---------------------------------------------------------------------------
console.log("\nThe letter\n");
const ROOT = await mkdtemp(join(tmpdir(), "seeker-speculative-"));
const USER_MD = `# Tester

## Operator Profile

- Name: Tess Tester
- Phone: 0400 111 222
- Email: tess@example.com
- Resume summary: Actuarial Studies graduate (UNSW, December 2025) with paid
  software engineering experience.
- Resume summary, for insurance roles: Actuarial Studies graduate (UNSW, December 2025) who has priced risk in coursework.
- Leave off resumes and letters: \`block:secret-job\`. Decided by Tess.

## Blocks

### block:harbourline-engineer
- Section: experience
- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW
- Metrics (VERIFIED): built things.

### block:work-claims-intern
- Role: Actuarial Intern — Acme Mutual, Sydney NSW (Jan 2024 – Feb 2024)
- Metrics (VERIFIED): processed 120 claims.

### block:work-shop
- Role: Sales Consultant — Hearth, Burwood NSW (Dec 2021 – Mar 2022)

### block:secret-job
- Section: experience
- Role: Insurance Pricing Assistant — Hidden Co, Sydney NSW

### block:study-capstone
- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)
`;
const sot = join(ROOT, "USER.md");
await writeFile(sot, USER_MD);
const index = await loadProfileIndex(sot);
const sender = senderFromProfile(USER_MD);
const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Every part is scaffolding, his record verbatim, or a verified employer quote; and each paragraph is its parts. */
function audit(letter: SpeculativeLetter, employer: string, facts: EmployerFacts | null): string[] {
  const problems: string[] = [];
  const fixed = new Set(Object.values(scaffolding(employer)));
  const record = squash(USER_MD);
  const quotes = new Set((facts?.facts ?? []).filter((f) => f.source === "web").map((f) => f.quote));
  letter.parts.forEach((paragraph, i) => {
    if (paragraph.map((p) => p.text).join("") !== letter.paragraphs[i]) problems.push(`paragraph ${String(i)} is not its parts`);
    for (const part of paragraph) {
      if (part.kind === "scaffold" && !fixed.has(part.text)) problems.push(`scaffold not defined once: ${part.text}`);
      if (part.kind === "record" && !record.includes(squash(part.text))) problems.push(`record line not in USER.md: ${part.text}`);
      if (part.kind === "employer" && !quotes.has(part.text)) problems.push(`employer line not a verified quote: ${part.text}`);
    }
  });
  const scaffoldText = Object.values(scaffolding(employer)).join(" ");
  if (extractNumbers(scaffoldText).size > 0) problems.push(`the scaffolding holds a figure: ${[...extractNumbers(scaffoldText)].join(",")}`);
  const allowed = new Set<string>();
  for (const part of letter.parts.flat()) if (part.kind !== "scaffold") for (const n of extractNumbers(part.text)) allowed.add(n);
  for (const n of extractNumbers(letter.paragraphs.join("\n"))) if (!allowed.has(n)) problems.push(`a figure from nowhere: ${n}`);
  return problems;
}
{
  const lines = recordLinesFor(index, "insurance");
  check("the summary written for the employer's family is chosen", lines.summary?.label === "Resume summary, for insurance roles", JSON.stringify(lines.summary));
  check("the general summary is chosen with no family", recordLinesFor(index, null).summary?.label === "Resume summary");
  check(
    "at most two paid roles, from a declared experience block with a bare id and a block:work- one, his family's first",
    lines.roles.length === 2 && lines.roles[0]?.block_id === "block:work-claims-intern" && lines.roles.some((r) => r.block_id === "block:harbourline-engineer"),
    JSON.stringify(lines.roles),
  );
  check("a block on the leave-off list is never quoted", !recordLinesFor(index, "insurance").roles.some((r) => r.block_id === "block:secret-job") && !recordLinesFor(index, null).roles.some((r) => r.block_id === "block:secret-job"));
  check("coursework is never a paid role", !recordLinesFor(index, "software").roles.some((r) => r.block_id === "block:study-capstone"));

  const quote = quoteFor(FACTS, "Acme Insurance", "acme.com.au");
  check("the quote is a verified fact from the employer's own page with no figure in it", quote?.fact_id === "F2" && quote.url === "https://www.acme.com.au/news/two", JSON.stringify(quote));
  check("a fact on a news site or from the ad is never quoted", quoteFor({ ...FACTS, facts: FACTS.facts.filter((f) => f.id === "F3" || f.id === "F4") }, "Acme Insurance", "acme.com.au") === null);
  const twoDomains: EmployerFacts = {
    ...FACTS,
    facts: [
      { ...FACTS.facts[1]!, id: "G1", url: "https://www.acme.com/news" },
      { ...FACTS.facts[1]!, id: "G2", url: "https://www.acme.com.au/news" },
      { ...FACTS.facts[1]!, id: "G3", url: "https://about.acme.com.au/story" },
    ],
  };
  const site = siteFor(candidate(), twoDomains);
  const fromSite = site === null ? null : quoteFor(twoDomains, "Acme Insurance", site.registered);
  check(
    "with facts on two of the employer's domains, the quote is from the site the address comes from",
    site?.registered === "acme.com.au" && fromSite?.fact_id === "G2",
    `${JSON.stringify(site)} ${JSON.stringify(fromSite)}`,
  );
  check("and a fact only on the other domain is no quote", quoteFor({ ...twoDomains, facts: [twoDomains.facts[0]!] }, "Acme Insurance", "acme.com.au") === null);

  const built = buildSpeculativeLetter({ employer: "Acme Insurance", lines, quote, sender });
  const letter = built.letter;
  check("a letter is built", letter !== null, built.why ?? "");
  if (letter !== null) {
    const problems = audit(letter, "Acme Insurance", FACTS);
    check("every part is scaffolding, his record verbatim or a verified employer quote, and no figure comes from anywhere else", problems.length === 0, problems.join(" | "));
    check("it carries the employer's quote introduced by a colon", letter.paragraphs.some((p) => p === `Your website says: "${quote?.quote ?? ""}"`));
    check("it asks for a conversation about graduate or junior openings, not a job", letter.paragraphs[1]?.includes("short conversation about graduate or junior opportunities at Acme Insurance") === true);
    check("it carries the opt-out line", letter.paragraphs.includes("If you'd rather I didn't write again, just say so."));
    check("it is signed with his Name, Phone and Email", letter.paragraphs[letter.paragraphs.length - 1] === "Kind regards,\nTess Tester\n0400 111 222\ntess@example.com");
    check("it cites the blocks whose Role lines it quotes", JSON.stringify(letter.source_of_truth_blocks) === JSON.stringify(lines.roles.map((r) => r.block_id)));
    check("the figure 120 from a Metrics line never appears", !letter.paragraphs.join(" ").includes("120"));
    check("the scaffolding carries no AI tell", findBlockingTells(Object.values(scaffolding("Acme Insurance")).join("\n\n")).length === 0);
  }
  const noQuote = buildSpeculativeLetter({ employer: "Acme Insurance", lines, quote: null, sender });
  check("with no quote the letter is built without one", noQuote.letter !== null && !noQuote.letter.paragraphs.some((p) => p.startsWith("Your website says")) && audit(noQuote.letter, "Acme Insurance", null).length === 0);

  const held = buildSpeculativeLetter({ employer: "Acme Insurance", lines: { ...lines, summary: { label: "Resume summary", text: "Graduate [DEGREE] with experience." } }, quote, sender });
  check("a placeholder in the summary is no letter, said by name", held.letter === null && /Resume summary line still holds \[DEGREE\]/.test(held.why ?? ""), held.why ?? "");
  const roleHeld = buildSpeculativeLetter({ employer: "Acme Insurance", lines: { ...lines, roles: [{ block_id: "block:x", text: "Analyst — [EMPLOYER]" }] }, quote, sender });
  check("a placeholder in a Role line is no letter, said by name", roleHeld.letter === null && /block:x still holds \[EMPLOYER\]/.test(roleHeld.why ?? ""));
  const noSummary = buildSpeculativeLetter({ employer: "Acme Insurance", lines: { ...lines, summary: null }, quote, sender });
  check("no summary is no letter, said", noSummary.letter === null && /no Resume summary/.test(noSummary.why ?? ""));
  const unsigned = buildSpeculativeLetter({ employer: "Acme Insurance", lines, quote, sender: { name: "", phone: "", email: "" } });
  check("no name to sign with is no letter, said", unsigned.letter === null && /no Name or Email/.test(unsigned.why ?? ""));
  const nameHeld = buildSpeculativeLetter({ employer: "Acme Insurance", lines, quote, sender: { ...sender, name: "[NAME]" } });
  check("a placeholder name is no letter", nameHeld.letter === null && /Name still holds \[NAME\]/.test(nameHeld.why ?? ""));
}

// ---------------------------------------------------------------------------
console.log("\nThe run: the cap, the 30 days, and the reasons\n");
{
  const many: Candidate[] = Array.from({ length: 25 }, (_, i) => candidate({ key: `acme${String(i)} insurance`, employer: `Acme${String(i)} Insurance` }));
  const factsFor = async (company: string): Promise<EmployerFacts | null> => {
    const label = company.split(" ")[0]?.toLowerCase() ?? "";
    return { ...FACTS, company, key: company.toLowerCase(), facts: [{ ...FACTS.facts[1]!, url: `https://www.${label}.com.au/news` }] };
  };
  const pages: Record<string, { status: number; body?: string }> = {};
  for (let i = 0; i < 25; i += 1) {
    pages[`https://www.acme${String(i)}.com.au/robots.txt`] = { status: 404 };
    pages[`https://www.acme${String(i)}.com.au/`] = { status: 200, body: `<a href="mailto:careers@acme${String(i)}.com.au">c</a>` };
  }
  const web = fakeWeb(pages);
  const empty: TargetsRecord = { version: 1, generated_at: null, targets: [] };
  const first = await runTargets({ candidates: many, previous: empty, facts: factsFor, index, sender, now: NOW, fetchDeps: web.deps });
  check(`at most ${String(MAX_EMPLOYERS_PER_RUN)} employers are read in a run`, first.counts.read === MAX_EMPLOYERS_PER_RUN && first.counts.over_cap === 5, JSON.stringify(first.counts));
  check("each read employer has an address and a letter", first.record.targets.filter((t) => t.address !== null && t.letter !== null).length === MAX_EMPLOYERS_PER_RUN);
  check("one not yet read says so", first.record.targets.filter((t) => t.checked_at === null).every((t) => /has not been read yet/.test(t.why ?? "")));

  const record = parseTargetsRecord(JSON.stringify(first.record), "r");
  const web2 = fakeWeb(pages);
  const second = await runTargets({ candidates: many, previous: record, facts: factsFor, index, sender, now: new Date(NOW.getTime() + 7 * 86_400_000), fetchDeps: web2.deps });
  check("a week later only the five never read are read; the rest wait their 30 days", second.counts.read === 5 && second.counts.waiting === 20, JSON.stringify(second.counts));
  check("and the twenty keep their address and get their letter rebuilt", second.record.targets.filter((t) => t.address !== null && t.letter !== null).length === 25);
  const later = await runTargets({ candidates: many, previous: parseTargetsRecord(JSON.stringify(second.record), "r"), facts: factsFor, index, sender, now: new Date(NOW.getTime() + 31 * 86_400_000), fetchDeps: fakeWeb(pages).deps });
  check("31 days after a read the employer is read again", later.counts.read === 20, JSON.stringify(later.counts));

  const lonely = await runTargets({ candidates: [candidate({ key: "nosite insurance", employer: "Nosite Insurance" })], previous: empty, facts: async () => null, index, sender, now: NOW, fetchDeps: fakeWeb({}).deps });
  check("no established site is no target, said, and nothing is fetched", lonely.counts.no_site === 1 && /no site/.test(lonely.record.targets[0]?.why ?? "") && lonely.record.targets[0]?.pages.length === 0);

  const gone = await runTargets({ candidates: [], previous: record, facts: factsFor, index, sender, now: new Date(NOW.getTime() + 2 * 86_400_000), fetchDeps: fakeWeb({}).deps });
  check("an employer no longer a candidate is remembered for its 30 days, marked so, with no letter", gone.record.targets.length === 20 && gone.record.targets.every((t) => !t.candidate && t.letter === null));
}

console.log("\nThe record\n");
{
  const file = join(ROOT, "speculative-targets.json");
  const none = await readTargetsRecord(file);
  check("a missing record is an empty one", none.targets.length === 0 && none.generated_at === null);
  await writeFile(file, "{ half");
  check("a record that will not parse stops the run", await rejects(readTargetsRecord(file), /will not parse/));
  await writeFile(file, JSON.stringify({ version: 1, targets: [{ employer_key: "x" }] }));
  check("a record whose entries are not targets stops it too", await rejects(readTargetsRecord(file), /has no pages/));
  check("the run is weekly", ranRecently({ version: 1, generated_at: daysAgo(3), targets: [] }, NOW) && !ranRecently({ version: 1, generated_at: daysAgo(7), targets: [] }, NOW) && !ranRecently({ version: 1, generated_at: null, targets: [] }, NOW));
}

console.log("\nWhat it never reads\n");
{
  const source = await readFile(new URL("../src/speculative-targets.ts", import.meta.url), "utf8");
  check("it does not read his connections", !/network\.json|from "\.\/network/.test(source));
  check("it writes no ledger and no record of approaches", !/appendToLedger|recordApproach|outreach\.json["']/.test(source));
  check("it calls no model", !/askWithWebSearch|askClaudeCli|ai\/client/.test(source));
}

console.log(`\n${String(passed)} passed, ${String(failed)} failed`);
process.exit(failed === 0 ? 0 : 1);
