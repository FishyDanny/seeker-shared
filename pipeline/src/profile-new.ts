// Scaffold a new profile.
//
//   npm run profile-new -- --slug alex --name "Alex Tran" --discipline "product design"
//
// Writes profiles/<slug>/USER.md, profiles/<slug>/search.json and an empty
// resume-variants/ directory, then prints what to do next. It refuses to touch a
// directory that already exists — a profile is somebody's own record of their
// career and this is a generator, not a merge.
//
// ## Why a generator rather than a README
//
// The block id prefix is load-bearing. `block:work-*`, `block:study-*` and
// `block:extracurricular-*` are how guardrail 8 decides whether a block may be
// rendered under EXPERIENCE, and getting it wrong produces a resume that claims
// coursework was a job — with every sentence in it true, which is why nothing
// downstream used to catch it. That is not a convention somebody reads once and
// remembers; it is one they need in front of them while they type.
//
// So the file this writes is mostly commentary, and the commentary is the point.
// Every heading it needs is present with a worked example under it, every field
// name is one the parsers actually recognise, and every placeholder is a
// bracketed token so an unfinished profile reads as unfinished rather than as a
// profile of somebody with no experience.
//
// ## It deliberately does not ask questions
//
// An interactive wizard would be friendlier and would put the answers somewhere
// this cannot check them. The file is the interface: it is what the pipeline
// reads, what the operator edits forever afterwards, and what `npm run readiness`
// reports on. A wizard would be a second way to express the same facts, and the
// two would drift.
//
// The follow-up loop is `readiness`, not this. It names what is still missing,
// every time, against the file as it actually stands.

import { mkdir, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { PROFILES_DIR } from "./paths.js";

function fail(message: string): never {
  console.error(`profile-new: ${message}`);
  process.exit(1);
}

/** Read `--flag value` or `--flag=value`. */
function flag(argv: string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === `--${name}` && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3);
  }
  return undefined;
}

/** Same shape `profileDirs` validates against, so a slug that scaffolds also serves. */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The starting file, addressed to whoever is going to fill it in.
 *
 * `email` is optional and is written into the Operator Profile when supplied.
 * Public signup already asks for one, and leaving it as `[EMAIL]` meant every
 * application that needed an address was paused for want of a fact the system
 * had been told ninety seconds earlier.
 */
function userMarkdown(slug: string, name: string, discipline: string, email = ""): string {
  return `# USER.md — Source of Truth (${name}, ${discipline})

> Everything Seeker writes about ${name} comes out of this file. A claim that is
> not in here does not appear in a resume, a cover letter, or an application form
> — see CLAUDE.md, guardrail 1.
>
> **Lines in a blockquote like this one are never rendered.** Put instructions to
> whoever is writing the resume inside one. A plain line under \`## Education\`, or
> in a \`Resume summary\`, or on a block's \`Role:\` line, is copied verbatim onto a
> document that goes to an employer.
>
> **You do not need a terminal.** Open Setup in the app: it lists what is still
> missing, in order, and each step says what that gap does to a document. This
> file is editable there too, and on a machine with a checkout
> \`npm run readiness -- --profile ${slug}\` prints the same findings.

## Operator Profile

> The answers an application form asks for and a resume never does. Each is a
> \`- Label: value\` bullet, and the labels below are the ones the parser
> recognises — rename one and the field silently stops being answered.
>
> A \`[BRACKETED]\` value means "not established yet". Those are treated as
> UNAVAILABLE rather than as blank, and an application that needs one is paused
> rather than sent with a guess. That is the intended behaviour: a missing answer
> costs a paused application, a guessed one costs a false statement to an employer.

- Name: ${name}
- Email: ${email !== "" ? email : "[EMAIL]"}
- Phone: [PHONE]
- Location: [SUBURB], [STATE] [POSTCODE]
- Street address: [STREET_ADDRESS]
- LinkedIn: [LINKEDIN_URL]
- GitHub: [GITHUB_URL]
- Portfolio: [PORTFOLIO_URL]
- Work rights: [WORK_RIGHTS]
- Availability: [AVAILABILITY_AND_NOTICE_PERIOD]
- Highest qualification: [QUALIFICATION]
- Graduation: [GRADUATION]
- Current employer: [CURRENT_EMPLOYER]
- Current title: [CURRENT_TITLE]
- Most recent employer: [MOST_RECENT_EMPLOYER]
- Most recent title: [MOST_RECENT_TITLE]
- Experience, for "how many years" application questions: [YEARS_OF_EXPERIENCE]
- Driver's licence: [LICENCE]
- Car access: [CAR_ACCESS]
- Languages: [LANGUAGES]
- Target roles: [TARGET_ROLES]
- Seniority: [SENIORITY]

> **Availability answers the notice-period question too.** There is deliberately
> no separate \`Notice period\` bullet: a second box for the same fact lets a
> superseded answer back in through another door, and the copy edited last wins
> silently.
>
> **\`Target roles\` and \`Seniority\` are read, but not by the form filler.** They
> feed scoring — the profile's own statement of what it is looking for turned out
> to predict fit better than any single skill. \`npm run readiness\` lists them
> under "no form field claims them", which is accurate and is not a fault.
>
> Salary expectations are absent on purpose. Seeker holds the answers USER.md
> does not carry in the dashboard instead, so a figure can be set per search
> without editing this file. Add \`- Salary expectations:\` here only if it should
> be the same everywhere.

## Core Skills / Tags (used for keyword + metric alignment)

> Comma-separated, lowercase, hyphenated. These are matched against the words in
> an ad, so write what an employer would write. A tag here only ever ADDS a term
> the profile can also evidence — it cannot manufacture coverage of something the
> blocks do not support.

[TAG_LIST]

## Education

> Every non-blockquote line under this heading is copied into the resume's
> EDUCATION section VERBATIM. Write only what should appear on the document.
> Anything else — a note about a missing transcript, a reminder to check a date —
> goes in a blockquote.

### [INSTITUTION] — [CITY], [STATE]
[QUALIFICATION_LINE]
[DATE_RANGE]. [RESULT_IF_ANY]

## Achievement Blocks

> One block per job, project, course or role. The id is a stable key cited in
> every evaluation's audit trail, so **choose it once and never rename it** —
> renaming breaks the trail on every document that cited it. The Role line is the
> claim; the id is not.
>
> ### The prefix is load-bearing
>
> \`block:work-*\`            paid employment       renders under EXPERIENCE
> \`block:study-*\`           coursework            renders under PROJECTS, and must name the course
> \`block:extracurricular-*\` unpaid or society     renders under LEADERSHIP, and must say it was unpaid
>
> Guardrail 8: placement is itself a claim. Coursework rendered under EXPERIENCE
> reads as employment even when every fact in the block is true, and that is
> fabrication. \`npm run placement\` checks this mechanically and \`validate\` fails
> the run over it, but the prefix is how they know which is which.
>
> The \`- Section:\` line below does the same job explicitly. Write both: the
> prefix for a reader, the Section line for the parser.
>
> ### Only marked fields become resume bullets
>
> A sentence reaches a resume only from a field marked \`(VERIFIED)\` or
> \`(OPERATOR-SUPPLIED, <date>)\`. Everything else — \`Provenance\`, \`Context\`,
> \`Note\`, \`Theme\`, and a bare \`Metrics\` — is apparatus for the writer and never
> leaves this file. That is what lets you write freely here.
>
> Delete the three examples below once real blocks replace them.

### block:work-[EMPLOYER]
- Role: [JOB_TITLE] — [EMPLOYER], [CITY] [STATE]
- Section: experience
- Started: [START_DATE] – [END_DATE]
- Stack: [TOOLS_AND_TECHNOLOGIES]
- Metrics (VERIFIED): [WHAT_WAS_ACTUALLY_DONE_AND_DELIVERED]. Separate distinct
  achievements with semicolons; each becomes one resume bullet. Write figures
  exactly as they are true — every number here is checked against every document
  generated, and a number in a resume that is not in this file fails the run.
- Tags: [TAGS_FOR_THIS_ROLE]

### block:study-[COURSE]
- Course: [PROJECT_NAME] — [COURSE_CODE] [COURSE_NAME] ([TERM])
- Section: projects
- Stack: [TOOLS_AND_TECHNOLOGIES]
- Metrics (VERIFIED): [WHAT_WAS_BUILT_OR_FOUND].
- Tags: [TAGS]

> The course code has to be in the Course line above, because that line becomes
> the entry heading and guardrail 8 requires the course named wherever the block
> appears.

### block:extracurricular-[ORGANISATION]
- Role: [POSITION] (unpaid) — [ORGANISATION], [CITY]
- Section: leadership
- Started: [START_DATE] – [END_DATE]
- Metrics (VERIFIED): [WHAT_WAS_ACTUALLY_DONE].
- Tags: [TAGS]

> "(unpaid)" is not decoration. A LEADERSHIP heading does not say the work was
> unpaid, and a reader assumes it was a job unless the line says otherwise.

## Fill-In Placeholders

> Every \`[BRACKETED_TOKEN]\` still in this file, so they can be found in one
> place. A block containing one is UNAVAILABLE: it cannot be cited, cannot back a
> talking point, and cannot appear in a resume. Fill them or delete the block.

## Open Questions

> Things nobody has established yet. Leave them here rather than guessing — an
> unanswered question costs a paused application; a guessed answer costs a false
> statement to an employer.
`;
}

/**
 * SEEK classifications for the disciplines a scaffold can be confident about.
 *
 * Deliberately short. A wrong classification is worse than none: it sweeps a
 * whole industry the person does not work in, the pre-filter rejects every ad in
 * it, and the board stays empty while the run reports hundreds of ads found.
 */
const SEEK_CLASSIFICATIONS: Array<{ match: RegExp; slug: string }> = [
  { match: /software|engineer|developer|program|data|it |information tech|devops|cyber/i, slug: "information-communication-technology" },
  { match: /graphic|visual|ux|ui |product design|industrial design|architect/i, slug: "design-architecture" },
  { match: /marketing|communications|content|brand|social media|copywrit/i, slug: "marketing-communications" },
  { match: /advertis|media|journalis|arts/i, slug: "advertising-arts-media" },
  { match: /account|finance|audit|tax/i, slug: "accounting" },
  { match: /nurs|health|medical|allied health/i, slug: "healthcare-medical" },
  { match: /teach|education|tutor|lectur/i, slug: "education-training" },
  { match: /legal|law|solicitor|paralegal/i, slug: "legal" },
  { match: /human resources|hr |recruit|people and culture/i, slug: "human-resources-recruitment" },
];

/**
 * How to ask SEEK for this person's field.
 *
 * Every scaffold used to say `information-communication-technology`, whatever
 * the person typed. A graphic designer's first search therefore swept SEEK's
 * ICT listings, found 96 of them, matched none, and left a board that was empty
 * for a reason nothing on screen could show. That is the failure this whole
 * repository is written against, shipped in the first file a new account gets.
 *
 * An unrecognised discipline gets a KEYWORD sweep of the words they typed rather
 * than a guessed classification. `scrape.ts` already supports that path and it
 * degrades honestly: too narrow returns little and says so, where a wrong
 * classification returns plenty of the wrong thing.
 */
export function seekScopeFor(discipline: string): { classification: string; keywords: string[] } {
  const hit = SEEK_CLASSIFICATIONS.find((c) => c.match.test(discipline));
  if (hit !== undefined) return { classification: hit.slug, keywords: [] };
  const words = discipline.trim();
  // Nothing typed at all. Left as ICT because that is what every profile on this
  // install has been, and a keyword sweep of an empty string is a sweep of
  // everything -- the readiness report names it either way.
  if (words === "") return { classification: "information-communication-technology", keywords: [] };
  return { classification: "", keywords: [words] };
}

/**
 * Words that put a title in scope, built from what the person said they do.
 *
 * The fixed list was `(engineer|developer|analyst|designer|coordinator)`, which
 * is a software search wearing a general name. For a nurse it matches nothing.
 */
export function allowlistFor(discipline: string): string {
  const words = discipline
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 2 && !["and", "the", "for", "with"].includes(w));
  if (words.length === 0) return "(engineer|developer|analyst|designer|coordinator)";
  // Stems as well as the words themselves. People describe a field with the
  // gerund and job titles use the agent noun: "software engineering" against
  // "Backend Engineer" matches on neither word, and "registered nursing" misses
  // every "Nurse" there is. Dropping a trailing -ing/-ed/-s covers that pair
  // without pretending to be a stemmer.
  const stems = words
    .map((w) => w.replace(/(?:ing|ed|s)$/, ""))
    .filter((w) => w.length > 3);
  // Their own words first, then the generic role nouns, so a title carrying
  // either is kept. Starting broad is deliberate: too narrow returns nothing,
  // and nothing looks exactly like a quiet fortnight on the boards.
  return `(${[
    ...new Set([...words, ...stems, "graduate", "junior", "assistant", "coordinator", "officer"]),
  ].join("|")})`;
}

function searchJson(slug: string, name: string, discipline: string): string {
  return `${JSON.stringify(
    {
      name,
      label: `${name} — ${discipline}`,
      seek: {
        enabled: true,
        ...seekScopeFor(discipline),
        extraClassifications: [],
        location: "All-Australia",
        maxPages: 3,
      },
      jora: { enabled: false, query: "", location: "Australia", maxPages: 3 },
      // On, and searched for by the words they typed.
      //
      // It was off, so a new account had SEEK and nothing else -- and SEEK is
      // precisely the board whose terms prohibit an automated application and
      // which publishes no form to read. So the applying half of this system was
      // structurally unreachable for everybody who signed up: not switched off,
      // but pointed at the one board where it cannot work.
      //
      // Workforce Australia is a government board with a documented API, no
      // browser, and real application forms. It is the target CLAUDE.md already
      // names as not having the terms problem.
      workforce: {
        enabled: true,
        occupationCodes: [],
        searchText: discipline.trim() === "" ? [] : [discipline.trim()],
        locationFilter: ".",
        includeLinkOuts: false,
        pageSize: 20,
        maxPages: 3,
      },
      prefilter: {
        discipline,
        titleAllowlist: allowlistFor(discipline),
      },
    },
    null,
    2,
  )}\n`;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = flag(argv, "slug");
  // `--from-env` is how the server hands the free-text values over: in the
  // environment, which no shell interpolates, rather than as arguments, which
  // on Windows go through one. A name with an accent or an ampersand was
  // refused at the front door until this existed (24 September 2026).
  const fromEnv = argv.includes("--from-env");
  const name = fromEnv ? process.env.SEEKER_PROFILE_NAME : flag(argv, "name");
  // Optional. Absent leaves the placeholder, which is the honest state for a
  // profile scaffolded by hand with no address to hand.
  const email = (fromEnv ? process.env.SEEKER_PROFILE_EMAIL : flag(argv, "email")) ?? "";
  const discipline = (fromEnv ? process.env.SEEKER_PROFILE_DISCIPLINE : flag(argv, "discipline")) ?? "";

  if (slug === undefined || name === undefined) {
    fail(
      'usage: profile-new -- --slug <slug> --name "<Full Name>" [--discipline "<field>"]\n' +
        "  slug       lowercase, filesystem-safe. Becomes profiles/<slug>/ and sync/<slug>/.\n" +
        "  name       the person's name, used in the file and as the dashboard label.\n" +
        "  discipline plain words, e.g. \"software engineering\". Used in the pre-filter.",
    );
  }
  if (!SLUG_PATTERN.test(slug)) {
    fail(
      `"${slug}" is not a usable slug. It becomes a directory name and a query parameter, so it ` +
        "must be lowercase letters, digits, hyphens and underscores, starting with a letter or digit.",
    );
  }

  const dir = join(PROFILES_DIR, slug);
  if (await exists(dir)) {
    // Refused rather than merged. This file is somebody's own record of their
    // career; a generator that wrote into an existing one would eventually
    // overwrite a verified block with a placeholder.
    fail(
      `profiles/${slug}/ already exists. This only ever creates a profile — to change one, ` +
        `edit it, and run "npm run readiness -- --profile ${slug}" to see what is outstanding.`,
    );
  }

  await mkdir(join(dir, "resume-variants"), { recursive: true });
  await writeFile(join(dir, "USER.md"), userMarkdown(slug, name, discipline, email), "utf8");
  await writeFile(join(dir, "search.json"), searchJson(slug, name, discipline), "utf8");
  // Keeps the directory in git while it is still empty. A variant is authored
  // input, so nothing generates one and the directory would otherwise vanish.
  await writeFile(join(dir, "resume-variants", ".gitkeep"), "", "utf8");

  console.log(`Created profiles/${slug}/`);
  console.log("  USER.md            the Source of Truth. Mostly commentary — read it as you fill it.");
  console.log("  search.json        which boards to search, and which titles are in scope.");
  console.log("  resume-variants/   pre-written resume bodies, for roles below the tailoring threshold.");
  console.log("");
  console.log("Next:");
  console.log(`  1. Fill the [BRACKETED] values in profiles/${slug}/USER.md.`);
  console.log("  2. Replace the three example blocks with real ones, keeping the id prefixes.");
  console.log(`  3. npm run readiness -- --profile ${slug}    — says what is still missing.`);
  console.log(`  4. npm run scrape -- --profile ${slug}       — once readiness is clean.`);
}

main().catch((err: unknown) => {
  console.error("profile-new failed:", err);
  process.exit(1);
});
