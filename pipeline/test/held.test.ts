// A role held for the person is never sent by the autopilot (Review Focus 5).
//
// make-application turns one role into a pack Danny checks and sends himself.
// From the moment it starts until he says he sent it, a copy sent from here is
// a second application from the same candidate, perhaps while he is reading
// the first. So the role is held:
//
//  - by its own id, whatever the employer is called and whatever the employer
//    cooldown is, while a pack (`pack.json`) or a live mark (`pending.json`
//    whose run holds the model-run lock) is on disk;
//  - read again for every role the run reaches, after the run gathered its
//    candidates and again just before the form is read, so a pack started
//    mid-run holds too;
//  - and a pack counts against its employer for 14 days, as do applications
//    SEEK confirmed by email that no ledger records.
//
// A pack that will not read stops the run, as an unreadable ledger does.
//
// The runs below are dry runs against a scratch root with a stub browser
// whose form reads all fail. Nothing reaches a real site.

import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "playwright";
import type { Candidate, CandidateOutcome } from "../src/apply/autopilot.js";
import type { HeldApplication, Ledger } from "../src/apply/ledger.js";
import type { LocalGateContext } from "../src/apply/local-gates.js";
import type { MailboxApplication } from "../src/email-signals.js";
import type { Profile } from "../src/profile.js";
import type { JobOpportunity, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-held-"));
process.env.SEEKER_ROOT = root;
delete process.env.SEEKER_LEDGER_SYNC;
delete process.env.AUTOPILOT_MAX_MINUTES;

const { heldForPerson, isHeld } = await import("../src/apply/held.js");
const { localSkip, heldForPersonSkip } = await import("../src/apply/local-gates.js");
const { chooseForDocuments, runAutopilot } = await import("../src/apply/autopilot.js");
const { makeEntry } = await import("../src/apply/ledger.js");
const { heldByMailbox } = await import("../src/apply/mailbox-duplicates.js");
const { coerceProfile } = await import("../src/apply/policy.js");
const { acquireModelRunLock, modelRunHolder } = await import("../src/apply/model-run-lock.js");

// --- fixtures ----------------------------------------------------------------------

/** A pack record as assemblePack writes one, with no files: coercePack accepts it. */
async function writePack(sync: string, id: string, company: string, madeAt: string): Promise<void> {
  const dir = join(sync, "applications", id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "pack.json"),
    JSON.stringify({ id, company, role: "Graduate Data Analyst", made_at: madeAt, made_by: "api-key:gpt-5.5", research_digest: null, apply_url: "", files: [] }),
    "utf8",
  );
}

/** A mark as make-application writes one, for the run whose lock `since` it names. */
async function writeMark(sync: string, id: string, company: string, runSince: string): Promise<void> {
  const dir = join(sync, "applications", id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "pending.json"), JSON.stringify({ id, company, made_at: new Date().toISOString(), run_since: runSince }), "utf8");
}

const NOW = new Date("2026-10-21T03:00:00Z");
const PLAIN = "We analyse data for our clients across Sydney.";

function c(o: { id: string; company: string; title?: string; boardJobId?: string }): Candidate {
  const title = o.title ?? "Graduate Data Analyst";
  const boardJobId = o.boardJobId ?? "95000001";
  const ad: RawAd = {
    id: o.id,
    source: "seek",
    job_title: title,
    company: o.company,
    url: `https://www.seek.com.au/job/${boardJobId}`,
    body: PLAIN,
    body_hash: o.id,
    scraped_at: "2026-10-20T00:00:00.000Z",
  };
  return { id: o.id, company: o.company, title, score: 80, url: ad.url, board: "seek", boardJobId, ad, resumeFile: `${o.id}.pdf`, earlyCareer: true, family: "data" };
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

const USER_MD = "# Test Person\n\n## Operator Profile\n\n- Name: Test Person\n\n## Blocks\n\n### block:work-a\n- Role: Analyst, Example Co (2025 - present)\n";

interface Role {
  id: string;
  company: string;
  score: number;
  seekId: string;
}

/** A profile whose roles each carry an edited letter and no tailored resume, so no document rule stops them. */
async function writeProfile(slug: string, roles: Role[]): Promise<{ profile: Profile; sync: string }> {
  const dir = join(root, "profiles", slug);
  const sync = join(root, "sync", slug);
  await mkdir(dir, { recursive: true });
  for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-runs", "apply-plans"]) await mkdir(join(sync, d), { recursive: true });
  await writeFile(join(dir, "USER.md"), USER_MD, "utf8");
  await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const edits: Record<string, { paragraphs: string[] }> = {};
  for (const role of roles) {
    const ad: RawAd = {
      id: role.id,
      source: "seek",
      job_title: "Graduate Data Analyst",
      company: role.company,
      url: `https://www.seek.com.au/job/${role.seekId}`,
      body: PLAIN,
      body_hash: role.id,
      scraped_at: new Date(Date.now() - 86_400_000).toISOString(),
    };
    const evaluation = {
      job_title: "Graduate Data Analyst",
      company: role.company,
      fitness_score: role.score,
      scored_by: "skill",
      source_of_truth_blocks: ["block:work-a"],
    } as unknown as JobOpportunity;
    await writeFile(join(sync, "raw", `${role.id}.json`), JSON.stringify(ad), "utf8");
    await writeFile(join(sync, "jobs", `${role.id}.json`), JSON.stringify(evaluation), "utf8");
    const paragraphs = ["I would welcome the chance to talk about the Graduate Data Analyst role."];
    await writeFile(
      join(sync, "cover-letters", `${role.id}.json`),
      JSON.stringify({ greeting: "Dear Hiring Manager,", paragraphs, sign_off: "Kind regards" }),
      "utf8",
    );
    edits[role.id] = { paragraphs };
  }
  await writeFile(join(sync, "cover-letter-edits.json"), JSON.stringify(edits), "utf8");
  const profile: Profile = {
    slug,
    search: {} as Profile["search"],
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
  };
  return { profile, sync };
}

/**
 * A browser whose job pages always show Quick Apply (so the closed-ad sweep
 * keeps every role) and whose apply wizard never loads (so a form read ends
 * the role without a plan). `onPage` runs on each job page the sweep loads,
 * `onForm` on each form the loop reads.
 */
function stubBrowser(hooks: { onPage?: (url: string) => Promise<void>; onForm?: (url: string) => void } = {}): {
  context: BrowserContext;
  pages: string[];
  forms: string[];
} {
  const pages: string[] = [];
  const forms: string[] = [];
  const page = {
    goto: async (url: string): Promise<null> => {
      if (url.endsWith("/apply")) {
        forms.push(url);
        hooks.onForm?.(url);
        throw new Error("the stub has no apply wizard");
      }
      pages.push(url);
      await hooks.onPage?.(url);
      return null;
    },
    url: (): string => "https://www.seek.com.au/",
    waitForTimeout: async (): Promise<void> => undefined,
    evaluate: async (): Promise<string> => "Quick apply",
    close: async (): Promise<void> => undefined,
  };
  return { context: { newPage: async () => page } as unknown as BrowserContext, pages, forms };
}

const BANK = JSON.stringify({ answers: [{ key: "years_experience_professional", state: "answered", value: "Under one year" }] });

const POLICY = {
  boards: ["seek"],
  dailyCap: 8,
  perBoardDailyCap: { seek: 8 },
  minScore: 60,
  requireScoredBy: ["skill"],
  requireReview: false,
  maxAdAgeDays: 21,
  duplicateCooldownDays: 180,
  employerCooldownDays: 14,
  maxFormReadsPerRun: 15,
};
const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
await mkdir(join(root, "config"), { recursive: true });
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: {
      gather: { ...POLICY, enabled: false },
      late: { ...POLICY, enabled: false },
      making: { ...POLICY, enabled: false },
      broken: { ...POLICY, enabled: false },
      "broken-late": { ...POLICY, enabled: false },
      "writer-broken": { ...POLICY, enabled: true, consent: CONSENT },
      repost: { ...POLICY, enabled: false, employerCooldownDays: 0 },
      moved: { ...POLICY, enabled: false, employerCooldownDays: 0 },
      applied: { ...POLICY, enabled: false, employerCooldownDays: 0 },
      "status-torn": { ...POLICY, enabled: true, consent: CONSENT },
      "status-late": { ...POLICY, enabled: false },
      "agency-pause": { ...POLICY, enabled: false },
      torn: { ...POLICY, enabled: false },
      flaky: { ...POLICY, enabled: false },
      writer: { ...POLICY, enabled: true, consent: CONSENT },
    },
  }),
  "utf8",
);

const dryRun = (slug: string, profile: Profile, sync: string, context: BrowserContext) =>
  runAutopilot({ slug, profile, syncRoot: sync, seekContext: context, bankJson: BANK, dryRun: true, requireFreshDocuments: false });

function byId(outcomes: CandidateOutcome[]): Map<string, CandidateOutcome> {
  return new Map(outcomes.map((o) => [o.job_id, o]));
}

try {
  console.log("heldForPerson and isHeld read the packs and the live marks");
  {
    const sync = join(root, "sync", "lists");
    await mkdir(sync, { recursive: true });
    check("no applications directory holds nothing", (await heldForPerson(sync)).length === 0);

    await writePack(sync, "rp", "RecordPoint", "2026-10-16T00:00:00.000Z");
    // A mark left by a run that died: no lock is held.
    await writeMark(sync, "ghost", "Ghost Co", "2026-10-20T00:00:00.000Z");
    // Neither a job id nor a directory: never read.
    await mkdir(join(sync, "applications", "Not A Job"), { recursive: true });
    await writeFile(join(sync, "applications", "Not A Job", "pack.json"), "{ not json", "utf8");
    await writeFile(join(sync, "applications", "stray.json"), "{}", "utf8");
    const held = await heldForPerson(sync);
    check(
      "a finished pack holds its role, as a pack",
      JSON.stringify(held) === JSON.stringify([{ id: "rp", company: "RecordPoint", made_at: "2026-10-16T00:00:00.000Z", state: "pack", role: "Graduate Data Analyst" }]),
      JSON.stringify(held),
    );
    check("a mark whose run is gone holds nothing", !held.some((h) => h.id === "ghost"));
    check("isHeld says so for the pack", await isHeld(sync, "rp"));
    check("and not for the dead mark, or a role with nothing", !(await isHeld(sync, "ghost")) && !(await isHeld(sync, "nobody")));

    const lock = await acquireModelRunLock(sync, "make-application (test)");
    const since = (await modelRunHolder(sync))?.since ?? "";
    await writeMark(sync, "mk", "Making Co", since);
    await writeMark(sync, "rp", "RecordPoint", since);
    const live = await heldForPerson(sync);
    check("a mark whose run holds the lock holds its role, as pending", live.some((h) => h.id === "mk" && h.state === "pending" && h.company === "Making Co"), JSON.stringify(live));
    check(
      "a role being made again is listed as its pack and as its mark, the pack first",
      live.filter((h) => h.id === "rp").map((h) => h.state).join() === "pack,pending",
      JSON.stringify(live),
    );
    check("isHeld says so for the role being made", await isHeld(sync, "mk"));
    await lock.release();
    check("releasing the lock ends the mark's hold", !(await isHeld(sync, "mk")) && (await heldForPerson(sync)).every((h) => h.state === "pack"));

    // A mark that will not read holds its own role whatever the lock says,
    // with its evaluation's employer, and stops nothing.
    await mkdir(join(sync, "applications", "torn"), { recursive: true });
    await writeFile(join(sync, "applications", "torn", "pending.json"), "{ not json", "utf8");
    await mkdir(join(sync, "jobs"), { recursive: true });
    await writeFile(join(sync, "jobs", "torn.json"), JSON.stringify({ company: "Torn Co", job_title: "Graduate Data Analyst" }), "utf8");
    const withTorn = await heldForPerson(sync);
    check(
      "a mark that will not read holds its role, undated, with its evaluation's employer",
      JSON.stringify(withTorn.find((h) => h.id === "torn")) ===
        JSON.stringify({ id: "torn", company: "Torn Co", made_at: "", state: "unreadable-pending", role: "Graduate Data Analyst" }),
      JSON.stringify(withTorn),
    );
    check("and isHeld says so, with no run holding the lock", await isHeld(sync, "torn"));
    await writeFile(join(sync, "applications", "torn", "pending.json"), JSON.stringify({ id: "other", company: "X", made_at: "2026-10-21T00:00:00.000Z", run_since: "x" }), "utf8");
    check("so does a mark filed under another role's id", (await heldForPerson(sync)).some((h) => h.id === "torn" && h.state === "unreadable-pending"));
    await rm(join(sync, "applications", "torn"), { recursive: true });

    // A pack that will not read holds its own role, named by its directory,
    // with the employer and role its evaluation names, and stops nothing.
    await mkdir(join(sync, "applications", "bad"), { recursive: true });
    await writeFile(join(sync, "applications", "bad", "pack.json"), "{ not json", "utf8");
    await mkdir(join(sync, "jobs"), { recursive: true });
    await writeFile(join(sync, "jobs", "bad.json"), JSON.stringify({ company: "Broken Co", job_title: "Graduate Data Analyst", fitness_score: 80 }), "utf8");
    const withBad = await heldForPerson(sync);
    check(
      "a pack that will not read holds its role, undated, with its evaluation's employer and role",
      JSON.stringify(withBad.find((h) => h.id === "bad")) ===
        JSON.stringify({ id: "bad", company: "Broken Co", made_at: "", state: "unreadable", role: "Graduate Data Analyst" }),
      JSON.stringify(withBad),
    );
    check("and the readable pack beside it is still read", withBad.some((h) => h.id === "rp" && h.state === "pack"));
    check("isHeld says so for it, and goes on answering for the rest", (await isHeld(sync, "bad")) && (await isHeld(sync, "rp")));
    await writeFile(join(sync, "applications", "bad", "pack.json"), JSON.stringify({ id: "other", company: "X", role: "r", made_at: "2026-10-16T00:00:00.000Z", made_by: "m", research_digest: null, apply_url: "", files: [] }), "utf8");
    const misfiled = await heldForPerson(sync);
    check(
      "so does a pack filed under another role's id: its directory's role is held, not the one it names",
      misfiled.some((h) => h.id === "bad" && h.state === "unreadable") && !misfiled.some((h) => h.id === "other"),
      JSON.stringify(misfiled),
    );
    await rm(join(sync, "jobs", "bad.json"));
    check(
      "with no evaluation to read, it still holds its role by its id",
      JSON.stringify((await heldForPerson(sync)).find((h) => h.id === "bad")) === JSON.stringify({ id: "bad", company: "", made_at: "", state: "unreadable", role: "" }),
    );
  }

  console.log("\nthe hold is the role's own, before the employer rule");
  {
    const rp: HeldApplication[] = [{ id: "rp", company: "RecordPoint", made_at: "2026-10-16T00:00:00Z" }];
    check(
      "a pack counts against the employer for 14 days",
      localSkip(c({ id: "rp2", company: "RecordPoint" }), ctx({ held: rp }))?.outcome === "skipped_same_employer",
    );
    const own = localSkip(c({ id: "rp", company: "RecordPoint" }), ctx({ held: rp }));
    check(
      "the role itself is held for him, waiting for him to send it",
      own?.outcome === "skipped_held_for_person" &&
        own.reason === 'an application for this role was made for you on 2026-10-16 and is waiting for you to send it yourself; "I sent it" on the hand-over list records it',
      JSON.stringify(own),
    );
    check(
      "after 14 days the employer is free, and the role is still his",
      localSkip(c({ id: "rp2", company: "RecordPoint" }), ctx({ held: rp, now: new Date("2026-11-02T03:00:00Z") })) === null &&
        localSkip(c({ id: "rp", company: "RecordPoint" }), ctx({ held: rp, now: new Date("2026-11-02T03:00:00Z") }))?.outcome === "skipped_held_for_person",
    );
    const off = coerceProfile({ employerCooldownDays: 0 });
    check(
      "with the employer cooldown off, the role is still held",
      localSkip(c({ id: "rp", company: "RecordPoint" }), ctx({ held: rp, policy: off }))?.outcome === "skipped_held_for_person" &&
        localSkip(c({ id: "rp2", company: "RecordPoint" }), ctx({ held: rp, policy: off })) === null,
    );
    const nameless: HeldApplication[] = [{ id: "pa", company: "Private Advertiser", made_at: "2026-10-16T00:00:00Z" }];
    check(
      "a nameless employer's role is held by its id, and holds no other nameless role",
      localSkip(c({ id: "pa", company: "Private Advertiser" }), ctx({ held: nameless }))?.outcome === "skipped_held_for_person" &&
        localSkip(c({ id: "pa2", company: "Private Advertiser" }), ctx({ held: nameless })) === null,
    );
    const pending: HeldApplication[] = [{ id: "mk", company: "Making Co", made_at: "2026-10-21T02:00:00Z", state: "pending" }];
    const making = localSkip(c({ id: "mk", company: "Making Co" }), ctx({ held: pending }));
    check(
      "a role being made is held, and says so",
      making?.outcome === "skipped_held_for_person" &&
        making.reason === "an application for this role is being made for you now; it is yours to send, so the autopilot leaves it to you",
      JSON.stringify(making),
    );
    const sibling = localSkip(c({ id: "mk2", company: "Making Co" }), ctx({ held: pending }));
    check(
      "and holds its employer in words that fit a pack still being made",
      sibling?.outcome === "skipped_same_employer" &&
        sibling.reason === "an application to Making Co is being made for you now, and the policy allows one application to an employer every 14 days",
      JSON.stringify(sibling),
    );
    check(
      "a role made again is reported as being made",
      heldForPersonSkip(c({ id: "rp", company: "RecordPoint" }), [...rp, { ...rp[0]!, made_at: "2026-10-21T02:00:00Z", state: "pending" }], new Map())?.reason.includes("being made") === true,
    );
    const sentByHand: Ledger = {
      version: 1,
      entries: [makeEntry({ company: "RecordPoint", title: "Graduate Data Analyst", board: "employer", job_id: "rp", authorised_by: "operator", submitted_at: "2026-10-18T00:00:00.000Z" })],
    };
    check(
      "once he records sending it, the duplicate check reports it first",
      localSkip(c({ id: "rp", company: "RecordPoint" }), ctx({ held: rp, ledger: sentByHand }))?.outcome === "skipped_duplicate",
    );
    check(
      "a SEEK confirmation never holds a role by its id",
      heldForPersonSkip(c({ id: "m1", company: "Allan Hall HR" }), [{ id: "m1", company: "Allan Hall HR", made_at: "2026-10-18T00:00:00Z", state: "mailbox" }], new Map()) === null,
    );
  }

  console.log("\nthe hold follows the role to its other listings, and nothing he records or the ad does ends it");
  {
    // The pack names its role, as assemblePack records it.
    const pack: HeldApplication[] = [{ id: "rp", company: "RecordPoint", made_at: "2026-10-16T00:00:00Z", state: "pack", role: "Graduate Data Analyst" }];
    const off = coerceProfile({ employerCooldownDays: 0 });
    // A repost exists because the original closed: carry-reposts carries only
    // from an id liveness marked closed. Closure ends no hold.
    const repost = localSkip(c({ id: "rp-repost", company: "RecordPoint Pty Ltd", title: "Graduate Data Analyst - Sydney" }), ctx({ held: pack, policy: off }));
    check(
      "a repost under a new id is held, the original closed, with the employer rule off",
      repost?.outcome === "skipped_held_for_person" && repost.reason.includes("listed as rp"),
      JSON.stringify(repost),
    );
    check(
      "so is a second evaluation of the same role, at a nameless employer as anywhere",
      localSkip(c({ id: "pa-copy", company: "Private Advertiser" }), ctx({ held: [{ ...pack[0]!, id: "pa", company: "Private Advertiser" }], policy: off }))?.outcome === "skipped_held_for_person",
    );
    check(
      "another role at the employer is not held as this role (the employer rule is its own)",
      localSkip(c({ id: "rp-other", company: "RecordPoint", title: "Payroll Officer" }), ctx({ held: pack, policy: off })) === null,
    );
    // Final review C7/D4 (22 October 2026): a mark records the role, so while a
    // pack is being made for one evaluation of a role, another evaluation of
    // it (pre-4-October duplicates remain) is not sent, nameless employer or not.
    const makingCopy = localSkip(
      c({ id: "mk-copy", company: "Making Co" }),
      ctx({ held: [{ id: "mk", company: "Making Co", made_at: "2026-10-21T02:00:00Z", state: "pending", role: "Graduate Data Analyst" }], policy: off }),
    );
    check(
      "a role being made holds every listing of it: its mark names the role",
      makingCopy?.outcome === "skipped_held_for_person" && /being made for you now/.test(makingCopy.reason),
      JSON.stringify(makingCopy),
    );
    check(
      "at a nameless employer too",
      localSkip(
        c({ id: "pm-copy", company: "Private Advertiser" }),
        ctx({ held: [{ id: "pm", company: "Private Advertiser", made_at: "2026-10-21T02:00:00Z", state: "pending", role: "Graduate Data Analyst" }], policy: off }),
      )?.outcome === "skipped_held_for_person",
    );
    check(
      "a mark written before marks named their role holds its own id only",
      localSkip(c({ id: "mk-copy", company: "Making Co" }), ctx({ held: [{ id: "mk", company: "Making Co", made_at: "2026-10-21T02:00:00Z", state: "pending" }], policy: off })) === null &&
        localSkip(c({ id: "mk", company: "Making Co" }), ctx({ held: [{ id: "mk", company: "Making Co", made_at: "2026-10-21T02:00:00Z", state: "pending" }], policy: off }))?.outcome ===
          "skipped_held_for_person",
    );
    // Final review C4 (22 October 2026, reversing ruling 396): the autopilot
    // considers only a role still at New Match. A role he moved, outcome or
    // not, is stopped by its status before the hold is asked, and an outcome
    // on the pack's role no longer releases its other listings: "not this
    // one" is not "send a repost of it".
    for (const status of ["Archived", "Withdrawn", "Rejected", "Ghosted", "Applied", "Assessment", "Interviewing", "Offered"]) {
      check(
        `a packed role he marked ${status} is not sent: its status stops it`,
        localSkip(c({ id: "rp", company: "RecordPoint" }), ctx({ held: pack, policy: off, statuses: new Map([["rp", status]]) }))?.outcome === "skipped_status",
      );
    }
    const archivedPack = localSkip(c({ id: "rp-repost", company: "RecordPoint" }), ctx({ held: pack, policy: off, statuses: new Map([["rp", "Archived"]]) }));
    check(
      "and every other listing of it stays held, saying what he recorded",
      archivedPack?.outcome === "skipped_held_for_person" &&
        archivedPack.reason === "an application for this role, listed as rp, was made for you on 2026-10-16, and you marked it Archived; the autopilot leaves it to you",
      JSON.stringify(archivedPack),
    );
    check(
      "a listing whose own status he set is stopped by it",
      localSkip(c({ id: "rp-repost", company: "RecordPoint" }), ctx({ held: pack, policy: off, statuses: new Map([["rp-repost", "Withdrawn"]]) }))?.outcome === "skipped_status",
    );
    // An Applied set from the dropdown writes no ledger row: every listing of
    // the role stays held, at a nameless employer and with the employer rule
    // off, and says what he recorded.
    const nameless: HeldApplication[] = [{ ...pack[0]!, id: "pa", company: "Private Advertiser" }];
    check(
      "a listing of a packed role he marked Applied stays held",
      localSkip(c({ id: "pa-copy", company: "Private Advertiser" }), ctx({ held: nameless, policy: off, statuses: new Map([["pa", "Applied"]]) }))?.reason.includes("listed as pa") === true,
    );
    // Final review C3 (22 October 2026): a "closed" verdict can be a slow
    // render, and a truly closed ad has no form to send to, so a closure ends
    // nothing. The hand-over list drops a closed row on its own.
    check(
      "a listing whose ad is marked closed stays held",
      localSkip(c({ id: "rp", company: "RecordPoint" }), ctx({ held: pack, policy: off }))?.outcome === "skipped_held_for_person",
    );
    const otherRole = localSkip(c({ id: "rp-other", company: "RecordPoint", title: "Payroll Officer" }), ctx({ held: pack, statuses: new Map([["rp", "Archived"]]) }));
    check(
      "and its employer still counts the pack for 14 days, in words true after an outcome",
      otherRole?.outcome === "skipped_same_employer" &&
        otherRole.reason === "an application to RecordPoint was made for you on 2026-10-16, and the policy allows one application to an employer every 14 days",
      JSON.stringify(otherRole),
    );
    const tornMark: HeldApplication[] = [{ id: "um", company: "Torn Co", made_at: "", state: "unreadable-pending", role: "Graduate Data Analyst" }];
    const torn = localSkip(c({ id: "um", company: "Torn Co" }), ctx({ held: tornMark, policy: off }));
    check(
      "a mark that will not read holds its own role, and says so",
      torn?.outcome === "skipped_held_for_person" &&
        torn.reason === "a record of an application being made for this role could not be read; it holds the role until it reads again or is removed",
      JSON.stringify(torn),
    );
    check(
      "and, with the role its evaluation names, every listing of it",
      localSkip(c({ id: "um-copy", company: "Torn Co" }), ctx({ held: tornMark, policy: off }))?.outcome === "skipped_held_for_person",
    );
    const tornEmployer = localSkip(c({ id: "um-other", company: "Torn Co", title: "Payroll Officer" }), ctx({ held: tornMark }));
    check(
      "and its employer, undated",
      tornEmployer?.outcome === "skipped_same_employer" &&
        tornEmployer.reason === "a record of an application being made for Torn Co could not be read, so it cannot be dated, and the policy allows one application to an employer every 14 days",
      JSON.stringify(tornEmployer),
    );
    const unreadable: HeldApplication[] = [{ id: "bad", company: "Broken Co", made_at: "", state: "unreadable", role: "Graduate Data Analyst" }];
    const own = localSkip(c({ id: "bad", company: "Broken Co" }), ctx({ held: unreadable }));
    check(
      "an unreadable pack holds its role, and says so",
      own?.outcome === "skipped_held_for_person" &&
        own.reason === "an application pack for this role is on file and could not be read; it holds the role until it reads again or is removed",
      JSON.stringify(own),
    );
    check("and every listing of it", localSkip(c({ id: "bad-copy", company: "Broken Co" }), ctx({ held: unreadable, policy: off }))?.outcome === "skipped_held_for_person");
    const employer = localSkip(c({ id: "bad-other", company: "Broken Co", title: "Payroll Officer" }), ctx({ held: unreadable }));
    check(
      "and its employer, undated, so inside the window",
      employer?.outcome === "skipped_same_employer" &&
        employer.reason === "an application pack for Broken Co is on file and could not be read, so it cannot be dated, and the policy allows one application to an employer every 14 days",
      JSON.stringify(employer),
    );
    check(
      "a ledger entry for the employer is named ahead of an undated pack",
      localSkip(
        c({ id: "bad-other", company: "Broken Co", title: "Payroll Officer" }),
        ctx({ held: unreadable, ledger: { version: 1, entries: [makeEntry({ company: "Broken Co", title: "Analyst", board: "seek", job_id: "x", authorised_by: "policy", submitted_at: "2026-10-15T00:00:00.000Z" })] } }),
      )?.reason.startsWith("already applied to Broken Co") === true,
    );
  }

  console.log("\napplications SEEK confirmed start the employer's fortnight");
  {
    const mail = (receivedAt: string): MailboxApplication[] => [
      { message_id: "m1", received_at: receivedAt, role: "HR Coordinator", company: "Allan Hall HR", seek_id: "81000009" },
    ];
    const other = c({ id: "payroll", company: "Allan Hall HR Pty Ltd", title: "Payroll Officer" });
    const skip = localSkip(other, ctx({ mailbox: mail("2026-10-18 21:23+00:00") }));
    check(
      "a hand-sent SEEK application holds another role at that employer",
      skip?.outcome === "skipped_same_employer" &&
        skip.reason ===
          "SEEK confirmed an application to Allan Hall HR — HR Coordinator on 2026-10-18, and the policy allows one application to an employer every 14 days",
      JSON.stringify(skip),
    );
    // SEEK confirms what the autopilot sent too, minutes after the ledger
    // records it: the ledger's own entry is the one named.
    const recorded: Ledger = {
      version: 1,
      entries: [makeEntry({ company: "Allan Hall HR", title: "HR Coordinator", board: "seek", job_id: "hr", board_job_id: "81000009", authorised_by: "policy", submitted_at: "2026-10-18T21:18:00.000Z" })],
    };
    const both = localSkip(other, ctx({ ledger: recorded, mailbox: mail("2026-10-18 21:23+00:00") }));
    check(
      "a confirmation of an application the ledger records names the ledger's entry",
      both?.outcome === "skipped_same_employer" &&
        both.reason === "already applied to Allan Hall HR — HR Coordinator on 2026-10-18 via seek, and the policy allows one application to an employer every 14 days",
      JSON.stringify(both),
    );
    check("one confirmed more than 14 days ago does not", localSkip(other, ctx({ mailbox: mail("2026-10-01 21:23+00:00") })) === null);
    check("one that cannot be dated starts no fortnight", localSkip(other, ctx({ mailbox: mail("sometime last week") })) === null);
    check("with the cooldown off it holds nothing", localSkip(other, ctx({ mailbox: mail("2026-10-18 21:23+00:00"), policy: coerceProfile({ employerCooldownDays: 0 }) })) === null);
    const converted = heldByMailbox(mail("2026-10-18 21:23+00:00"));
    check(
      "Himalaya's date is read as the instant it names",
      converted.length === 1 && converted[0]?.made_at === "2026-10-18T21:23:00.000Z" && converted[0]?.state === "mailbox",
      JSON.stringify(converted),
    );
  }

  console.log("\nthe writer leaves held roles out");
  {
    const { profile, sync } = await writeProfile("writer", [
      { id: "rp", company: "RecordPoint", score: 90, seekId: "94000001" },
      { id: "mk", company: "Making Co", score: 85, seekId: "94000002" },
      { id: "free", company: "Free Co", score: 80, seekId: "94000003" },
    ]);
    const before = await chooseForDocuments({ profile, syncRoot: sync });
    check("before any pack it would prepare all three", ["rp", "mk", "free"].every((id) => before.chosen.some((r) => r.id === id)), before.chosen.map((r) => r.id).join());
    await writePack(sync, "rp", "RecordPoint", new Date().toISOString());
    const lock = await acquireModelRunLock(sync, "make-application (test)");
    await writeMark(sync, "mk", "Making Co", (await modelRunHolder(sync))?.since ?? "");
    const after = await chooseForDocuments({ profile, syncRoot: sync });
    await lock.release();
    check(
      "a finished pack and one being made are both passed over, as held for him",
      after.chosen.map((r) => r.id).join() === "free" && after.skipped.skipped_held_for_person === 2,
      `${after.chosen.map((r) => r.id).join()} ${JSON.stringify(after.skipped)}`,
    );
  }

  console.log("\nthe send loop reads the hold again for every role");
  {
    const { profile, sync } = await writeProfile("gather", [
      { id: "rp", company: "RecordPoint", score: 90, seekId: "91000001" },
      { id: "other", company: "Other Co", score: 80, seekId: "91000002" },
    ]);
    // Written on the first page the closed-ad sweep loads: after the run read
    // the hold for the sweep, before the loop reaches the role.
    let written = false;
    const browser = stubBrowser({
      onPage: async () => {
        if (written) return;
        written = true;
        await writePack(sync, "rp", "RecordPoint", new Date().toISOString());
      },
    });
    const report = await dryRun("gather", profile, sync, browser.context);
    const outcomes = new Map(report.outcomes.map((o) => [o.job_id, o.outcome]));
    check("the run stopped on nothing", report.fatal === undefined, report.fatal);
    check("the sweep loaded the role, so the run had not seen a pack for it", browser.pages.some((u) => u.endsWith("/91000001")), browser.pages.join());
    check("a pack written after gathering still stops the send", outcomes.get("rp") === "skipped_held_for_person", JSON.stringify(report.outcomes));
    check("its form was never read", !browser.forms.some((u) => u.includes("91000001")), browser.forms.join());
    check("the other role went on to its form", browser.forms.some((u) => u.includes("91000002")) && outcomes.get("other") !== "skipped_held_for_person", JSON.stringify(report.outcomes));
  }

  console.log("\n... and again just before the role's form is read");
  {
    const { profile, sync } = await writeProfile("late", [
      { id: "alpha", company: "Alpha Co", score: 90, seekId: "91100001" },
      { id: "bravo", company: "Bravo Co", score: 80, seekId: "91100002" },
    ]);
    // Bravo's pack lands while the run waits between forms (four seconds at
    // least in a dry run): after the loop read the hold for bravo, before it
    // reads bravo's form.
    let landed: Promise<void> = Promise.resolve();
    const browser = stubBrowser({
      onForm: (url) => {
        if (!url.includes("91100001")) return;
        landed = new Promise((resolve) => {
          setTimeout(() => {
            void writePack(sync, "bravo", "Bravo Co", new Date().toISOString()).then(resolve);
          }, 1500);
        });
      },
    });
    const report = await dryRun("late", profile, sync, browser.context);
    await landed;
    const got = byId(report.outcomes);
    check("the run stopped on nothing", report.fatal === undefined, report.fatal);
    check("the first role's form was read", browser.forms.some((u) => u.includes("91100001")), browser.forms.join());
    check("a pack written while the run waited holds the role at its form", got.get("bravo")?.outcome === "skipped_held_for_person", JSON.stringify(report.outcomes));
    check("whose form was never read", !browser.forms.some((u) => u.includes("91100002")), browser.forms.join());
  }

  console.log("\n... and the employer's cooldown, with what is held, is asked again just before the form is read (final review C1)");
  {
    // Final review C1: role A at agency E clears its gates at 16:02; during the
    // pause Danny presses "Make my application" on role B at E. Its mark lands.
    // The re-check asked only A's own hold, so A was read and sent, and then
    // he sent B: two applications to E inside minutes.
    const { profile, sync } = await writeProfile("agency-pause", [
      { id: "alpha", company: "Alpha Co", score: 90, seekId: "91160001" },
      { id: "agency-a", company: "Echo Recruitment", score: 80, seekId: "91160002" },
    ]);
    const lock = await acquireModelRunLock(sync, "make-application (test)");
    const since = (await modelRunHolder(sync))?.since ?? "";
    let landed: Promise<void> = Promise.resolve();
    const browser = stubBrowser({
      onForm: (url) => {
        if (!url.includes("91160001")) return;
        landed = new Promise((resolve) => {
          setTimeout(() => {
            void mkdir(join(sync, "applications", "agency-b"), { recursive: true })
              .then(() =>
                writeFile(
                  join(sync, "applications", "agency-b", "pending.json"),
                  JSON.stringify({ id: "agency-b", company: "Echo Recruitment", role: "Payroll Officer", made_at: new Date().toISOString(), run_since: since }),
                  "utf8",
                ),
              )
              .then(resolve);
          }, 1500);
        });
      },
    });
    const report = await dryRun("agency-pause", profile, sync, browser.context);
    await landed;
    await lock.release();
    const got = byId(report.outcomes);
    check("the run stopped on nothing", report.fatal === undefined, report.fatal);
    check(
      "a role at an agency another role there is being made for, during the pause, is held by the employer rule",
      got.get("agency-a")?.outcome === "skipped_same_employer" && /being made for you now/.test(got.get("agency-a")?.reason ?? ""),
      JSON.stringify(report.outcomes),
    );
    check("and its form is never read", !browser.forms.some((u) => u.includes("91160002")), browser.forms.join());
  }

  console.log("\n... and his status is read again just before the role's form is read (final review C4)");
  {
    const { profile, sync } = await writeProfile("status-late", [
      { id: "alpha", company: "Alpha Co", score: 90, seekId: "91150001" },
      { id: "bravo", company: "Bravo Co", score: 80, seekId: "91150002" },
    ]);
    // He archives bravo while the run waits between forms.
    let landed: Promise<void> = Promise.resolve();
    const browser = stubBrowser({
      onForm: (url) => {
        if (!url.includes("91150001")) return;
        landed = new Promise((resolve) => {
          setTimeout(() => {
            void writeFile(join(sync, "status-overrides.json"), JSON.stringify({ bravo: { status: "Archived", updated_at: new Date().toISOString() } }), "utf8").then(resolve);
          }, 1500);
        });
      },
    });
    const report = await dryRun("status-late", profile, sync, browser.context);
    await landed;
    const got = byId(report.outcomes);
    check("the run stopped on nothing", report.fatal === undefined, report.fatal);
    check("a role he archived while the run waited is not sent", got.get("bravo")?.outcome === "skipped_status", JSON.stringify(report.outcomes));
    check("and its form is never read", !browser.forms.some((u) => u.includes("91150002")), browser.forms.join());
  }

  console.log("\na role being made is held by its live mark");
  {
    const { profile, sync } = await writeProfile("making", [{ id: "mk", company: "Making Co", score: 90, seekId: "91200001" }]);
    const lock = await acquireModelRunLock(sync, "make-application (test)");
    await writeMark(sync, "mk", "Making Co", (await modelRunHolder(sync))?.since ?? "");
    const browser = stubBrowser();
    const report = await dryRun("making", profile, sync, browser.context);
    await lock.release();
    const row = byId(report.outcomes).get("mk");
    check(
      "it is skipped as being made for him",
      row?.outcome === "skipped_held_for_person" && /being made for you now/.test(row.reason),
      JSON.stringify(row),
    );
    check("and the sweep did not load it", browser.pages.length === 0, browser.pages.join());
  }

  console.log("\na pack that will not read holds its role, and the run carries on");
  {
    const { profile, sync } = await writeProfile("broken", [
      { id: "x", company: "X Co", score: 90, seekId: "91300001" },
      { id: "w", company: "W Co", score: 80, seekId: "91300005" },
    ]);
    await mkdir(join(sync, "applications", "x"), { recursive: true });
    await writeFile(join(sync, "applications", "x", "pack.json"), "{ not json", "utf8");
    const browser = stubBrowser();
    const report = await dryRun("broken", profile, sync, browser.context);
    const got = byId(report.outcomes);
    check("a broken pack does not stop the run", report.fatal === undefined, report.fatal);
    check(
      "it holds its own role, and says why",
      got.get("x")?.outcome === "skipped_held_for_person" && /could not be read/.test(got.get("x")?.reason ?? ""),
      JSON.stringify(got.get("x")),
    );
    check("whose form is never read", !browser.forms.some((u) => u.includes("91300001")), browser.forms.join());
    check("and every other role goes on to its form", browser.forms.some((u) => u.includes("91300005")), browser.forms.join());
    const named = report.notes.filter((n) => n.includes("application pack for x could not be read"));
    check("the report names it, once, with its employer", named.length === 1 && named[0]!.includes("X Co"), JSON.stringify(report.notes));

    const late = await writeProfile("broken-late", [
      { id: "y", company: "Y Co", score: 90, seekId: "91300002" },
      { id: "z", company: "Z Co", score: 80, seekId: "91300003" },
    ]);
    let broke = false;
    const lateBrowser = stubBrowser({
      onPage: async () => {
        if (broke) return;
        broke = true;
        await mkdir(join(late.sync, "applications", "z"), { recursive: true });
        await writeFile(join(late.sync, "applications", "z", "pack.json"), "{ not json", "utf8");
      },
    });
    const mid = await dryRun("broken-late", late.profile, late.sync, lateBrowser.context);
    check("one that breaks after gathering does not stop it either", mid.fatal === undefined, mid.fatal);
    check("it holds its role from the next read", byId(mid.outcomes).get("z")?.outcome === "skipped_held_for_person", JSON.stringify(mid.outcomes));
    check("and the report names it", mid.notes.some((n) => n.includes("application pack for z could not be read")), JSON.stringify(mid.notes));

    const writer = await writeProfile("writer-broken", [
      { id: "wb", company: "WB Co", score: 90, seekId: "91300006" },
      { id: "wf", company: "WF Co", score: 80, seekId: "91300007" },
    ]);
    await mkdir(join(writer.sync, "applications", "wb"), { recursive: true });
    await writeFile(join(writer.sync, "applications", "wb", "pack.json"), "{ not json", "utf8");
    const choice = await chooseForDocuments({ profile: writer.profile, syncRoot: writer.sync });
    check(
      "the writer carries on too, passes the role over and names it",
      choice.chosen.map((r) => r.id).join() === "wf" && choice.skipped.skipped_held_for_person === 1 && choice.unreadable_packs.join() === "wb",
      JSON.stringify(choice),
    );
  }

  console.log("\na mark that will not read holds its role, and the run carries on");
  {
    const { profile, sync } = await writeProfile("torn", [
      { id: "tm", company: "Torn Co", score: 90, seekId: "91350001" },
      { id: "tf", company: "Free Co", score: 80, seekId: "91350002" },
    ]);
    await mkdir(join(sync, "applications", "tm"), { recursive: true });
    await writeFile(join(sync, "applications", "tm", "pending.json"), "{ not json", "utf8");
    const browser = stubBrowser();
    const report = await dryRun("torn", profile, sync, browser.context);
    const row = byId(report.outcomes).get("tm");
    check("a torn mark does not stop the run", report.fatal === undefined, report.fatal);
    check("it holds its role", row?.outcome === "skipped_held_for_person" && /being made for this role could not be read/.test(row.reason), JSON.stringify(row));
    check("whose form is never read, while the other role's is", !browser.forms.some((u) => u.includes("91350001")) && browser.forms.some((u) => u.includes("91350002")), browser.forms.join());
    check(
      "and the report names it, once, with its employer",
      report.notes.filter((n) => n.includes("record of an application being made for tm could not be read") && n.includes("Torn Co")).length === 1,
      JSON.stringify(report.notes),
    );
  }

  console.log("\na repost of a held role is held, and the hold ends by his act");
  {
    const { profile, sync } = await writeProfile("repost", [
      { id: "orig", company: "RecordPoint", score: 90, seekId: "91400001" },
      { id: "repost", company: "RecordPoint", score: 85, seekId: "91400002" },
    ]);
    await writePack(sync, "orig", "RecordPoint", new Date().toISOString());
    // carry-reposts carries only from an id liveness marked closed.
    await writeFile(
      join(sync, "liveness.json"),
      JSON.stringify({ verdicts: [{ id: "orig", live: false, reason: "no apply control on the ad", url: "https://www.seek.com.au/job/91400001" }] }),
      "utf8",
    );
    const browser = stubBrowser();
    const report = await dryRun("repost", profile, sync, browser.context);
    const row = byId(report.outcomes).get("repost");
    check(
      "the repost is held by the original's pack, the original closed and the employer rule off",
      row?.outcome === "skipped_held_for_person" && /listed as orig/.test(row.reason),
      JSON.stringify(report.outcomes),
    );
    check("and its form is never read", !browser.forms.some((u) => u.includes("91400002")), browser.forms.join());

    // Applied from the dropdown writes no ledger row: the role is not sent, at
    // a nameless employer and with the employer rule off. Its status stops it
    // first (final review C4); the pack would hold it too.
    const applied = await writeProfile("applied", [{ id: "ap", company: "Private Advertiser", score: 90, seekId: "91400004" }]);
    await writePack(applied.sync, "ap", "Private Advertiser", new Date().toISOString());
    await writeFile(join(applied.sync, "status-overrides.json"), JSON.stringify({ ap: { status: "Applied", updated_at: new Date().toISOString() } }), "utf8");
    const appliedBrowser = stubBrowser();
    const appliedRun = await dryRun("applied", applied.profile, applied.sync, appliedBrowser.context);
    const appliedRow = byId(appliedRun.outcomes).get("ap");
    check(
      "a packed role he marked Applied from the dropdown is not sent",
      appliedRow?.outcome === "skipped_status" && /Applied/.test(appliedRow.reason),
      JSON.stringify(appliedRun.outcomes),
    );
    check("and its form is never read", !appliedBrowser.forms.some((u) => u.includes("91400004")), appliedBrowser.forms.join());

    // Final review C4: he made a pack ("I'll send this one"), read it and set
    // Archived ("not this one"). At a nameless employer, or 14 days on, the
    // outcome used to end the hold and hand the role back to the autopilot.
    const moved = await writeProfile("moved", [
      { id: "mv", company: "Private Advertiser", score: 90, seekId: "91400003" },
      { id: "plain", company: "Plain Co", score: 85, seekId: "91400005" },
      { id: "copy", company: "Copy Co", score: 80, seekId: "91400006" },
    ]);
    await writePack(moved.sync, "mv", "Private Advertiser", new Date().toISOString());
    await writeFile(
      join(moved.sync, "status-overrides.json"),
      JSON.stringify({
        mv: { status: "Archived", updated_at: new Date().toISOString() },
        plain: { status: "Rejected", updated_at: new Date().toISOString() },
        "copy-jora": { status: "Applied", updated_at: new Date().toISOString() },
      }),
      "utf8",
    );
    // `copy` has another listing in its duplicate group, which he moved.
    await writeFile(
      join(moved.sync, "queue.json"),
      JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [], duplicates: [{ primary: "copy", copies: ["copy-jora"] }] }),
      "utf8",
    );
    const movedBrowser = stubBrowser();
    const movedRun = await dryRun("moved", moved.profile, moved.sync, movedBrowser.context);
    const movedRows = byId(movedRun.outcomes);
    check("a packed role he archived is not sent", movedRows.get("mv")?.outcome === "skipped_status", JSON.stringify(movedRun.outcomes));
    check("nor a role he marked Rejected with no pack at all", movedRows.get("plain")?.outcome === "skipped_status", JSON.stringify(movedRun.outcomes));
    check("nor a role whose other listing he moved", movedRows.get("copy")?.outcome === "skipped_status", JSON.stringify(movedRun.outcomes));
    check("none of their pages or forms was loaded", movedBrowser.forms.length === 0 && movedBrowser.pages.length === 0, `${movedBrowser.pages.join()} ${movedBrowser.forms.join()}`);

    // Final review (wave D, C-N): queue.json groups are made per run, so a
    // repost found later sits in no group with the role he archived. The
    // hand-over list drops it by employer and role; so does the autopilot.
    const repost = await writeProfile("repost", [
      { id: "rp-old", company: "Repost Co", score: 90, seekId: "91600001" },
      { id: "rp-new", company: "Repost Co", score: 90, seekId: "91600002" },
      { id: "rp-other", company: "Other Co", score: 90, seekId: "91600003" },
    ]);
    await writeFile(join(repost.sync, "status-overrides.json"), JSON.stringify({ "rp-old": { status: "Archived", updated_at: new Date().toISOString() } }), "utf8");
    const repostBrowser = stubBrowser();
    const repostRun = await dryRun("repost", repost.profile, repost.sync, repostBrowser.context);
    const repostRows = byId(repostRun.outcomes);
    check(
      "a repost of a role he archived, in no duplicate group with it, is not sent",
      repostRows.get("rp-new")?.outcome === "skipped_status" && /rp-old/.test(repostRows.get("rp-new")?.reason ?? ""),
      JSON.stringify(repostRun.outcomes),
    );
    check("and its form is never read", !repostBrowser.forms.some((u) => u.includes("91600002")), repostBrowser.forms.join());
    check("a role at another employer is still read", repostBrowser.forms.some((u) => u.includes("91600003")), repostBrowser.forms.join());

    // A status file that will not read stops the run: it is never read as
    // nothing recorded, which would send everything he moved.
    const torn = await writeProfile("status-torn", [{ id: "st", company: "Status Co", score: 90, seekId: "91400007" }]);
    await writeFile(join(torn.sync, "status-overrides.json"), "{ not json", "utf8");
    const tornBrowser = stubBrowser();
    const tornRun = await dryRun("status-torn", torn.profile, torn.sync, tornBrowser.context);
    check(
      "an unreadable status file stops the run before anything is considered",
      typeof tornRun.fatal === "string" && /status-overrides\.json/.test(tornRun.fatal) && tornRun.outcomes.length === 0 && tornBrowser.pages.length === 0,
      JSON.stringify({ fatal: tornRun.fatal, outcomes: tornRun.outcomes }),
    );
    let choiceThrew = "";
    try {
      await chooseForDocuments({ profile: torn.profile, syncRoot: torn.sync });
    } catch (err: unknown) {
      choiceThrew = err instanceof Error ? err.message : String(err);
    }
    check("and the writer refuses to choose, as it does for a torn ledger", /status-overrides\.json/.test(choiceThrew), choiceThrew);
  }

  console.log("\na flaky closed verdict ends no hold (final review C3)");
  {
    // Final review C3: Danny made a pack for a Private Advertiser Quick Apply
    // role. The 13:00 sweep missed the apply control in its 4-second settle and
    // recorded the ad closed; at 16:00 the control renders. A nameless employer
    // is never held by the employer rule, so the pack's hold is all there is.
    const { profile, sync } = await writeProfile("flaky", [
      { id: "pa", company: "Private Advertiser", score: 90, seekId: "91500001" },
      { id: "free", company: "Free Co", score: 80, seekId: "91500002" },
    ]);
    await writePack(sync, "pa", "Private Advertiser", new Date(Date.now() - 4 * 3_600_000).toISOString());
    await writeFile(
      join(sync, "liveness.json"),
      JSON.stringify({ verdicts: [{ id: "pa", live: false, source: "autopilot", reason: "no apply control on the ad", url: "https://www.seek.com.au/job/91500001" }] }),
      "utf8",
    );
    const browser = stubBrowser();
    const report = await dryRun("flaky", profile, sync, browser.context);
    const row = byId(report.outcomes).get("pa");
    check("the run stopped on nothing", report.fatal === undefined, report.fatal);
    check("the packed role is still held for him", row?.outcome === "skipped_held_for_person", JSON.stringify(report.outcomes));
    check("its form is never read", !browser.forms.some((u) => u.includes("91500001")), browser.forms.join());
    check("and the other role still went to its form", browser.forms.some((u) => u.includes("91500002")), browser.forms.join());
  }

  console.log("\nthe loop's wiring");
  {
    const source = readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "src", "apply", "autopilot.ts"), "utf8").replace(/\r\n/g, "\n");
    const start = source.indexOf("export async function runAutopilot(");
    const run = source.slice(start, source.indexOf("\n}\n", start));
    const pauseAt = run.indexOf("pauseSeconds(policy.delay.betweenApplicationsSeconds)");
    const beforeRead = run.indexOf("heldBeforeRead = await heldSince(candidate)");
    const readAt = run.indexOf("buildPlan({");
    const afterRead = run.indexOf("heldAfterRead = await heldSince(candidate)");
    const honesty = run.indexOf("checkPlanHonesty(");
    const wouldSend = run.indexOf('outcome: "would_send"');
    const authorise = run.indexOf("authoriseThroughServer(");
    check("the hold is read after the pause between forms and before the form is read", pauseAt > 0 && pauseAt < beforeRead && beforeRead < readAt, `${pauseAt} ${beforeRead} ${readAt}`);
    check("and again after the read, before a rehearsal or a real send", readAt < honesty && honesty < afterRead && afterRead < wouldSend && afterRead < authorise, `${afterRead} ${wouldSend} ${authorise}`);
    check("heldSince reads the list once, through heldForPerson", /const heldSince = async[\s\S]{0,120}const held = await heldForPerson\(syncRoot\)/.test(run) && !/isHeld\(/.test(run));
    check("the top of the loop reads the list through heldForPerson", /heldNow = await heldForPerson\(syncRoot\)/.test(run));
    const dryBlock = run.slice(run.indexOf("if (dryRun) {\n      say("), run.indexOf("continue;", run.indexOf("if (dryRun) {\n      say(")));
    check(
      "a rehearsal holds what it would have sent in its working ledger, in memory only",
      /workingLedger = \{/.test(dryBlock) && /makeEntry\(/.test(dryBlock) && !/appendToLedger|writeFile/.test(dryBlock),
      dryBlock,
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`held: ${String(failures)} failed`);
  process.exit(1);
}
console.log("held: all passed");
