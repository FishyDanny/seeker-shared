// Turn a resume somebody uploaded into DRAFT achievement blocks, and write
// nothing.
//
// ## What this is, and the rule it reverses
//
// CLAUDE.md says of `api-key` mode: "an unattended host may call a provider for
// step 9. **That is the only step a key is used for.** It writes no score, no
// resume and no letter." This is a second step that uses the key, and that is a
// deliberate reversal recorded here and in CLAUDE.md rather than a gap somebody
// found.
//
// The rule's own justification survives it exactly. This writes no score, no
// resume and no letter. What it writes is nothing at all: it prints drafts to
// stdout, and `appendBlocks` in the server remains the only thing in this
// repository that can add to a USER.md. That separation is the same one
// `POST /api/evaluations` has from `sync/<slug>/jobs/` -- the write path is the
// safety argument and must not be shortened.
//
// ## Why this is not guardrail 1 being broken
//
// Guardrail 1 forbids writing about an achievement that is not in a verified
// USER.md block. It is about generating documents FROM the Source of Truth. This
// runs in the other direction: the person's own resume, which they wrote and
// uploaded, is being transcribed INTO the file that will then be the source. The
// model is a typist here, not an author.
//
// That distinction is only real if two things hold, and both are enforced:
//
//   1. **Every draft quotes the resume lines it was built from**, verbatim, and
//      those quotes are shown beside the draft. This is the same device
//      `email-scan.ts` uses and for the same reason: a wrong transcription is
//      invisible in isolation and obvious next to its source.
//   2. **Nothing the resume does not state becomes a number.** Anything the
//      model would have to supply is `[PLACEHOLDER]`, which is already this
//      file format's word for "not settled" and which `readiness.ts` reports as
//      a blocker. A thin resume must produce a visible gap, never a plausible
//      figure.
//
// The second is the one that matters most, and the reason is worth stating
// plainly: `validate.ts` enforces guardrail 5 by checking every number in a
// generated resume against USER.md. So a metric invented here and appended
// would be *verified by construction* from then on, permanently, and no check
// in this repository could ever see it again. An invented number is more
// dangerous entering this file than it is anywhere else in the pipeline.
//
// ## Usage
//
//   npm run draft-blocks -- --profile danny --from resume.pdf
//
// Prints one JSON line: { ok, drafts: [...] } or { ok: false, problem, detail }.

import { recordUsage, setUsageContext, type ReportedUsage } from "./ai/usage.js";
import { modelRoute, NO_ROUTE_DETAIL } from "./model-route.js";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { spawn } from "node:child_process";
import { PROFILES_DIR } from "./paths.js";
import { loadEnv, requireEnv } from "./env.js";

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const MODEL = process.env.OPENAI_MODEL ?? "gpt-4o-mini";

/** Resumes are short. This is a whole document with room to spare. */
const MAX_CHARS = 40_000;

export interface DraftBlock {
  /** The suggested id, prefix and all. Editable before anything is appended. */
  id: string;
  /** The block body as it would be appended, heading included. */
  markdown: string;
  /**
   * The resume lines this was built from, verbatim.
   *
   * Load-bearing rather than decoration, exactly as in `email-scan.ts`. A
   * transcription error is invisible on its own and obvious beside its source,
   * and this is the only thing that lets somebody check a draft in a glance
   * rather than by re-reading their own resume.
   */
  evidence: string[];
  /** Bracketed placeholders left in the draft, so the caller can name them. */
  placeholders: string[];
}

const SYSTEM = [
  "You transcribe one person's own resume into achievement blocks for their Source of Truth file.",
  "You are a typist, not an author. Every fact you write must be stated in the resume text you are given.",
  "",
  "Reply with JSON only: {\"blocks\": [{\"id\": ..., \"markdown\": ..., \"evidence\": [...]}]}",
  "",
  "Each block's markdown MUST start with a heading naming its id on its own line:",
  "  ### block:work-junior-designer-brightline",
  "Build the id from the role and the organisation, lower case, words joined by hyphens.",
  "It has to be specific: every block in this file has a different id, and it is what a",
  "resume bullet cites as its evidence. Never write a placeholder word like -something.",
  "then a BULLETED line for each of these, one per line, omitting any the resume does not support.",
  "Every field line MUST begin with \"- \". A line without the dash is not read at all:",
  "  - Role: <the exact job title as written>",
  "  - Course: <the exact course name, for university work only>",
  "  - Organisation: <employer, university or society as written>",
  "  - Timeframe: <as written>",
  "  - Section: <one of experience, projects, leadership, education — see below, never a placeholder>",
  "  - Narrative: <one or two sentences on ONE line, reusing the resume's own wording. NO pronouns — write 'Ran the campaign', never 'He ran' or 'She ran'. The resume does not say who this person is.>",
  "  - Metrics (VERIFIED): <every figure, semicolon separated, on ONE line, each WITH the",
  "    words saying what it counts>",
  "    Copy those words from the resume: \"40 assets a month\", never \"40\". A bare number is",
  "    discarded, because a figure with nothing attached to it can later be used to back any",
  "    claim that happens to contain the same digits.",
  "  - Tools: <technologies named, comma separated>",
  "",
  "The id prefix is load-bearing and states what kind of evidence this is:",
  "  block:work-*           paid employment",
  "  block:extracurricular-* unpaid or student-society work",
  "  block:study-*          university coursework",
  "Choose the prefix from what the resume says. If the resume does not make it clear",
  "whether something was paid, use block:work- ONLY when it names an employer and a job",
  "title; otherwise use block:extracurricular-.",
  "",
  "The prefix decides which Section values are allowed, and getting this wrong claims",
  "coursework or volunteering was a job:",
  "  block:work-*            Section: experience",
  "  block:study-*           Section: projects   (or education)",
  "  block:extracurricular-* Section: leadership (or projects)",
  "ALWAYS write a Section line. A block without one is skipped entirely rather than",
  "treated as incomplete, so a placeholder there produces an entry that can never be used.",
  "",
  "RULES YOU MAY NOT BREAK:",
  "1. Never write a number that is not in the resume text. Not rounded, not estimated,",
  "   not inferred from a date range. If a figure would be useful and the resume does not",
  "   give it, omit the Metrics line entirely.",
  "2. Never write a fact the resume does not state. Where a field is needed and the resume",
  "   is silent, write exactly [PLACEHOLDER] as its value. A placeholder pauses an",
  "   application; a guess is a false statement to an employer.",
  "3. Never promote a title. 'Intern' stays 'Intern'. Never describe unpaid or university",
  "   work as employment.",
  "4. 'evidence' is an array of lines COPIED VERBATIM from the resume text that this block",
  "   was built from. Copy them character for character. Never paraphrase into evidence.",
  "5. Do not invent an achievement, a client, a scale, or an outcome.",
].join("\n");

interface ChatResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: ReportedUsage;
}

interface RawDraft {
  id?: unknown;
  markdown?: unknown;
  evidence?: unknown;
}

/**
 * Read an uploaded document as text.
 *
 * Mirrors `extractText` in server/src/uploads.ts, which is the copy the
 * dashboard renders from. Duplicated rather than shared for the reason
 * server/src/env.ts records about its own twin: the server and the pipeline do
 * not import each other. A failure is a named reason, never empty text -- "this
 * host has no PDF reader" and "this PDF is a scanned image" need different next
 * moves from the person, and neither of them is "your resume is blank".
 */
async function documentText(path: string): Promise<{ text: string | null; problem: string | null }> {
  const ext = extname(path).toLowerCase();
  if (ext === ".txt" || ext === ".md") {
    try {
      return { text: await readFile(path, "utf8"), problem: null };
    } catch (err) {
      return { text: null, problem: `could not be read (${String(err)})` };
    }
  }
  if (ext !== ".pdf") {
    return { text: null, problem: `${ext} is not a document this can read` };
  }

  return new Promise((resolve) => {
    const child = spawn("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"], {
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c: Buffer) => {
      out += c.toString();
    });
    child.stderr.on("data", (c: Buffer) => {
      err += c.toString();
    });
    child.on("error", () => {
      resolve({
        text: null,
        problem:
          "this machine has no PDF reader installed (pdftotext, from poppler-utils), so the " +
          "file could not be opened. That is about this machine, not about your resume.",
      });
    });
    child.on("close", (code) => {
      if (code !== 0) {
        resolve({ text: null, problem: `pdftotext exited ${String(code)}: ${err.slice(0, 200)}` });
        return;
      }
      if (out.trim() === "") {
        resolve({
          text: null,
          problem:
            "no text came out of that PDF. It is most likely a scan or an export made of " +
            "images, which has no text in it to read.",
        });
        return;
      }
      resolve({ text: out, problem: null });
    });
  });
}

/**
 * Put a draft into the shape the rest of the pipeline can actually read.
 *
 * Structure only. Nothing here touches a word of what was written about the
 * person -- that is theirs to read and approve, and rewriting it would be the
 * prose-editing this repository refuses everywhere else. What it fixes is the
 * shape of the fields around it, which is not a claim about anybody.
 *
 * Every one of these was a real defect in a live run, and none of them fails
 * loudly:
 *
 *   - **Several `Metrics:` lines, none marked.** `readiness.ts` treats an
 *     unmarked figures line as a blocker, so every drafted block landed and
 *     immediately produced one. Merged into a single `Metrics (VERIFIED):`.
 *   - **`Section: [PLACEHOLDER]`.** A block with no section is SKIPPED
 *     entirely rather than treated as incomplete, so a placeholder there is an
 *     entry nothing will ever use. The id prefix already decides which
 *     sections are legal under guardrail 8, so it is derived rather than left
 *     unusable -- and derived narrowly: `work` means employment, and the two
 *     that are not employment get the heading their prefix permits.
 *
 * A prompt asks; this decides. The prompt still asks, because a model that
 * gets it right needs no repair and the instruction costs nothing.
 */
/**
 * Words that mean "put the real thing here", which a model sometimes does not.
 *
 * The prompt has to show the shape of an id, and whatever it shows can be copied
 * verbatim -- the live install returned `block:work-something` and
 * `block:study-something` in one reply, which is the prompt's own example twice.
 * Two blocks then share an id, and since an id is what every document cites as
 * its evidence, `appendBlocks` refuses the second with "already in this file" and
 * the person is told their entry is a duplicate of something they never added.
 */
const GENERIC_ID_TAIL = /^(?:something|somewhere|name|role|title|job|thing|x|placeholder)$/i;

/**
 * Turn a heading and the block's own Role/Organisation lines into a specific id.
 *
 * Deterministic, and built only from words already copied verbatim out of the
 * resume, so it asserts nothing new. The prefix is never touched: it states what
 * kind of evidence this is, is chosen from the resume, and decides which heading
 * a resume may render the block under.
 */
function specificId(id: string, body: string): string {
  const m = id.match(/^(block:(?:work|study|extracurricular)-)(.*)$/i);
  if (m?.[1] === undefined || m[2] === undefined) return id;
  if (!GENERIC_ID_TAIL.test(m[2])) return id;

  const field = (key: string): string => {
    const hit = body.match(new RegExp(`^\\s*(?:[-*]\\s*)?${key}\\s*:\\s*(.+)$`, "im"));
    const value = hit?.[1]?.trim() ?? "";
    return /^\[[A-Z0-9_]+\]$/.test(value) ? "" : value;
  };
  const words = `${field("Role") || field("Course")} ${field("Organisation")}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Nothing to build one from. Left exactly as it came rather than invented, and
  // the duplicate check downstream is then the thing that catches it.
  return words === "" ? id : `${m[1]}${words}`;
}

export function normaliseDraft(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const metrics: string[] = [];
  const kept: string[] = [];
  let id = "";

  for (const line of lines) {
    const heading = line.match(/^#{1,3}\s+(block:[a-z0-9-]+)\s*$/i);
    if (heading?.[1] !== undefined) {
      id = specificId(heading[1].toLowerCase(), markdown);
      kept.push(`### ${id}`);
      continue;
    }
    // The bullet is optional HERE and mandatory in the output, which is the
    // trap this file has now fallen into twice. The prompt requires "- " on
    // every field line, so real drafts arrive bulleted -- and a matcher without
    // `[-*]?` sees none of them. Everything downstream of this line then does
    // nothing at all on live input while passing every test written against the
    // unbulleted form: the merge of repeated Metrics lines, the placeholder
    // drop, and the bare-figure drop below.
    const metric = line.match(
      /^\s*(?:[-*]\s*)?Metrics(?:\s*\(VERIFIED\))?\s*:\s*(.+)$/i,
    );
    if (metric?.[1] !== undefined) {
      metrics.push(metric[1].trim());
      continue;
    }
    kept.push(line);
  }

  /**
   * Fields that may legitimately not exist.
   *
   * A placeholder on one of these says "the resume gave no figures for this
   * job", which is ordinary. A placeholder on Role or Timeframe says something
   * is genuinely missing, and those stay so the person can see and settle them.
   */
  const OPTIONAL = /^\s*(?:[-*]\s*)?(?:Metrics(?:\s*\(VERIFIED\))?|Tools)\s*:\s*\[[A-Z0-9_]+\]\s*$/i;

  /**
   * A field line, with or without the bullet it needs.
   *
   * `field()` in scoring/profile-index.ts requires `- ` before the key and
   * every real profile writes it that way. A drafted entry without it lands in
   * the file, is counted as available by `readiness.ts` -- which only looks for
   * placeholders -- and is then read by the scorer as a block with no role, no
   * section and no metrics.
   *
   * What that produces is not an error. It is a talking point with an empty
   * pitch, which `validate.ts` rejects, which stops the whole nightly run with
   * a guardrail violation that is not one. Every entry drafted from a resume
   * had this until it was found by running the journey end to end.
   */
  const FIELD = /^(\s*)(?:[-*]\s*)?((?:Role|Course|Organisation|Timeframe|Section|Narrative|Metrics|Tools)[^:]*:)/i;

  const out = kept
    .filter((line) => !OPTIONAL.test(line))
    .map((line) => line.replace(FIELD, "$1- $2"))
    .map((line) => {
    const section = line.match(/^(\s*(?:[-*]\s*)?Section\s*:\s*)(.+)$/i);
    if (section?.[2] === undefined) return line;
    const value = section[2].trim();
    if (!/^\[[A-Z0-9_]+\]$/.test(value)) return line;
    // Derived from the prefix, which is the only thing that actually decides
    // which heading this may render under.
    const derived = id.startsWith("block:work-")
      ? "experience"
      : id.startsWith("block:study-")
        ? "projects"
        : "leadership";
    return `${section[1]}${derived}`;
  });

  // A figure the resume never gave is not a gap to fill, it is a job that had
  // no number attached -- which is ordinary and is exactly what the guidance
  // tells people to record honestly. Left as `Metrics (VERIFIED): [PLACEHOLDER]`
  // it marks the whole entry unready, and `readiness.ts` then reports a blocker
  // for something that is not wrong.
  const real = metrics
    // A comma directly before a digit is a thousands separator, not a
    // separator between metrics. Splitting on every comma turned
    // "18,000 subscribers" into "18" and "000 subscribers" -- inventing a
    // figure that was never in anybody's resume, in the one function that
    // must not.
    .flatMap((m) => m.split(/;|,(?!\d)/))
    .map((m) => m.trim())
    .filter((m) => m !== "" && !/^\[[A-Z0-9_]+\]$/.test(m))
    // A figure with no words attached is dropped.
    //
    // The prompt asked for "every figure the resume states, comma separated",
    // and on a real resume that produced `40, five days, two` from "40 assets a
    // month" and "turnaround from five days to two". Those are not metrics; they
    // are the digits out of metrics, and they are worse than nothing here.
    //
    // `validate.ts` enforces guardrail 5 by checking that every number in a
    // generated resume appears in USER.md, and `extractNumbers` compares bare
    // numeric tokens. So a lone `40` in this file silently permits "40%",
    // "40 clients" and "$40k" in any document written afterwards -- the unit and
    // the noun are precisely what that check cannot see, and precisely what was
    // being thrown away. CLAUDE.md already says an invented number is more
    // dangerous entering this file than anywhere else in the pipeline; a figure
    // stripped of what it counts is the same hazard arriving by accident.
    //
    // Dropped rather than repaired, in the direction that only ever removes a
    // claim. The person sees the draft before it is added, so a metric missing
    // from it is visible; a metric that means nothing is not.
    // Digits with no words. NOT "must contain a digit": a metric stated in
    // words -- "turnaround from five days to two" -- carries its own meaning
    // and none of the hazard, and requiring a digit threw it away.
    .filter((m) => !(/\d/.test(m) && !/[A-Za-z]/.test(m)));
  if (real.length > 0) {
    out.push(`- Metrics (VERIFIED): ${real.join("; ")}`);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}
/** The `- Label: value` line of a draft, or empty. `label` is a regex source. */
function fieldOf(markdown: string, label: string): string {
  const m = markdown.match(new RegExp(`^\\s*-\\s*${label}\\s*:\\s*(.+)$`, "im"));
  return m ? m[1].trim() : "";
}

/**
 * One block per role, however the model split it.
 *
 * Asked for one block per job, the router's models routinely returned one per
 * bullet -- `work-x-y` and `work-x-y-2` with the same role, organisation and
 * dates, each carrying one metric. Added as shown, that is the same employment
 * entry twice on a resume. Drafts whose Role, Organisation and Timeframe lines
 * match are folded into the first: its Narrative and Metrics lines take the
 * others' sentences and figures, its evidence takes theirs, and the duplicate
 * ids are gone. Nothing is composed here -- every sentence and figure was
 * already in one of the drafts.
 */
function mergeSameRole(drafts: DraftBlock[]): DraftBlock[] {
  const out: DraftBlock[] = [];
  const byKey = new Map<string, DraftBlock>();
  for (const draft of drafts) {
    const role = fieldOf(draft.markdown, "Role");
    const org = fieldOf(draft.markdown, "Organisation");
    const when = fieldOf(draft.markdown, "Timeframe");
    const key = role && org ? `${role.toLowerCase()}|${org.toLowerCase()}|${when.toLowerCase()}` : "";
    const first = key === "" ? undefined : byKey.get(key);
    if (first === undefined) {
      if (key !== "") byKey.set(key, draft);
      out.push(draft);
      continue;
    }
    const extraNarrative = fieldOf(draft.markdown, "Narrative");
    const extraMetrics = fieldOf(draft.markdown, "Metrics(?:\s*\(VERIFIED\))?");
    first.markdown = first.markdown
      .split(/\r?\n/)
      .map((line) => {
        if (extraNarrative && /^\s*-\s*Narrative\s*:/i.test(line) && !line.includes(extraNarrative)) {
          return `${line.trimEnd()} ${extraNarrative}`;
        }
        if (extraMetrics && /^\s*-\s*Metrics(?:\s*\(VERIFIED\))?\s*:/i.test(line) && !line.includes(extraMetrics)) {
          return `${line.trimEnd()}; ${extraMetrics}`;
        }
        return line;
      })
      .join("\n");
    for (const line of draft.evidence) if (!first.evidence.includes(line)) first.evidence.push(line);
    first.placeholders = placeholdersIn(first.markdown);
  }
  return out;
}

/** Every bracketed placeholder in a piece of markdown. */
function placeholdersIn(text: string): string[] {
  return Array.from(new Set(text.match(/\[[A-Z0-9_]+\]/g) ?? []));
}

/**
 * Drop any evidence line that is not actually in the resume.
 *
 * The prompt says to copy verbatim. This checks it, because the evidence is the
 * whole mechanism by which somebody can trust a draft at a glance, and a
 * paraphrase presented as a quote is worse than no quote at all -- it reads as
 * confirmation while being the model's own sentence.
 */
function verbatimOnly(evidence: string[], source: string): string[] {
  const haystack = source.replace(/\s+/g, " ");
  return evidence.filter((line) => {
    const needle = line.trim().replace(/\s+/g, " ");
    return needle.length > 0 && haystack.includes(needle);
  });
}

export async function draftBlocks(
  apiKey: string,
  resumeText: string,
): Promise<{ ok: boolean; drafts?: DraftBlock[]; problem?: string; detail?: string }> {
  // A key wins where there is one; otherwise whatever this host has been
  // pointed at, and nothing if it has been pointed at nothing. See
  // model-route.ts for why this step is one of the two that may be routed at
  // all: it asks for labelled lines copied out of a document, not for prose.
  const route = apiKey.trim() === "" ? modelRoute(MODEL) : {
    url: OPENAI_URL,
    apiKey,
    model: MODEL,
    kind: "api-key" as const,
  };
  if (route === null) {
    return { ok: false, problem: "no_key", detail: NO_ROUTE_DETAIL };
  }

  let response: Response;
  try {
    response = await fetch(route.url, {
      method: "POST",
      signal: AbortSignal.timeout(180_000),
      headers: {
        "content-type": "application/json",
        // Omitted rather than sent empty. A local router with no auth answers
        // either way; one that checks would refuse a blank bearer with a
        // message about a bad key, which is a confusing thing to read on a host
        // that never had one.
        ...(route.apiKey === "" ? {} : { authorization: `Bearer ${route.apiKey}` }),
      },
      body: JSON.stringify({
        model: route.model,
        // Explicit, because the local router streams by default and a stream
        // parsed as one JSON body yields nothing at all.
        stream: false,
        temperature: 0,
        max_tokens: 4000,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: resumeText.slice(0, MAX_CHARS) },
        ],
      }),
    });
  } catch (err: unknown) {
    return { ok: false, problem: "request_failed", detail: String(err).slice(0, 200) };
  }

  if (!response.ok) {
    const body = await response.text();
    return {
      ok: false,
      problem: response.status === 401 ? "bad_key" : "provider_error",
      detail: `HTTP ${response.status}: ${body.slice(0, 200)}`,
    };
  }

  let parsed: ChatResponse;
  try {
    parsed = (await response.json()) as ChatResponse;
  } catch (err: unknown) {
    return { ok: false, problem: "unparseable", detail: String(err).slice(0, 200) };
  }

  const content = parsed.choices?.[0]?.message?.content;
  // Metered like every other call on the shared key: see ai/usage.ts.
  await recordUsage(route, parsed.usage, typeof content === "string" && content.trim() !== "");
  if (typeof content !== "string") {
    return { ok: false, problem: "empty_reply", detail: "the provider returned no content" };
  }

  let payload: { blocks?: unknown };
  try {
    payload = JSON.parse(content) as { blocks?: unknown };
  } catch (err: unknown) {
    return { ok: false, problem: "unparseable", detail: String(err).slice(0, 200) };
  }

  if (!Array.isArray(payload.blocks)) {
    return { ok: false, problem: "unparseable", detail: "no blocks array in the reply" };
  }

  const drafts: DraftBlock[] = [];
  for (const raw of payload.blocks as RawDraft[]) {
    if (typeof raw.markdown !== "string" || typeof raw.id !== "string") continue;
    // The heading is what makes a block a block -- `blockIds` in the server and
    // `parseBlocks` in sot.ts both read only that. A draft without one would be
    // refused by `appendBlocks` anyway; dropping it here means the person is
    // never shown something that cannot be added.
    if (!/^#{1,3}\s+block:[a-z0-9-]+\s*$/im.test(raw.markdown)) continue;
    const evidence = Array.isArray(raw.evidence)
      ? raw.evidence.filter((e): e is string => typeof e === "string")
      : [];
    const markdown = normaliseDraft(raw.markdown.trim());
    drafts.push({
      id: raw.id,
      markdown,
      evidence: verbatimOnly(evidence, resumeText),
      placeholders: placeholdersIn(markdown),
    });
  }

  return { ok: true, drafts: mergeSameRole(drafts) };
}

async function main(): Promise<void> {
  loadEnv();
  const argv = process.argv.slice(2);
  let slug = "danny";
  let from = "";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--profile" && argv[i + 1] !== undefined) slug = argv[i + 1];
    else if (argv[i] === "--from" && argv[i + 1] !== undefined) from = argv[i + 1];
  }

  const say = (payload: unknown): void => {
    console.log(JSON.stringify(payload));
  };

  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
    say({ ok: false, problem: "bad_profile", detail: `unusable profile slug: ${slug}` });
    process.exit(1);
  }
  if (from === "" || from.includes("/") || from.includes("\\") || from.includes("..")) {
    say({ ok: false, problem: "bad_file", detail: "--from takes one stored upload's name" });
    process.exit(1);
  }

  const path = join(PROFILES_DIR, slug, "uploads", from);
  const { text, problem } = await documentText(path);
  if (text === null) {
    say({ ok: false, problem: "unreadable", detail: problem });
    process.exit(1);
  }

  // Left empty when there is none. `draftBlocks` decides what to do about that
  // -- it may still have a local router to fall back to, and refusing here
  // would report "no key" on a host that does not need one.
  const apiKey = (process.env.OPENAI_API_KEY ?? "").trim();

  setUsageContext({ profile: slug, step: "draft-blocks" });
  const result = await draftBlocks(apiKey, text);
  say(result);
  // `process.exitCode`, not `process.exit()`. Calling exit here while the fetch
  // socket is still closing aborts libuv on Windows -- observed, not guessed:
  //
  //   {"ok":false,"problem":"bad_key",...}
  //   Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src/win/async.c
  //
  // and exit 127. The reply had already been printed, so the caller was fine
  // either way IF it reads the output properly, which is exactly why
  // `lastJsonLine` scans backwards. But a child that prints a crash after a
  // clean refusal is one more thing for somebody to diagnose, so it does not.
  process.exitCode = result.ok ? 0 : 1;
}

// Only when run directly, so the drafting function stays importable by a test.
if (process.argv[1] !== undefined && process.argv[1].endsWith("draft-blocks.ts")) {
  await main();
}
