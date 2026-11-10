// Read a role's application form as structured data, where the ATS publishes one.
//
// ## What is actually published, measured rather than assumed
//
// Of the four boards `extract/ats.ts` ingests, exactly one publishes its
// application form. Surveyed on 7 August 2026 across five Greenhouse boards
// (gitlab, stripe, figma, airtable, databricks), twenty roles and 287 questions:
//
// | Provider | Form published? | How |
// |---|---|---|
// | Greenhouse | **yes** | `/v1/boards/<slug>/jobs/<id>?questions=true` |
// | Ashby | no | the posting API answers 401 for `/application-form` |
// | Lever | no | the board API lists postings, never their form |
// | SmartRecruiters | no | the posting detail carries no form |
//
// So this is a narrow capability and saying so is the point. A Greenhouse role
// can be planned completely, offline, for nothing. Everything else reports that
// no form was published, and the panel says that rather than showing an empty
// plan — an empty plan and a plan with nothing to fill in look identical, and
// only one of them means "there is nothing to do here".
//
// The five field types Greenhouse emits, with their frequency in that survey:
// `input_text` (144), `multi_value_single_select` (79), `textarea` (52),
// `input_file` (40), `multi_value_multi_select` (8). The select types carry
// their options inline, which is what lets an answer be checked against the
// choices rather than typed into a field that will reject it.

import { readFile } from "node:fs/promises";
import { fetchJson, USER_AGENT } from "../extract/http.js";
import type { PlannedField } from "./types.js";

/** Where a form lives, once its URL has been recognised. */
export interface FormLocation {
  provider: "greenhouse" | "lever";
  slug: string;
  jobId: string;
}

/**
 * Recognise a Greenhouse job URL.
 *
 * Deliberately driven off the URL rather than off which scraper found the ad.
 * A SEEK ad whose Apply button links out to a Greenhouse board is the same form
 * as one ingested from that board directly, and `applyability.ts` already
 * records that link-outs are the common case. Keying on the URL means a role
 * found anywhere gets a plan if its form happens to be readable.
 *
 * Greenhouse serves boards from several hosts, and all of them are in use:
 *   boards.greenhouse.io/<slug>/jobs/<id>
 *   job-boards.greenhouse.io/<slug>/jobs/<id>
 *   <slug>.greenhouse.io/<anything>/jobs/<id>
 */
export function locateForm(url: string, knownSlug?: string): FormLocation | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  // Many employers host the board on their own domain and keep the Greenhouse id
  // in the query string: databricks.com/.../job?gh_jid=6918763002 and
  // asana.com/jobs/apply/8027437?gh_jid=8027437 were 8 of the 35 roles surveyed.
  // The id is there but the board slug is not, so this only resolves when the
  // caller already knows it — which the pipeline does, because the role came
  // from an employers.json entry naming that slug. Guessing a slug from the
  // domain is the move `ats-detect.ts` refuses to make silently, and the reason
  // is the same: a board answering to a name does not make it theirs.
  const ghJid = parsed.searchParams.get("gh_jid");
  if (ghJid !== null && /^\d+$/.test(ghJid)) {
    if (knownSlug && /^[A-Za-z0-9._-]+$/.test(knownSlug)) {
      return { provider: "greenhouse", slug: knownSlug, jobId: ghJid };
    }
    return null;
  }

  // Lever: jobs.lever.co/<slug>/<uuid>, and the same path with /apply on the
  // end. Recognised here for the reason the comment above gives -- a SEEK ad
  // whose Apply button links out to a Lever board is the same form.
  if (/(^|\.)lever\.co$/i.test(parsed.hostname)) {
    const bits = parsed.pathname.split("/").filter((p) => p !== "");
    const slug = bits[0];
    const jobId = bits[1];
    if (slug === undefined || jobId === undefined) return null;
    // A posting id is a uuid. Checked rather than assumed, so a marketing page
    // under /<slug>/something is not mistaken for a role.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) return null;
    return { provider: "lever", slug, jobId };
  }

  if (!/(^|\.)greenhouse\.io$/i.test(parsed.hostname)) return null;

  const parts = parsed.pathname.split("/").filter((p) => p !== "");
  const jobsAt = parts.lastIndexOf("jobs");
  if (jobsAt === -1 || jobsAt + 1 >= parts.length) return null;

  const jobId = parts[jobsAt + 1];
  if (!/^\d+$/.test(jobId)) return null;

  // The slug is the path segment before "jobs" on the shared hosts, or the
  // subdomain on a per-employer one.
  const subdomain = parsed.hostname.replace(/\.greenhouse\.io$/i, "");
  const slug =
    jobsAt >= 1 ? parts[jobsAt - 1] : subdomain !== "boards" && subdomain !== "job-boards" ? subdomain : "";
  if (slug === "" || !/^[A-Za-z0-9._-]+$/.test(slug)) return null;

  return { provider: "greenhouse", slug, jobId };
}

/**
 * The Greenhouse board slug this role came from, when it came from one.
 *
 * Needed only for the employers who host the board on their own domain and keep
 * the id in a `gh_jid` query parameter. The slug is not in that URL, so it comes
 * from the employers.json entry that produced the ad — never guessed from the
 * domain, which is the distinction `ats-detect.ts` exists to keep.
 *
 * Here rather than in apply.ts, which runs on import, so make-application.ts
 * locates a form exactly as the apply step does.
 */
export async function knownGreenhouseSlug(employersFile: string, company: string): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(await readFile(employersFile, "utf8")) as {
      sources?: Array<{ company?: unknown; ats?: unknown; slug?: unknown }>;
    };
    for (const source of parsed.sources ?? []) {
      if (source.ats !== "greenhouse") continue;
      if (typeof source.company !== "string" || typeof source.slug !== "string") continue;
      if (source.company.trim().toLowerCase() === company.trim().toLowerCase()) return source.slug;
    }
  } catch {
    // No employers.json is the normal state for a profile that ingests no boards.
  }
  return undefined;
}

interface GreenhouseOption {
  label?: unknown;
  value?: unknown;
}

interface GreenhouseField {
  name?: unknown;
  type?: unknown;
  values?: unknown;
}

interface GreenhouseQuestion {
  label?: unknown;
  description?: unknown;
  required?: unknown;
  fields?: unknown;
}

interface GreenhouseJobDetail {
  questions?: unknown;
  /** Demographic and EEO questions, deliberately not planned. See below. */
  demographic_questions?: unknown;
  location_questions?: unknown;
  compliance?: unknown;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Questions answered by a document the pipeline already produced.
 *
 * Greenhouse offers each of these twice — an upload and a paste-the-text box for
 * the same question — and neither is answered from the answer bank. Matching on
 * the field's own name rather than the visible label because the label is the
 * employer's to word and the name is Greenhouse's: `resume`, `resume_text`,
 * `cover_letter`, `cover_letter_text` are stable across every board surveyed.
 */
const DOCUMENT_FIELDS = /^(resume|cv|cover_letter)(_text)?$/i;

/** Greenhouse's field types, mapped to what a filler needs to know. */
function inputType(greenhouseType: string, fieldName: string): string {
  if (DOCUMENT_FIELDS.test(fieldName) || greenhouseType === "input_file") return "attachment";
  switch (greenhouseType) {
    case "input_hidden":
      return "hidden";
    case "input_text":
      return "text";
    case "textarea":
      return "textarea";
    case "multi_value_single_select":
      return "select";
    case "multi_value_multi_select":
      return "multiselect";
    default:
      return "unknown";
  }
}

export interface GreenhouseForm {
  fields: PlannedField[];
  /**
   * How many voluntary self-identification questions the form carries, or null
   * when the board did not publish that part of the payload.
   *
   * Null rather than zero, and the distinction is the point. Every board sampled
   * on 7 August 2026 returned `demographic_questions: null` — not an empty list,
   * no list at all — so a zero here would be a claim that the form has none,
   * made on the strength of never having seen one. The operator can act on "not
   * published, check the page"; they cannot act on a confident wrong zero.
   */
  demographic_questions: number | null;
}

/**
 * Count the voluntary self-identification questions, if the payload has them.
 *
 * Handles both an array and an object wrapping one, because the field is null on
 * every board sampled and the shape it takes when populated has not been seen
 * here. Returns null for anything unrecognised rather than falling back to zero.
 */
function countDemographic(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  if (isRecord(value) && Array.isArray(value.questions)) return value.questions.length;
  return null;
}

/**
 * Read the questions on one Greenhouse role.
 *
 * A question may carry more than one field — "Resume/CV" offers both an upload
 * and a paste-the-text box, which is one question answered either way. Both are
 * emitted, because which one a filler can use depends on whether it has a PDF
 * or the resume body, and the pipeline produces both.
 *
 * Demographic and EEO questions are counted but never planned. They are
 * voluntary self-identification about race, gender, disability and veteran
 * status, the answer is the operator's alone, and "prefer not to say" is a real
 * answer that nothing here is entitled to give on their behalf. The count exists
 * so the panel can say how many were left rather than letting the operator
 * discover them at the end of a form they were told was planned.
 */
export async function readGreenhouseForm(location: FormLocation): Promise<GreenhouseForm> {
  const detail = await fetchJson<GreenhouseJobDetail>(
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(location.slug)}` +
      `/jobs/${encodeURIComponent(location.jobId)}?questions=true`,
  );

  const fields: PlannedField[] = [];
  // `location_questions` is a second list and its contents are required. On the
  // Stripe and Figma boards it holds a `location` text field plus hidden
  // `latitude` and `longitude` that Greenhouse's own autocomplete geocodes when
  // someone types into the location box. Reading only `questions` meant three
  // required fields never appeared in the plan, one of which the bank answers.
  for (const entry of [...arr(detail.questions), ...arr(detail.location_questions)]) {
    if (!isRecord(entry)) continue;
    const question = entry as GreenhouseQuestion;
    const label = str(question.label);
    if (label === "") continue;

    const required = question.required === true;
    const description = str(question.description);

    for (const rawField of arr(question.fields)) {
      if (!isRecord(rawField)) continue;
      const field = rawField as GreenhouseField;
      const name = str(field.name);
      if (name === "") continue;

      const options: string[] = [];
      for (const rawOption of arr(field.values)) {
        if (!isRecord(rawOption)) continue;
        const option = rawOption as GreenhouseOption;
        const optionLabel = str(option.label);
        if (optionLabel !== "") options.push(optionLabel);
      }

      const planned: PlannedField = {
        question: description === "" ? label : `${label} — ${description}`,
        field_id: name,
        input_type: inputType(str(field.type), name),
        required,
        answer_key: null,
      };
      if (options.length > 0) planned.options = options;
      fields.push(planned);
    }
  }

  return { fields, demographic_questions: countDemographic(detail.demographic_questions) };
}

/**
 * The numeric job id of a SEEK ad, or null when the URL is not one.
 *
 * SEEK serves the same ad from several hosts — `www.seek.com.au`, `au.seek.com`
 * and the bare `seek.com.au` — and the apply flow redirects between them, so the
 * host is matched by suffix rather than exactly. The id is the only path segment
 * that matters and it is always numeric.
 */
export function locateSeekJob(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!/(^|\.)seek\.com(\.au)?$/i.test(parsed.hostname)) return null;

  const match = /\/job\/(\d+)/.exec(parsed.pathname);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------- lever

/**
 * Read the questions on one Lever role.
 *
 * Lever publishes no form API — `api.lever.co/v0/postings/<slug>` returns the
 * advertisement and nothing about the application. Probed on 25 August 2026:
 * there is no `/configuration`, `/application` or `/questions` endpoint, and the
 * same is true of SmartRecruiters and Ashby, whose apply screens are JavaScript
 * applications with nothing readable behind them.
 *
 * What Lever does serve is the apply page as ordinary server-rendered HTML, with
 * every control carrying a stable `name`. So this is a fetch and a parse, with
 * no browser — the tier `docs/vision-free-scraping.md` calls `dom`, and the same
 * rule applies: it is read as text, deterministically, so the same page produces
 * the same fields every run.
 *
 * It is a weaker contract than Greenhouse's JSON and that is stated rather than
 * hidden. A renamed attribute here yields fewer fields, and fewer fields is not
 * an error — it lands on `unresolved`, which blocks the application rather than
 * submitting a half-filled one. That is the correct direction to fail in, and it
 * is why this is worth having: without it a Lever role cannot be prepared at all.
 */
export async function readLeverForm(location: FormLocation): Promise<GreenhouseForm> {
  const url =
    `https://jobs.lever.co/${encodeURIComponent(location.slug)}` +
    `/${encodeURIComponent(location.jobId)}/apply`;
  const res = await fetch(url, {
    headers: { accept: "text/html", "user-agent": USER_AGENT },
  });
  if (!res.ok) throw new Error(`lever apply page ${String(res.status)} for ${url}`);
  return leverFormFromHtml(await res.text());
}

/**
 * The fields of a Lever apply page, from its HTML. No network.
 *
 * Split from `readLeverForm` on 21 October 2026 so the end-to-end suite can
 * read a recorded copy of a real page: the posting it fetched live had closed
 * and answered 404, and a test that depends on what an employer is advertising
 * this week fails for reasons that have nothing to do with the code.
 */
export function leverFormFromHtml(html: string): GreenhouseForm {
  // Only what is inside the form element.
  //
  // On the board this was written against it changes nothing — 29 named
  // controls on the page, all 29 inside the form — and it is kept as a guard
  // for the boards where it would not: a site search box or a newsletter signup
  // outside the form would otherwise be read as an application question, and an
  // invented question blocks an application that could have gone.
  const formAt = html.search(/<form\b[^>]*application-form/i);
  const body = formAt === -1 ? html : html.slice(formAt);
  const surveys = leverSurveys(body);

  const fields: PlannedField[] = [];
  const seen = new Set<string>();

  for (const match of body.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)) {
    const tag = (match[1] ?? "input").toLowerCase();
    const attrs = match[2] ?? "";
    const name = /name="([^"]+)"/i.exec(attrs)?.[1] ?? "";
    if (name === "" || seen.has(name)) continue;
    // Lever's own bookkeeping, not a question. `baseTemplate` and `surveyId`
    // identify which survey a response belongs to and are asked of nobody.
    if (/\[(baseTemplate|surveyId)\]$/.test(name)) continue;
    if (/^(_|utm|lever-source)/i.test(name)) continue;
    const type = /type="([^"]+)"/i.exec(attrs)?.[1] ?? "";
    if (/^(hidden|submit|button)$/i.test(type)) continue;
    seen.add(name);

    const survey = surveys.get(name);
    const planned: PlannedField = {
      question: survey?.text ?? leverLabel(name),
      field_id: name,
      input_type: survey?.inputType ?? leverInputType(tag, type, name),
      // Lever marks required with an asterisk element rather than the `required`
      // attribute, so the fields every board it serves demands are named here
      // and a survey states its own. Anything else is left optional: claiming a
      // question is required when it is not blocks an application that could
      // have gone.
      required: survey?.required ?? /^(name|email|resume)$/.test(name),
      answer_key: null,
    };
    if (survey !== undefined && survey.options.length > 0) planned.options = survey.options;
    fields.push(planned);
  }

  // Nothing is counted as demographic here, and that is deliberate rather than
  // an omission. Greenhouse labels those questions structurally; Lever does not,
  // so the only way to drop them would be to guess from their wording -- and a
  // wrong guess in that direction removes a real screening question from the
  // plan entirely, leaving it looking complete while missing something the
  // employer asked. They are planned with their real text instead, where the
  // answer bank already holds self-identification back as "only you can answer
  // this" and the person decides.
  return { fields, demographic_questions: 0 };
}

/**
 * The real questions behind Lever's `surveysResponses[...][responses][fieldN]`.
 *
 * Without this a person is shown that field name as the question, which is not
 * a question. Lever embeds the survey definition as JSON in a hidden input on
 * the same form, so the text, the type and the options are all there -- indexed
 * by position, which is what `fieldN` counts.
 */
interface LeverSurveyQuestion {
  text: string;
  required: boolean;
  inputType: string;
  options: string[];
}

function leverSurveys(body: string): Map<string, LeverSurveyQuestion> {
  const out = new Map<string, LeverSurveyQuestion>();
  for (const m of body.matchAll(
    /<input[^>]*?value="([^"]*)"[^>]*?name="surveysResponses\[([^\]]+)\]\[baseTemplate\]"/gi,
  )) {
    const raw = m[1] ?? "";
    const surveyId = m[2] ?? "";
    let parsed: { fields?: Array<Record<string, unknown>> };
    try {
      parsed = JSON.parse(decodeEntities(raw)) as { fields?: Array<Record<string, unknown>> };
    } catch {
      // A survey whose definition cannot be read leaves its responses labelled
      // by their field name. Worse to read, and still shown and still blocking,
      // which is the safe direction to fail in.
      continue;
    }
    const questions = Array.isArray(parsed.fields) ? parsed.fields : [];
    questions.forEach((q, i) => {
      const text = typeof q.text === "string" ? q.text : "";
      if (text === "") return;
      const options: string[] = Array.isArray(q.options)
        ? q.options
            .map((o) => (typeof o === "object" && o !== null ? (o as { text?: unknown }).text : ""))
            .filter((t): t is string => typeof t === "string" && t !== "")
        : [];
      const kind = typeof q.type === "string" ? q.type : "";
      out.set(`surveysResponses[${surveyId}][responses][field${String(i)}]`, {
        text,
        required: q.required === true,
        inputType:
          kind === "multiple-select"
            ? "multiselect"
            : kind === "multiple-choice"
              ? "select"
              : kind === "textarea"
                ? "textarea"
                : "text",
        options,
      });
    });
  }
  return out;
}

/** The few HTML entities Lever escapes into that attribute. */
function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, String.fromCharCode(34))
    .replace(/&#39;/g, String.fromCharCode(39))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** An HTML control, as the rest of the pipeline names input types. */
function leverInputType(tag: string, type: string, name: string): string {
  if (DOCUMENT_FIELDS.test(name) || type.toLowerCase() === "file") return "attachment";
  if (tag === "textarea") return "textarea";
  if (tag === "select") return "select";
  switch (type.toLowerCase()) {
    case "checkbox":
      return "multiselect";
    case "radio":
      return "select";
    // An <input> with no type attribute is a text box, which is how Lever writes
    // most of them. Reading the absent attribute as unknown made every contact
    // field on a real posting come back untyped.
    default:
      return "text";
  }
}

/**
 * A readable question from a Lever field name.
 *
 * Lever's labels live in sibling elements rather than in the control, so the
 * name is what there is. `urls[LinkedIn]` becomes "LinkedIn", and a survey
 * response keeps its raw name — an opaque question is still a question, and
 * showing it unanswered is honest where inventing a label would not be.
 */
function leverLabel(name: string): string {
  const url = /^urls\[(.+)\]$/.exec(name);
  if (url?.[1] !== undefined) return `${url[1]} profile`;
  const known: Record<string, string> = {
    name: "Full name",
    email: "Email",
    phone: "Phone",
    org: "Current company",
    location: "Location",
    selectedLocation: "Location",
    resume: "Resume",
    comments: "Additional information",
    pronouns: "Pronouns",
  };
  return known[name] ?? name;
}
