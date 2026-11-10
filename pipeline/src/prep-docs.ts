/**
 * Step 9c: a next-steps document for every application an employer has asked
 * to take further.
 *
 *   npm run prep-docs -- --profile <slug>
 *
 * Added 12 October 2026. When step 9 reads an interview invitation, an
 * assessment or an offer, this writes `sync/<slug>/prep/<job_id>.md`: what the
 * employer asked, quoted; the role; what the employer says about itself; the
 * resume and letter that were sent; the record's evidence for this role,
 * verbatim; questions to prepare; questions to ask them; and the gaps to be
 * ready for.
 *
 * **It composes nothing about the person.** The STAR answers Danny gives in an
 * interview are his to say, and a model writing them would be prose about his
 * experience with no `land/` door to pass through -- the hand-written story
 * bank exists for that reason. So the evidence is copied from USER.md exactly
 * as recorded, the questions are prompts built from the advertisement's words
 * and fixed text, and the gaps are the scorer's own `gap_analysis`. Nothing
 * here calls a model.
 *
 * Since 2 November 2026 that story bank is a file, `profiles/<slug>/story-bank.md`
 * (story-bank.ts), and this is the one step that reads it: a story he headed with
 * a question is quoted under that question, byte for byte. Absent, the document
 * is what it was before. See story-bank.ts for why nothing else may.
 *
 * Since 9 November 2026 it quotes more, and still composes nothing: the
 * advertisement's own application questions, the employer facts in the role's
 * research notes (each quote as read on its page, with the page; never the
 * research model's own claim, summary, angle or gaps), his own debriefs of
 * earlier rounds with the same employer (debriefs.ts, labelled as his notes),
 * and for an assessment invitation the format it names and the publisher's own
 * practice page from a fixed list (assessment-practice.ts). Each is emitted only
 * when there is something to quote, so a role with none of them gets the
 * document it got before. The evaluation's `gap_analysis` was already quoted,
 * under "Be ready for these".
 *
 * A document is rewritten only when a newer reply arrives for its role, so a
 * note somebody adds by hand below the marker survives until the employer
 * writes again. With `SEEKER_NTFY_URL` set, a new or updated document sends one
 * push naming the employer; nothing is ever sent to the employer.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { loadCoverLetter } from "./apply/letter-text.js";
import { companyKey, NAMELESS_EMPLOYER } from "./apply/ledger.js";
import { practiceSection, readAssessment } from "./assessment-practice.js";
import { DEBRIEF_FIELD_LABELS, DEBRIEF_TEXT_FIELDS, DEBRIEFS_FILE, loadDebriefs, type DebriefEntry, type Debriefs } from "./debriefs.js";
import { loadResearchNotes } from "./land/research-notes.js";
import type { EmailSignal, EmailSignalsFile, SignalKind } from "./email-signals.js";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { loadProfileIndex, type IndexedBlock } from "./scoring/profile-index.js";
import { classifyRole, type RoleFamilyId } from "./role-families.js";
import { loadResearch } from "./research-company.js";
import { digestOf, loadStoryBank, STORY_BANK_FILE, storiesFor, type Story, type StoryBank } from "./story-bank.js";
import type { JobOpportunity, RawAd } from "./types.js";

export const PREP_DIR = "prep";

/** The kinds of reply that ask the person to do something next. */
const ASKING: ReadonlySet<SignalKind> = new Set<SignalKind>(["interview", "assessment", "offer"]);

/** The line a hand-written note goes under; everything above it is regenerated. */
export const NOTES_MARKER = "<!-- Your notes below this line are kept until the employer writes again. -->";

/** What to do next, by what was asked. Fixed text; says nothing about the person. */
const NEXT_STEPS: Record<"interview" | "assessment" | "offer", string[]> = {
  interview: [
    "Reply to confirm a time. You send it; Seeker never writes to an employer.",
    "Ask, if the email does not say: who you will meet, how long it runs, and whether it is a video call, a phone call or in person.",
    "Read the advertisement again and the evidence below, and draft a STAR answer (situation, task, action, result) for each question under \"Questions to prepare\", using only what happened.",
    "Rehearse a 60-90 second answer to \"Tell me about yourself\" from your story bank.",
    "Pick three questions to ask them from the list below.",
  ],
  assessment: [
    "Find the deadline in the email and put it in your diary today.",
    "Note what kind of assessment it is (online test, coding challenge, video interview, psychometric) and which platform runs it.",
    "Do any practice round the platform offers before the real attempt.",
    "Set aside a quiet, uninterrupted block, with a stable connection, for the attempt itself.",
  ],
  offer: [
    "Do not accept on the spot. Thank them and ask for the offer in writing.",
    "Read the contract: pay, hours, location, start date, probation, notice period and any minimum term or repayment clause.",
    "Ask any question about the terms before you sign, in writing.",
    "Tell any other employer you are interviewing with, if you want to give them the chance to move.",
  ],
};

/** Questions every interviewer asks, as prompts. The story bank template is headed with these. */
export const COMMON_QUESTIONS = [
  "Tell me about yourself.",
  "Why do you want to work here?",
  "Why this role?",
  "Tell me about a time you worked in a team to deliver something.",
  "Tell me about a time something went wrong and what you did.",
  "Tell me about a time you had to learn something quickly.",
  "How do you prioritise when several things are due at once?",
];

/** Questions a candidate can ask, by the kind of role. Candidate-neutral. */
const QUESTIONS_TO_ASK: Record<RoleFamilyId | "general", string[]> = {
  software: [
    "What does a typical week look like for someone new in this team?",
    "How does code get from a branch to production here, and how is it reviewed?",
    "What would you want this person to have delivered after the first three months?",
    "How do engineers early in their career get feedback and mentoring?",
    "What is the team working on that you are most excited about?",
  ],
  data: [
    "Which decisions does this team's analysis feed, and who uses it?",
    "What does the data stack look like, and where does the data come from?",
    "What would a successful first three months look like?",
    "How is work reviewed before it goes to a stakeholder?",
    "What is the hardest data problem the team has right now?",
  ],
  finance: [
    "What does the month look like in this role: what recurs and what is project work?",
    "Which systems and reports would I work with first?",
    "What would a successful first three months look like?",
    "How does the team support people working towards further study or accreditation?",
    "Who are the main stakeholders this role works with?",
  ],
  insurance: [
    "Which lines of business or products does this team cover?",
    "How is work reviewed and signed off, and by whom?",
    "What would a successful first three months look like?",
    "How does the team support study towards professional exams?",
    "What is changing in this part of the business over the next year?",
  ],
  client: [
    "What does a typical day look like: how much is calls, meetings and follow-up?",
    "How are targets set for someone new, and how long is the ramp-up before they apply?",
    "What does training look like in the first few months, and who would I learn from?",
    "Which customers or clients would I work with first, and what do they usually need?",
    "What separates the people who do well in this team from the rest?",
  ],
  operations: [
    "What does a normal shift or day look like?",
    "How are new starters trained, and who do they go to with questions?",
    "What makes someone do well in this team?",
    "What are the busiest times, and how does the team handle them?",
    "Is there room to take on more responsibility over time?",
  ],
  general: [
    "What does a typical week look like in this role?",
    "What would a successful first three months look like?",
    "How are new starters trained and supported?",
    "What makes someone do well in this team?",
    "What are the next steps after this stage, and when should I expect to hear?",
  ],
};

function blockquote(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join("\n");
}

/**
 * A path-safe key for a reply that matched no role on file: `mail-` and the
 * signal's own stable id. `server/src/todo.ts` computes the same key to link
 * the document from the To do page, so the two must stay identical.
 */
export function unmatchedKey(signal: EmailSignal): string {
  return `mail-${signal.id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 190)}`;
}

/** The asking replies, grouped by the role they are about, newest first within each. */
export function groupAsking(file: EmailSignalsFile): Map<string, EmailSignal[]> {
  const groups = new Map<string, EmailSignal[]>();
  for (const signal of file.signals) {
    if (!ASKING.has(signal.kind)) continue;
    const key = signal.job_id !== null && /^[a-z0-9][a-z0-9-]{0,199}$/i.test(signal.job_id) ? signal.job_id : unmatchedKey(signal);
    const list = groups.get(key) ?? [];
    list.push(signal);
    groups.set(key, list);
  }
  for (const list of groups.values()) list.sort((a, b) => b.received_at.localeCompare(a.received_at));
  return groups;
}

export interface PrepInputs {
  key: string;
  signals: EmailSignal[];
  job: JobOpportunity | null;
  ad: RawAd | null;
  resume: string | null;
  letter: string | null;
  research: string[];
  blocks: IndexedBlock[];
  /** Hand-written notes carried over from the previous document. */
  notes: string;
  today: string;
  /** His story bank. Absent is the same as no file: the document is as it was before the bank existed. */
  stories?: StoryBank;
  /**
   * The employer facts in the role's research notes: each quote exactly as it
   * was read on its page, and the page. Never the notes' claim, summary, angle,
   * gaps or preparation, which a model wrote. Absent or empty adds nothing.
   */
  noteFacts?: { quote: string; url: string }[];
  /** Set when the role's research notes are there and could not be read. */
  notesProblem?: string;
  /** His own debriefs of earlier rounds with this employer, chosen by `earlierDebriefs`. */
  debriefs?: EarlierDebriefs;
}

/** His debriefs that a document quotes, and whether the file could be read. */
export interface EarlierDebriefs {
  state: Debriefs["state"];
  quoted: { jobId: string; jobTitle: string | null; entry: DebriefEntry }[];
  problem?: string;
}

/**
 * The debriefs to quote for a role: every entry he wrote for a role at the same
 * employer, by the ledger's `companyKey`, this role included (a second round
 * quotes the first). A nameless advertiser ("Private Advertiser") is many
 * employers under one name, so it matches only its own role. Oldest first.
 *
 * `companyOf` says which employer a debriefed role is at; the caller reads it
 * from the evaluation or the advertisement, else the name the server copied
 * when he saved.
 */
export function earlierDebriefs(
  file: Debriefs,
  jobId: string,
  company: string,
  companyOf: (role: Debriefs["roles"][number]) => string,
): EarlierDebriefs {
  if (file.state !== "read") return { state: file.state, quoted: [], ...(file.problem === undefined ? {} : { problem: file.problem }) };
  const key = companyKey(company);
  const nameless = key === "" || NAMELESS_EMPLOYER.test(key);
  const quoted: EarlierDebriefs["quoted"] = [];
  for (const role of file.roles) {
    const same = role.jobId === jobId || (!nameless && companyKey(companyOf(role)) === key);
    if (!same) continue;
    for (const entry of role.entries) quoted.push({ jobId: role.jobId, jobTitle: role.jobTitle, entry });
  }
  quoted.sort((a, b) => a.entry.date.localeCompare(b.entry.date) || a.jobId.localeCompare(b.jobId));
  return { state: "read", quoted };
}

/** A digest of the debriefs a document quoted, or "none" when it quoted none. */
export function debriefsDigest(debriefs: EarlierDebriefs | undefined): string {
  if (debriefs === undefined || debriefs.quoted.length === 0) return "none";
  return createHash("sha1").update(JSON.stringify(debriefs.quoted)).digest("hex").slice(0, 10);
}

/** The document, as markdown. Pure: everything it says comes from the inputs. */
export function buildPrepDocument(input: PrepInputs): string {
  const newest = input.signals[0] as EmailSignal;
  const bank: StoryBank = input.stories ?? { state: "absent", stories: [] };
  const bankDigest = digestOf(bank.stories);
  const role = input.job?.job_title ?? input.ad?.job_title ?? newest.role ?? newest.subject;
  const company = input.job?.company ?? input.ad?.company ?? newest.company ?? newest.from;
  const kind = newest.kind as "interview" | "assessment" | "offer";
  const out: string[] = [];
  out.push(`# Next steps: ${role} at ${company}`);
  out.push("");
  out.push(
    `_Written by Seeker on ${input.today} from the employer's email (newest: ${newest.received_at.slice(0, 10)}). ` +
      "Nothing here was composed about you: the email and your record are quoted as written, and the questions are prompts._",
  );
  // The bank it was written with is recorded only when there was one, so a
  // document written without a bank is byte for byte what it was before.
  // Likewise the debriefs it quoted, and only when it quoted some. Before the
  // stories digest, which `storiesDigestOf` reads at the end of the line.
  const quotedDebriefs = debriefsDigest(input.debriefs);
  out.push(
    `<!-- prep: newest-signal ${newest.id} ${newest.received_at}${quotedDebriefs === "none" ? "" : ` debriefs ${quotedDebriefs}`}` +
      `${bankDigest === "none" ? "" : ` stories ${bankDigest}`} -->`,
  );
  out.push("");
  out.push("## What they asked");
  out.push("");
  for (const s of input.signals) {
    out.push(`**${s.kind}**, ${s.received_at.slice(0, 10)}, from ${s.from}: "${s.subject}"`);
    out.push("");
    out.push(blockquote(s.quote));
    out.push("");
  }
  out.push("## What to do next");
  out.push("");
  for (const step of NEXT_STEPS[kind]) out.push(`- [ ] ${step}`);
  out.push("");

  // The format the invitation names, read from its own words, and the
  // publisher's own practice page from a fixed list. Only for an assessment.
  if (kind === "assessment") {
    const asked = input.signals
      .filter((s) => s.kind === "assessment")
      .map((s) => `${s.subject} ${s.quote}`)
      .join(" ");
    out.push(...practiceSection(readAssessment(asked)));
  }

  // His own notes from earlier rounds with this employer, word for word.
  const debriefs = input.debriefs;
  if (debriefs !== undefined && (debriefs.quoted.length > 0 || debriefs.state === "unreadable")) {
    out.push("## Your own notes from earlier rounds");
    out.push("");
    if (debriefs.state === "unreadable") {
      out.push(`_Your debriefs (${DEBRIEFS_FILE}) are there and could not be read (${debriefs.problem ?? "no reason given"}), so none is shown here._`);
      out.push("");
    } else {
      out.push("Your debriefs, as you wrote them on the role page. Seeker quotes them and adds nothing.");
      out.push("");
      for (const { jobId, jobTitle, entry } of debriefs.quoted) {
        const kindLabel = entry.kind === "interview" ? "Interview" : "Assessment";
        const which = jobTitle !== null ? ` (${jobTitle})` : jobId === input.key ? "" : ` (${jobId})`;
        out.push(`### ${kindLabel}, ${entry.date}${which}`);
        out.push("");
        for (const field of DEBRIEF_TEXT_FIELDS) {
          const text = entry.fields[field];
          if (text === undefined) continue;
          out.push(`${DEBRIEF_FIELD_LABELS[field]}:`);
          out.push("");
          out.push(blockquote(text));
          out.push("");
        }
      }
    }
  }

  out.push("## The role");
  out.push("");
  if (input.ad !== null || input.job !== null) {
    out.push(`- Title: ${role}`);
    out.push(`- Employer: ${company}`);
    const location = input.ad?.location ?? input.job?.location;
    if (location) out.push(`- Location: ${location}`);
    const salary = input.ad?.salary_range ?? input.job?.salary_range;
    if (salary) out.push(`- Salary as advertised: ${salary}`);
    const url = input.ad?.url ?? input.job?.url;
    if (url) out.push(`- Advertisement: ${url}`);
    if (typeof input.job?.fitness_score === "number") out.push(`- Fit score when applied: ${String(input.job.fitness_score)}`);
  } else {
    out.push("This reply matched no role on file, so there is no advertisement to show. Read the email itself for the details.");
  }
  out.push("");
  const questions = (input.ad?.application_questions ?? []).filter((q) => q.trim() !== "");
  if (questions.length > 0) {
    out.push("The advertisement's own application questions, as it printed them:");
    out.push("");
    for (const q of questions) out.push(blockquote(q.trim()));
    out.push("");
  }
  if (input.ad !== null) {
    out.push("<details><summary>The advertisement, as it was read</summary>");
    out.push("");
    out.push(input.ad.body.trim());
    out.push("");
    out.push("</details>");
    out.push("");
  }

  out.push("## What the employer says about itself");
  out.push("");
  const noteFacts = (input.noteFacts ?? []).filter((f) => f.quote.trim() !== "");
  if (input.research.length === 0 && noteFacts.length === 0) {
    out.push("Nothing on file beyond the advertisement. Read their website and recent news before the call.");
  }
  for (const r of input.research) out.push(`- ${r}`);
  if (noteFacts.length > 0) {
    if (input.research.length > 0) out.push("");
    out.push("From the research notes for this role, each quote as it was read on its page:");
    out.push("");
    for (const f of noteFacts) out.push(`- "${f.quote.trim()}" (${f.url})`);
  }
  if (input.notesProblem !== undefined) {
    out.push("");
    out.push(`_The research notes for this role are there and could not be read (${input.notesProblem}), so none of their quotes is shown._`);
  }
  out.push("");

  out.push("## What you sent");
  out.push("");
  out.push(input.resume === null ? "No generated resume is on file for this role." : ["```text", input.resume.trim(), "```"].join("\n"));
  out.push("");
  if (input.letter !== null && input.letter.trim() !== "") {
    out.push("Cover letter:");
    out.push("");
    out.push(blockquote(input.letter.trim()));
    out.push("");
  }

  out.push("## Your evidence for this role, as your record states it");
  out.push("");
  const cited = new Set(input.job?.source_of_truth_blocks ?? []);
  const evidence = input.blocks.filter((b) => cited.has(b.id));
  if (evidence.length === 0) out.push("No blocks were cited for this role. Your story bank is the place to start.");
  for (const b of evidence) {
    out.push(`### ${b.role}${b.period === "" ? "" : ` (${b.period})`}`);
    for (const m of b.metrics) out.push(`- ${m}`);
    if (b.stack.length > 0) out.push(`- Stack: ${b.stack.join(", ")}`);
    out.push("");
  }
  const points = input.job?.talking_points ?? [];
  if (points.length > 0) {
    out.push("Talking points the scorer matched to the advertisement:");
    out.push("");
    for (const p of points) out.push(`- ${p.pain_point}: ${p.pitch} (\`${p.evidence_block_id}\`)`);
    out.push("");
  }

  out.push("## Questions to prepare");
  out.push("");
  // His own words, under the question he headed them with. Quoted as a block,
  // line for line, and never altered, shortened or added to.
  const quoted = new Set<Story>();
  const question = (q: string): void => {
    out.push(`- ${q}`);
    const found = storiesFor(q, bank.stories);
    found.forEach((story, i) => {
      quoted.add(story);
      if (i > 0) out.push("  >");
      for (const line of story.text.split("\n")) out.push(line === "" ? "  >" : `  > ${line}`);
    });
  };
  for (const q of COMMON_QUESTIONS) question(q);
  for (const term of (input.job?.ad_keywords_matched ?? []).slice(0, 8)) {
    question(`Tell me about a time you used ${term}.`);
  }
  if (bank.state === "unreadable") {
    out.push("");
    out.push(`_Your story bank (${STORY_BANK_FILE}) is there and could not be read (${bank.problem ?? "no reason given"}), so no story is shown here._`);
  }
  const unmatched = [...new Set(bank.stories.filter((s) => !quoted.has(s)).map((s) => s.question))];
  if (unmatched.length > 0) {
    out.push("");
    out.push(`Also in your story bank, matching no question here: ${unmatched.join("; ")}`);
  }
  out.push("");

  const family = input.ad === null ? null : classifyRole(input.ad.job_title, input.ad.company, input.ad.body).family?.id ?? null;
  out.push("## Questions to ask them");
  out.push("");
  for (const q of QUESTIONS_TO_ASK[family ?? "general"]) out.push(`- ${q}`);
  out.push("");

  const gaps = input.job?.gap_analysis?.trim() ?? "";
  const missing = input.job?.ad_keywords_missing ?? [];
  out.push("## Be ready for these");
  out.push("");
  out.push("What the advertisement asks for that your record does not show. Expect a question on each; answer honestly with what you have done instead.");
  out.push("");
  if (gaps !== "") out.push(blockquote(gaps));
  if (missing.length > 0) out.push(`\nNot evidenced: ${missing.join(", ")}`);
  if (gaps === "" && missing.length === 0) out.push("Nothing recorded.");
  out.push("");
  out.push(NOTES_MARKER);
  out.push(input.notes === "" ? "" : input.notes);
  return `${out.join("\n").trimEnd()}\n`;
}

/** The signal id a document was written from, or null. */
export function writtenFrom(document: string): string | null {
  return /<!-- prep: newest-signal (\S+) /.exec(document)?.[1] ?? null;
}

/**
 * The story bank a document was written with, or "none". A document written
 * before the bank existed, or without one, reads as "none".
 */
export function storiesDigestOf(document: string): string {
  return / stories ([0-9a-f]{10}) -->/.exec(document)?.[1] ?? "none";
}

/** The debriefs a document quoted, or "none". A document from before 9 November 2026 reads as "none". */
export function debriefsDigestOf(document: string): string {
  return /<!-- prep: [^>]* debriefs ([0-9a-f]{10})[ -]/.exec(document)?.[1] ?? "none";
}

/** What somebody wrote under the marker, kept across a rewrite. */
export function notesOf(document: string): string {
  const at = document.indexOf(NOTES_MARKER);
  return at === -1 ? "" : document.slice(at + NOTES_MARKER.length).trim();
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** One push, when an address is configured. Never to an employer. */
async function notify(title: string, message: string): Promise<void> {
  const url = (process.env.SEEKER_NTFY_URL ?? "").trim();
  if (url === "") return;
  try {
    await fetch(url, { method: "POST", headers: { title }, body: message, signal: AbortSignal.timeout(10_000) });
  } catch (err: unknown) {
    console.log(`prep-docs: the push to ${new URL(url).host} failed (${String(err).slice(0, 80)}); the document is written regardless`);
  }
}

async function main(): Promise<void> {
  stripProfileArgs();
  const profile: Profile = await loadProfile();
  const syncRoot = dirname(profile.jobsDir);
  let file: EmailSignalsFile;
  try {
    file = JSON.parse(await readFile(join(syncRoot, "email-signals.json"), "utf8")) as EmailSignalsFile;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      console.log(`prep-docs [${profile.slug}]: the mailbox has never been read here, so there is nothing to prepare for. That is not the same as no replies.`);
      return;
    }
    // A signals file that will not parse is not "no replies".
    console.error(`prep-docs [${profile.slug}]: email-signals.json will not parse: ${String(err).slice(0, 160)}`);
    process.exit(1);
  }
  const groups = groupAsking(file);
  const index = await loadProfileIndex(profile.sotPath);
  // His story bank, from the profile's own directory. Absent is the ordinary case
  // and says nothing; one that is there and cannot be read is said, here and in
  // each document, and existing documents are left as they are rather than
  // rewritten without the stories they hold.
  const bank = await loadStoryBank(dirname(profile.sotPath));
  if (bank.state === "unreadable") {
    console.log(`prep-docs [${profile.slug}]: ${STORY_BANK_FILE} is there and could not be read (${bank.problem ?? "no reason given"}); documents are written without it`);
  } else if (bank.state === "read") {
    console.log(`prep-docs [${profile.slug}]: ${STORY_BANK_FILE} holds ${String(bank.stories.length)} story(ies) in your words`);
  }
  const bankDigest = digestOf(bank.stories);
  // His debriefs, read the way the bank is: absent says nothing, unreadable is
  // said and never read as absent.
  const debriefFile = await loadDebriefs(syncRoot);
  if (debriefFile.state === "unreadable") {
    console.log(`prep-docs [${profile.slug}]: ${DEBRIEFS_FILE} is there and could not be read (${debriefFile.problem ?? "no reason given"}); documents say so`);
  }
  // Which employer each debriefed role is at: its evaluation, else its
  // advertisement, else the name the server copied when he saved.
  const debriefCompany = new Map<string, string>();
  for (const role of debriefFile.roles) {
    const safe = /^[a-z0-9][a-z0-9-]{0,199}$/i.test(role.jobId);
    const evaluation = safe ? await readJson<JobOpportunity>(join(profile.jobsDir, `${role.jobId}.json`)) : null;
    const raw = safe && evaluation === null ? await readJson<RawAd>(join(profile.rawDir, `${role.jobId}.json`)) : null;
    debriefCompany.set(role.jobId, evaluation?.company ?? raw?.company ?? role.company ?? "");
  }
  await mkdir(join(syncRoot, PREP_DIR), { recursive: true });
  const existing = new Set(await readdir(join(syncRoot, PREP_DIR)).catch(() => [] as string[]));
  let written = 0;
  for (const [key, signals] of groups) {
    const newest = signals[0] as EmailSignal;
    const path = join(syncRoot, PREP_DIR, `${key}.md`);
    let previous = "";
    const isJob = signals.some((s) => s.job_id === key);
    const job = isJob ? await readJson<JobOpportunity>(join(profile.jobsDir, `${key}.json`)) : null;
    const ad = isJob ? await readJson<RawAd>(join(profile.rawDir, `${key}.json`)) : null;
    const company = job?.company ?? ad?.company ?? newest.company ?? "";
    const debriefs = earlierDebriefs(debriefFile, key, company, (role) => debriefCompany.get(role.jobId) ?? "");
    // Written from this reply already: rewritten only when his story bank or
    // the debriefs it would quote have changed since (never because either
    // could not be read this time).
    let bankOnly = false;
    if (existing.has(`${key}.md`)) {
      previous = await readFile(path, "utf8").catch(() => "");
      if (writtenFrom(previous) === newest.id) {
        const bankSame = bank.state === "unreadable" || storiesDigestOf(previous) === bankDigest;
        const debriefsSame = debriefFile.state === "unreadable" || debriefsDigestOf(previous) === debriefsDigest(debriefs);
        if (bankSame && debriefsSame) continue;
        bankOnly = true;
      }
    }
    const resume = isJob ? await readFile(join(syncRoot, "resumes", `${key}.txt`), "utf8").catch(() => null) : null;
    const letter = isJob ? ((await loadCoverLetter(syncRoot, key)) ?? null) : null;
    const research = company === "" ? [] : ((await loadResearch(syncRoot, company))?.snippets ?? []).map((s) => s.text);
    // The role's research notes: only each fact's quote and page, which were
    // read on that page. A notes file that will not read is said, not fatal.
    let noteFacts: { quote: string; url: string }[] = [];
    let notesProblem: string | undefined;
    if (isJob) {
      try {
        noteFacts = ((await loadResearchNotes(syncRoot, key))?.facts ?? []).map((f) => ({ quote: f.quote, url: f.url }));
      } catch (err: unknown) {
        notesProblem = String(err).slice(0, 120);
      }
    }
    const document = buildPrepDocument({
      key,
      signals,
      job,
      ad,
      resume,
      letter,
      research,
      blocks: index.blocks,
      notes: notesOf(previous),
      today: new Date().toISOString().slice(0, 10),
      stories: bank,
      noteFacts,
      ...(notesProblem === undefined ? {} : { notesProblem }),
      debriefs,
    });
    await writeFileAtomic(path, document);
    written += 1;
    const role = job?.job_title ?? newest.role ?? newest.subject;
    console.log(`  ${previous === "" ? "wrote" : "updated"} prep/${key}.md: ${newest.kind} from ${company || newest.from}, ${role}${bankOnly ? " (your story bank or debriefs changed)" : ""}`);
    // No push for a rewrite that only picked up his own stories or debriefs: nothing new arrived.
    if (!bankOnly) await notify(`Seeker: ${newest.kind} from ${company || newest.from}`, `${role}. A next-steps document is ready on the To do page.`);
  }
  console.log(
    `prep-docs [${profile.slug}]: ${String(groups.size)} role(s) with an interview, assessment or offer in the mailbox window; ` +
      `${String(written)} document(s) written or updated, ${String(groups.size - written)} already current`,
  );
}

if (process.argv[1]?.endsWith("prep-docs.ts") === true || process.argv[1]?.endsWith("prep-docs.js") === true) {
  main().catch((err: unknown) => {
    console.error("prep-docs failed:", err);
    process.exit(1);
  });
}
