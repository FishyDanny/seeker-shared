// The send loop's local checks, run end to end, so the order they report in is
// pinned by behaviour rather than by reading the source.
//
// Written on 21 October 2026, before the loop's checks moved into
// apply/local-gates.ts, and run against the loop as it stood then. Every
// expectation below is what that loop recorded. The checks moved so the writer
// can choose exactly the roles the autopilot would reach; moving them must not
// change which outcome a role is recorded under, because outcome names are work
// lists (`--letters-only` reads skipped_no_letter, `--rewrite-failing`
// skipped_quality, the reviewer skipped_unreviewed) and a remembered refusal
// reported ahead of them would take a role off all three for a week.
//
// The run is a dry run against a scratch root with a stub browser. Nothing here
// reaches a form read: every role is stopped by a local check, which is the
// point. The stub page records every ad the closed-ad sweep loads, so the
// sweep's pass-over list (`loopWillSkip`) is pinned too.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright";
import type { CandidateOutcome } from "../src/apply/autopilot.js";
import type { Profile } from "../src/profile.js";
import type { JobOpportunity, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-local-order-"));
process.env.SEEKER_ROOT = root;
delete process.env.SEEKER_LEDGER_SYNC;
delete process.env.AUTOPILOT_MAX_MINUTES;

const { runAutopilot } = await import("../src/apply/autopilot.js");
const { makeEntry } = await import("../src/apply/ledger.js");
const { answerBankDigest } = await import("../src/apply/honesty-memory.js");

const now = Date.now();
const iso = (daysAgo: number): string => new Date(now - daysAgo * 86_400_000).toISOString();
/** Himalaya's date format, as email-signals.json carries it. */
const mailDate = (daysAgo: number): string => iso(daysAgo).slice(0, 16).replace("T", " ") + "+00:00";

const USER_MD = [
  "# Test Person",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "",
  "## Blocks",
  "",
  "### block:work-a",
  "- Role: Analyst, Example Co (2025 - present)",
  "",
].join("\n");

function profileFor(slug: string): Profile {
  const dir = join(root, "profiles", slug);
  const sync = join(root, "sync", slug);
  return {
    slug,
    search: {} as Profile["search"],
    sotPath: join(dir, "USER.md"),
    rawDir: join(sync, "raw"),
    jobsDir: join(sync, "jobs"),
    resumesDir: join(sync, "resumes"),
    queueFile: join(sync, "queue.json"),
    variantsDir: join(dir, "resume-variants"),
    employersFile: join(dir, "employers.json"),
    programmesFile: join(dir, "programmes.json"),
    coverLettersDir: join(sync, "cover-letters"),
    coverLetterEditsFile: join(sync, "cover-letter-edits.json"),
    contactsDir: join(sync, "contacts"),
    correspondenceFile: join(sync, "correspondence.json"),
    applyAnswersFile: join(sync, "apply-answers.json"),
    applyPlansDir: join(sync, "apply-plans"),
  };
}

interface Role {
  id: string;
  company: string;
  title?: string;
  score: number;
  seekId: string;
  body?: string;
  scrapedDaysAgo?: number;
  /** edited: an operator edit, which the document rules leave alone. tell: a generated letter with a blocking tell. */
  letter?: "edited" | "tell";
}

const PLAIN = "We analyse data for our clients across Sydney.";
const YEARS = "You will have at least 5 years of experience in software development.";
const INSTRUCTION = "PLEASE NOTE: To apply for this role, please apply through the Commission's website, not through SEEK.";

async function writeProfile(slug: string, roles: Role[]): Promise<{ profile: Profile; sync: string }> {
  const profile = profileFor(slug);
  const sync = join(root, "sync", slug);
  await mkdir(join(root, "profiles", slug), { recursive: true });
  for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-runs", "apply-plans"]) {
    await mkdir(join(sync, d), { recursive: true });
  }
  await writeFile(profile.sotPath, USER_MD, "utf8");
  await writeFile(profile.queueFile, JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const edits: Record<string, { paragraphs: string[] }> = {};
  for (const role of roles) {
    const title = role.title ?? "Graduate Data Analyst";
    const ad: RawAd = {
      id: role.id,
      source: "seek",
      job_title: title,
      company: role.company,
      url: `https://www.seek.com.au/job/${role.seekId}`,
      body: role.body ?? PLAIN,
      body_hash: role.id,
      scraped_at: iso(role.scrapedDaysAgo ?? 1),
    };
    const evaluation = {
      job_title: title,
      company: role.company,
      fitness_score: role.score,
      scored_by: "skill",
      source_of_truth_blocks: ["block:work-a"],
    } as unknown as JobOpportunity;
    await writeFile(join(sync, "raw", `${role.id}.json`), JSON.stringify(ad), "utf8");
    await writeFile(join(sync, "jobs", `${role.id}.json`), JSON.stringify(evaluation), "utf8");
    if (role.letter === "edited") {
      const paragraphs = [`I would welcome the chance to talk about the ${title} role.`];
      await writeFile(
        join(sync, "cover-letters", `${role.id}.json`),
        JSON.stringify({ greeting: "Dear Hiring Manager,", paragraphs, sign_off: "Kind regards" }),
        "utf8",
      );
      edits[role.id] = { paragraphs };
    } else if (role.letter === "tell") {
      await writeFile(
        join(sync, "cover-letters", `${role.id}.json`),
        JSON.stringify({
          greeting: "Dear Hiring Manager,",
          paragraphs: [`I am writing to express my interest in the ${title} role.`],
          sign_off: "Kind regards",
        }),
        "utf8",
      );
    }
  }
  await writeFile(join(sync, "cover-letter-edits.json"), JSON.stringify(edits), "utf8");
  return { profile, sync };
}

/** A context whose one page loads nothing and always shows Quick Apply, and remembers what it was asked to load. */
function stubBrowser(): { context: BrowserContext; loaded: string[] } {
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
  const context = { newPage: async () => page } as unknown as BrowserContext;
  return { context, loaded };
}

const BANK = JSON.stringify({
  answers: [{ key: "years_experience_professional", state: "answered", value: "Under one year" }],
});

const POLICY_BASE = {
  enabled: false,
  boards: ["seek"],
  dailyCap: 8,
  perBoardDailyCap: { seek: 8 },
  minScore: 60,
  requireScoredBy: ["skill"],
  holdAdsWithInstructions: true,
  employerBlocklist: ["Blocked Co"],
  maxAdAgeDays: 21,
  maxYearsGateBeyondRecord: 3,
  duplicateCooldownDays: 180,
  employerCooldownDays: 14,
  maxFormReadsPerRun: 15,
};
await mkdir(join(root, "config"), { recursive: true });
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: {
      order: { ...POLICY_BASE, requireReview: false },
      review: { ...POLICY_BASE, requireReview: true },
    },
  }),
  "utf8",
);

const REFUSAL = {
  code: "unresolved_field",
  detail: "no rule covers this question",
  question: "Do you hold a current driver licence?",
};
const REFUSED_READ = `1 question(s) refused. First: "${REFUSAL.question}" — ${REFUSAL.detail}`;

/** A remembered refusal for each id, recorded the way a run report records one. */
async function remember(profile: Profile, sync: string, ids: string[]): Promise<{ digest: string; at: string }> {
  const digest = await answerBankDigest(profile.sotPath, profile.applyAnswersFile);
  if (digest === null) throw new Error("the answer bank digest could not be computed");
  const at = iso(1);
  await writeFile(
    join(sync, "apply-runs", "autopilot-earlier.json"),
    JSON.stringify({
      started_at: at,
      outcomes: ids.map((job_id) => ({
        job_id,
        outcome: "skipped_honesty",
        reason: REFUSED_READ,
        refusals: [REFUSAL],
        bank_digest: digest,
        refused_at: at,
      })),
    }),
    "utf8",
  );
  return { digest, at };
}

function byId(outcomes: CandidateOutcome[]): Map<string, CandidateOutcome> {
  return new Map(outcomes.map((o) => [o.job_id, o]));
}

try {
  console.log("the order the send loop reports in (requireReview off)");
  {
    const roles: Role[] = [
      { id: "blocked", company: "Blocked Co", score: 99, seekId: "92000001", letter: "edited" },
      { id: "linkout-recent", company: "Lima Co", score: 98, seekId: "92000002", letter: "edited" },
      { id: "linkout-old", company: "Lima Old Co", score: 97, seekId: "92000003", letter: "edited" },
      { id: "linkout-noreason", company: "Lima Bare Co", score: 96, seekId: "92000004", letter: "edited" },
      { id: "linkout-dup", company: "Lima Dup Co", score: 95, seekId: "92000005", letter: "edited" },
      { id: "stale", company: "Sierra Co", score: 94, seekId: "92000006", scrapedDaysAgo: 30, letter: "edited" },
      { id: "stale-confirmed", company: "Sierra Live Co", score: 93, seekId: "92000007", scrapedDaysAgo: 30 },
      { id: "dup-exact", company: "Delta Co", score: 92, seekId: "92000008", letter: "edited" },
      { id: "dup-and-employer", company: "Echo Co", score: 91, seekId: "92000009", letter: "edited" },
      { id: "mailbox", company: "Mike Co", score: 90, seekId: "92000010", letter: "edited" },
      { id: "mailbox-and-employer", company: "Foxtrot Co", score: 89, seekId: "92000011", letter: "edited" },
      { id: "same-employer", company: "Golf Co", score: 88, seekId: "92000012", letter: "edited" },
      { id: "years", company: "Yankee Co", score: 87, seekId: "92000013", body: YEARS, letter: "edited" },
      { id: "years-and-instructions", company: "Yankee Two Co", score: 86, seekId: "92000014", body: `${YEARS}\n\n${INSTRUCTION}`, letter: "edited" },
      { id: "instructions", company: "India Co", score: 85, seekId: "92000015", body: INSTRUCTION, letter: "edited" },
      { id: "instructions-and-remembered", company: "India Two Co", score: 84, seekId: "92000016", body: INSTRUCTION, letter: "edited" },
      { id: "no-letter", company: "November Co", score: 83, seekId: "92000017" },
      { id: "remembered-no-letter", company: "November Two Co", score: 82, seekId: "92000018" },
      { id: "quality", company: "Quebec Co", score: 81, seekId: "92000019", letter: "tell" },
      { id: "remembered-quality", company: "Quebec Two Co", score: 80, seekId: "92000020", letter: "tell" },
      { id: "remembered", company: "Romeo Co", score: 79, seekId: "92000021", letter: "edited" },
    ];
    const { profile, sync } = await writeProfile("order", roles);

    const linkOutOld = iso(2);
    const confirmedAt = iso(2 / 24);
    await writeFile(
      join(sync, "applyability.json"),
      JSON.stringify({
        verdicts: [
          { id: "linkout-recent", quick_apply: false, reason: "applications go through the employer's own site (\"Apply\")", checked_at: iso(1 / 24) },
          { id: "linkout-old", quick_apply: false, reason: "applications go through the employer's own site (\"Apply\")", checked_at: linkOutOld },
          { id: "linkout-noreason", quick_apply: false, checked_at: linkOutOld },
          { id: "linkout-dup", quick_apply: false, reason: "applications go through the employer's own site (\"Apply\")", checked_at: linkOutOld },
          { id: "stale-confirmed", quick_apply: true, reason: "Quick apply", checked_at: confirmedAt },
        ],
      }),
      "utf8",
    );

    const exact = iso(10);
    const recent = iso(5);
    await writeFile(
      join(sync, "submission-ledger.json"),
      JSON.stringify({
        version: 1,
        entries: [
          makeEntry({ company: "Blocked Co", title: "Graduate Data Analyst", board: "seek", job_id: "old-1", board_job_id: "92000001", authorised_by: "policy", submitted_at: exact }),
          makeEntry({ company: "Lima Dup Co", title: "Graduate Data Analyst", board: "seek", job_id: "old-2", board_job_id: "92000005", authorised_by: "policy", submitted_at: exact }),
          makeEntry({ company: "Delta Co", title: "Graduate Data Analyst", board: "seek", job_id: "old-3", board_job_id: "92000008", authorised_by: "policy", submitted_at: exact }),
          makeEntry({ company: "Echo Co", title: "Graduate Data Analyst", board: "seek", job_id: "old-4", board_job_id: "81000004", authorised_by: "policy", submitted_at: recent }),
          makeEntry({ company: "Foxtrot Co", title: "Payroll Officer", board: "seek", job_id: "old-5", board_job_id: "81000005", authorised_by: "policy", submitted_at: recent }),
          makeEntry({ company: "Golf Co", title: "Payroll Officer", board: "seek", job_id: "old-6", board_job_id: "81000006", authorised_by: "policy", submitted_at: recent }),
        ],
      }),
      "utf8",
    );

    const mailed = mailDate(3);
    await writeFile(
      join(sync, "email-signals.json"),
      JSON.stringify({
        applications_seen: [
          { message_id: "m1", received_at: mailed, role: "Graduate Data Analyst", company: "Mike Co", seek_id: "92000010" },
          { message_id: "m2", received_at: mailed, role: "Graduate Data Analyst", company: "Foxtrot Co", seek_id: "92000011" },
        ],
      }),
      "utf8",
    );

    const remembered = await remember(profile, sync, [
      "instructions-and-remembered",
      "remembered-no-letter",
      "remembered-quality",
      "remembered",
    ]);

    const browser = stubBrowser();
    const report = await runAutopilot({
      slug: "order",
      profile,
      syncRoot: sync,
      seekContext: browser.context,
      bankJson: BANK,
      dryRun: true,
      // The loop's order as it was before documents had to be written from
      // research: the freshness gate is off, said here rather than left to
      // whichever shell runs the test.
      requireFreshDocuments: false,
    });
    const got = byId(report.outcomes);
    const reasonOf = (id: string): string => got.get(id)?.reason ?? "(no outcome)";
    const outcomeOf = (id: string): string => got.get(id)?.outcome ?? "(no outcome)";

    check("the run stopped on nothing", report.fatal === undefined, report.fatal);
    check("nothing reached a form", !report.outcomes.some((o) => o.outcome === "would_send" || o.outcome === "error"));

    check("a blocklisted employer reports the blocklist, ahead of its duplicate", outcomeOf("blocked") === "skipped_blocklist" && reasonOf("blocked") === "the policy blocklists this employer", reasonOf("blocked"));
    check("a link-out confirmed in the last 12 hours never becomes a candidate", !got.has("linkout-recent"));
    check(
      "an older link-out verdict is reported with its reason and date",
      outcomeOf("linkout-old") === "skipped_external_apply" &&
        reasonOf("linkout-old") === `applications go through the employer's own site ("Apply") (checked ${linkOutOld.slice(0, 10)})`,
      reasonOf("linkout-old"),
    );
    check(
      "a link-out verdict with no reason says the apply button leaves SEEK",
      outcomeOf("linkout-noreason") === "skipped_external_apply" && reasonOf("linkout-noreason") === `the apply button leaves SEEK (checked ${linkOutOld.slice(0, 10)})`,
      reasonOf("linkout-noreason"),
    );
    check("a link-out is reported ahead of its duplicate", outcomeOf("linkout-dup") === "skipped_external_apply", outcomeOf("linkout-dup"));
    check("an ad last seen 30 days ago never becomes a candidate", !got.has("stale"));
    check(
      "an old ad confirmed open this morning is measured from the confirmation",
      outcomeOf("stale-confirmed") === "skipped_no_letter",
      `${outcomeOf("stale-confirmed")}: ${reasonOf("stale-confirmed")}`,
    );
    check(
      "the exact posting in the ledger is a duplicate",
      outcomeOf("dup-exact") === "skipped_duplicate" && reasonOf("dup-exact") === `already applied to this exact posting (seek 92000008) on ${exact.slice(0, 10)}`,
      reasonOf("dup-exact"),
    );
    check(
      "the same employer and role is a duplicate, ahead of the employer cooldown",
      outcomeOf("dup-and-employer") === "skipped_duplicate" &&
        reasonOf("dup-and-employer") === `already applied to Echo Co — Graduate Data Analyst on ${recent.slice(0, 10)} via seek, inside the 180-day window`,
      reasonOf("dup-and-employer"),
    );
    check(
      "an application SEEK confirmed by email is a duplicate",
      outcomeOf("mailbox") === "skipped_duplicate" &&
        reasonOf("mailbox") === `SEEK confirmed an application to this exact ad (92000010) on ${mailed.slice(0, 10)}, which is not in the submission ledger`,
      reasonOf("mailbox"),
    );
    check(
      "the mailbox duplicate is reported ahead of the employer cooldown",
      outcomeOf("mailbox-and-employer") === "skipped_duplicate" && reasonOf("mailbox-and-employer").startsWith("SEEK confirmed an application to this exact ad (92000011)"),
      reasonOf("mailbox-and-employer"),
    );
    check(
      "another role at an employer applied to this week is held",
      outcomeOf("same-employer") === "skipped_same_employer" &&
        reasonOf("same-employer") ===
          `already applied to Golf Co — Payroll Officer on ${recent.slice(0, 10)} via seek, and the policy allows one application to an employer every 14 days`,
      reasonOf("same-employer"),
    );
    const yearsDetail =
      'the ad asks for 5 years ("5 years of experience in software development") against about 0 on record, ' +
      "more than the 3-year margin the policy allows. Not a dishonesty problem; a targeting one.";
    const years = got.get("years");
    check(
      "an ad asking for years beyond the record is refused before the form, with the refusal",
      years?.outcome === "skipped_honesty" &&
        years.reason === yearsDetail &&
        JSON.stringify(years.refusals) === JSON.stringify([{ code: "years_gate_beyond_record", detail: yearsDetail }]) &&
        years.bank_digest === undefined &&
        years.refused_at === undefined,
      JSON.stringify(years),
    );
    check("the years gate is reported ahead of an instruction", outcomeOf("years-and-instructions") === "skipped_honesty" && reasonOf("years-and-instructions") === yearsDetail, reasonOf("years-and-instructions"));
    check(
      "an ad that sets its own instruction is held",
      outcomeOf("instructions") === "skipped_instructions" &&
        reasonOf("instructions") === `the ad sets an instruction this run cannot follow: "${INSTRUCTION}". Apply to it by hand.`,
      reasonOf("instructions"),
    );
    check("an instruction is reported ahead of a remembered refusal", outcomeOf("instructions-and-remembered") === "skipped_instructions", outcomeOf("instructions-and-remembered"));
    check(
      "a role that earned a letter and has none waits for it",
      outcomeOf("no-letter") === "skipped_no_letter" &&
        reasonOf("no-letter") ===
          "scored 83 (>= 60) and has earned a tailored cover letter, but none has been written yet. Sending now would tell the " +
            "employer not to include one. Write it with the seek-intelligence skill on a machine with a model and push it across; " +
            "this role is waiting, not refused.",
      reasonOf("no-letter"),
    );
    check("a missing letter is reported ahead of a remembered refusal", outcomeOf("remembered-no-letter") === "skipped_no_letter", outcomeOf("remembered-no-letter"));
    check(
      "a letter with a blocking tell is a quality skip",
      outcomeOf("quality") === "skipped_quality" && reasonOf("quality").startsWith("its documents would say something false or damaging: letter "),
      reasonOf("quality"),
    );
    check("a quality fault is reported ahead of a remembered refusal", outcomeOf("remembered-quality") === "skipped_quality", outcomeOf("remembered-quality"));
    const rememberedOutcome = got.get("remembered");
    check(
      "a form refused under the same answers is remembered, last, with its refusals and digest",
      rememberedOutcome?.outcome === "skipped_honesty" &&
        rememberedOutcome.reason ===
          `form read on ${remembered.at.slice(0, 10)} and refused; nothing that answers questions has changed since. ${REFUSED_READ}` &&
        JSON.stringify(rememberedOutcome.refusals) === JSON.stringify([REFUSAL]) &&
        rememberedOutcome.bank_digest === remembered.digest &&
        rememberedOutcome.refused_at === remembered.at,
      JSON.stringify(rememberedOutcome),
    );
    check(
      "every skip row carries exactly the keys the loop wrote",
      report.outcomes.every((o) => {
        const keys = Object.keys(o).join(",");
        const base = "job_id,company,title,score,board,outcome,reason";
        if (o.job_id === "remembered") return keys === `${base},refusals,bank_digest,refused_at`;
        if (o.job_id === "years" || o.job_id === "years-and-instructions") return keys === `${base},refusals`;
        return keys === base;
      }),
      report.outcomes.map((o) => `${o.job_id}:${Object.keys(o).join(",")}`).join(" "),
    );

    const outcomeIds = report.outcomes.map((o) => o.job_id).sort();
    const expectedIds = roles.map((r) => r.id).filter((id) => id !== "linkout-recent" && id !== "stale").sort();
    check("one outcome per candidate, and no other", outcomeIds.join() === expectedIds.join(), outcomeIds.join());
    check("considered counts the candidates that reached the loop", report.considered === expectedIds.length, String(report.considered));
    check("the recent link-out is counted as closed", report.dropped_before_considering.closed === 1, String(report.dropped_before_considering.closed));

    // The closed-ad sweep loads only what the loop will not pass over on a
    // local check: the blocklist, the ledger and mailbox duplicates, the
    // employer cooldown, an instruction and a remembered refusal. An older
    // link-out verdict and a years gate are loaded, as they always were.
    const loadedIds = browser.loaded.map((url) => roles.find((r) => url.endsWith(`/${r.seekId}`))?.id ?? url).sort();
    check(
      "the sweep loads exactly the roles the loop would not pass over",
      loadedIds.join() === ["linkout-noreason", "linkout-old", "no-letter", "quality", "years"].sort().join(),
      loadedIds.join(),
    );
  }

  console.log("the review comes after the documents and before a remembered refusal (requireReview on)");
  {
    const roles: Role[] = [
      { id: "unreviewed", company: "Uniform Co", score: 90, seekId: "93000001", letter: "edited" },
      { id: "review-changed", company: "Uniform Two Co", score: 89, seekId: "93000002", letter: "edited" },
      { id: "remembered-unreviewed", company: "Romeo Two Co", score: 88, seekId: "93000003", letter: "edited" },
      { id: "quality-unreviewed", company: "Quebec Three Co", score: 87, seekId: "93000004", letter: "tell" },
    ];
    const { profile, sync } = await writeProfile("review", roles);
    await writeFile(
      join(sync, "document-reviews.json"),
      JSON.stringify({ "review-changed": { digest: "0000000000000000", reviewed_at: iso(1), note: "read" } }),
      "utf8",
    );
    await remember(profile, sync, ["remembered-unreviewed"]);

    const browser = stubBrowser();
    const report = await runAutopilot({
      slug: "review",
      profile,
      syncRoot: sync,
      seekContext: browser.context,
      bankJson: BANK,
      dryRun: true,
      // The loop's order as it was before documents had to be written from
      // research: the freshness gate is off, said here rather than left to
      // whichever shell runs the test.
      requireFreshDocuments: false,
    });
    const got = byId(report.outcomes);
    check("the run stopped on nothing", report.fatal === undefined, report.fatal);
    check(
      "documents nobody reviewed wait",
      got.get("unreviewed")?.outcome === "skipped_unreviewed" &&
        got.get("unreviewed")?.reason === "the policy sends only reviewed documents, and nobody has reviewed these yet",
      got.get("unreviewed")?.reason,
    );
    check(
      "documents changed since their review wait",
      got.get("review-changed")?.outcome === "skipped_unreviewed" &&
        got.get("review-changed")?.reason === "these documents changed after they were reviewed, so the review no longer covers them",
      got.get("review-changed")?.reason,
    );
    check("an unreviewed role is reported ahead of a remembered refusal", got.get("remembered-unreviewed")?.outcome === "skipped_unreviewed", got.get("remembered-unreviewed")?.outcome);
    check("a quality fault is reported ahead of the review", got.get("quality-unreviewed")?.outcome === "skipped_quality", got.get("quality-unreviewed")?.outcome);
    check("the sweep loads none of them: an unreviewed role is passed over", browser.loaded.length === 0, browser.loaded.join());
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`autopilot-local-order: ${String(failures)} failed`);
  process.exit(1);
}
console.log("autopilot-local-order: all passed");
