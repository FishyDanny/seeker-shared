// Step 9b — what employers have done with this person's applications, as lessons
// the scorer reads.
//
//   npm run outcome-lessons -- --profile danny            # write the file
//   npm run outcome-lessons -- --profile danny --print    # print, write nothing
//   npm run outcome-lessons -- --profile danny --prompt   # print the scorer's block
//
// Writes `sync/<slug>/outcome-lessons.json`. A pipeline artefact, regenerated in
// full every run from three things this host already holds: the submission
// ledger, `email-signals.json` (step 9: the replies and the applications SEEK
// confirmed), and the ads themselves.
//
// ## This reverses "it does not feed back", and says so
//
// `server/src/outcomes.ts` says nothing there adjusts a threshold, because
// "retuning the scale from outcomes is a judgement somebody makes deliberately
// after looking, not a loop that quietly changes what the system believes about
// a person's career." On 1 October 2026 Danny asked for the loop: make the model
// learn from which applications got anywhere and which never could. The
// objection is answered rather than ignored, in four ways:
//
//   - **It is about employers, never about the person.** Every lesson is a count
//     of how employers treated a kind of advertisement ("ads stating three or
//     more years of experience: 0 of 15 got past a first screen"). None says
//     what the person can do. Nothing here reads or writes USER.md, and the
//     scorer is told never to repeat a lesson in any text about them.
//   - **It can only lower a score.** A lesson marked `avoid` tells the scorer an
//     employer's screen will probably reject before a person reads anything, and
//     caps the score. A `favour` lesson is context and may not raise a score
//     above what the evidence blocks support -- raising one would be the scorer
//     asserting a fit the record does not show.
//   - **It is not quiet.** Every lesson carries its counts and examples, the file
//     prints every run, and each evaluation scored with it records the digest
//     (`outcome_lessons_digest`), so which lessons produced which score is
//     recoverable. CLAUDE.md's rule that two instruments must not be mixed
//     silently needs exactly that.
//   - **It refuses small numbers.** A lesson needs at least eight applications
//     whose outcome is known, the floor `outcomes.ts` already uses for a rate.
//
// ## What counts as an outcome
//
// `progressed`: an interview, assessment or offer signal. `rejected`: a
// rejection signal, including SEEK's "unlikely to progress further" notice.
// `no_reply_21d`: nothing after 21 days. `pending`: nothing yet, inside 21 days,
// and excluded from every rate. `no_reply_21d` is an analysis bucket and never a
// status -- CLAUDE.md forbids inferring Ghosted from silence, and nothing here
// writes a status.
//
// ## No mailbox, no lessons
//
// `no_reply_21d` only means something when the replies are being read. A
// profile whose mailbox nothing names (`mailAccountFor`, the rule step 9 uses),
// or whose mailbox has never been scanned, has every older application in that
// bucket, and every lesson comes out `avoid`. So this step skips such a profile
// and says so, and `loadOutcomeLessons` ignores a lessons file already on disk
// for it. See `lessonsUnavailable`.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write.js";
import { dirname, join } from "node:path";
import { loadEnv } from "./env.js";
import { mailAccountFor, type MailAccountResult } from "./mail-account.js";
import { loadProfile, stripProfileArgs } from "./profile.js";
import type { EmailSignal, EmailSignalsFile, MailboxApplication } from "./email-signals.js";
import { companyKey, titleKey } from "./apply/ledger.js";
import { classifyRole } from "./role-families.js";
import { SENIOR_TITLE } from "./scoring/resume.js";
import { applicationInstructions, statedYearsRequired } from "./screening.js";

/** Below this many decided applications, a group yields no lesson. As outcomes.ts. */
export const MIN_DECIDED = 8;

/** Days after which silence is counted as no reply, for these rates only. */
export const NO_REPLY_DAYS = 21;

/**
 * The highest score an `avoid` lesson allows.
 *
 * Well under the tailoring threshold of 60, so no resume or letter is written
 * and no policy sends it, and above zero, because the role may still be a real
 * match on everything else and the board should sort it among near misses rather
 * than among ads with nothing in common.
 */
export const AVOID_CEILING = 45;

export type Outcome = "progressed" | "rejected" | "no_reply_21d" | "pending";

export interface LessonEvidence {
  /** Applications in the group whose outcome is known. */
  decided: number;
  progressed: number;
  rejected: number;
  no_reply_21d: number;
  /** Sent inside the last 21 days with no reply. Not in any rate. */
  pending: number;
  /** Up to six "Company - Role" examples, most recent first. */
  examples: string[];
}

export interface Lesson {
  id: string;
  direction: "avoid" | "favour";
  /**
   * Whether this is a screening gate: a specific property of an ad that an
   * employer filters on before reading anything. Only a gate caps a score. A
   * broad group ("roles marked neither junior nor senior") is context: capping
   * most of the market at one number would erase the differences between those
   * roles, and the policy's `minScoreOtherLevels` is where a level is aimed at.
   */
  gate: boolean;
  /** Fixed wording with the counts filled in. Says nothing about the person. */
  statement: string;
  evidence: LessonEvidence;
}

export interface ScreeningCount {
  family: string;
  /** Rejections whose SEEK feedback named a question of this family. */
  rejections: number;
  /** Up to four questions, verbatim. */
  examples: string[];
}

export interface OutcomeLessonsFile {
  slug: string;
  generated_at: string;
  /** Digest of the lessons, recorded on each evaluation scored with them. */
  digest: string;
  applications: number;
  decided: number;
  progressed: number;
  /** Rejections that listed screening questions, and how many there were. */
  rejections_with_feedback: number;
  screening: ScreeningCount[];
  lessons: Lesson[];
}

/** One role applied to, however many times and from wherever it was recorded. */
export interface AppliedRole {
  key: string;
  company: string;
  title: string;
  first_sent: string;
  sends: number;
  job_ids: string[];
  seek_ids: string[];
  outcome: Outcome;
  level: "early-career" | "senior" | "other";
  /** Placed by a recruitment agency for a client, by `recruiterPosted`. */
  recruiter: boolean;
  /** Null when the ad's text is not on this host. */
  stated_years: number | null;
  instructions: boolean | null;
  body_known: boolean;
}

interface LedgerRow {
  company: string;
  title: string;
  job_id: string;
  board_job_id?: string;
  submitted_at: string;
}

interface RawAdLite {
  id: string;
  job_title: string;
  company: string;
  url: string;
  body: string;
}

function roleKey(company: string, title: string): string {
  return `${companyKey(company)}|${titleKey(title)}`;
}

function seekIdOf(url: string): string | null {
  return url.match(/seek\.com(?:\.au)?\/job\/(\d+)/)?.[1] ?? null;
}

function day(value: string): string {
  return value.replace(" ", "T").slice(0, 10);
}

/** Questions grouped into the families an employer screens on. */
export function questionFamily(question: string): string {
  if (/how many years|years'? experience|years of .*experience/i.test(question)) return "years of experience in a role or tool";
  if (/salary|remuneration|pay expectation/i.test(question)) return "expected salary";
  if (/language skills|mandarin|cantonese|korean|japanese|vietnamese|fluent/i.test(question)) return "a spoken language";
  if (/certification|qualification|degree|licen[cs]e|clearance/i.test(question)) return "a certification, qualification or licence";
  if (/industry/i.test(question)) return "experience in a named industry";
  return "a named skill, tool or duty";
}

/** The outcome the signals give one role. Progressed outranks a later rejection. */
function outcomeOf(signals: EmailSignal[], firstSent: string, now: Date): Outcome {
  if (signals.some((s) => s.kind === "interview" || s.kind === "assessment" || s.kind === "offer")) return "progressed";
  if (signals.some((s) => s.kind === "rejection")) return "rejected";
  const ageDays = (now.getTime() - Date.parse(`${day(firstSent)}T00:00:00Z`)) / 86_400_000;
  return ageDays >= NO_REPLY_DAYS ? "no_reply_21d" : "pending";
}

/**
 * Every role applied to, with its outcome and the features of its ad.
 *
 * Applications are the union of the ledger and the confirmations SEEK sent, by
 * employer and role, because on 1 October 2026 a third of the confirmed
 * applications were in no ledger. A role applied to three times is one role
 * with `sends: 3`: an employer that rejected it three times has said one thing.
 */
export function appliedRoles(
  ledger: LedgerRow[],
  seen: MailboxApplication[],
  signals: EmailSignal[],
  ads: { byId: Map<string, RawAdLite>; bySeekId: Map<string, RawAdLite>; byKey: Map<string, RawAdLite> },
  now: Date,
): AppliedRole[] {
  interface Draft {
    company: string;
    title: string;
    sentDays: Set<string>;
    first: string;
    jobIds: Set<string>;
    seekIds: Set<string>;
  }
  const drafts = new Map<string, Draft>();
  const add = (company: string, title: string, at: string, jobId: string | null, seekId: string | null): void => {
    const key = roleKey(company, title);
    if (key.startsWith("|") || key.endsWith("|")) return;
    const d = drafts.get(key) ?? { company, title, sentDays: new Set(), first: at, jobIds: new Set(), seekIds: new Set() };
    d.sentDays.add(day(at));
    if (day(at) < day(d.first)) d.first = at;
    // Every id, imported ones included: a signal step 9 matched to an imported
    // entry carries that entry's job_id, and dropping those ids lost the August
    // interviews. Only the ad lookup below needs a real evaluation id.
    if (jobId !== null && jobId !== "") d.jobIds.add(jobId);
    const imported = jobId?.match(/^imported:seek:(\d+)$/)?.[1] ?? null;
    for (const id of [seekId, imported]) if (id !== null && id !== "") d.seekIds.add(id);
    drafts.set(key, d);
  };
  for (const e of ledger) add(e.company, e.title, e.submitted_at, e.job_id, e.board_job_id ?? null);
  for (const a of seen) add(a.company, a.role, a.received_at, null, a.seek_id);

  const out: AppliedRole[] = [];
  for (const [key, d] of drafts) {
    const mine = signals.filter(
      (s) =>
        (s.job_id !== null && d.jobIds.has(s.job_id)) ||
        (s.role !== undefined && s.company !== null && roleKey(s.company, s.role) === key),
    );
    let ad: RawAdLite | undefined;
    for (const id of d.jobIds) if (!id.includes(":")) ad = ad ?? ads.byId.get(id);
    for (const id of d.seekIds) ad = ad ?? ads.bySeekId.get(id);
    ad = ad ?? ads.byKey.get(key);
    const body = ad?.body ?? "";
    const known = body.trim() !== "";
    const role = classifyRole(d.title, d.company, body);
    const early = role.earlyCareer;
    out.push({
      key,
      company: d.company,
      title: d.title,
      first_sent: day(d.first),
      sends: d.sentDays.size,
      job_ids: [...d.jobIds],
      seek_ids: [...d.seekIds],
      outcome: outcomeOf(mine, d.first, now),
      level: early ? "early-career" : SENIOR_TITLE.test(d.title) ? "senior" : "other",
      recruiter: role.recruiter,
      stated_years: known ? (statedYearsRequired(body)?.years ?? 0) : null,
      instructions: known ? applicationInstructions(body) !== null : null,
      body_known: known,
    });
  }
  return out.sort((a, b) => b.first_sent.localeCompare(a.first_sent));
}

function evidenceOf(roles: AppliedRole[]): LessonEvidence {
  const decided = roles.filter((r) => r.outcome !== "pending");
  return {
    decided: decided.length,
    progressed: decided.filter((r) => r.outcome === "progressed").length,
    rejected: decided.filter((r) => r.outcome === "rejected").length,
    no_reply_21d: decided.filter((r) => r.outcome === "no_reply_21d").length,
    pending: roles.length - decided.length,
    examples: decided.slice(0, 6).map((r) => `${r.company} - ${r.title}`),
  };
}

interface Group {
  id: string;
  label: string;
  /** See `Lesson.gate`. */
  gate: boolean;
  members: (r: AppliedRole) => boolean;
}

/**
 * The groups a lesson may be drawn about. Each is a property of an advertisement
 * that an employer screens on before reading anything, and nothing else.
 */
const GROUPS: Group[] = [
  { id: "level-senior", label: "Senior, staff, lead and principal titles", gate: true, members: (r) => r.level === "senior" },
  { id: "level-early-career", label: "Graduate, junior, intern, trainee and entry-level roles", gate: false, members: (r) => r.level === "early-career" },
  { id: "level-other", label: "Roles marked neither junior nor senior", gate: false, members: (r) => r.level === "other" },
  // An agency reads against a client brief, which is a different first screen
  // from an employer's. Counted so the record can say whether that screen is
  // kinder or harsher; three of the nine progressions to 8 October 2026 were
  // agencies' ads. Context only: it caps nothing.
  { id: "recruiter-ads", label: "Ads placed by a recruitment agency", gate: false, members: (r) => r.recruiter },
  { id: "years-3-plus", label: "Ads stating three or more years of experience", gate: true, members: (r) => (r.stated_years ?? 0) >= 3 },
  { id: "years-2", label: "Ads stating two years of experience", gate: true, members: (r) => r.stated_years === 2 },
  { id: "years-none", label: "Ads stating no years-of-experience requirement", gate: false, members: (r) => r.stated_years === 0 },
  { id: "instructions", label: "Ads setting their own application instructions", gate: true, members: (r) => r.instructions === true },
  { id: "applied-twice", label: "Roles applied to more than once", gate: false, members: (r) => r.sends > 1 },
];

/** The lessons the evidence supports, and only those. */
export function lessonsFrom(roles: AppliedRole[]): Lesson[] {
  const all = evidenceOf(roles);
  const baseRate = all.decided === 0 ? 0 : all.progressed / all.decided;
  const out: Lesson[] = [];
  for (const g of GROUPS) {
    const ev = evidenceOf(roles.filter(g.members));
    if (ev.decided < MIN_DECIDED) continue;
    const counts = `${ev.progressed} of ${ev.decided} got past a first screen`;
    if (ev.progressed === 0) {
      out.push({
        id: g.id,
        direction: "avoid",
        gate: g.gate,
        statement: `${g.label}: ${counts} (${ev.rejected} rejected, ${ev.no_reply_21d} no reply after ${NO_REPLY_DAYS} days).`,
        evidence: ev,
      });
    } else if (ev.progressed >= 2 && ev.progressed / ev.decided >= 2 * baseRate) {
      out.push({
        id: g.id,
        direction: "favour",
        gate: false,
        statement: `${g.label}: ${counts}, against ${all.progressed} of ${all.decided} across every application.`,
        evidence: ev,
      });
    }
  }
  return out;
}

/** How often each family of screening question appeared in SEEK's rejection feedback. */
export function screeningCounts(signals: EmailSignal[]): { withFeedback: number; families: ScreeningCount[] } {
  const withFeedback = signals.filter(
    (s) => s.screening_feedback !== undefined && s.screening_feedback.no_match.length + s.screening_feedback.partial_match.length > 0,
  );
  const families = new Map<string, ScreeningCount>();
  for (const s of withFeedback) {
    const questions = [...(s.screening_feedback?.no_match ?? []), ...(s.screening_feedback?.partial_match ?? [])];
    const seenHere = new Set<string>();
    for (const q of questions) {
      const family = questionFamily(q);
      const entry = families.get(family) ?? { family, rejections: 0, examples: [] };
      if (!seenHere.has(family)) entry.rejections += 1;
      seenHere.add(family);
      if (entry.examples.length < 4 && !entry.examples.includes(q)) entry.examples.push(q);
      families.set(family, entry);
    }
  }
  return { withFeedback: withFeedback.length, families: [...families.values()].sort((a, b) => b.rejections - a.rejections) };
}

export function digestOf(lessons: Lesson[], screening: ScreeningCount[]): string {
  const stable = JSON.stringify({ lessons: lessons.map((l) => [l.id, l.direction, l.statement]), screening: screening.map((s) => [s.family, s.rejections]) });
  return createHash("sha256").update(stable).digest("hex").slice(0, 12);
}

/**
 * The block appended to the scoring request.
 *
 * Empty when there is nothing to say, so a caller can append it unconditionally
 * and a profile with too few outcomes is scored exactly as before.
 */
export function lessonsPrompt(file: OutcomeLessonsFile): string {
  const avoid = file.lessons.filter((l) => l.direction === "avoid" && l.gate);
  const context = file.lessons.filter((l) => l.direction === "avoid" && !l.gate);
  const favour = file.lessons.filter((l) => l.direction === "favour");
  const screening = file.screening.filter((s) => s.rejections >= 3);
  if (avoid.length === 0 && context.length === 0 && favour.length === 0 && screening.length === 0) return "";
  const lines: string[] = [
    "WHAT EMPLOYERS HAVE DONE WITH THIS PERSON'S PAST APPLICATIONS",
    "",
    `Measured on ${file.decided} past applications whose outcome is known (lessons ${file.digest}). ` +
      "These are facts about how employers screened advertisements, never facts about the person. " +
      "Do not repeat these counts, or say that a past application failed, in any field you return.",
    "",
  ];
  if (avoid.length > 0) {
    lines.push("AVOID - screening gates employers rejected on:");
    for (const l of avoid) lines.push(`- ${l.statement}`);
    lines.push("");
  }
  if (context.length > 0) {
    lines.push("CONTEXT - groups that rarely got further, which change no arithmetic:");
    for (const l of context) lines.push(`- ${l.statement}`);
    lines.push("");
  }
  if (screening.length > 0) {
    lines.push(
      `SEEK's own rejection feedback named the screening questions on ${file.rejections_with_feedback} rejections. ` +
        "The questions most often failed were about:",
    );
    for (const s of screening) lines.push(`- ${s.family}: ${s.rejections} rejections (e.g. "${s.examples[0] ?? ""}")`);
    lines.push("");
  }
  if (favour.length > 0) {
    lines.push("FAVOUR - these got further than the rest:");
    for (const l of favour) lines.push(`- ${l.statement}`);
    lines.push("");
  }
  lines.push(
    "How to use this. Score the ad as the employer's first screen will treat it, which is " +
      "what decides whether a person ever reads the application:",
    "- If this ad has a property listed under AVOID, count it as an unmet hard requirement, " +
      "name the requirement itself in gap_analysis (\"the ad asks for 3+ years of experience\"), " +
      `and do not score above ${AVOID_CEILING}, whatever else matches.`,
    "- A stated years-of-experience requirement is met only by paid employment: blocks whose section " +
      "is experience. Coursework, projects, hackathons and unpaid work never count towards it, because " +
      "the employer's question asks for years in a job.",
    "- CONTEXT and FAVOUR change no arithmetic. Neither ever raises a score above what the evidence blocks support.",
  );
  return lines.join("\n");
}

/**
 * Why a profile's lessons may be neither built nor read, or null when they may.
 *
 * Found on 2 October 2026 on the workstation, which reads no mailbox. With no
 * reply known, every application older than 21 days lands in `no_reply_21d`,
 * so every group reads "0 of N got past a first screen" and comes out `avoid`.
 * The file it wrote told the scorer to avoid graduate and junior roles, the
 * opposite of what the replies read on the Pi show, and the evaluations scored
 * with it were pushed to the Pi. Silence is not an outcome when nothing is
 * listening for the answer.
 *
 * So the question is whether anything reads this person's mail, asked by the
 * rule step 9 itself uses (`mailAccountFor`). No mailbox, no lessons: none are
 * written, and a file already on disk is ignored rather than trusted, because
 * it can only have been built the same way.
 */
export function lessonsUnavailable(mailbox: MailAccountResult): string | null {
  if (mailbox.account !== null) return null;
  return (
    "no mailbox is read for this profile, so no reply is known and every application " +
    `would count as unanswered. ${mailbox.reason}`
  );
}

/** What the scorer gets from `loadOutcomeLessons`. */
export interface LoadedLessons {
  /** The lessons to apply, or null when there are none to apply. */
  file: OutcomeLessonsFile | null;
  /** Set when lessons were refused for this profile, and why. The caller prints it. */
  refused: string | null;
}

/**
 * The lessons this host last wrote for a profile, when they may be used.
 *
 * `mailbox` is resolved here when it is not given, after `.env` is loaded, so
 * the answer is the one step 9 would get on the same host. Tests pass it in.
 */
export async function loadOutcomeLessons(
  syncRoot: string,
  slug: string,
  mailbox?: MailAccountResult,
): Promise<LoadedLessons> {
  let resolved = mailbox;
  if (resolved === undefined) {
    loadEnv();
    resolved = mailAccountFor(slug);
  }
  const refused = lessonsUnavailable(resolved);
  if (refused !== null) return { file: null, refused };
  try {
    const file = JSON.parse(await readFile(join(syncRoot, "outcome-lessons.json"), "utf8")) as OutcomeLessonsFile;
    return { file, refused: null };
  } catch {
    return { file: null, refused: null };
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`${path} exists and could not be read: ${String(err)}`);
  }
}

async function loadAds(rawDir: string): Promise<{ byId: Map<string, RawAdLite>; bySeekId: Map<string, RawAdLite>; byKey: Map<string, RawAdLite> }> {
  const byId = new Map<string, RawAdLite>();
  const bySeekId = new Map<string, RawAdLite>();
  const byKey = new Map<string, RawAdLite>();
  let names: string[] = [];
  try {
    names = (await readdir(rawDir)).filter((n) => n.endsWith(".json"));
  } catch {
    return { byId, bySeekId, byKey };
  }
  for (const name of names) {
    try {
      const ad = JSON.parse(await readFile(join(rawDir, name), "utf8")) as Partial<RawAdLite>;
      const lite: RawAdLite = {
        id: name.slice(0, -5),
        job_title: ad.job_title ?? "",
        company: ad.company ?? "",
        url: ad.url ?? "",
        body: ad.body ?? "",
      };
      byId.set(lite.id, lite);
      const seekId = seekIdOf(lite.url);
      if (seekId !== null && !bySeekId.has(seekId)) bySeekId.set(seekId, lite);
      const key = roleKey(lite.company, lite.job_title);
      if (!byKey.has(key) || lite.body.length > (byKey.get(key)?.body.length ?? 0)) byKey.set(key, lite);
    } catch {
      // One unreadable ad costs its own features, never the run.
    }
  }
  return { byId, bySeekId, byKey };
}

/**
 * Say a skip in the words `run-steps.ts` reads as SKIPPED, so the nightly log
 * does not put OK beside a step that wrote nothing. `--prompt` also gets a line
 * of its own, because the skill reads that output as the lessons to apply.
 */
function skip(reason: string, args: string[]): void {
  console.log(`[outcome-lessons] skipped: ${reason}`);
  if (args.includes("--prompt")) console.log(`(no lessons: ${reason})`);
}

async function main(): Promise<void> {
  loadEnv();
  const profile = await loadProfile();
  const args = stripProfileArgs();
  const syncRoot = dirname(profile.jobsDir);
  const now = new Date();

  // Before anything is read. A profile whose mail nothing reads has no known
  // outcomes, and lessons built anyway say "avoid" about everything it applied
  // to. Nothing is written; an older file stays on disk and the scorer ignores
  // it for the same reason (`loadOutcomeLessons`).
  const refused = lessonsUnavailable(mailAccountFor(profile.slug));
  if (refused !== null) {
    skip(refused, args);
    return;
  }

  // An unreadable ledger or signals file stops the run: lessons drawn from a
  // record read as empty would say "no evidence" where there is some.
  const ledgerFile = await readJson<{ entries?: LedgerRow[] }>(join(syncRoot, "submission-ledger.json"));
  const signalsFile = await readJson<EmailSignalsFile>(join(syncRoot, "email-signals.json"));
  const ledger = ledgerFile?.entries ?? [];
  const signals = signalsFile?.signals ?? [];
  const seen = signalsFile?.applications_seen ?? [];
  // A mailbox that is named but has never been scanned is the same absence:
  // with no reply on file, every older application would read as unanswered.
  if (signalsFile === null) {
    skip("no email-signals.json yet, so no reply is known. Run email-scan first.", args);
    return;
  }

  const ads = await loadAds(profile.rawDir);
  const roles = appliedRoles(ledger, seen, signals, ads, now);
  const lessons = lessonsFrom(roles);
  const { withFeedback, families } = screeningCounts(signals);
  const all = evidenceOf(roles);
  const file: OutcomeLessonsFile = {
    slug: profile.slug,
    generated_at: now.toISOString(),
    digest: digestOf(lessons, families),
    applications: roles.length,
    decided: all.decided,
    progressed: all.progressed,
    rejections_with_feedback: withFeedback,
    screening: families,
    lessons,
  };

  if (args.includes("--prompt")) {
    console.log(lessonsPrompt(file) || "(no lessons: too few applications with a known outcome)");
    return;
  }

  const bodiesKnown = roles.filter((r) => r.body_known).length;
  console.log(
    `outcome-lessons [${profile.slug}]: ${roles.length} role(s) applied to (${ledger.length} ledger entries, ` +
      `${seen.length} SEEK confirmations), ${all.decided} with a known outcome, ${all.progressed} past a first screen, ` +
      `${all.pending} too recent to judge. Ad text found for ${bodiesKnown}.`,
  );
  // Said out loud, like every count here: an unreadable ad is a role the
  // years and instructions groups cannot see, and they would read smaller.
  if (bodiesKnown < roles.length) {
    console.log(`  ${roles.length - bodiesKnown} role(s) have no ad text on this host, so they count only in the level groups.`);
  }
  for (const l of lessons) console.log(`  ${l.direction.padEnd(6)} ${l.statement}`);
  for (const s of families) console.log(`  screen  ${s.family}: named in ${s.rejections} of ${withFeedback} rejections with feedback`);
  if (lessons.length === 0) console.log(`  no lessons: no group reached ${MIN_DECIDED} applications with a known outcome.`);

  if (args.includes("--print")) return;
  await writeFileAtomic(join(syncRoot, "outcome-lessons.json"), JSON.stringify(file, null, 2) + "\n");
  console.log(`outcome-lessons [${profile.slug}]: wrote outcome-lessons.json (${file.digest}).`);
}

// Run only as a script, so the scorer and the tests can import the functions.
if (process.argv[1] !== undefined && /outcome-lessons\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("outcome-lessons failed:", err);
    process.exit(1);
  });
}
