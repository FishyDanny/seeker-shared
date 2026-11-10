// The autopilot's local gates as one function, and the writer's choice of
// roles made through it.
//
// `localSkip` is the send loop's own checks lifted out so the prepare step can
// choose exactly the roles the autopilot would reach. Lifting them must change
// nothing the loop records, so `oldLoopChecks` below is the loop's code as it
// stood at 41ea225, copied before anything moved, and every combination of
// failing gates is run through both. autopilot-local-order.test.ts pins the
// same thing end to end, with the quarantine, letter, document and review
// checks the loop keeps for itself in their places.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BrowserContext } from "playwright";
import type { Candidate } from "../src/apply/autopilot.js";
import type { HeldApplication, Ledger } from "../src/apply/ledger.js";
import type { LocalGateContext, LocalSkip } from "../src/apply/local-gates.js";
import type { RememberedRefusal } from "../src/apply/honesty-memory.js";
import type { ProfilePolicy } from "../src/apply/policy.js";
import type { MailboxApplication } from "../src/email-signals.js";
import type { Profile } from "../src/profile.js";
import type { JobOpportunity, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-local-gates-"));
process.env.SEEKER_ROOT = root;
delete process.env.SEEKER_LEDGER_SYNC;

const { localSkip, LOCAL_GATES, GATES_BEFORE_QUARANTINE, GATES_BEFORE_DOCUMENTS, GATES_AFTER_DOCUMENTS, SWEEP_GATES } = await import(
  "../src/apply/local-gates.js"
);
const { chooseForDocuments, loadLocalGateContext, runAutopilot } = await import("../src/apply/autopilot.js");
const { answerBankDigest } = await import("../src/apply/honesty-memory.js");
const { checkDuplicate, checkEmployerCooldown, companyKey, makeEntry, titleKey } = await import("../src/apply/ledger.js");
const { checkMailboxDuplicate } = await import("../src/apply/mailbox-duplicates.js");
const { coerceProfile } = await import("../src/apply/policy.js");
const { applicationInstructions, statedYearsRequired } = await import("../src/screening.js");

const NOW = new Date("2026-10-21T03:00:00Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const PLAIN = "We analyse data for our clients across Sydney.";
const YEARS = "You will have at least 5 years of experience in software development.";
const INSTRUCTION = "PLEASE NOTE: To apply for this role, please apply through the Commission's website, not through SEEK.";

interface CandidateOverrides {
  id?: string;
  company?: string;
  title?: string;
  score?: number;
  boardJobId?: string;
  body?: string;
  scraped_at?: string;
  /** Where the raw ad came from; "seek" unless a case says otherwise. */
  source?: RawAd["source"];
  /** The other listings dedupe grouped with this one. */
  copyIds?: string[];
  /** The id of a listing in the duplicate group that he pasted in himself. */
  pastedCopy?: string;
}

function c(o: CandidateOverrides): Candidate {
  const id = o.id ?? "role";
  const boardJobId = o.boardJobId ?? "95000001";
  const company = o.company ?? "Clean Co";
  const title = o.title ?? "Graduate Data Analyst";
  const ad: RawAd = {
    id,
    source: o.source ?? "seek",
    job_title: title,
    company,
    url: `https://www.seek.com.au/job/${boardJobId}`,
    body: o.body ?? PLAIN,
    body_hash: id,
    scraped_at: o.scraped_at ?? daysAgo(1),
  };
  return {
    id,
    company,
    title,
    score: o.score ?? 80,
    url: ad.url,
    board: "seek",
    boardJobId,
    ad,
    resumeFile: `${id}.pdf`,
    earlyCareer: true,
    family: "data",
    ...(o.copyIds === undefined ? {} : { copyIds: o.copyIds }),
    ...(o.pastedCopy === undefined ? {} : { pastedCopy: o.pastedCopy }),
  };
}

function ctx(o: Partial<LocalGateContext>): LocalGateContext {
  return {
    ledger: { version: 1, entries: [] },
    mailbox: [],
    policy: coerceProfile({}),
    now: NOW,
    blocked: new Set<string>(),
    applyability: new Map(),
    commercialYears: 0,
    remembered: new Map(),
    bankDigest: null,
    held: [],
    statuses: new Map<string, string>(),
    motivationReady: new Map(),
    ...o,
  };
}

/** A ledger holding one application to `company`, for a role other than the candidate's. */
function sentTo(company: string, date = "2026-10-10"): Ledger {
  return {
    version: 1,
    entries: [
      makeEntry({ company, title: "Payroll Officer", board: "seek", job_id: "earlier", board_job_id: "81000001", authorised_by: "policy", submitted_at: `${date}T00:00:00.000Z` }),
    ],
  };
}

const show = (skip: LocalSkip | null): string => JSON.stringify(skip);

console.log("the brief's cases");
check(
  "a blocklisted employer is skipped first",
  localSkip(c({ company: "Acme" }), ctx({ blocked: new Set(["acme"]), ledger: sentTo("Acme") }))?.outcome === "skipped_blocklist",
);
check(
  "an employer sent to last week is held",
  localSkip(c({ company: "Allan Hall HR" }), ctx({ ledger: sentTo("Allan Hall HR", "2026-10-15") }))?.outcome === "skipped_same_employer",
);
check("a clean candidate passes", localSkip(c({}), ctx({})) === null, show(localSkip(c({}), ctx({}))));
{
  // A speculative letter to the employer (outreach.json, 9 November 2026)
  // holds it back as an application would; a note or a follow-up does not.
  const day = "2026-10-18";
  const spec = localSkip(c({ company: "Allan Hall HR" }), ctx({ approaches: [{ kind: "speculative", employer_key: companyKey("Allan Hall HR"), sent_on: day }] }));
  check("a speculative letter sent last week holds the employer back", spec?.outcome === "skipped_same_employer" && /speculative letter/.test(spec.reason), show(spec));
  const notes = localSkip(
    c({ company: "Allan Hall HR" }),
    ctx({ approaches: [{ kind: "recruiter-note", employer_key: companyKey("Allan Hall HR"), sent_on: day }, { kind: "follow-up", employer_key: companyKey("Allan Hall HR"), sent_on: day }] }),
  );
  check("a note to a recruiter or a follow-up does not", notes === null, show(notes));
}

console.log("one candidate per skip, with the reason the loop recorded");
{
  const skip = localSkip(c({ company: "Acme" }), ctx({ blocked: new Set(["acme"]) }));
  check("blocklist", show(skip) === JSON.stringify({ outcome: "skipped_blocklist", reason: "the policy blocklists this employer" }), show(skip));
}
{
  const applyability = new Map([["role", { id: "role", quick_apply: false, reason: 'applications go through the employer\'s own site ("Apply")', checked_at: "2026-10-19T22:00:00.000Z" }]]);
  const skip = localSkip(c({}), ctx({ applyability }));
  check(
    "link-out, with the verdict's reason and date",
    show(skip) === JSON.stringify({ outcome: "skipped_external_apply", reason: 'applications go through the employer\'s own site ("Apply") (checked 2026-10-19)' }),
    show(skip),
  );
  const bare = localSkip(c({}), ctx({ applyability: new Map([["role", { id: "role", quick_apply: false, checked_at: "2026-10-19T22:00:00.000Z" }]]) }));
  check("link-out with no reason", show(bare) === JSON.stringify({ outcome: "skipped_external_apply", reason: "the apply button leaves SEEK (checked 2026-10-19)" }), show(bare));
  const unknown = localSkip(c({}), ctx({ applyability: new Map([["role", { id: "role", quick_apply: null, checked_at: "2026-10-19T22:00:00.000Z" }]]) }));
  check("an unknown verdict is not a link-out", unknown === null, show(unknown));
}
{
  const skip = localSkip(c({ scraped_at: daysAgo(30) }), ctx({}));
  check(
    "stale ad, measured from the scrape",
    show(skip) === JSON.stringify({ outcome: "skipped_stale_ad", reason: "the ad was last confirmed 30 days ago; a slot spent here is probably spent on a filled role" }),
    show(skip),
  );
  const confirmed = new Map([["role", { id: "role", quick_apply: true, checked_at: daysAgo(2) }]]);
  check("an old ad confirmed open two days ago is not stale", localSkip(c({ scraped_at: daysAgo(30) }), ctx({ applyability: confirmed })) === null);
  check("maxAdAgeDays 0 turns the age check off", localSkip(c({ scraped_at: daysAgo(300) }), ctx({ policy: coerceProfile({ maxAdAgeDays: 0 }) })) === null);
}
{
  // Beside `stale_ad`, and measuring something else. That one asks whether the
  // ad is still open, so a live Quick Apply ad never ages. This asks whether it
  // is worth a slot, and first-seen is the only date there is: sends at 0 to 1
  // days took 8 of the 9 interviews on record (2 November 2026 report).
  const limited = coerceProfile({ maxDaysSinceFirstSeen: 14 });
  const openToday = new Map([["role", { id: "role", quick_apply: true, checked_at: daysAgo(0) }]]);
  check("absent, nothing stops on first-seen age", coerceProfile({}).maxDaysSinceFirstSeen === 0 && localSkip(c({ scraped_at: daysAgo(20) }), ctx({})) === null);
  const old = localSkip(c({ scraped_at: daysAgo(15) }), ctx({ policy: limited }));
  check(
    "a role first seen past the limit is stopped",
    show(old) === JSON.stringify({ outcome: "skipped_old_ad", reason: "first seen 15 days ago, past the policy's 14; a slot goes further on a newer ad" }),
    show(old),
  );
  check("the limit itself is inside it", localSkip(c({ scraped_at: daysAgo(14) }), ctx({ policy: limited })) === null);
  check("a day newer is inside it", localSkip(c({ scraped_at: daysAgo(13) }), ctx({ policy: limited })) === null);
  check(
    "a confirmation today does not make it new, which is the whole of the difference from stale_ad",
    localSkip(c({ scraped_at: daysAgo(15) }), ctx({ policy: limited, applyability: openToday }))?.outcome === "skipped_old_ad",
  );
  check("0 turns it off", localSkip(c({ scraped_at: daysAgo(300) }), ctx({ policy: coerceProfile({ maxAdAgeDays: 0, maxDaysSinceFirstSeen: 0 }) })) === null);
  check("a date that will not read stops nothing", localSkip(c({ scraped_at: "not a date" }), ctx({ policy: limited })) === null);
  check("a negative limit is out of bounds and reads as off", coerceProfile({ maxDaysSinceFirstSeen: -1 }).maxDaysSinceFirstSeen === 0);
  check("so does one past the bound", coerceProfile({ maxDaysSinceFirstSeen: 3651 }).maxDaysSinceFirstSeen === 0);
  check("3650 is inside it", coerceProfile({ maxDaysSinceFirstSeen: 3650 }).maxDaysSinceFirstSeen === 3650);
  check("it comes straight after stale_ad, so a closed-looking ad still reports as stale", LOCAL_GATES.indexOf("first_seen") === LOCAL_GATES.indexOf("stale_ad") + 1);
  check("the loop asks it before documents, so it reads as old and not as waiting for documents", GATES_BEFORE_DOCUMENTS.includes("first_seen"));
  check("and the sweep loads no page for it", SWEEP_GATES.includes("first_seen"));
}
{
  // Danny, 3 November 2026: "apply to everything that isn't sales". The client
  // family holds sales and customer service together, so the title decides.
  // The titles below are the Pi's: the two sales roles sent that afternoon, and
  // the non-sales roles prepared beside them.
  const sales = coerceProfile({ skipSalesTitles: true });
  const SALES_ROLE = "Sales Development Representative";
  check("absent, nothing stops on a sales title", coerceProfile({}).skipSalesTitles === false && localSkip(c({ title: SALES_ROLE }), ctx({})) === null);
  const stopped = localSkip(c({ title: SALES_ROLE }), ctx({ policy: sales }));
  check(
    "on, a sales title is stopped and the reason names it",
    show(stopped) === JSON.stringify({ outcome: "skipped_sales_title", reason: `the title names sales work ("${SALES_ROLE}"), and the policy sends no sales roles` }),
    show(stopped),
  );
  for (const title of [
    "Internal Sales Representative",
    "Internal sales and customer support (Technical)",
    "Business Development Manager",
    "Account Executive - Construction Software",
    "Sales Consultants - National Membership Body",
    "Telesales Agent",
    "Key Account Manager",
  ]) {
    check(`stops "${title}"`, localSkip(c({ title }), ctx({ policy: sales }))?.outcome === "skipped_sales_title");
  }
  for (const title of [
    "Sales Operations Coordinator",
    "Customer Service Officer - Contact Centre",
    "Retail Sales Assistant",
    "Retail Sales and Store Assistant",
    "Sales Performance & Insights Analyst",
    "Sales Trader",
    "Member Consultant | National Not-for-Profit",
    "Operations Administrator (Veterinary)",
    "People and Culture Graduate",
  ]) {
    const skip = localSkip(c({ title }), ctx({ policy: sales }));
    check(`leaves "${title}"`, skip === null, show(skip));
  }
  check("a value other than true reads as off", coerceProfile({ skipSalesTitles: "yes" }).skipSalesTitles === false);
  check(
    "it comes straight after the blocklist, so a blocklisted employer still reports as blocklisted",
    LOCAL_GATES.indexOf("sales_title") === LOCAL_GATES.indexOf("blocklist") + 1 &&
      localSkip(c({ company: "Acme", title: SALES_ROLE }), ctx({ policy: sales, blocked: new Set(["acme"]) }))?.outcome === "skipped_blocklist",
  );
  check("the loop asks it before the quarantine, beside the blocklist", GATES_BEFORE_QUARANTINE.includes("sales_title"));
  check("and the sweep loads no page for it", SWEEP_GATES.includes("sales_title"));
}
{
  const ledger: Ledger = { version: 1, entries: [makeEntry({ company: "Clean Co", title: "Anything", board: "seek", job_id: "x", board_job_id: "95000001", authorised_by: "policy", submitted_at: "2026-10-01T00:00:00.000Z" })] };
  const skip = localSkip(c({}), ctx({ ledger }));
  check(
    "duplicate of the exact posting",
    show(skip) === JSON.stringify({ outcome: "skipped_duplicate", reason: "already applied to this exact posting (seek 95000001) on 2026-10-01" }),
    show(skip),
  );
  const role: Ledger = { version: 1, entries: [makeEntry({ company: "Clean Co Pty Ltd", title: "Graduate Data Analyst", board: "seek", job_id: "x", board_job_id: "81000009", authorised_by: "policy", submitted_at: "2026-09-01T00:00:00.000Z" })] };
  const again = localSkip(c({}), ctx({ ledger: role }));
  check(
    "duplicate of the employer and role",
    show(again) === JSON.stringify({ outcome: "skipped_duplicate", reason: "already applied to Clean Co Pty Ltd — Graduate Data Analyst on 2026-09-01 via seek, inside the 180-day window" }),
    show(again),
  );
}
{
  const mailbox: MailboxApplication[] = [{ message_id: "m", received_at: "2026-10-18 21:23+00:00", role: "Graduate Data Analyst", company: "Clean Co", seek_id: "95000001" }];
  const skip = localSkip(c({}), ctx({ mailbox }));
  check(
    "mailbox duplicate, under the duplicate outcome",
    show(skip) === JSON.stringify({ outcome: "skipped_duplicate", reason: "SEEK confirmed an application to this exact ad (95000001) on 2026-10-18, which is not in the submission ledger" }),
    show(skip),
  );
}
{
  const skip = localSkip(c({ company: "Allan Hall HR" }), ctx({ ledger: sentTo("Allan Hall HR", "2026-10-15") }));
  check(
    "same employer, from the ledger",
    show(skip) ===
      JSON.stringify({
        outcome: "skipped_same_employer",
        reason: "already applied to Allan Hall HR — Payroll Officer on 2026-10-15 via seek, and the policy allows one application to an employer every 14 days",
      }),
    show(skip),
  );
  const held: HeldApplication[] = [{ id: "rp", company: "RecordPoint", made_at: "2026-10-16T00:00:00Z" }];
  const pack = localSkip(c({ company: "RecordPoint" }), ctx({ held }));
  check(
    "same employer, from an application waiting for the person",
    show(pack) ===
      JSON.stringify({
        outcome: "skipped_same_employer",
        reason: "an application to RecordPoint was made for you on 2026-10-16, and the policy allows one application to an employer every 14 days",
      }),
    show(pack),
  );
}
{
  const detail =
    'the ad asks for 5 years ("5 years of experience in software development") against about 0 on record, ' +
    "more than the 3-year margin the policy allows. Not a dishonesty problem; a targeting one.";
  const skip = localSkip(c({ body: YEARS }), ctx({}));
  check(
    "years gate, with its refusal",
    show(skip) === JSON.stringify({ outcome: "skipped_honesty", reason: detail, refusals: [{ code: "years_gate_beyond_record", detail }] }),
    show(skip),
  );
  check("two recorded years keep a five-year ad inside a three-year margin", localSkip(c({ body: YEARS }), ctx({ commercialYears: 2 })) === null);
  check("a margin of 0 turns the years gate off", localSkip(c({ body: YEARS }), ctx({ policy: coerceProfile({ maxYearsGateBeyondRecord: 0 }) })) === null);
}
{
  const hold = coerceProfile({ holdAdsWithInstructions: true });
  const skip = localSkip(c({ body: INSTRUCTION }), ctx({ policy: hold }));
  check(
    "instructions hold",
    show(skip) === JSON.stringify({ outcome: "skipped_instructions", reason: `the ad sets an instruction this run cannot follow: "${INSTRUCTION}". Apply to it by hand.` }),
    show(skip),
  );
  check("not held when the policy does not hold them", localSkip(c({ body: INSTRUCTION }), ctx({})) === null);
}
{
  const refusals = [{ code: "unresolved_field" as const, detail: "no rule covers this question", question: "Do you hold a licence?" }];
  const remembered = new Map<string, RememberedRefusal>([["role", { at: "2026-10-19T01:00:00.000Z", reason: "1 question(s) refused.", refusals }]]);
  const skip = localSkip(c({}), ctx({ remembered, bankDigest: "d1" }));
  check(
    "remembered refusal, with its refusals, digest and date",
    show(skip) ===
      JSON.stringify({
        outcome: "skipped_honesty",
        reason: "form read on 2026-10-19 and refused; nothing that answers questions has changed since. 1 question(s) refused.",
        refusals,
        bank_digest: "d1",
        refused_at: "2026-10-19T01:00:00.000Z",
      }),
    show(skip),
  );
  check("no digest, no memory", localSkip(c({}), ctx({ remembered, bankDigest: null })) === null);
  const yearsOnly = new Map<string, RememberedRefusal>([
    ["role", { at: "2026-10-19T01:00:00.000Z", reason: "r", refusals: [{ code: "role_years_under_one", detail: "d" }] }],
  ]);
  check("a refusal made only by the role-years rule lapses when the rule is off", localSkip(c({}), ctx({ remembered: yearsOnly, bankDigest: "d1" })) === null);
  check(
    "and holds while it is on",
    localSkip(c({}), ctx({ remembered: yearsOnly, bankDigest: "d1", policy: coerceProfile({ skipRoleYearsUnderOne: true }) }))?.outcome === "skipped_honesty",
  );
}

console.log("pasted-role: a role he pasted in is his to send");
{
  // A pasted ad whose link is a SEEK job page is exactly the case that matters:
  // by its host it is a Quick Apply candidate, and by its source it is his.
  const pasted = c({ source: "pasted" });
  const skip = localSkip(pasted, ctx({}));
  check("a pasted role is skipped under its own outcome", skip?.outcome === "skipped_pasted", show(skip));
  check(
    "the reason says it is his to send",
    /pasted/.test(skip?.reason ?? "") && /never sends/.test(skip?.reason ?? "") && /yourself/.test(skip?.reason ?? ""),
    show(skip),
  );
  check("it records only the outcome and its reason", skip !== null && Object.keys(skip).join() === "outcome,reason", show(skip));
  check("and the ad it stops does link to a SEEK job page, so the source is what stopped it", pasted.ad.url.includes("seek.com.au/job/") && pasted.board === "seek");
  check("the same role scraped from SEEK is not stopped by it", localSkip(c({ source: "seek" }), ctx({})) === null);
  const unsourced = c({});
  delete unsourced.ad.source;
  check("a role whose ad records no source is not stopped by it", unsourced.ad.source === undefined && localSkip(unsourced, ctx({})) === null);
  check("every other source a role can come from passes the pasted check", (["jora", "workforce", "employer", "workable", "unsw-connect", "employment-hero"] as const).every((s) => localSkip(c({ source: s }), ctx({})) === null));
  check(
    "it is asked before the blocklist, so a pasted role at a blocklisted employer reports as pasted",
    localSkip(c({ source: "pasted", company: "Acme" }), ctx({ blocked: new Set(["acme"]), ledger: sentTo("Acme") }))?.outcome === "skipped_pasted",
  );
  check("it is asked in the first of the loop's three places", localSkip(pasted, ctx({}), GATES_BEFORE_QUARANTINE)?.outcome === "skipped_pasted");
  check("and the closed-ad sweep passes over it without loading its page", localSkip(pasted, ctx({}), SWEEP_GATES)?.outcome === "skipped_pasted");
  check("the gates after it are not what stops it", localSkip(pasted, ctx({}), GATES_BEFORE_DOCUMENTS) === null && localSkip(pasted, ctx({}), GATES_AFTER_DOCUMENTS) === null);

  // Final review C-N2 (22 October 2026): a role grouped by dedupe with a
  // listing he pasted is the role he chose to handle himself, whichever
  // listing the evaluation sits on.
  const grouped = c({ id: "role", source: "jora", copyIds: ["his-paste"], pastedCopy: "his-paste" });
  const groupedSkip = localSkip(grouped, ctx({}));
  check("a role whose duplicate group holds a listing he pasted is skipped as pasted", groupedSkip?.outcome === "skipped_pasted", show(groupedSkip));
  check(
    "and the reason names that listing",
    /his-paste/.test(groupedSkip?.reason ?? "") && /yourself/.test(groupedSkip?.reason ?? ""),
    show(groupedSkip),
  );
  check("it is asked first, in the loop's first place and in the sweep", localSkip(grouped, ctx({}), GATES_BEFORE_QUARANTINE)?.outcome === "skipped_pasted" && localSkip(grouped, ctx({}), SWEEP_GATES)?.outcome === "skipped_pasted");
  check("a role whose group holds no pasted listing passes", localSkip(c({ id: "role", copyIds: ["other-copy"] }), ctx({})) === null);
}

console.log("status: the autopilot considers only a role still at New Match (final review C4)");
{
  // Ruling C4 (22 October 2026, reversing ruling 396): a status is the
  // person's decision. Reading none was the gap the pack hold exposed: he
  // archived a role ("not this one") and the autopilot sent it anyway.
  const archived = localSkip(c({ id: "role" }), ctx({ statuses: new Map([["role", "Archived"]]) }));
  check("a role he archived is not sent", archived?.outcome === "skipped_status", show(archived));
  check("and the reason names what he recorded", /Archived/.test(archived?.reason ?? "") && /New Match/.test(archived?.reason ?? ""), show(archived));
  for (const status of ["Applied", "Assessment", "Interviewing", "Offered", "Rejected", "Ghosted", "Withdrawn"]) {
    check(`nor one he marked ${status}`, localSkip(c({ id: "role" }), ctx({ statuses: new Map([["role", status]]) }))?.outcome === "skipped_status");
  }
  const copy = localSkip(c({ id: "role", copyIds: ["seek-copy", "jora-copy"] }), ctx({ statuses: new Map([["jora-copy", "Applied"]]) }));
  check("nor one whose other listing in its duplicate group he moved", copy?.outcome === "skipped_status" && /jora-copy/.test(copy.reason), show(copy));
  check("a role with nothing recorded passes", localSkip(c({ id: "role", copyIds: ["seek-copy"] }), ctx({ statuses: new Map([["unrelated", "Archived"]]) })) === null);
  check(
    "it is asked before the blocklist and after the pasted check",
    localSkip(c({ id: "role", company: "Acme" }), ctx({ blocked: new Set(["acme"]), statuses: new Map([["role", "Archived"]]) }))?.outcome === "skipped_status" &&
      localSkip(c({ id: "role", source: "pasted" }), ctx({ statuses: new Map([["role", "Archived"]]) }))?.outcome === "skipped_pasted",
  );
  check("in the first of the loop's three places", localSkip(c({ id: "role" }), ctx({ statuses: new Map([["role", "Archived"]]) }), GATES_BEFORE_QUARANTINE)?.outcome === "skipped_status");
  check("and the closed-ad sweep loads no page for it", localSkip(c({ id: "role" }), ctx({ statuses: new Map([["role", "Archived"]]) }), SWEEP_GATES)?.outcome === "skipped_status");
}

console.log("status by employer and role: a repost outside the duplicate group (final review C-N wave D)");
{
  // The hand-over list drops a role whose employer-and-role he moved under any
  // id (same_role_moved); queue.json groups are per run, so a repost found a
  // week later sits in no group with the role he archived.
  const moved = new Map<string, { id: string; status: string }>([[`${companyKey("Acme")}|${titleKey("Data Analyst")}`, { id: "old-ad", status: "Archived" }]]);
  const repost = localSkip(c({ id: "new-ad", company: "Acme", title: "Data Analyst" }), ctx({ movedRoles: moved }));
  check("a repost of a role he archived, outside its duplicate group, is not sent", repost?.outcome === "skipped_status", show(repost));
  check("and the reason names the listing he moved and what he recorded", /old-ad/.test(repost?.reason ?? "") && /Archived/.test(repost?.reason ?? ""), show(repost));
  check(
    "the match is on the ledger's own keys, so 'Pty Ltd' and a trailing place do not hide it",
    localSkip(c({ id: "new-ad", company: "ACME Pty Ltd.", title: "Data Analyst - Sydney" }), ctx({ movedRoles: moved }))?.outcome === "skipped_status",
  );
  check("another role at the same employer passes", localSkip(c({ id: "new-ad", company: "Acme", title: "Software Engineer" }), ctx({ movedRoles: moved })) === null);
  check("the same title at another employer passes", localSkip(c({ id: "new-ad", company: "Beta", title: "Data Analyst" }), ctx({ movedRoles: moved })) === null);
  check("the role he moved is not read as a repost of itself being something else: its own id still reports its own status", localSkip(c({ id: "old-ad", company: "Acme", title: "Data Analyst" }), ctx({ movedRoles: moved, statuses: new Map([["old-ad", "Archived"]]) }))?.outcome === "skipped_status");
  check("no moved roles read, nothing matched by key", localSkip(c({ id: "new-ad", company: "Acme", title: "Data Analyst" }), ctx({})) === null);
}

console.log("the send loop asks every gate once, in localSkip's order");
check(
  "the three places the loop asks them, joined, are the whole list",
  [...GATES_BEFORE_QUARANTINE, ...GATES_BEFORE_DOCUMENTS, ...GATES_AFTER_DOCUMENTS].join() === LOCAL_GATES.join(),
  [...GATES_BEFORE_QUARANTINE, ...GATES_BEFORE_DOCUMENTS, ...GATES_AFTER_DOCUMENTS].join(),
);
// The hold on a role made for the person (21 October 2026) sits after the
// exact-role duplicates, so a role he recorded sending reports as the
// duplicate it is, and before the employer rule, so his own pack is reported
// as the hold on that role rather than as a reason to hold back its employer.
// held.test.ts drives it; the 41ea225 comparison below has no such gate.
// A role he pasted in himself (21 October 2026) is asked first of all: it is
// his, whatever else is true of it, and nothing else about it is worth
// recording. pasted-role below drives it.
// The person's status (final review C4, 22 October 2026) is asked right after
// the pasted check: a role he moved past New Match is his decision, whatever
// else is true of it.
// A sales title (3 November 2026) comes straight after the blocklist: the same
// kind of standing "never this", off unless the policy sets it.
check(
  "in the loop's order",
  LOCAL_GATES.join() ===
    ["pasted", "status", "blocklist", "sales_title", "external_apply", "stale_ad", "first_seen", "duplicate", "mailbox_duplicate", "held_for_person", "same_employer", "years_gate", "instructions", "remembered_refusal"].join(),
  LOCAL_GATES.join(),
);
// Each boundary pinned, not only the join: moving a gate across the quarantine
// or past the documents keeps the join intact and changes what a role is
// recorded under.
check(
  "only the pasted check, his status, the blocklist and a sales title are asked before the quarantine",
  GATES_BEFORE_QUARANTINE.join() === "pasted,status,blocklist,sales_title",
  GATES_BEFORE_QUARANTINE.join(),
);
check(
  "link-out through instructions are asked between the quarantine and the documents",
  GATES_BEFORE_DOCUMENTS.join() === ["external_apply", "stale_ad", "first_seen", "duplicate", "mailbox_duplicate", "held_for_person", "same_employer", "years_gate", "instructions"].join(),
  GATES_BEFORE_DOCUMENTS.join(),
);
check("only the remembered refusal is asked after the documents", GATES_AFTER_DOCUMENTS.join() === "remembered_refusal", GATES_AFTER_DOCUMENTS.join());
check(
  "the sweep passes over what it always did, a role held for the person, a role he pasted, a role he moved and a sales title, and no more",
  [...SWEEP_GATES].sort().join() ===
    ["pasted", "status", "blocklist", "sales_title", "first_seen", "duplicate", "mailbox_duplicate", "held_for_person", "same_employer", "instructions", "remembered_refusal"].sort().join(),
  SWEEP_GATES.join(),
);

// The send loop's local checks as they stood at 41ea225, copied verbatim with
// the loop's variables read from the context, and the quarantine, letter,
// document and review checks (which stay in the loop) left out. What remains
// is the order localSkip has to reproduce.
function oldAdAgeDays(ad: RawAd, now: Date, lastSeen?: string): number {
  const confirmed = lastSeen === undefined ? NaN : Date.parse(lastSeen);
  const scraped = Date.parse(ad.scraped_at);
  const basis = Number.isFinite(confirmed) ? confirmed : scraped;
  if (!Number.isFinite(basis)) return 0;
  return Math.floor((now.getTime() - basis) / 86_400_000);
}
function oldLoopChecks(candidate: Candidate, x: LocalGateContext): LocalSkip | null {
  const { blocked, policy, now, applyability, commercialYears, remembered, bankDigest } = x;
  const workingLedger = x.ledger;
  const mailboxApplications = x.mailbox;
  const heldApplications = x.held;
  const stillRefused = (known: RememberedRefusal): boolean =>
    policy.skipRoleYearsUnderOne || !known.refusals.every((r) => r.code === "role_years_under_one");
  if (blocked.has(companyKey(candidate.company))) {
    return { outcome: "skipped_blocklist", reason: "the policy blocklists this employer" };
  }
  const verdict = applyability.get(candidate.id);
  if (verdict !== undefined && verdict.quick_apply === false) {
    return {
      outcome: "skipped_external_apply",
      reason: `${verdict.reason ?? "the apply button leaves SEEK"} ` + `(checked ${verdict.checked_at.slice(0, 10)})`,
    };
  }
  const age = oldAdAgeDays(candidate.ad, now, verdict?.quick_apply === true ? verdict.checked_at : undefined);
  if (policy.maxAdAgeDays > 0 && age > policy.maxAdAgeDays) {
    return {
      outcome: "skipped_stale_ad",
      reason: `the ad was last confirmed ${age} days ago; a slot spent here is probably spent on a filled role`,
    };
  }
  const duplicate = checkDuplicate(
    workingLedger,
    { company: candidate.company, title: candidate.title, board: candidate.board, board_job_id: candidate.boardJobId },
    policy.duplicateCooldownDays,
    now,
  );
  if (duplicate.duplicate) {
    return { outcome: "skipped_duplicate", reason: duplicate.reason ?? "already in the submission ledger" };
  }
  const confirmed = checkMailboxDuplicate(
    mailboxApplications,
    { company: candidate.company, title: candidate.title, board_job_id: candidate.boardJobId },
    policy.duplicateCooldownDays,
    now,
  );
  if (confirmed !== null) return { outcome: "skipped_duplicate", reason: confirmed.reason };
  const sameEmployer = checkEmployerCooldown(workingLedger, candidate.company, policy.employerCooldownDays, now, heldApplications);
  if (sameEmployer.duplicate) {
    return {
      outcome: "skipped_same_employer",
      reason: sameEmployer.reason ?? "this employer has already had an application inside the cooldown",
    };
  }
  const stated = statedYearsRequired(candidate.ad.body ?? "");
  if (policy.maxYearsGateBeyondRecord > 0 && stated !== null && stated.years - commercialYears > policy.maxYearsGateBeyondRecord) {
    const detail =
      `the ad asks for ${stated.years} years ("${stated.phrase}") against about ${commercialYears} ` +
      `on record, more than the ${policy.maxYearsGateBeyondRecord}-year margin the policy allows. ` +
      "Not a dishonesty problem; a targeting one.";
    return { outcome: "skipped_honesty", reason: detail, refusals: [{ code: "years_gate_beyond_record", detail }] };
  }
  if (policy.holdAdsWithInstructions) {
    const instruction = applicationInstructions(candidate.ad.body ?? "");
    if (instruction !== null) {
      return {
        outcome: "skipped_instructions",
        reason: `the ad sets an instruction this run cannot follow: "${instruction}". Apply to it by hand.`,
      };
    }
  }
  const known = remembered.get(candidate.id);
  if (known !== undefined && bankDigest !== null && stillRefused(known)) {
    return {
      outcome: "skipped_honesty",
      reason: `form read on ${known.at.slice(0, 10)} and refused; nothing that answers questions has changed since. ${known.reason}`,
      refusals: known.refusals,
      bank_digest: bankDigest,
      refused_at: known.at,
    };
  }
  return null;
}
/** loopWillSkip at 41ea225 without its review check, which stays in autopilot.ts. */
function oldLoopWillSkip(c0: Candidate, x: LocalGateContext): boolean {
  const { blocked, policy, now, remembered, bankDigest } = x;
  const ledger = x.ledger;
  const mailboxApplications = x.mailbox;
  const heldApplications = x.held;
  const stillRefused = (known: RememberedRefusal): boolean =>
    policy.skipRoleYearsUnderOne || !known.refusals.every((r) => r.code === "role_years_under_one");
  const key = { company: c0.company, title: c0.title, board: c0.board, board_job_id: c0.boardJobId };
  if (blocked.has(companyKey(c0.company))) return true;
  if (checkDuplicate(ledger, key, policy.duplicateCooldownDays, now).duplicate) return true;
  if (checkMailboxDuplicate(mailboxApplications, key, policy.duplicateCooldownDays, now) !== null) return true;
  if (checkEmployerCooldown(ledger, c0.company, policy.employerCooldownDays, now, heldApplications).duplicate) return true;
  if (policy.holdAdsWithInstructions && applicationInstructions(c0.ad.body ?? "") !== null) return true;
  const known = remembered.get(c0.id);
  if (bankDigest !== null && known !== undefined && stillRefused(known)) return true;
  return false;
}

console.log("every combination of failing gates, against the loop as it stood");
{
  // Each bit makes one gate fail; the policy variants turn gates off and on.
  const FEATURES = ["blocked", "linkout", "stale", "dupExact", "dupRole", "mailbox", "employer", "held", "years", "instructions", "remembered"] as const;
  const policies: Array<[string, ProfilePolicy]> = [
    ["defaults", coerceProfile({})],
    ["holding instructions", coerceProfile({ holdAdsWithInstructions: true })],
    ["gates turned off", coerceProfile({ holdAdsWithInstructions: true, maxAdAgeDays: 0, maxYearsGateBeyondRecord: 0, employerCooldownDays: 0 })],
    ["role-years memory on", coerceProfile({ holdAdsWithInstructions: true, skipRoleYearsUnderOne: true })],
  ];
  let cases = 0;
  let loopMismatches = 0;
  let sweepMismatches = 0;
  let firstMismatch = "";
  const seen = new Set<string>();
  for (const [label, policy] of policies) {
    for (let mask = 0; mask < 1 << FEATURES.length; mask += 1) {
      const on = (f: (typeof FEATURES)[number]): boolean => (mask & (1 << FEATURES.indexOf(f))) !== 0;
      const company = `Firm ${String(mask)}`;
      const candidate = c({
        company,
        boardJobId: `96${String(mask).padStart(6, "0")}`,
        body: [on("years") ? YEARS : PLAIN, on("instructions") ? INSTRUCTION : ""].join("\n\n"),
        scraped_at: on("stale") ? daysAgo(40) : daysAgo(1),
      });
      const entries = [
        ...(on("dupExact") ? [makeEntry({ company: "Someone Else", title: "Other", board: "seek", job_id: "e1", board_job_id: candidate.boardJobId, authorised_by: "policy", submitted_at: daysAgo(30) })] : []),
        ...(on("dupRole") ? [makeEntry({ company, title: candidate.title, board: "seek", job_id: "e2", board_job_id: "80000002", authorised_by: "policy", submitted_at: daysAgo(60) })] : []),
        ...(on("employer") ? [makeEntry({ company, title: "Payroll Officer", board: "seek", job_id: "e3", board_job_id: "80000003", authorised_by: "policy", submitted_at: daysAgo(3) })] : []),
      ];
      const x = ctx({
        policy,
        ledger: { version: 1, entries },
        blocked: new Set(on("blocked") ? [companyKey(company)] : []),
        applyability: new Map(
          on("linkout")
            ? [[candidate.id, { id: candidate.id, quick_apply: false, reason: mask % 2 === 0 ? "applications go through the employer's own site" : undefined, checked_at: daysAgo(2) }]]
            : [],
        ),
        mailbox: on("mailbox") ? [{ message_id: "m", received_at: "2026-10-18 21:23+00:00", role: "Other", company: "Unrelated", seek_id: candidate.boardJobId ?? null }] : [],
        held: on("held") ? [{ id: "p", company, made_at: daysAgo(2) }] : [],
        remembered: new Map(
          on("remembered")
            ? [[candidate.id, { at: daysAgo(1), reason: "refused", refusals: [{ code: mask % 3 === 0 ? ("role_years_under_one" as const) : ("unresolved_field" as const), detail: "d" }] }]]
            : [],
        ),
        bankDigest: mask % 5 === 0 ? null : "digest",
      });
      cases += 1;
      const got = localSkip(candidate, x);
      const want = oldLoopChecks(candidate, x);
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        loopMismatches += 1;
        if (firstMismatch === "") firstMismatch = `${label} mask ${String(mask)}: got ${show(got)} want ${show(want)}`;
      }
      if (got !== null) seen.add(`${got.outcome}${got.refusals?.[0]?.code === "years_gate_beyond_record" ? ":years" : ""}`);
      const sweep = localSkip(candidate, x, SWEEP_GATES) !== null;
      if (sweep !== oldLoopWillSkip(candidate, x)) {
        sweepMismatches += 1;
        if (firstMismatch === "") firstMismatch = `${label} mask ${String(mask)}: sweep ${String(sweep)}`;
      }
      // The loop asks the gates in three places; the first hit across them is localSkip's.
      const phased =
        localSkip(candidate, x, GATES_BEFORE_QUARANTINE) ?? localSkip(candidate, x, GATES_BEFORE_DOCUMENTS) ?? localSkip(candidate, x, GATES_AFTER_DOCUMENTS);
      if (JSON.stringify(phased) !== JSON.stringify(want)) {
        loopMismatches += 1;
        if (firstMismatch === "") firstMismatch = `${label} mask ${String(mask)}: phased ${show(phased)}`;
      }
    }
  }
  check(`localSkip records what the loop recorded, in all ${String(cases)} cases`, loopMismatches === 0, `${String(loopMismatches)} differ; first: ${firstMismatch}`);
  check(`the sweep's gates pass over what loopWillSkip did, in all ${String(cases)} cases`, sweepMismatches === 0, `${String(sweepMismatches)} differ; first: ${firstMismatch}`);
  const outcomes = ["skipped_blocklist", "skipped_external_apply", "skipped_stale_ad", "skipped_duplicate", "skipped_same_employer", "skipped_honesty:years", "skipped_instructions", "skipped_honesty"];
  check("and the combinations reach every outcome", outcomes.every((o) => seen.has(o)), [...seen].sort().join());
}

console.log("chooseForDocuments: what the writer prepares is what the autopilot would reach");
{
  const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
  const BASE = {
    boards: ["seek"],
    dailyCap: 8,
    perBoardDailyCap: { seek: 8 },
    minScore: 60,
    requireScoredBy: ["skill"],
    employerBlocklist: ["Blocked Co"],
    consent: CONSENT,
  };
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(
    join(root, "config", "auto-apply-policy.json"),
    JSON.stringify({
      profiles: {
        cap: { ...BASE, enabled: true },
        siblings: { ...BASE, enabled: true },
        "no-cooldown": { ...BASE, enabled: true, employerCooldownDays: 0 },
        "first-seen": { ...BASE, enabled: true, maxDaysSinceFirstSeen: 14 },
        "sales-off": { ...BASE, enabled: true, skipSalesTitles: true },
        pasted: { ...BASE, enabled: true },
        off: { ...BASE, enabled: false },
        unconsented: { ...BASE, enabled: true, consent: undefined },
        "no-seek": { ...BASE, enabled: true, boards: ["greenhouse"] },
        paused: { ...BASE, enabled: true },
        full: { ...BASE, enabled: true },
        broken: { ...BASE, enabled: true },
        "broken-mail": { ...BASE, enabled: true },
      },
    }),
    "utf8",
  );

  interface Fixture {
    id: string;
    company: string;
    score: number;
    scrapedDaysAgo: number;
    /** "Graduate Data Analyst" unless a case says otherwise. */
    title?: string;
  }
  async function scratchProfile(slug: string, roles: Fixture[]): Promise<{ profile: Profile; syncRoot: string }> {
    const dir = join(root, "profiles", slug);
    const sync = join(root, "sync", slug);
    for (const d of ["raw", "jobs", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "USER.md"), "# Test Person\n\n## Operator Profile\n\n- Name: Test Person\n", "utf8");
    await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
    for (const [i, role] of roles.entries()) {
      const ad: RawAd = {
        id: role.id,
        source: "seek",
        job_title: role.title ?? "Graduate Data Analyst",
        company: role.company,
        url: `https://www.seek.com.au/job/9700000${String(i)}`,
        body: PLAIN,
        body_hash: role.id,
        scraped_at: new Date(Date.now() - role.scrapedDaysAgo * 86_400_000).toISOString(),
      };
      const evaluation = { job_title: role.title ?? "Graduate Data Analyst", company: role.company, fitness_score: role.score, scored_by: "skill", source_of_truth_blocks: [] } as unknown as JobOpportunity;
      await writeFile(join(sync, "raw", `${role.id}.json`), JSON.stringify(ad), "utf8");
      await writeFile(join(sync, "jobs", `${role.id}.json`), JSON.stringify(evaluation), "utf8");
    }
    const profile = {
      slug,
      search: {},
      sotPath: join(dir, "USER.md"),
      rawDir: join(sync, "raw"),
      jobsDir: join(sync, "jobs"),
      resumesDir: join(sync, "resumes"),
      queueFile: join(sync, "queue.json"),
      variantsDir: join(dir, "resume-variants"),
      employersFile: join(dir, "employers.json"),
      coverLettersDir: join(sync, "cover-letters"),
      coverLetterEditsFile: join(sync, "cover-letter-edits.json"),
      contactsDir: join(sync, "contacts"),
      correspondenceFile: join(sync, "correspondence.json"),
      applyAnswersFile: join(sync, "apply-answers.json"),
      applyPlansDir: join(sync, "apply-plans"),
    } as unknown as Profile;
    return { profile, syncRoot: sync };
  }

  // Six applications already sent today, to employers none of the roles share.
  const today = new Date().toISOString();
  const sentToday: Ledger = {
    version: 1,
    entries: Array.from({ length: 6 }, (_, i) =>
      makeEntry({ company: `Earlier ${String(i)}`, title: "Analyst", board: "seek", job_id: `sent-${String(i)}`, board_job_id: `8800000${String(i)}`, authorised_by: "policy", submitted_at: today }),
    ),
  };

  const ELIGIBLE: Fixture[] = [
    { id: "ninety", company: "Ninety Co", score: 90, scrapedDaysAgo: 1 },
    { id: "eighty-five", company: "Eighty Five Co", score: 85, scrapedDaysAgo: 1 },
    { id: "eighty", company: "Eighty Co", score: 80, scrapedDaysAgo: 1 },
    { id: "seventy-five", company: "Seventy Five Co", score: 75, scrapedDaysAgo: 1 },
    // First seen today: the order reads newest day first, then score.
    { id: "newest", company: "Newest Co", score: 70, scrapedDaysAgo: 0 },
  ];
  const PASSED_OVER: Fixture[] = [
    { id: "blocked", company: "Blocked Co", score: 99, scrapedDaysAgo: 0 },
    { id: "already-sent", company: "Earlier 0", score: 98, scrapedDaysAgo: 0 },
    { id: "no-form", company: "No Form Co", score: 97, scrapedDaysAgo: 0 },
    { id: "closed", company: "Closed Co", score: 96, scrapedDaysAgo: 0 },
  ];
  {
    const { profile, syncRoot } = await scratchProfile("cap", [...ELIGIBLE, ...PASSED_OVER]);
    await writeFile(join(syncRoot, "submission-ledger.json"), JSON.stringify(sentToday), "utf8");
    const { rememberNoForm } = await import("../src/apply/no-form-memory.js");
    await rememberNoForm(profile.applyPlansDir, ["no-form"]);
    await writeFile(
      join(syncRoot, "liveness.json"),
      JSON.stringify({ verdicts: [{ id: "closed", live: false, reason: "no apply control on the ad", url: "https://www.seek.com.au/job/97000008" }] }),
      "utf8",
    );
    const choice = await chooseForDocuments({ profile, syncRoot });
    check("eight a day with six sent leaves two", choice.remaining === 2, String(choice.remaining));
    check(
      "the two are the first eligible roles in the autopilot's order",
      choice.chosen.map((r) => r.id).join() === "newest,ninety",
      choice.chosen.map((r) => r.id).join(),
    );
    check("a blocklisted employer is not prepared for", choice.skipped.skipped_blocklist === 1, JSON.stringify(choice.skipped));
    check("nor an employer already applied to", choice.skipped.skipped_same_employer === 1, JSON.stringify(choice.skipped));
    check("nor an ad whose form was missing last time", choice.skipped.no_form === 1, JSON.stringify(choice.skipped));
    check("nor an ad liveness found closed", choice.skipped.closed === 1, JSON.stringify(choice.skipped));

    // The run over the same profile: everything the writer chose, the run
    // stops only for its documents, and nothing the run stops on a local
    // gate is chosen. Both build their gate inputs with loadLocalGateContext.
    const loaded: string[] = [];
    const page = {
      goto: async (url: string): Promise<null> => {
        loaded.push(url);
        return null;
      },
      waitForTimeout: async (): Promise<void> => undefined,
      evaluate: async (): Promise<string> => "Quick apply",
      close: async (): Promise<void> => undefined,
    };
    const report = await runAutopilot({
      slug: "cap",
      profile,
      syncRoot,
      seekContext: { newPage: async () => page } as unknown as BrowserContext,
      bankJson: JSON.stringify({ answers: [] }),
      dryRun: true,
      requireFreshDocuments: false,
    });
    const runOutcome = new Map(report.outcomes.map((o) => [o.job_id, o.outcome]));
    const DOCUMENTS = new Set(["skipped_no_letter", "skipped_quality", "skipped_unreviewed"]);
    check(
      "every role the writer chose, the run holds back only for its documents",
      choice.chosen.every((r) => DOCUMENTS.has(runOutcome.get(r.id) ?? "")),
      choice.chosen.map((r) => `${r.id}:${runOutcome.get(r.id) ?? "-"}`).join(" "),
    );
    check(
      "and the roles the run stops on a local gate are the ones the writer passed over",
      runOutcome.get("blocked") === "skipped_blocklist" &&
        runOutcome.get("already-sent") === "skipped_same_employer" &&
        !choice.chosen.some((r) => r.id === "blocked" || r.id === "already-sent"),
      JSON.stringify([...runOutcome]),
    );
  }

  // Prepare stops spending on an old ad, and it stops holding a slot, by the
  // gate the run asks: the writer reads `localSkip`, so nothing here is a copy.
  console.log("an ad first seen past the policy's limit is not prepared for");
  {
    const { profile, syncRoot } = await scratchProfile("first-seen", [
      { id: "new-ad", company: "New Co", score: 70, scrapedDaysAgo: 3 },
      { id: "at-limit", company: "Limit Co", score: 70, scrapedDaysAgo: 14 },
      { id: "old-ad", company: "Old Co", score: 90, scrapedDaysAgo: 15 },
    ]);
    const choice = await chooseForDocuments({ profile, syncRoot });
    const chosen = choice.chosen.map((r) => r.id).sort().join();
    check("the old role is not chosen, whatever its score", chosen === "at-limit,new-ad", chosen);

    // A role prepared and then past the limit gives its slot back, and the run
    // records it under its own name rather than as waiting for documents.
    const report = await runAutopilot({
      slug: "first-seen",
      profile,
      syncRoot,
      seekContext: { newPage: async () => ({ goto: async (): Promise<null> => null, waitForTimeout: async (): Promise<void> => undefined, evaluate: async (): Promise<string> => "Quick apply", close: async (): Promise<void> => undefined }) } as unknown as BrowserContext,
      bankJson: JSON.stringify({ answers: [] }),
      dryRun: true,
      requireFreshDocuments: true,
    });
    const old = report.outcomes.find((o) => o.job_id === "old-ad");
    check("the run stops it under its own name, not as waiting for documents", old?.outcome === "skipped_old_ad", JSON.stringify(old));
  }

  // The same for a sales title: the writer reads `localSkip`, so a sales role
  // costs no research or writing, and the run names it rather than leaving it
  // waiting for documents. Sales operations beside it is still prepared.
  console.log("a sales title is not prepared for when the policy skips them");
  {
    const { profile, syncRoot } = await scratchProfile("sales-off", [
      { id: "sdr", company: "Sales Co", score: 95, scrapedDaysAgo: 1, title: "Sales Development Representative" },
      { id: "sales-ops", company: "Events Co", score: 70, scrapedDaysAgo: 1, title: "Sales Operations Coordinator" },
      { id: "analyst", company: "Data Co", score: 80, scrapedDaysAgo: 1 },
    ]);
    const choice = await chooseForDocuments({ profile, syncRoot });
    const chosen = choice.chosen.map((r) => r.id).sort().join();
    check("the sales role is not chosen, whatever its score", chosen === "analyst,sales-ops", chosen);
    check("and is counted under its own name", choice.skipped.skipped_sales_title === 1, JSON.stringify(choice.skipped));
    const report = await runAutopilot({
      slug: "sales-off",
      profile,
      syncRoot,
      seekContext: { newPage: async () => ({ goto: async (): Promise<null> => null, waitForTimeout: async (): Promise<void> => undefined, evaluate: async (): Promise<string> => "Quick apply", close: async (): Promise<void> => undefined }) } as unknown as BrowserContext,
      bankJson: JSON.stringify({ answers: [] }),
      dryRun: true,
      requireFreshDocuments: true,
    });
    const sdr = report.outcomes.find((o) => o.job_id === "sdr");
    check("the run stops it as a sales title, not as waiting for documents", sdr?.outcome === "skipped_sales_title", JSON.stringify(sdr));
  }

  // Final review A, finding 6 (= C, finding 5; 22 October 2026): every role was
  // judged against the one ledger, so three roles at one employer were all
  // chosen, and all three paid for research, a resume, a letter and reviews,
  // while the autopilot sends one an employer a fortnight and its dry run holds
  // the second behind the first. A role chosen or counted waiting now holds its
  // employer for the rest of the choice.
  console.log("a second role at an employer already chosen is not prepared for");
  {
    const SIBLINGS: Fixture[] = [
      { id: "bank-90", company: "Big Bank Ltd", score: 90, scrapedDaysAgo: 1 },
      { id: "bank-85", company: "BIG BANK", score: 85, scrapedDaysAgo: 1 },
      { id: "other-80", company: "Other Co", score: 80, scrapedDaysAgo: 1 },
      { id: "bank-75", company: "Big Bank Limited", score: 75, scrapedDaysAgo: 1 },
      // Nameless advertisers are never one employer: each is judged alone.
      { id: "anon-70", company: "Private Advertiser", score: 70, scrapedDaysAgo: 1 },
      { id: "anon-65", company: "Private Advertiser", score: 65, scrapedDaysAgo: 1 },
    ];
    const { profile, syncRoot } = await scratchProfile("siblings", SIBLINGS);
    const choice = await chooseForDocuments({ profile, syncRoot });
    check(
      "one role per employer is chosen, the first in the autopilot's order",
      choice.chosen.map((r) => r.id).join() === "bank-90,other-80,anon-70,anon-65",
      choice.chosen.map((r) => r.id).join(),
    );
    check("the other two at that employer are passed over under a reason of their own", choice.skipped.same_employer_chosen === 2, JSON.stringify(choice.skipped));
    check("nameless advertisers are each their own employer", choice.chosen.filter((r) => r.id.startsWith("anon")).length === 2);

    const { profile: off, syncRoot: offRoot } = await scratchProfile("no-cooldown", SIBLINGS);
    const free = await chooseForDocuments({ profile: off, syncRoot: offRoot });
    check(
      "with no employer cooldown in the policy the run sends siblings, so all are chosen",
      free.chosen.length === SIBLINGS.length && free.skipped.same_employer_chosen === undefined,
      `${free.chosen.map((r) => r.id).join()} ${JSON.stringify(free.skipped)}`,
    );
  }

  console.log("a pasted role is not prepared for, and the run reports it under its own outcome");
  {
    const { profile, syncRoot } = await scratchProfile("pasted", [
      { id: "his-paste", company: "Paste Co", score: 99, scrapedDaysAgo: 0 },
      { id: "scraped", company: "Scraped Co", score: 80, scrapedDaysAgo: 1 },
    ]);
    // The control: both are scraped SEEK roles, so the writer would prepare for
    // both, the higher score first. Without this the next check could pass
    // because nothing was ever chosen.
    const before = await chooseForDocuments({ profile, syncRoot });
    check("with both scraped from SEEK the writer chooses both, best first", before.chosen.map((r) => r.id).join() === "his-paste,scraped", before.chosen.map((r) => r.id).join());

    // Now the same role as his own paste: same SEEK link, same score.
    const pastedAd: RawAd = JSON.parse(await readFile(join(syncRoot, "raw", "his-paste.json"), "utf8")) as RawAd;
    await writeFile(join(syncRoot, "raw", "his-paste.json"), JSON.stringify({ ...pastedAd, source: "pasted" }), "utf8");
    const after = await chooseForDocuments({ profile, syncRoot });
    check("as a paste it is not prepared for", after.chosen.map((r) => r.id).join() === "scraped", after.chosen.map((r) => r.id).join());
    check("and is counted among those passed over", after.skipped.skipped_pasted === 1, JSON.stringify(after.skipped));

    const loaded: string[] = [];
    const page = {
      goto: async (url: string): Promise<null> => {
        loaded.push(url);
        return null;
      },
      waitForTimeout: async (): Promise<void> => undefined,
      evaluate: async (): Promise<string> => "Quick apply",
      close: async (): Promise<void> => undefined,
    };
    const report = await runAutopilot({
      slug: "pasted",
      profile,
      syncRoot,
      seekContext: { newPage: async () => page } as unknown as BrowserContext,
      bankJson: JSON.stringify({ answers: [] }),
      dryRun: true,
      requireFreshDocuments: false,
    });
    const row = report.outcomes.find((o) => o.job_id === "his-paste");
    check("the run reports the paste as skipped_pasted", row?.outcome === "skipped_pasted", JSON.stringify(row));
    check("that row is in the run report's outcomes, counted once", report.outcomes.filter((o) => o.outcome === "skipped_pasted").length === 1);
    check("the scraped role was still considered", report.outcomes.some((o) => o.job_id === "scraped" && o.outcome !== "skipped_pasted"), JSON.stringify(report.outcomes.map((o) => o.outcome)));
    check("nothing reached a form", !report.outcomes.some((o) => o.outcome === "would_send" || o.outcome === "submitted" || o.outcome === "error"));
    check("the closed-ad sweep never loaded the pasted SEEK page", !loaded.some((url) => url.endsWith("/97000000")), loaded.join());
  }

  console.log("the run and the writer build their gate inputs in one place");
  {
    const source = readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "src", "apply", "autopilot.ts"), "utf8").replace(/\r\n/g, "\n");
    // A top-level function runs from its signature to the first closing brace in column 0.
    const body = (signature: string): string => {
      const start = source.indexOf(signature);
      if (start === -1) return "";
      const end = source.indexOf("\n}\n", start);
      return source.slice(start, end === -1 ? undefined : end + 2);
    };
    const run = body("export async function runAutopilot(");
    const writer = body("export async function chooseForDocuments(");
    const loader = body("export async function loadLocalGateContext(");
    const calls = (text: string): number => (text.match(/await loadLocalGateContext\(/g) ?? []).length;
    check("the run builds its gate inputs with the loader, once", run !== "" && calls(run) === 1, String(calls(run)));
    check("and so does the writer", writer !== "" && calls(writer) === 1, String(calls(writer)));
    check("nothing else calls it", calls(source) === 2, String(calls(source)));
    // Every input the context carries beyond the two records is built inside
    // the loader and nowhere else in the file, so an input added there (the
    // packs waiting for the person) reaches both callers. The one exception
    // is pinned below: since 21 October 2026 the send loop reads the held list
    // again for every role, through heldForPerson, the function the loader
    // itself calls (apply/held.ts), and swaps it in beside the working ledger.
    const loopContext = ": LocalGateContext = { ...gateContext, ledger: workingLedger, held: heldNow }";
    const outside = source.replace(loader, "").replace(loopContext, "");
    const builtElsewhere = [
      /answerBankDigest\(/,
      /rememberedRefusals\(/,
      /loadApplyability\(/,
      /(?<!function )recordedCommercialYears\(/,
      /employerBlocklist/,
      /\bheld\s*:/,
      /\bmotivationReady\b/,
      /readOutreachRecord\(/,
      /commercialYears\s*:/,
      /\bblocked\s*:/,
    ].filter((pattern) => pattern.test(outside));
    check("no gate input is built outside the loader", loader !== "" && builtElsewhere.length === 0, builtElsewhere.map(String).join(" "));
    const literals = source.match(/: LocalGateContext = \{[^}]*\}/g) ?? [];
    check(
      "the only other context is the loop's, which swaps in the working ledger and the held list read again",
      literals.length === 1 && literals[0] === loopContext,
      literals.join(" | "),
    );
    check(
      "and the loader and the loop read the held list through the same function",
      /const held: readonly HeldApplication\[\] = await heldForPerson\(syncRoot\)/.test(loader) && /heldNow = await heldForPerson\(syncRoot\)/.test(run),
    );
  }

  console.log("loadLocalGateContext builds each input from the profile");
  {
    const { profile, syncRoot } = await scratchProfile("loader", []);
    const digest = await answerBankDigest(profile.sotPath, profile.applyAnswersFile);
    await writeFile(
      join(syncRoot, "apply-runs", "autopilot-earlier.json"),
      JSON.stringify({
        started_at: new Date().toISOString(),
        outcomes: [{ job_id: "refused", outcome: "skipped_honesty", reason: "r", refusals: [], bank_digest: digest, refused_at: new Date().toISOString() }],
      }),
      "utf8",
    );
    await writeFile(join(syncRoot, "applyability.json"), JSON.stringify({ verdicts: [{ id: "lo", quick_apply: false, checked_at: "2026-10-20T00:00:00.000Z" }] }), "utf8");
    const ledger: Ledger = sentTo("Someone");
    const mailbox: MailboxApplication[] = [{ message_id: "m", received_at: "2026-10-18 21:23+00:00", role: "r", company: "c", seek_id: "1" }];
    const loadedCtx = await loadLocalGateContext({
      profile,
      syncRoot,
      policy: coerceProfile({ employerBlocklist: ["Blocked Co Pty Ltd"] }),
      now: NOW,
      ledger,
      mailbox,
      bankJson: JSON.stringify({ answers: [{ key: "years_experience_professional", state: "answered", value: "2 years" }] }),
    });
    check("the records are the caller's", loadedCtx.ledger === ledger && loadedCtx.mailbox === mailbox);
    check("the blocklist is keyed as the gate compares it", loadedCtx.blocked.has(companyKey("Blocked Co")), [...loadedCtx.blocked].join());
    check("the years come from the answer bank", loadedCtx.commercialYears === 2, String(loadedCtx.commercialYears));
    check("refusals are remembered under the bank's digest", loadedCtx.bankDigest === digest && loadedCtx.remembered.has("refused"));
    check("the applyability verdicts are read", loadedCtx.applyability.get("lo")?.quick_apply === false);
    check("and nothing is held for the person yet", loadedCtx.held.length === 0);
    check("and no approach is on record yet", (loadedCtx.approaches ?? []).length === 0);
    await writeFile(
      join(syncRoot, "outreach.json"),
      JSON.stringify({
        version: 1,
        approaches: [{ kind: "speculative", job_id: null, employer_key: "acme", to: "careers@acme.com.au", person: null, address_source: "employer-site", sent_on: "2026-10-19", recorded_at: "2026-10-19T00:00:00.000Z" }],
        opt_outs: [],
      }),
      "utf8",
    );
    const withLetter = await loadLocalGateContext({ profile, syncRoot, policy: coerceProfile({}), now: NOW, ledger, mailbox, bankJson: "{}" });
    check("the loader reads the speculative letters on record", withLetter.approaches?.length === 1 && withLetter.approaches[0]?.kind === "speculative");
    await writeFile(join(syncRoot, "outreach.json"), "{ half", "utf8");
    let refused = false;
    try {
      await loadLocalGateContext({ profile, syncRoot, policy: coerceProfile({}), now: NOW, ledger, mailbox, bankJson: "{}" });
    } catch {
      refused = true;
    }
    check("and a record that will not read stops the run rather than reading as none", refused);
    await writeFile(join(syncRoot, "outreach.json"), JSON.stringify({ version: 1, approaches: [], opt_outs: [] }), "utf8");
  }
  {
    const { profile, syncRoot } = await scratchProfile("off", ELIGIBLE);
    const choice = await chooseForDocuments({ profile, syncRoot });
    check("nothing is prepared while applying is off", choice.chosen.length === 0, choice.chosen.map((r) => r.id).join());
  }
  {
    const { profile, syncRoot } = await scratchProfile("unconsented", ELIGIBLE);
    check("nor when the policy says enabled and nobody agreed", (await chooseForDocuments({ profile, syncRoot })).chosen.length === 0);
  }
  {
    const { profile, syncRoot } = await scratchProfile("no-seek", ELIGIBLE);
    check("nor when the policy does not send on SEEK", (await chooseForDocuments({ profile, syncRoot })).chosen.length === 0);
  }
  {
    const { profile, syncRoot } = await scratchProfile("paused", ELIGIBLE);
    const { pausePath } = await import("../src/apply/pause.js");
    await writeFile(pausePath(syncRoot), JSON.stringify({ paused: true, since: "2026-10-20T00:00:00.000Z", reason: "away" }), "utf8");
    check("nor while the stop switch is on", (await chooseForDocuments({ profile, syncRoot })).chosen.length === 0);
  }
  {
    const { profile, syncRoot } = await scratchProfile("full", ELIGIBLE);
    const eight: Ledger = {
      version: 1,
      entries: Array.from({ length: 8 }, (_, i) =>
        makeEntry({ company: `Earlier ${String(i)}`, title: "Analyst", board: "seek", job_id: `sent-${String(i)}`, board_job_id: `8900000${String(i)}`, authorised_by: "policy", submitted_at: today }),
      ),
    };
    await writeFile(join(syncRoot, "submission-ledger.json"), JSON.stringify(eight), "utf8");
    const choice = await chooseForDocuments({ profile, syncRoot });
    check("nor once the day's cap is used", choice.chosen.length === 0 && choice.remaining === 0, `${String(choice.remaining)} ${choice.chosen.map((r) => r.id).join()}`);
  }
  {
    const { profile, syncRoot } = await scratchProfile("broken", ELIGIBLE);
    await writeFile(join(syncRoot, "submission-ledger.json"), "{ not json", "utf8");
    let stopped = "";
    try {
      await chooseForDocuments({ profile, syncRoot });
    } catch (err: unknown) {
      stopped = err instanceof Error ? err.message : String(err);
    }
    check("an unreadable ledger stops it, as it stops the run", /not readable/.test(stopped), stopped);
  }
  {
    const { profile, syncRoot } = await scratchProfile("broken-mail", ELIGIBLE);
    await writeFile(join(syncRoot, "email-signals.json"), "{ not json", "utf8");
    let stopped = false;
    try {
      await chooseForDocuments({ profile, syncRoot });
    } catch {
      stopped = true;
    }
    check("an unreadable mailbox record stops it too", stopped);
  }
}

console.log("importing autopilot.ts does nothing by itself");
{
  // The writer (ai-score.ts) imports chooseForDocuments. A step file that runs
  // on import would run here, so a child imports the module into an empty root
  // and must print nothing and write nothing.
  const empty = await mkdtemp(join(tmpdir(), "seeker-import-"));
  const scripts = await mkdtemp(join(tmpdir(), "seeker-import-probe-"));
  const target = pathToFileURL(join(fileURLToPath(import.meta.url), "..", "..", "src", "apply", "autopilot.ts")).href;
  // .mts, so it is a module wherever it sits; node itself rather than npx, so
  // no shell is involved and tsx resolves from the pipeline's own packages.
  const probe = join(scripts, "probe.mts");
  await writeFile(probe, `await import(${JSON.stringify(target)});\nprocess.stdout.write("imported");\n`, "utf8");
  const run = spawnSync(process.execPath, ["--import", "tsx", probe], {
    cwd: join(fileURLToPath(import.meta.url), "..", ".."),
    encoding: "utf8",
    env: { ...process.env, SEEKER_ROOT: empty },
  });
  check("it imports and prints nothing else", run.status === 0 && run.stdout === "imported" && run.stderr.trim() === "", `${String(run.status)} ${run.stdout} ${run.stderr}`);
  check("and writes nothing", (await readdir(empty)).length === 0);
  await rm(empty, { recursive: true, force: true });
  await rm(scripts, { recursive: true, force: true });
}

await rm(root, { recursive: true, force: true });

if (failures > 0) {
  console.error(`local-gates: ${String(failures)} failed`);
  process.exit(1);
}
console.log("local-gates: all passed");
