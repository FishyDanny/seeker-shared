// The application pack: his folder's files, assembled from documents that landed.
//
// Nothing here touches the network or a model. A scratch profile (SEEKER_ROOT)
// holds a role whose notes, evaluation, resume text and PDF, letter and letter
// PDF are all on disk, and the pack is assembled from them.
//
// What is held here, beyond the brief's snippets:
//
// - his file names: brackets and punctuation dropped, "&" kept as "and", and
//   nothing that can name a path whatever the title says;
// - seven files for a complete pack, six when the letter PDF is absent or older
//   than the letter (the Pi has no pdflatex: controller ruling, 18 October), and
//   a refusal, with no pack.json, for what is genuinely required;
// - the letter is laid out in his shape and carries his dashboard edits, and
//   nothing the pipeline keeps for itself;
// - the answers file copies and says "yours to answer": his recorded line is
//   shown beside a why-this-role question only, never drafted, never beside a
//   bundled question;
// - a remade pack overwrites in place, drops files the new record does not list,
//   and a remake that fails leaves the earlier pack standing;
// - no dashboard-owned file is written.

import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Before any date is read, so the local day is Sydney's on every host.
process.env.TZ = "Australia/Sydney";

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
  } catch (err: unknown) {
    return pattern.test(err instanceof Error ? err.message : String(err));
  }
}

const root = await mkdtemp(join(tmpdir(), "seeker-pack-"));
process.env.SEEKER_ROOT = root;
const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
const RECORDED_LINE = "I want to build software that people rely on, and I learn fastest on real systems.";
await mkdir(profileDir, { recursive: true });
await writeFile(
  join(profileDir, "USER.md"),
  [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "- Email: test.person@example.com",
    "- Phone: 0400 000 000",
    "- Location: Ashfield, NSW 2131",
    "- LinkedIn: https://linkedin.com/in/testperson",
    "- Work rights: **Australian citizen.** Supplied by Test Person on 5 August 2026.",
    "- Availability: **Available to start immediately.** Supplied by Test Person on 5 August 2026.",
    `- Motivation, for software roles: ${RECORDED_LINE}`,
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
  ].join("\n"),
  "utf8",
);
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }),
  "utf8",
);

const { loadProfile } = await import("../src/profile.js");
const { DOCUMENT_STANDARD } = await import("../src/research/types.js");
const { notesDigest } = await import("../src/research/role-notes.js");
const { renderResearchNotes } = await import("../src/research/notes-markdown.js");
const { loadResearchNotes } = await import("../src/land/research-notes.js");
const { APPLICATIONS_DIR, PACK_FILE, assemblePack, applicationAnswersMarkdown, coercePack, packFileNames, readPack } = await import(
  "../src/application-pack.js"
);
type ApplyAnswerBank = import("../src/apply/types.js").ApplyAnswerBank;
type ApplyPlan = import("../src/apply/types.js").ApplyPlan;
type PlannedField = import("../src/apply/types.js").PlannedField;
type NotesDraft = import("../src/research/role-notes.js").NotesDraft;
type PackManifest = import("../src/application-pack.js").PackManifest;

const profile = await loadProfile("t");
const NOW = new Date("2026-10-18T03:00:00Z");

// --- 1. his file names ---------------------------------------------------------------

check("his naming", packFileNames("Sam Example", "Software Engineer II (Backend)", "Mitti").resume === "Sam-Example-Software-Engineer-II-Backend-Mitti");
{
  const n = packFileNames("Sam Example", "Graduate Software Engineer", "RecordPoint");
  check("the resume, as his folders name it", n.resume === "Sam-Example-Graduate-Software-Engineer-RecordPoint", n.resume);
  check("the letter, as his folders name it", n.letter === "Sam-Example-Cover-Letter-Graduate-Software-Engineer-RecordPoint", n.letter);
}
check(
  "the words inside brackets are kept, their brackets are not",
  packFileNames("Sam Example", "Analyst (Risk) [Sydney]", "Acme").resume === "Sam-Example-Analyst-Risk-Sydney-Acme",
);
check(
  "an ampersand is kept as and",
  packFileNames("Sam Example", "Sales & Marketing Assistant", "Smith & Co").resume === "Sam-Example-Sales-and-Marketing-Assistant-Smith-and-Co",
);
check("a hyphen inside a word survives as the join", packFileNames("Sam Example", "Seasonal E-Commerce Assistant", "Zimmermann").resume === "Sam-Example-Seasonal-E-Commerce-Assistant-Zimmermann");
check(
  "a role keeps its small words and an acronym company keeps its capitals",
  packFileNames("Sam Example", "Software and Applications Programmer", "AI Talent").letter ===
    "Sam-Example-Cover-Letter-Software-and-Applications-Programmer-AI-Talent",
);
check("a legal form is not part of the company", packFileNames("Sam Example", "Analyst", "Mitti Pty Ltd").resume === "Sam-Example-Analyst-Mitti");
check("but a company made of one is not emptied", packFileNames("Sam Example", "Analyst", "Limited").resume === "Sam-Example-Analyst-Limited");
check("accents are dropped, not turned into breaks", packFileNames("Sam Example", "Analyst", "Zürich Insurance").resume === "Sam-Example-Analyst-Zurich-Insurance");
{
  const hostile = [
    packFileNames("Sam Example", "../../etc/passwd", "C:\\Windows\\System32"),
    packFileNames("Sam Example", "Role\u0000\nname", "a/b\\c"),
    packFileNames("Sam Example", "x".repeat(400), "y".repeat(400)),
    packFileNames("Sam Example", "word ".repeat(200), "word ".repeat(200)),
    packFileNames("", "", ""),
  ];
  const safe = hostile.every((n) => /^[A-Za-z0-9-]+$/.test(n.resume) && /^[A-Za-z0-9-]+$/.test(n.letter) && !n.resume.includes("--"));
  check("whatever the title says, a name is letters, digits and hyphens", safe, JSON.stringify(hostile.map((n) => n.resume)));
  check("and is bounded", hostile.every((n) => n.resume.length <= 150 && n.letter.length <= 150));
  check("an empty title and company leave no stray hyphen", packFileNames("Sam Example", "", "").resume === "Sam-Example");
}

// --- 2. the answers file -------------------------------------------------------------

const bank: ApplyAnswerBank = {
  slug: "t",
  domains: [],
  unmapped: [],
  answers: [
    { key: "full_name", label: "Full name", state: "answered", source: "source-of-truth", value: "Test Person" },
    { key: "email", label: "Email", state: "answered", source: "source-of-truth", value: "test.person@example.com" },
    { key: "work_rights", label: "Work rights", state: "answered", source: "source-of-truth", value: "Australian citizen", caution: "Never say a visa is needed.\nCheck the form's wording." },
    { key: "salary_expectation", label: "Salary expectation", state: "answered", source: "operator", value: "$95,000+ per annum (minimum). Supplied by Test Person 7 August 2026." },
    { key: "car_access", label: "Car access", state: "answered", source: "source-of-truth", value: "Yes" },
    { key: "drivers_licence", label: "Driver's licence", state: "unanswered", source: "source-of-truth", reason: "Left blank on a form rather than guessed." },
    { key: "salary_day_rate", label: "Day rate", state: "withheld", source: "operator", reason: "The file holds no figure on purpose.", hint: "Type it into Seeker." },
  ],
};
const INPUT = { company: "Acme", role: "Graduate Software Engineer", madeOn: "18 October 2026", applyUrl: "https://jobs.lever.co/acme/1/apply", bank, motivationLine: RECORDED_LINE };

function field(question: string, extra: Partial<PlannedField> = {}): PlannedField {
  return { question, input_type: "text", required: true, answer_key: null, ...extra };
}
function planOf(fields: PlannedField[], extra: Partial<ApplyPlan> = {}): ApplyPlan {
  return { job_id: "acme", slug: "t", form_url: "https://jobs.lever.co/acme/1/apply", source: "ats-page", fields, unresolved: [], generated_at: "2026-10-18T01:00:00Z", ...extra };
}
const planWith = (question: string, blocked_by: PlannedField["blocked_by"]): ApplyPlan => planOf([field(question, { blocked_by })]);

{
  const md = applicationAnswersMarkdown({ ...INPUT, plan: planWith("Why do you want to work for Acme?", "operator_only") });
  check("a motivation question is his to answer", /yours to answer/i.test(md));
  check("and shows his recorded line as his own words", md.includes(RECORDED_LINE) && /your own words/i.test(md));
  check("with the link and the day at the top", md.startsWith("# Acme - Graduate Software Engineer - application answers (18 October 2026)\n") && md.includes("Apply here: https://jobs.lever.co/acme/1/apply"));
}
{
  const none = applicationAnswersMarkdown({ ...INPUT, motivationLine: null, plan: planWith("Why do you want to work for Acme?", "operator_only") });
  check("with no recorded line it is still his to answer, and says nothing of why he wants it", /yours to answer/i.test(none) && !/words|motivation|want/i.test(none.replace(/Why do you want to work for Acme\?/, "")));
}
{
  const bundled = applicationAnswersMarkdown({ ...INPUT, plan: planWith("Why do you want to join us, and do you have any criminal convictions?", "operator_only") });
  check("a bundled question stays his, without his line beside it", /yours to answer/i.test(bundled) && !bundled.includes(RECORDED_LINE));
  const other = applicationAnswersMarkdown({ ...INPUT, plan: planWith("Tell us about a time you resolved a conflict", "operator_only") });
  check("so does an essay that is not that question", /yours to answer/i.test(other) && !other.includes(RECORDED_LINE));
  const wrongEmployer = applicationAnswersMarkdown({ ...INPUT, plan: planWith("Why do you want to work for Globex?", "operator_only") });
  check("and a question naming another employer", !wrongEmployer.includes(RECORDED_LINE));
}
{
  const plan = planOf([
    field("Full name", { answer_key: "full_name", value: "Test Person" }),
    field("Expected salary", { answer_key: "salary_expectation", value: "$80,000", salary_source: "advertised" }),
    field("Why do you want this role?", { blocked_by: "operator_only", value: "Written text.", written_by: "api-key:gpt-5.5" }),
    field("Do you hold a driver's licence?", { answer_key: "drivers_licence", blocked_by: "answer_unanswered" }),
    field("Day rate", { answer_key: "salary_day_rate", blocked_by: "answer_withheld" }),
    field("Preferred start", { blocked_by: "no_matching_option", options: ["Immediately", "In a month"] }),
    field("Do you have a pet?", { blocked_by: "no_matching_answer", required: false }),
    field("Declaration", { blocked_by: "operator_only" }),
    field("Resume/CV", { input_type: "attachment" }),
  ]);
  const md = applicationAnswersMarkdown({ ...INPUT, plan });
  check("a copied value is shown under the question", md.includes("- **Full name** (required): Test Person"));
  check("the pay's source is said beside a salary", md.includes("$80,000 (the advertised pay)"));
  check("an answer something wrote says who, and to read it", md.includes("written by api-key:gpt-5.5") && md.includes("Written text."));
  check("an unestablished answer quotes the record's own reason", md.includes("your record has not established this (Left blank on a form rather than guessed.)"));
  check("a withheld answer says so, with the hint", md.includes("holds this back on purpose (Type it into Seeker.)"));
  check("a question with no matching choice lists the choices", md.includes("the choices are Immediately; In a month"));
  check("an unmatched question says no answer matches, and is not marked required", md.includes("- **Do you have a pet?**: no recorded answer matches this question."));
  check("a declaration is his to answer", /\*\*Declaration\*\* \(required\): yours to answer\./.test(md));
  check("the upload is listed to attach, not as a gap", md.includes("## Files to attach\n- **Resume/CV** (required)") && !/Resume\/CV.*no answer/.test(md));
  check("the form's reading is dated", md.includes("The form was read from the employer's application page on 18 October 2026."));
  check("groups appear in a fixed order", md.indexOf("## Answered from your record") < md.indexOf("## Yours to answer") && md.indexOf("## Yours to answer") < md.indexOf("## Not answered, and why") && md.indexOf("## Not answered, and why") < md.indexOf("## Files to attach"));
}
{
  const sheet = applicationAnswersMarkdown({ ...INPUT, plan: null });
  check("with no form it is the answer sheet, with the link", sheet.includes("Apply here: https://jobs.lever.co/acme/1/apply") && sheet.includes("## Standard fields"));
  check("the standard fields come first, in the order forms ask them", sheet.indexOf("**Full name:**") < sheet.indexOf("**Email:**") && sheet.indexOf("**Email:**") < sheet.indexOf("**Work rights:**"));
  check("each answer carries the caution his record attaches", sheet.includes("- **Work rights:** Australian citizen\n  - Caution, from your record: Never say a visa is needed.; Check the form's wording."));
  check("provenance notes are not part of an answer", sheet.includes("**Salary expectation:** $95,000+ per annum (minimum)") && !sheet.includes("Supplied by"));
  check("other answers follow", sheet.indexOf("## Other recorded answers") > sheet.indexOf("## Standard fields") && sheet.includes("**Car access:** Yes"));
  check("what the record has not established is listed, with its reason", sheet.includes("**Driver's licence:** not established: Left blank on a form rather than guessed."));
  check("what it holds back on purpose says so", sheet.includes("**Day rate:** held back on purpose: The file holds no figure on purpose."));
  check("it says no reading of the form was available", /No current reading of this role's form was available/.test(sheet));
  check("and does not offer his line, because no question was asked", !sheet.includes(RECORDED_LINE));
  const closed = applicationAnswersMarkdown({ ...INPUT, plan: planOf([]) });
  check("a plan with no questions is not a form that asks nothing", closed === sheet);
  check("nor is a source that publishes none", applicationAnswersMarkdown({ ...INPUT, plan: planOf([field("Full name", { value: "Test Person" })], { source: "none" }) }) === sheet);
  check("with no link there is no link line", !applicationAnswersMarkdown({ ...INPUT, applyUrl: "", plan: null }).includes("Apply here"));
}

// --- 3. a role with everything landed ------------------------------------------------

const BODY = [
  "Graduate Software Engineer (Backend)",
  "Acme builds records software & more <b>tags</b>.\r\nWe are hiring graduates in Sydney.",
  "",
  "Responsibilities: build and test services; work with the platform team.",
  "Requirements: a degree in computer science; some Python; Kubernetes is a plus.",
].join("\n");

function draftFor(id: string, title: string, company: string): NotesDraft {
  return {
    id,
    company,
    job_title: title,
    standard: DOCUMENT_STANDARD,
    written_at: "2026-10-18T01:00:00Z",
    written_by: "api-key:gpt-5.5",
    researchable: true,
    summary: "A graduate engineering role at a records software company.",
    angle: "The employer builds records software, so tested, shipped software is useful to its platform team.",
    angle_fact_ids: [],
    facts: [],
    lead_with: ["block:work-harbourlinetax", "block:study-capstone"],
    gaps: ["Kubernetes is asked for and no block records it."],
    interview_prep: ["Be ready to explain how the 100% test coverage was reached."],
  };
}

/** Seconds after a fixed base, so file ages are decided here and not by how fast the disk is. */
const BASE = Date.parse("2026-10-18T00:00:00Z") / 1000;
async function setAge(path: string, seconds: number): Promise<void> {
  const t = new Date((BASE + seconds) * 1000);
  await utimes(path, t, t);
}

interface RoleOptions {
  title?: string;
  company?: string;
  notes?: boolean;
  evaluationDigest?: string | "none";
  letterPdf?: "fresh" | "stale" | "absent";
  resumePdf?: "fresh" | "stale" | "absent";
  letter?: boolean;
  plan?: ApplyPlan | null;
  adExtra?: Record<string, unknown>;
}

const PDF = (label: string): Buffer => Buffer.from(`%PDF-1.4\n% ${label}\n%%EOF\n`);

async function makeRole(id: string, options: RoleOptions = {}): Promise<{ digest: string | null }> {
  const title = options.title ?? "Graduate Software Engineer (Backend)";
  const company = options.company ?? "Acme Pty Ltd";
  for (const dir of ["raw", "jobs", "resumes", "cover-letters", "research-notes", "apply-plans"]) await mkdir(join(syncDir, dir), { recursive: true });

  await writeFile(
    join(syncDir, "raw", `${id}.json`),
    JSON.stringify({
      id,
      source: "employer",
      job_title: title,
      company,
      location: "Sydney NSW",
      url: `https://jobs.lever.co/acme/${id}`,
      body: BODY,
      body_hash: "h",
      scraped_at: "2026-10-17T00:00:00Z",
      ...(options.adExtra ?? {}),
    }),
    "utf8",
  );

  let digest: string | null = null;
  if (options.notes !== false) {
    const draft = draftFor(id, title, company);
    digest = notesDigest(draft);
    await writeFile(join(syncDir, "research-notes", `${id}.json`), JSON.stringify({ ...draft, digest }, null, 2), "utf8");
  }

  const pdfName = `Test-Person-${id}.pdf`;
  const evaluationDigest = options.evaluationDigest === "none" ? undefined : (options.evaluationDigest ?? digest ?? undefined);
  await writeFile(
    join(syncDir, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: title,
      company,
      url: `https://jobs.lever.co/acme/${id}`,
      date_found: "2026-10-17",
      fitness_score: 82,
      gap_analysis: "Kubernetes is not recorded.",
      talking_points: [],
      resume_path: pdfName,
      status: "New Match",
      source_of_truth_blocks: ["block:work-harbourlinetax"],
      scored_by: "api-key:gpt-4.1",
      resume_written_by: "api-key:gpt-5.5",
      ...(evaluationDigest === undefined ? {} : { research_digest: evaluationDigest, documents_standard: DOCUMENT_STANDARD }),
    }),
    "utf8",
  );

  const textPath = join(syncDir, "resumes", `${id}.txt`);
  await writeFile(textPath, `Test Person\nGraduate Software Engineer\n\nPROFESSIONAL SUMMARY\nBuilt and tested software for ${company}.\n`, "utf8");
  await setAge(textPath, 10);
  const resumePdf = options.resumePdf ?? "fresh";
  if (resumePdf !== "absent") {
    await writeFile(join(syncDir, "resumes", pdfName), PDF(`resume ${id}`));
    await setAge(join(syncDir, "resumes", pdfName), resumePdf === "fresh" ? 20 : 5);
  }

  if (options.letter !== false) {
    const letterPath = join(syncDir, "cover-letters", `${id}.json`);
    await writeFile(
      letterPath,
      JSON.stringify({
        id,
        sender: { name: "Test Person", contact: "Ashfield, NSW 2131 | test.person@example.com" },
        recipient: "Hiring Team",
        company,
        job_title: title,
        date: "18 October 2026",
        greeting: "Dear Hiring Team,",
        paragraphs: ["I am applying for the role.", "I built and tested software at Harbourline Tax."],
        sign_off: "Kind regards,",
        source_of_truth_blocks: ["block:work-harbourlinetax"],
        generated_at: "2026-10-18T01:00:00Z",
        template: "sans",
        written_by: "api-key:gpt-5.5",
        shape: "direct-match",
        sot_block_hashes: { "block:work-harbourlinetax": "abc" },
        ...(digest === null ? {} : { research_digest: digest, standard: DOCUMENT_STANDARD, employer_facts: [], close_fact_id: null }),
      }),
      "utf8",
    );
    await setAge(letterPath, 10);
    const letterPdf = options.letterPdf ?? "fresh";
    if (letterPdf !== "absent") {
      await writeFile(join(syncDir, "cover-letters", `${id}.pdf`), PDF(`letter ${id}`));
      await setAge(join(syncDir, "cover-letters", `${id}.pdf`), letterPdf === "fresh" ? 20 : 5);
    }
  }

  if (options.plan !== undefined && options.plan !== null) {
    await writeFile(join(syncDir, "apply-plans", `${id}.json`), JSON.stringify({ ...options.plan, job_id: id }), "utf8");
  }
  return { digest };
}

const packDir = (id: string): string => join(syncDir, APPLICATIONS_DIR, id);
const exists = async (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

// The dashboard's own files exist, and must come out of every run unchanged.
await mkdir(syncDir, { recursive: true });
await writeFile(join(syncDir, "status-overrides.json"), JSON.stringify({ elsewhere: { status: "Applied" } }), "utf8");
await writeFile(join(syncDir, "apply-answers.json"), JSON.stringify({ salary_expectation: { value: "$90,000", updated_at: "2026-10-01T00:00:00Z" } }), "utf8");
const operatorBefore = new Map<string, string>();
for (const name of ["status-overrides.json", "apply-answers.json"]) operatorBefore.set(name, await readFile(join(syncDir, name), "utf8"));

const form = planOf(
  [field("Full name", { answer_key: "full_name", value: "Test Person" }), field("Why do you want to work for Acme?", { blocked_by: "operator_only" })],
  { generated_at: "2026-10-16T01:00:00Z" },
);
const { digest } = await makeRole("acme", { plan: form });
const m = await assemblePack(profile, "acme", NOW);
const dir = packDir("acme");

check("seven files", m.files.length === 7, m.files.map((f) => f.name).join(", "));
check("in his order, by kind", m.files.map((f) => f.kind).join() === "jd,notes,resume-txt,resume-pdf,letter-json,letter-pdf,answers");
check("every file sits in the pack directory", m.files.every((f) => !f.name.includes("/") && !f.name.includes("\\") && !f.name.includes("..")));
check(
  "named as his folders name them",
  m.files.map((f) => f.name).join("|") ===
    [
      "JD.txt",
      "Research notes.md",
      "Test-Person-Graduate-Software-Engineer-Backend-Acme.txt",
      "Test-Person-Graduate-Software-Engineer-Backend-Acme.pdf",
      "Test-Person-Cover-Letter-Graduate-Software-Engineer-Backend-Acme.json",
      "Test-Person-Cover-Letter-Graduate-Software-Engineer-Backend-Acme.pdf",
      "Application answers.md",
    ].join("|"),
  m.files.map((f) => f.name).join("|"),
);
{
  const onDisk = (await readdir(dir)).sort();
  check("the directory holds exactly the listed files and the record", onDisk.join("|") === [...m.files.map((f) => f.name), PACK_FILE].sort().join("|"), onDisk.join("|"));
  check("each file's size is what is on disk", (await Promise.all(m.files.map(async (f) => (await stat(join(dir, f.name))).size === f.bytes))).every(Boolean));
  check("pack.json does not list itself", !m.files.some((f) => f.name === PACK_FILE));
  const recordAt = (await stat(join(dir, PACK_FILE))).mtimeMs;
  const latest = Math.max(...(await Promise.all(m.files.map(async (f) => (await stat(join(dir, f.name))).mtimeMs))));
  check("pack.json is written last", recordAt >= latest);
  check("no temporary file is left behind", !onDisk.some((n) => n.endsWith(".tmp")));
}

const jd = await readFile(join(dir, "JD.txt"), "utf8");
check("JD.txt is the ad body", jd.includes(BODY));
check(
  "under the title, the employer with its place, and the link",
  jd.startsWith("Graduate Software Engineer (Backend)\nAcme Pty Ltd - Sydney NSW\nhttps://jobs.lever.co/acme/acme\n\n"),
  JSON.stringify(jd.slice(0, 120)),
);
check("verbatim: the carriage return and the markup survive", jd.includes("& more <b>tags</b>.\r\nWe are hiring"));

{
  const notes = await loadResearchNotes(root.length > 0 ? syncDir : syncDir, "acme");
  const rendered = await readFile(join(dir, "Research notes.md"), "utf8");
  check("the notes are the landed notes, rendered", notes !== null && rendered.startsWith("# Acme Pty Ltd - Graduate Software Engineer (Backend) - research notes (18 October 2026)\n"));
  check("with the blocks named by their recorded role", rendered.includes("Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW (block:work-harbourlinetax)"));
  check("and the place to apply: the form's own address, when a form was read", rendered.includes("## How to apply\n- https://jobs.lever.co/acme/1/apply"));
  check(
    "exactly what the renderer makes of them",
    notes !== null &&
      rendered ===
        renderResearchNotes(notes, {
          otherRoles: [],
          blockRoles: new Map([
            ["block:work-harbourlinetax", "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW"],
            ["block:study-capstone", "UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)"],
          ]),
          applyAt: "https://jobs.lever.co/acme/1/apply",
        }),
  );
}

const resumeName = "Test-Person-Graduate-Software-Engineer-Backend-Acme";
check("the resume text is copied byte for byte", (await readFile(join(dir, `${resumeName}.txt`))).equals(await readFile(join(syncDir, "resumes", "acme.txt"))));
check("so is its PDF, from the name the evaluation recorded", (await readFile(join(dir, `${resumeName}.pdf`))).equals(await readFile(join(syncDir, "resumes", "Test-Person-acme.pdf"))));
check("and the letter's PDF", (await readFile(join(dir, `${resumeName.replace("Test-Person-", "Test-Person-Cover-Letter-")}.pdf`))).equals(await readFile(join(syncDir, "cover-letters", "acme.pdf"))));

const letterName = "Test-Person-Cover-Letter-Graduate-Software-Engineer-Backend-Acme";
{
  const letter = JSON.parse(await readFile(join(dir, `${letterName}.json`), "utf8")) as Record<string, unknown>;
  check(
    "the letter is in his shape, his keys in his order",
    Object.keys(letter).join() === "sender,recipient,company,job_title,date,greeting,paragraphs,sign_off,source_of_truth_blocks,template",
    Object.keys(letter).join(),
  );
  check("and says nothing the pipeline keeps for itself", !("research_digest" in letter) && !("employer_facts" in letter) && !("written_by" in letter) && !("sot_block_hashes" in letter));
  check("the generated text, when he has edited nothing", (letter.paragraphs as string[])[0] === "I am applying for the role." && letter.sign_off === "Kind regards,");
}

check("the answers file is the form's questions", (await readFile(join(dir, "Application answers.md"), "utf8")).includes("- **Full name** (required): Test Person"));
check("with his recorded line beside the why-this-role question", (await readFile(join(dir, "Application answers.md"), "utf8")).includes(RECORDED_LINE));
check("and the form's own link at the top", (await readFile(join(dir, "Application answers.md"), "utf8")).includes("Apply here: https://jobs.lever.co/acme/1/apply"));

check(
  "the record says what it was made from",
  m.id === "acme" && m.company === "Acme Pty Ltd" && m.role === "Graduate Software Engineer (Backend)" && m.made_at === NOW.toISOString() && m.research_digest === digest && m.apply_url === "https://jobs.lever.co/acme/1/apply",
);
check("and who wrote the documents, once each", m.made_by === "api-key:gpt-5.5", m.made_by);
{
  const read = await readPack(syncDir, "acme");
  check("readPack returns the record", JSON.stringify(read) === JSON.stringify(m));
}

// --- 4. his edits, and nothing of the dashboard's touched -----------------------------

{
  await writeFile(
    join(syncDir, "cover-letter-edits.json"),
    JSON.stringify({ acme: { paragraphs: ["His own first paragraph.", "His own second."], greeting: "Dear Ana," } }),
    "utf8",
  );
  operatorBefore.set("cover-letter-edits.json", await readFile(join(syncDir, "cover-letter-edits.json"), "utf8"));
  const edited = await assemblePack(profile, "acme", new Date(NOW.getTime() + 60_000));
  const letter = JSON.parse(await readFile(join(dir, `${letterName}.json`), "utf8")) as { paragraphs: string[]; greeting: string };
  check("his edits win in the letter", letter.paragraphs.join("|") === "His own first paragraph.|His own second." && letter.greeting === "Dear Ana,");
  check("a remade pack carries the new time", edited.made_at === new Date(NOW.getTime() + 60_000).toISOString());
  const after = new Map<string, string>();
  for (const name of operatorBefore.keys()) after.set(name, await readFile(join(syncDir, name), "utf8"));
  check("no dashboard-owned file was written", [...operatorBefore].every(([name, text]) => after.get(name) === text));
  await rm(join(syncDir, "cover-letter-edits.json"));
  operatorBefore.delete("cover-letter-edits.json");
}
{
  await writeFile(join(syncDir, "cover-letter-edits.json"), "{ this is not json", "utf8");
  check("edits that will not read stop the pack rather than dropping his edits", await rejects(assemblePack(profile, "acme", NOW), /letter edits file is not readable/));
  await rm(join(syncDir, "cover-letter-edits.json"));
  // A read that fails for a reason other than the file being absent: here the
  // path is a directory. Only ENOENT is "he has edited nothing".
  await mkdir(join(syncDir, "cover-letter-edits.json"));
  check("nor does an edits file that cannot be opened read as none", await rejects(assemblePack(profile, "acme", NOW), /letter edits file could not be read/));
  await rm(join(syncDir, "cover-letter-edits.json"), { recursive: true });
}

// --- 5. what a pack needs, and what it does not --------------------------------------

{
  await makeRole("nopdf", { letterPdf: "absent" });
  const p = await assemblePack(profile, "nopdf", NOW);
  check("the letter PDF is optional: six files, no letter PDF listed", p.files.length === 6 && !p.files.some((f) => f.kind === "letter-pdf"), p.files.map((f) => f.kind).join());
  check("and pack.json is still written", (await readPack(syncDir, "nopdf"))?.files.length === 6);
  check("with no form read, the link is the listing's", p.apply_url === "https://jobs.lever.co/acme/nopdf");
}
{
  await makeRole("stalepdf", { letterPdf: "stale" });
  const p = await assemblePack(profile, "stalepdf", NOW);
  check("a letter PDF older than the letter is left out, not copied", !p.files.some((f) => f.kind === "letter-pdf") && !(await readdir(packDir("stalepdf"))).some((n) => n.endsWith("Acme.pdf") && n.includes("Cover-Letter")));
}
{
  await makeRole("editedpdf", {});
  await writeFile(join(syncDir, "cover-letter-edits.json"), JSON.stringify({ editedpdf: { greeting: "Dear Sam,", updated_at: new Date((BASE + 100) * 1000).toISOString() } }), "utf8");
  const p = await assemblePack(profile, "editedpdf", NOW);
  check("nor one older than an edit made to the letter since", !p.files.some((f) => f.kind === "letter-pdf"));
  await rm(join(syncDir, "cover-letter-edits.json"));
}
for (const [what, id, options, pattern] of [
  ["no resume PDF", "noresumepdf", { resumePdf: "absent" } as RoleOptions, /resume PDF .* is not on disk/],
  ["a resume PDF older than its text", "staleresume", { resumePdf: "stale" } as RoleOptions, /older than its text/],
  ["no letter", "noletter", { letter: false } as RoleOptions, /no readable letter/],
  ["documents written from other notes", "othernotes", { evaluationDigest: "0000000000000000" } as RoleOptions, /not written from the research notes on file/],
  ["documents written before the notes", "oldstyle", { evaluationDigest: "none" } as RoleOptions, /not written from the research notes on file/],
] as const) {
  await makeRole(id, options);
  check(`${what}: the pack is refused by name`, await rejects(assemblePack(profile, id, NOW), pattern));
  check(`${what}: and no pack.json exists`, (await readPack(syncDir, id)) === null && !(await exists(join(packDir(id), PACK_FILE))));
  check(`${what}: nor any other file of it`, !(await exists(packDir(id))));
}
check("a role with no evaluation is refused", await rejects(assemblePack(profile, "nothing-here", NOW), /no evaluation on disk/));
check("an id that is not a job id is refused before any path is built", await rejects(assemblePack(profile, "../acme", NOW), /not a job id/));
{
  await makeRole("noresearch", { notes: false });
  const p = await assemblePack(profile, "noresearch", NOW);
  check("documents written without research make a pack without notes", p.research_digest === null && !p.files.some((f) => f.kind === "notes") && p.files.length === 6);
  check("and no stand-in notes file", !(await exists(join(packDir("noresearch"), "Research notes.md"))));
}
{
  await makeRole("lostnotes", { notes: false, evaluationDigest: "1111111111111111" });
  check("documents that say they came from notes that are gone are refused", await rejects(assemblePack(profile, "lostnotes", NOW), /there are none on file/));
}

// --- 6. the form's reading is used only while it is recent ----------------------------

{
  const old = planOf([field("Full name", { answer_key: "full_name", value: "Test Person" })], { generated_at: "2026-09-18T01:00:00Z" });
  await makeRole("oldform", { plan: old });
  await assemblePack(profile, "oldform", NOW);
  const md = await readFile(join(packDir("oldform"), "Application answers.md"), "utf8");
  check("a form read a month ago is not used: the answer sheet", /No current reading of this role's form was available/.test(md) && !md.includes("The form was read"));
  const recent = planOf([field("Full name", { answer_key: "full_name", value: "Test Person" })], { generated_at: "2026-10-10T01:00:00Z" });
  await makeRole("newform", { plan: recent });
  await assemblePack(profile, "newform", NOW);
  check("one read eight days ago is", (await readFile(join(packDir("newform"), "Application answers.md"), "utf8")).includes("The form was read"));
  await writeFile(join(syncDir, "apply-plans", "brokenform.json"), "{ not json", "utf8");
  await makeRole("brokenform");
  await writeFile(join(syncDir, "apply-plans", "brokenform.json"), "{ not json", "utf8");
  await assemblePack(profile, "brokenform", NOW);
  check("a plan that will not read is simply not used", /No current reading/.test(await readFile(join(packDir("brokenform"), "Application answers.md"), "utf8")));
}
{
  await makeRole("mailto", { adExtra: { url: "pasted:abcd1234", apply_url: "mailto:jobs@acme.example" } });
  const p = await assemblePack(profile, "mailto", NOW);
  check("a mailto: application is kept as the link", p.apply_url === "mailto:jobs@acme.example");
  const jdText = await readFile(join(packDir("mailto"), "JD.txt"), "utf8");
  check("and a pasted ad's placeholder address is not written as a link", !jdText.includes("pasted:") && jdText.includes("Apply: mailto:jobs@acme.example"));
  await makeRole("pasted", { adExtra: { url: "pasted:abcd1234" } });
  check("with nothing to apply at, the record says so with an empty link", (await assemblePack(profile, "pasted", NOW)).apply_url === "");
}

// --- 7. a remake overwrites in place and the pack stays standing -----------------------

{
  await makeRole("remake", {});
  const first = await assemblePack(profile, "remake", NOW);
  await writeFile(join(packDir("remake"), "stray.txt"), "left by hand", "utf8");
  // The role is re-titled; the resume's name changes with it.
  await makeRole("remake", { title: "Graduate Developer" });
  const second = await assemblePack(profile, "remake", new Date(NOW.getTime() + 3_600_000));
  const names = (await readdir(packDir("remake"))).sort();
  check("the new record lists new names", second.files[2]?.name === "Test-Person-Graduate-Developer-Acme.txt", second.files[2]?.name);
  check("files the new record does not list are removed, the old names included", !names.includes("stray.txt") && !names.includes(first.files[2]?.name ?? "") && names.join("|") === [...second.files.map((f) => f.name), PACK_FILE].sort().join("|"), names.join("|"));
  const before = await readFile(join(packDir("remake"), PACK_FILE), "utf8");
  await rm(join(syncDir, "resumes", "Test-Person-remake.pdf"));
  check("a remake that cannot be completed is refused", await rejects(assemblePack(profile, "remake", new Date(NOW.getTime() + 7_200_000)), /not on disk/));
  check("and leaves the earlier pack, record and files, standing", (await readFile(join(packDir("remake"), PACK_FILE), "utf8")) === before && (await exists(join(packDir("remake"), "Test-Person-Graduate-Developer-Acme.txt"))));
}

// --- 8. reading a record -------------------------------------------------------------

{
  check("no pack is null", (await readPack(syncDir, "never-made")) === null);
  check("an unsafe id is null, not a path", (await readPack(syncDir, "../acme")) === null);
  await mkdir(packDir("broken"), { recursive: true });
  await writeFile(join(packDir("broken"), PACK_FILE), "{ not json", "utf8");
  check("a record that will not parse is thrown, never read as no pack", await rejects(readPack(syncDir, "broken"), /could not be read/));
  await writeFile(join(packDir("broken"), PACK_FILE), JSON.stringify({ ...m, id: "someone-else" }), "utf8");
  check("a record for another role is thrown", await rejects(readPack(syncDir, "broken"), /not a pack record for that role/));
  await writeFile(join(packDir("broken"), PACK_FILE), JSON.stringify({ ...m, id: "broken", files: [{ name: "../jobs/acme.json", kind: "jd", bytes: 1 }] }), "utf8");
  check("a record naming a file outside its directory is thrown", await rejects(readPack(syncDir, "broken"), /not a pack record/));
  const good: PackManifest = { ...m, id: "broken" };
  check("coercePack accepts a record this module wrote", coercePack(JSON.parse(JSON.stringify(good))) !== null);
  check("and refuses a bad kind, a bad time and a negative size", coercePack({ ...good, files: [{ name: "a.txt", kind: "other", bytes: 1 }] }) === null && coercePack({ ...good, made_at: "yesterday" }) === null && coercePack({ ...good, files: [{ name: "a.txt", kind: "jd", bytes: -1 }] }) === null);
  check("and a record that lists the record", coercePack({ ...good, files: [{ name: PACK_FILE, kind: "jd", bytes: 1 }] }) === null);
}

await rm(root, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
