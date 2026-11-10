/**
 * The ATS link report lists published board links already sitting in the raw
 * ads, by employer, for a person to choose from.
 *
 * Added 2 November 2026 (recommendation 3 of the career-ops memo). It reads files
 * and fetches nothing; these check the grouping, which is where it would go
 * quietly wrong -- a link counted against the wrong employer, a configured
 * board offered again, an agency's client board presented as the agency's.
 */

import { collectLinks, renderLinks, type AdLike, type ConfiguredBoard } from "../src/ats-links.js";

function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) throw new Error(`FAIL: ${name}${extra ? ` -- ${extra}` : ""}`);
  console.log(`ok - ${name}`);
}

function ad(id: string, company: string, title: string, over: Partial<AdLike> = {}): AdLike {
  return { id, company, job_title: title, url: `https://www.seek.com.au/job/${id}`, body: "", ...over };
}

const configured: ConfiguredBoard[] = [
  { company: "Sitemate", ats: "ashby", slug: "sitemate" },
  { company: "Legora", ats: "ashby", slug: "legora" },
];

const ads: AdLike[] = [
  // A Workday board with a locale segment, in a body: the hint --discover cannot construct.
  ad("rea-1", "REA Group", "Graduate Machine Learning Engineer", {
    body: "Apply at https://reagroup.wd3.myworkdayjobs.com/en-AU/REACareers/job/Sydney/Grad_R1 today.",
  }),
  ad("rea-2", "REA Group", "Marketing Coordinator"),
  // Lever, in the apply link, and again in a second ad of the same employer.
  ad("rec-1", "RecordPoint", "Graduate Software Engineer", { apply_url: "https://jobs.lever.co/recordpoint/abc-123" }),
  ad("rec-2", "RecordPoint", "Data Analyst", { body: "See https://jobs.lever.co/recordpoint for all roles." }),
  // Mixed case against a lower-case configured slug: already configured.
  ad("sit-1", "Sitemate", "Graduate Software Engineer", { body: "Roles: https://Jobs.AshbyHQ.com/Sitemate" }),
  ad("sit-2", "Sitemate", "Sales Manager"),
  ad("sit-3", "Sitemate", "Data Analyst"),
  // SmartRecruiters is closed by robots.txt: named, never offered as an entry.
  ad("can-1", "Canva", "Software Engineer", { body: "https://careers.smartrecruiters.com/Canva/123-software" }),
  // An agency linking its clients' boards.
  ad("hays-1", "Hays Recruitment", "Software Developer", { body: "Client: https://jobs.lever.co/clientco and https://jobs.ashbyhq.com/otherco" }),
  // The same employer already has an entry, on another board.
  ad("leg-1", "Legora", "Platform Engineer", { body: "Also https://boards.greenhouse.io/legora" }),
  // The vendor's own marketing page is no board.
  ad("junk-1", "Nobody", "Clerk", { body: "https://jobs.lever.co/embed and https://boards.greenhouse.io/embed/job_board?for=" }),
];

const rows = await collectLinks(ads, configured);
const by = (company: string) => rows.find((r) => r.company === company);

const rea = by("REA Group");
check("a Workday link with a locale is read as host and site", rea?.boards[0]?.provider === "workday" && rea.boards[0].slug === "reagroup.wd3.myworkdayjobs.com/REACareers", JSON.stringify(rea?.boards));
check("the link is quoted as the ad printed it", rea?.boards[0]?.quote.startsWith("https://reagroup.wd3.myworkdayjobs.com/en-AU/REACareers") === true, rea?.boards[0]?.quote);
check("the employer's counts cover all its ads, not only the one with the link", rea?.ads === 2 && rea.inField === 1 && rea.earlyCareer === 1, JSON.stringify(rea));
check("in-field early-career is the overlap", rea?.inFieldEarlyCareer === 1);

const rec = by("RecordPoint");
check("two ads linking one board are one board, counted twice", rec?.boards.length === 1 && rec.boards[0]?.adsLinking === 2, JSON.stringify(rec?.boards));
check("a link in apply_url is found", rec?.boards[0]?.state === "new");
check("data and software are in-field", rec?.inField === 2 && rec.earlyCareer === 1);

const sit = by("Sitemate");
check("a configured board is marked configured, whatever the case", sit?.boards[0]?.state === "configured", JSON.stringify(sit?.boards));
check("an employer's counts are of its own ads", sit?.ads === 3 && sit.inField === 2 && sit.earlyCareer === 1 && sit.inFieldEarlyCareer === 1, JSON.stringify(sit));

const can = by("Canva");
check("SmartRecruiters is named as closed", can?.boards[0]?.state === "closed", JSON.stringify(can?.boards));

const hays = by("Hays Recruitment");
check("an agency is marked as one, with both of its clients' boards", hays?.agency === true && hays.boards.length === 2, JSON.stringify(hays));

const legora = by("Legora");
check("an employer with an entry on another board is said to have one", legora?.boards.find((b) => b.provider === "greenhouse")?.state === "other-board", JSON.stringify(legora?.boards));

check("a vendor's own page is no board", by("Nobody") === undefined, JSON.stringify(by("Nobody")));
check("new boards with the most in-field early-career roles come first", rows[0]?.company === "REA Group" || rows[0]?.company === "RecordPoint", rows.map((r) => r.company).join(", "));
check("configured boards sort after the ones to choose from", rows.findIndex((r) => r.company === "Sitemate") > rows.findIndex((r) => r.company === "RecordPoint"));

const text = renderLinks("danny", rows, { adsRead: ads.length, unreadable: 0 });
check("it says it fetches nothing and writes nothing", /fetches nothing/.test(text) && /writes no file/.test(text));
check("an entry is printed for a board not yet configured", text.includes('"slug": "recordpoint"') && text.includes('"ats": "lever"'));
check("no entry is printed for a configured board", !text.includes('"slug": "sitemate"'));
check("no entry is printed for SmartRecruiters", !text.includes('"ats": "smartrecruiters"'));
check("an agency's boards are printed under their own heading", /agency/i.test(text) && text.indexOf('"slug": "clientco"') > text.indexOf("agency"));
check("a linked board is not called LINKED", !/\bLINKED\b/.test(text));
check("the count of ads read is printed", text.includes("11 raw ads"), text.slice(0, 400));

console.log("\nats-links: all checks passed");
