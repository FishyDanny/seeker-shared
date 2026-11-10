// What a new person has to fill in before Seeker can write anything for them,
// in the order it makes sense to do it.
//
// ## Why this exists on top of readiness.ts
//
// `readiness.ts` already reports what is missing, and it is the authority — this
// module calls it and never re-derives a finding. But it reports against a file
// somebody already has, in the vocabulary of the checks. A person opening this
// for the first time has an empty USER.md and no idea what a "block" is, why an
// id prefix decides which heading something renders under, or why a sentence
// typed outside a blockquote ends up on a document an employer reads.
//
// So readiness answers "what is still wrong" and this answers "what am I meant
// to do". They are different questions and the second one is the one that
// decides whether somebody finishes.
//
// ## The states are computed, never ticked
//
// There is no "mark as done" anywhere here. A step is done when the profile says
// it is done, which means a step cannot be dismissed while still broken and
// cannot linger after it has been fixed elsewhere. That is the same argument
// `readiness.ts` makes about running over the file as it actually stands, and it
// is why this is safe to show somebody as a progress count.
//
// ## What it does not do
//
// It never writes to USER.md. The settings page edits the Operator Profile
// bullets, under the rules recorded in CLAUDE.md; everything else in that file
// is somebody's own account of their own career, and a wizard that filled it in
// would be composing claims about a person's history. The guide points at the
// file and says what belongs in each part. Somebody types it.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "./profiles.js";
import { listDirectory } from "./storage.js";
import { readReadiness } from "./pipeline-run.js";
import type { ReadinessFinding, ReadinessReport } from "./profile-health.js";
import { readJudgement } from "./settings.js";

export type SetupState = "done" | "todo" | "blocked" | "optional";

export interface SetupStepLink {
  label: string;
  href: string;
}

export interface SetupStep {
  id: string;
  title: string;
  state: SetupState;
  why: string;
  how: string[];
  /** Whatever readiness said about this step, in its own words. */
  findings: string[];
  links: SetupStepLink[];
}

export interface SetupGuide {
  profile: string;
  generated_at: string;
  progress: { done: number; total: number };
  steps: SetupStep[];
  error: string | null;
}

/**
 * Turn a crashed readiness run into one sentence somebody can act on.
 *
 * The raw output is a Node stack trace, and pasting one into an onboarding page
 * tells a person who has never seen this codebase that the product is broken.
 * The first line is almost always the actual complaint — "search.json
 * prefilter.discipline must be a non-empty string" — and the frames below it are
 * for whoever maintains the pipeline, who has the log.
 */
function summariseFailure(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("at ") && !l.startsWith("npm "));
  const first = lines.find((l) => /error|must|cannot|failed|missing/i.test(l)) ?? lines[0] ?? "";
  // Strip the absolute paths. They are noise to the reader, and they disclose
  // the server's directory layout to somebody with no other reason to see it.
  return first
    .replace(/\([A-Za-z]:[^)]*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 300);
}

/** Pull the JSON object out of a child process's combined output. */
function parseJsonLine<T>(output: string): T {
  const line = output
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.trim().startsWith("{"));
  if (!line) throw new Error(`no JSON in output: ${output.slice(0, 300)}`);
  return JSON.parse(line) as T;
}

function findingsFor(report: ReadinessReport | null, codes: string[]): ReadinessFinding[] {
  if (!report) return [];
  return report.findings.filter((f) => codes.includes(f.code));
}

function describe(findings: ReadinessFinding[]): string[] {
  return findings.map((f) => {
    const items = f.items.length > 0 ? ` (${f.items.slice(0, 6).join("; ")})` : "";
    return `${f.title}${items}`;
  });
}

/** A blocker anywhere in this step's findings means the step is blocked. */
function stateFrom(findings: ReadinessFinding[], fallbackDone: boolean): SetupState {
  if (findings.some((f) => f.severity === "blocker")) return "blocked";
  if (findings.some((f) => f.severity === "warning")) return "todo";
  return fallbackDone ? "done" : "todo";
}

interface ProfileFacts {
  hasUserMd: boolean;
  hasSearchJson: boolean;
  searchBoardsEnabled: string[];
  variantCount: number;
  /** Bracketed tokens left in USER.md, e.g. [WORK_RIGHTS]. */
  placeholderCount: number;
}

async function readProfileFacts(slug: string): Promise<ProfileFacts> {
  const dir = join(ROOT, "profiles", slug);
  const facts: ProfileFacts = {
    hasUserMd: false,
    hasSearchJson: false,
    searchBoardsEnabled: [],
    variantCount: 0,
    placeholderCount: 0,
  };

  try {
    const text = await readFile(join(dir, "USER.md"), "utf8");
    facts.hasUserMd = true;
    // The same bracketed-token convention profile-new.ts writes and CLAUDE.md
    // describes: a placeholder means the block is not ready, so counting them is
    // a fair proxy for "how much of this is still the template".
    facts.placeholderCount = (text.match(/\[[A-Z][A-Z0-9_]{2,}\]/g) ?? []).length;
  } catch {
    // Left false. A profile with no USER.md is the first step, not an error.
  }

  try {
    const raw: unknown = JSON.parse(await readFile(join(dir, "search.json"), "utf8"));
    facts.hasSearchJson = true;
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>;
      for (const board of ["seek", "jora", "workforce", "employers"]) {
        const entry = record[board];
        if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
          if ((entry as Record<string, unknown>).enabled === true) {
            facts.searchBoardsEnabled.push(board);
          }
        }
      }
    }
  } catch {
    // Same as above.
  }

  // A profile with no variants directory has none, which is the normal state
  // early on. An unreadable one would report zero and put this step's state at
  // "still to do" for somebody who has already done it.
  const variantFiles = await listDirectory(
    join(dir, "resume-variants"),
    `${slug} resume variants`,
    readdir,
  );
  facts.variantCount = variantFiles.filter((e) => e.endsWith(".txt")).length;

  return facts;
}

export async function buildSetupGuide(slug: string): Promise<SetupGuide> {
  const facts = await readProfileFacts(slug);

  let report: ReadinessReport | null = null;
  let error: string | null = null;
  const run = await readReadiness(slug);
  if (!run.ok) {
    error = summariseFailure(run.output);
  } else {
    try {
      report = parseJsonLine<ReadinessReport>(run.output);
    } catch (err) {
      error = String(err);
    }
  }

  const steps: SetupStep[] = [];

  // -------------------------------------------------------------------------
  steps.push({
    id: "file",
    title: "Your profile has been started",
    state: facts.hasUserMd ? "done" : "blocked",
    why:
      "Your profile is the only place Seeker is allowed to get a fact about you. Nothing it " +
      "writes — no resume line, no cover-letter sentence, no answer typed into an application " +
      "form — can say anything that is not recorded there. That is the rule the whole system is " +
      "built around, and it is why a resume it produces cannot invent a job you did not have.",
    how: [
      "It was created for you when your account was made, so there is usually nothing to do here.",
      "If this step says something is missing, ask whoever set up this installation — it is not something you can fix from these pages.",
    ],
    findings: [],
    links: [],
  });

  // -------------------------------------------------------------------------
  const detailFindings = findingsFor(report, ["no-name", "unanswered-form-fields", "unmapped-profile-entries"]);
  const answersDone =
    report !== null && report.answers_total > 0 && report.answers_unanswered.length === 0;
  steps.push({
    id: "details",
    title: "Your own details",
    state: report === null ? "todo" : stateFrom(detailFindings, answersDone),
    why:
      "Name, location, phone, email, work rights, availability, years of experience. Application " +
      "forms ask for these constantly, and Seeker answers them from this file rather than from a " +
      "second copy — a second place to record a fact is a second source of truth, and the one " +
      "edited last wins silently.",
    how: [
      "Fill them in on the Settings page. There is a box for each one.",
      "They are saved straight into your profile rather than into a second copy, so what an application form gets is what you typed here.",
      "Leave nothing as a `[PLACEHOLDER]`. A bracketed token means 'not settled yet', and Seeker treats anything holding one as unusable rather than guessing.",
      "Where a fact needs a caution — 'if a form asks for commercial experience, the answer is under one year' — write the caution as a continuation line. It is shown beside the value and never used as the answer.",
    ],
    findings: describe(detailFindings),
    links: [{ label: "Edit these in Settings", href: `#/settings?profile=${slug}` }],
  });

  // -------------------------------------------------------------------------
  const blockFindings = findingsFor(report, [
    "no-available-blocks",
    "partial-section-coverage",
    "no-sections-declared",
    "blocked-blocks",
    "no-citable-content",
    "study-block-names-no-course",
    "unpaid-block-not-marked",
  ]);
  steps.push({
    id: "blocks",
    title: "What you have done",
    state:
      report === null
        ? "todo"
        : stateFrom(blockFindings, report.blocks_available > 0 && report.blocks_placeable > 0),
    why:
      "A block is one thing you did — a job, a project, a course, a volunteer role — with its " +
      "facts written down once. Every resume Seeker writes is a selection of blocks, rephrased to " +
      "match the ad's vocabulary. It may choose which blocks to use and how to word them. It may " +
      "never change a number, a date, a company or a channel inside one. This is what makes the " +
      "output honest by construction rather than by hoping.",
    // The easy path first, and that ordering is the point rather than a
    // presentation choice.
    //
    // This list used to open with "give each block an id that starts with
    // `block:work-*`" and go on to `Section:` and `Metrics (VERIFIED):` lines.
    // That is a markdown-authoring tutorial, and the people it is written for
    // are by definition people who were handed an account on somebody else's
    // machine. For them it is not a set of instructions, it is a wall.
    //
    // There are now two ways to fill this in that involve writing no markdown at
    // all, and both existed before this list mentioned either of them. The
    // format is still documented, last, for somebody who would rather type it
    // themselves — which is a real preference and not one to remove.
    how: [
      "The quickest way: add your resume on the Profile page, and anything else about your work or study — a PDF, a Word file, a Google Drive link shared for viewing, or typed out. Each is read and turned into draft entries, which you check and edit before anything is saved. Nothing is added until you press Add on it.",
      "Or connect Claude on the AI page and ask it to fill in your profile from your resume. It can read and add entries directly, and it will show you each one first.",
      "Either way, read every draft against your own resume before adding it. Where your resume did not say something you will see `[PLACEHOLDER]` — leave it rather than guessing. A placeholder pauses an application; a guess is a false statement to an employer.",
      "Anything with no number attached is still worth recording. Say what you did without one rather than estimating — an invented figure is the single failure this whole system exists to prevent, and once it is in your profile nothing here can ever catch it again.",
      "If you would rather type it yourself: each entry is a heading `### block:work-something` (`block:study-` for coursework, `block:extracurricular-` for unpaid or student-society work), then a `Section:` line saying `experience`, `projects` or `leadership`, and a `Metrics (VERIFIED):` line for any figures. The prefix and the section decide which heading a resume may put it under, and getting them wrong claims coursework was a job.",
    ],
    findings: describe(blockFindings),
    links: [
      { label: "Upload your resume", href: `#/profile?profile=${slug}` },
      { label: "Connect Claude instead", href: `#/ai?profile=${slug}` },
    ],
  });

  // -------------------------------------------------------------------------
  const renderFindings = findingsFor(report, [
    "placeholder-on-verbatim-path",
    "instruction-on-verbatim-path",
    "no-contact-line",
    "contact-line-composed",
    "no-resume-summary",
  ]);
  steps.push({
    id: "verbatim",
    title: "The lines an employer reads word for word",
    state: report === null ? "todo" : stateFrom(renderFindings, renderFindings.length === 0),
    why:
      "A few lines in your profile are copied onto a resume exactly as written: your education, " +
      "your summary, your contact line, and the job title on each entry. A note to yourself on any " +
      "of those is printed on a document that goes to an employer. This is the most common way a " +
      "good profile produces an embarrassing resume.",
    how: [
      "Read those lines as though you were the employer, because that is who reads them.",
      "If you want to leave yourself a note, start the line with a `>`. Anything written that way is skipped and never printed on a document.",
      "A professional summary only appears if you write one. Nothing will compose one for you — that would be Seeker writing a sentence about you, which it deliberately cannot do.",
    ],
    findings: describe(renderFindings),
    links: [],
  });

  // -------------------------------------------------------------------------
  steps.push({
    id: "search",
    title: "What to search for",
    state: facts.hasSearchJson && facts.searchBoardsEnabled.length > 0 ? "done" : "todo",
    why:
      "This decides which job boards are read, and which ads are worth looking at closely. Titles " +
      "are filtered first, before anything spends real judgement on an ad, so roles in a completely " +
      "different field never get that far.",
    // Told to use the panel, not to edit a file. That panel has existed on the
    // Profile page throughout; this step went on describing a regular expression
    // and a file path, which is a set of instructions only its author could
    // follow.
    how: [
      "Set this up on the Profile page — which boards to search, where you want to work, and the words that should put a job in front of you.",
      "If you are looking for more than one kind of work — a double degree, or a change of field — you can add a second search there, and both run.",
      "Start broader than feels right. Too narrow and nothing comes back, and nothing coming back looks exactly like a quiet week on the job boards.",
    ],
    findings: facts.hasSearchJson
      ? facts.searchBoardsEnabled.length === 0
        ? ["No job board is switched on yet, so a search would find nothing."]
        : [`Searching: ${facts.searchBoardsEnabled.join(", ")}`]
      : ["Nothing is set up to search for yet."],
    links: [{ label: "Set up your search", href: `#/profile?profile=${slug}` }],
  });

  // -------------------------------------------------------------------------
  steps.push({
    id: "variants",
    title: "General resumes to fall back on",
    state: facts.variantCount > 0 ? "done" : "optional",
    why:
      "A job that is only a rough fit does not get a resume written specially for it — that is the " +
      "most expensive thing here and it is not worth doing for a poor match. Instead you can write " +
      "a handful of general resumes once and attach whichever suits. One clumsy line in one of " +
      "those goes to every job you attach it to rather than to one, so they are held to the same " +
      "rules as everything else.",
    // Honest about who this is for. There is no screen for writing a variant,
    // so telling somebody with no terminal to "write files into a directory" is
    // an instruction they cannot follow -- and this step is genuinely optional,
    // which is the useful thing to say instead.
    how: [
      "You can skip this entirely. Without them, a job that is only a rough fit simply has no resume attached, which is honest and costs you nothing.",
      "Setting them up needs access to the machine itself, so it is something to ask whoever runs this installation about rather than something to do from here.",
    ],
    findings:
      facts.variantCount > 0
        ? [`${facts.variantCount} general resume(s) available to attach.`]
        : ["None set up. You can skip this."],
    links: [],
  });

  // -------------------------------------------------------------------------
  // What is actually answering, so this step can be finished rather than sitting
  // at "todo" forever.
  //
  // It was hard-coded `state: "todo"` and could never show done, on a page whose
  // own header says every step's state is computed and none can be marked off.
  // An install with a key set, or with a model of its own running beside it, was
  // told to go and connect one.
  //
  // Read for this profile: Danny's subscription through the CLI answers for
  // the profiles config/seeker.json lists, and only for them.
  const judgement = await readJudgement(slug);
  const inForce = judgement.in_force;
  // Set up for this profile with no sign-in on this server: not in force, and
  // said, with what answers instead (re-review Minor 2, 23 October 2026).
  const cliUnsigned = judgement.claude_cli !== null && judgement.claude_cli.scores && !judgement.claude_cli.signed_in;
  steps.push({
    id: "model",
    title:
      inForce === "none"
        ? "Connect an AI, so it can judge and write for you"
        : "An AI is connected",
    state: inForce === "none" ? "todo" : "done",
    why:
      "Scoring an ad against your experience and writing a cover letter are the two steps that need " +
      "judgement. Everything else — scraping, filtering, rendering, validating — is ordinary code and " +
      "runs without any model at all.",
    how:
      inForce === "claude-code"
        ? [
            "Your own Claude is doing this, over the connection set up on the AI page. Nothing is billed per run.",
          ]
        : inForce === "claude-cli"
          ? [
              "Your Claude subscription is doing this, through the official Claude CLI on this machine: scoring, and the research, letters and review where it is set to. Nothing is billed per run.",
            ]
        : inForce === "api-key"
          ? [
              "An API key on this machine is doing it: scoring, tailored resumes, cover letters and reading your replies, overnight, with nobody here.",
              "You can still connect your own Claude on the AI page if you would rather it did the writing.",
            ]
          : inForce === "local-router"
            ? [
                "The model this installation runs itself is doing it. It costs nothing and there is nothing to set up.",
                "It is smaller than Claude. It scores your jobs by reading the ad against your record; for a letter it picks which of your own recorded sentences goes in each part rather than writing new ones, so the letters are plainer and cannot say anything you did not.",
                "Connect your own Claude on the AI page for better writing.",
              ]
            : [
                "The AI page walks through it. If you already pay for Claude, connect that — it does the work and nothing is billed per run.",
                "The other option is an API key, which whoever runs this installation sets once for everybody on it.",
                "Without either, jobs are still found and filtered, and scored by a simpler method that measures word overlap rather than reading the ad. You do not get cover letters at all.",
              ],
    findings: cliUnsigned
      ? [
          "Claude through the CLI is set up for this profile, but this server has no sign-in for it, so it is not answering. " +
            "Put the token from `claude setup-token` in the server's .env as CLAUDE_CODE_OAUTH_TOKEN. Until then, what is described above answers instead.",
        ]
      : [],
    links: [{ label: "Set this up on the AI page", href: `#/ai?profile=${slug}` }],
  });

  // -------------------------------------------------------------------------
  const readyToRun =
    report !== null && report.findings.every((f) => f.severity !== "blocker") && facts.hasSearchJson;
  steps.push({
    id: "run",
    title: "Run it",
    state: readyToRun ? "done" : "todo",
    why:
      "Once the profile has no blockers, the nightly run can scrape, filter, score and render for " +
      "you. Until then it would produce documents that are thin rather than wrong — every sentence " +
      "true, and none of them your actual experience.",
    how: [
      // Named exactly as the button is named. It said "Look for jobs", which is
      // not what any button says -- and a person who cannot find the control
      // they were sent to press has no way to tell a renamed button from a
      // missing feature. The second line covers what a new account ACTUALLY
      // sees there, which is not this button at all.
      "On the Jobs page there is a Find jobs for me button. It runs on the server and takes a " +
        "few minutes.",
      "Until your profile has something in it, that button is replaced by a link back to your " +
        "profile — there would be nothing to score a job against, so searching would find jobs " +
        "and then stop. Finish the steps above and the button appears.",
      "Or open the Launchpad, which has a button for each part — find, score, make the PDFs, apply — and one that runs them all. In the Seeker app, finding and applying run on your own computer.",
      "After that it happens on its own overnight, so you do not have to press anything again.",
      "Check the Roles tab afterwards. Every job found gets a score; the ones that fit best get a resume written for them.",
    ],
    findings: readyToRun
      ? ["No blockers. This profile can generate documents."]
      : ["Still blocked. Clear the steps above first."],
    links: [
      { label: "Open the Launchpad", href: `#/launchpad?profile=${slug}` },
      { label: "Open the board", href: `#/?profile=${slug}` },
    ],
  });

  const countable = steps.filter((s) => s.state !== "optional");
  return {
    profile: slug,
    generated_at: new Date().toISOString(),
    progress: {
      done: countable.filter((s) => s.state === "done").length,
      total: countable.length,
    },
    steps,
    error,
  };
}
