// One classification of one email, shared by step 9 and step 9d.
//
// Step 9 (email-scan.ts) asks what a reply says about an application. Step 9d
// (mail-label.ts) asks what kind of mail a message is, so it can put a coloured
// label on it in Gmail. They are the same question about the same messages, and
// asking a model twice would be two answers from one instrument that can
// disagree -- so there is one classifier here, and step 9 reuses whatever the
// labeller already decided (see `reusableFor` in mail-labels.ts).
//
// The two purposes differ only in the answers allowed. Step 9's prompt is the
// one it has always sent, byte for byte, because every signal on disk was
// classified by it. The labeller sees every message rather than only the ones
// tied to an application, so it needs two more answers: `recruiter` for
// somebody reaching out first, and `unrelated` for everything that is not about
// the job search at all.

import { recordUsage, type ReportedUsage } from "./ai/usage.js";
import type { SignalKind } from "./email-signals.js";
import { modelRoute } from "./model-route.js";

/**
 * The classifier.
 *
 * A small model is correct here rather than a compromise: the task is picking
 * one of a handful of labels from a paragraph of English, which is the easiest
 * thing a language model does. Overridable so the choice can be revisited
 * without a code change, and recorded on every answer so a re-run with a
 * different model is visible rather than silently mixed -- the argument
 * `scored_by` makes.
 */
export const CLASSIFIER_MODEL = process.env.OPENAI_MODEL ?? "gpt-4o-mini";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

/** How much of a message body the model sees. */
const BODY_CHARS = 1800;

/** What step 9 may answer. */
export const SCAN_KINDS: SignalKind[] = [
  "acknowledgement",
  "assessment",
  "interview",
  "offer",
  "rejection",
  "other",
];

/**
 * What the labeller may answer: step 9's six, and the kinds a whole mailbox
 * needs. Five were added on 18 October 2026, when Danny asked for labels
 * covering as many kinds of mail as possible; until then 595 of the first
 * 1,481 messages had no label at all.
 *
 * `job-alert` was added on 20 October 2026. Until then a digest was a rule's
 * decision only, and the prompt told the model digests were `unrelated`, so a
 * digest from any sender the rule did not list -- Built In's "New Software
 * Engineering Job Matches", the City of Sydney's "New jobs posted", LinkedIn's
 * "Tabcorp and Matrix Education are hiring" -- was filed as a newsletter or an
 * opportunity instead: 37 of them by 20 October.
 */
export type LabelKind =
  | SignalKind
  | "recruiter"
  | "correspondence"
  | "job-alert"
  | "opportunity"
  | "newsletter"
  | "social"
  | "account"
  | "unrelated";

export const LABEL_KINDS: LabelKind[] = [
  ...SCAN_KINDS,
  "recruiter",
  "correspondence",
  "job-alert",
  "opportunity",
  "newsletter",
  "social",
  "account",
  "unrelated",
];

export type ClassifyPurpose = "scan" | "label";

export interface Classification<K extends string = SignalKind> {
  kind: K;
  quote: string;
  /** What actually answered: the provider's model, or the router's model marked as such. */
  classified_by: string;
}

/** The definitions both prompts share. Step 9's prompt is built from exactly these. */
const DEFINITIONS =
  "acknowledgement: the application was received or is under review, with no outcome. " +
  "assessment: an online test, coding challenge, video interview or psychometric assessment is requested. " +
  "These often come from a testing vendor rather than the employer, and may name only the " +
  "test or an event id -- a message giving login details or a deadline for something to " +
  "complete is an assessment even where the word never appears. " +
  "interview: an invitation to speak with someone. " +
  "offer: employment is offered. " +
  "rejection: THIS candidate will not proceed -- unsuccessful, not shortlisted, " +
  "another candidate was chosen, the application will not progress. ";

const CAUTIONS =
  'Beware "we will contact you if you are unsuccessful", which is an acknowledgement, not a rejection. ' +
  'Beware "the job has closed" or "this advertisement has expired", which say the listing ' +
  "was taken down and say nothing about this candidate -- those are other, never rejection. " +
  "Only call it a rejection when the message is about this candidate's own outcome. " +
  "Quote verbatim from the email. Never invent a sentence.";

/**
 * The system prompt for each purpose.
 *
 * "scan" is the string step 9 sent before this module existed, unchanged; a
 * test holds it as a literal. "label" widens the question from one email about
 * an application to any email in the mailbox, and leans towards the labels that
 * cost something to miss: a real invitation filed as anything else is the
 * failure this whole step exists to prevent, while a missed acknowledgement
 * costs nothing.
 */
export function systemPrompt(purpose: ClassifyPurpose): string {
  if (purpose === "scan") {
    return (
      "You classify one email about a job application. Reply with JSON only: " +
      '{"kind": <one of acknowledgement|assessment|interview|offer|rejection|other>, ' +
      '"quote": <the single sentence from the email that decides it, verbatim>}. ' +
      DEFINITIONS +
      "other: about an application but none of the above. " +
      CAUTIONS
    );
  }
  return (
    "You classify one email in a job seeker's mailbox. Reply with JSON only: " +
    '{"kind": <one of acknowledgement|assessment|interview|offer|rejection|recruiter|correspondence|' +
    'other|job-alert|opportunity|newsletter|social|account|unrelated>, ' +
    '"quote": <the single sentence from the email that decides it, verbatim>}. ' +
    DEFINITIONS +
    "recruiter: a recruiter, recruitment agency or hiring person reaching out first about a role or " +
    "about the candidate's profile, rather than replying to an application the candidate sent. " +
    "correspondence: a person, not an automated system, writing to the candidate about work, an " +
    "application, a meeting or an arrangement, when none of the above fits. " +
    "other: an automated notice about one of the candidate's applications that is none of the above -- " +
    "the application was viewed or sent on, the listing closed, a reminder to finish or improve it. " +
    "job-alert: a job board, careers site, job-matching service or social network suggesting roles " +
    "the candidate has not applied to -- a digest of listings, new job matches, companies that are " +
    "hiring, or one suggested role. " +
    "opportunity: an organisation inviting the candidate to apply to a program or role, or to an " +
    "event, career fair, hackathon, course or talent community -- not a list of job listings, which is job-alert. " +
    "newsletter: newsletters, articles, marketing and promotions. " +
    "social: social network notifications -- profile views, posts, connection requests from people " +
    "who are not recruiters, congratulations. " +
    "account: sign-in codes, password resets, email verification, security alerts, receipts, " +
    "statements and other notices about an account. " +
    "unrelated: anything else, such as personal mail. " +
    "When a message could be an interview invitation, an assessment or a job offer, choose that " +
    "label over any other. " +
    "An optional extra the message itself says is not required -- recording a video introduction, " +
    "completing a profile -- is other, not an assessment. " +
    "The subject line is part of the email: when the body is empty or only a line, as in calendar " +
    "invitations and booking confirmations, decide from the subject and quote the subject. " +
    CAUTIONS
  );
}

function kindsFor(purpose: ClassifyPurpose): readonly string[] {
  return purpose === "scan" ? SCAN_KINDS : LABEL_KINDS;
}

/**
 * Read a model's reply.
 *
 * The label is validated against the purpose's fixed set on the way back: a
 * reply outside it is dropped rather than coerced to the nearest thing, because
 * a coerced label is indistinguishable from a confident one afterwards. The
 * quote is returned as given; whether it is really in the message is the
 * caller's check (`quoteIsVerbatim`), because only the caller holds the body.
 */
export function parseClassification(
  content: string,
  purpose: ClassifyPurpose,
  classifiedBy: string,
): Classification<LabelKind> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const kind = record.kind;
  if (typeof kind !== "string" || !kindsFor(purpose).includes(kind)) return null;
  const quote = typeof record.quote === "string" ? record.quote.trim() : "";
  return { kind: kind as LabelKind, quote, classified_by: classifiedBy };
}

/**
 * How one call ended, kept in three parts because they need different handling.
 *
 * `unavailable` is no reply at all -- the network, a timeout, an HTTP error, no
 * route. Nothing was learned about the message, so a caller that counts
 * attempts must not count it: on 17 October 2026 the first review of the mail
 * labeller found that half an hour of provider errors would have given up
 * every message that arrived in it, invitations included. `unusable` is a reply
 * that is not an answer -- not JSON, a label outside the set -- which is a fact
 * about how the model reads this message and is worth counting.
 */
export type ClassifyOutcome<K extends string> =
  | { status: "answered"; classification: Classification<K> }
  | { status: "unusable"; detail: string }
  | { status: "unavailable"; detail: string };

/**
 * One classification call. Never throws: every way it can fail is an outcome.
 *
 * The quote is required to be verbatim. It is what makes a wrong classification
 * visible: the operator reads one sentence and can see immediately that "we will
 * be in touch if you are unsuccessful" is an acknowledgement rather than the
 * rejection a keyword filter would have called it.
 */
async function request(
  apiKey: string,
  subject: string,
  from: string,
  body: string,
  purpose: ClassifyPurpose,
  previous?: PreviousAnswer,
): Promise<ClassifyOutcome<LabelKind>> {
  const prompt =
    `From: ${from}\nSubject: ${subject}\n\n${body.slice(0, BODY_CHARS)}`;
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemPrompt(purpose) },
    { role: "user", content: prompt },
  ];
  if (previous !== undefined) {
    messages.push(
      { role: "assistant", content: JSON.stringify({ kind: previous.kind, quote: previous.quote }) },
      { role: "user", content: REASK },
    );
  }

  // A key wins; otherwise whatever this host has been pointed at. See
  // model-route.ts: this is the other step that may be routed, because it asks
  // for one label from a fixed list rather than for a sentence about anybody.
  const route = apiKey.trim() === "" ? modelRoute(CLASSIFIER_MODEL) : {
    url: OPENAI_URL,
    apiKey,
    model: CLASSIFIER_MODEL,
    kind: "api-key" as const,
  };
  if (route === null) return { status: "unavailable", detail: "this host has no model to ask" };

  let response: Response;
  try {
    response = await fetch(route.url, {
      method: "POST",
      // A provider that never answers used to hang the whole scan with nothing
      // printed. Ninety seconds is generous for one classification.
      signal: AbortSignal.timeout(90_000),
      headers: {
        "content-type": "application/json",
        ...(route.apiKey === "" ? {} : { authorization: `Bearer ${route.apiKey}` }),
      },
      body: JSON.stringify({
        model: route.model,
        stream: false,
        temperature: 0,
        // 120 is plenty for the JSON asked for. It is not plenty for a router
        // that hands the request to a reasoning model: on 28 August 2026
        // gemini-3.1-flash-lite spent all 120 on reasoning_content and answered
        // "Here is the" with finish_reason length, which classify() read as
        // nothing. The router gets room to think; a named provider does not need it.
        max_tokens: route.kind === "local-router" ? 1200 : 120,
        response_format: { type: "json_object" },
        messages,
      }),
    });
  } catch (err: unknown) {
    const detail = `classification request failed: ${String(err).slice(0, 120)}`;
    console.warn(`  ${detail}`);
    return { status: "unavailable", detail };
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const detail = `classification HTTP ${response.status}: ${text.slice(0, 200)}`;
    console.warn(`  ${detail}`);
    return { status: "unavailable", detail };
  }

  interface ChatResponse {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: ReportedUsage;
  }
  // Reading the body can fail after a 200 -- a timeout mid-body, or a reply
  // that is not JSON. It used to throw out of the whole run.
  let payload: ChatResponse;
  try {
    payload = (await response.json()) as ChatResponse;
  } catch (err: unknown) {
    const detail = `classification reply could not be read: ${String(err).slice(0, 120)}`;
    console.warn(`  ${detail}`);
    return { status: "unavailable", detail };
  }
  const content = payload.choices?.[0]?.message?.content;
  // Metered like every other call on the shared key: see ai/usage.ts. A meter
  // that cannot be written costs the record of one call, not the answer.
  try {
    await recordUsage(route, payload.usage, typeof content === "string" && content.trim() !== "");
  } catch (err: unknown) {
    console.warn(`  the usage of one classification could not be recorded: ${String(err).slice(0, 120)}`);
  }
  if (typeof content !== "string") return { status: "unusable", detail: "the model returned no text" };
  // Recorded as what answered, not as the model this file was tuned against.
  // Through the router that is whichever small model it picked, which is a
  // different instrument from gpt-4o-mini and must not be filed as it.
  const classifiedBy = route.kind === "local-router" ? `${route.model} (local router)` : route.model;
  const classification = parseClassification(content, purpose, classifiedBy);
  return classification === null
    ? { status: "unusable", detail: "the model gave no usable answer" }
    : { status: "answered", classification };
}

/** Step 9's question: what does this reply say about an application? */
export async function classify(
  apiKey: string,
  subject: string,
  from: string,
  body: string,
): Promise<Classification<SignalKind> | null> {
  const outcome = await request(apiKey, subject, from, body, "scan");
  if (outcome.status !== "answered") return null;
  // parseClassification already refused anything outside SCAN_KINDS for "scan".
  return { ...outcome.classification, kind: outcome.classification.kind as SignalKind };
}

/** An answer whose quote was not in the message, handed back once so the model can correct it. */
export interface PreviousAnswer {
  kind: string;
  quote: string;
}

/**
 * What the model is told when its quote was not in the message.
 *
 * Found on 20 October 2026. Brightside Sales Company wrote "One of our consulatnts
 * will be giving you a call over the next couple days", the model quoted it
 * with the spelling fixed three runs in a row, and the message -- a shortlist
 * and a phone call within days -- was given up with no label and no star. At
 * temperature 0 the same question gets the same answer, so asking again the
 * same way could never pass. Naming the failure can. The check itself is not
 * loosened: the second quote must be in the message exactly as the first had
 * to be.
 */
export const REASK =
  "That quote is not in the email exactly as written. Answer again with the same JSON. Copy the " +
  "quote character for character from the email, keeping its spelling mistakes, typos and " +
  "punctuation exactly as they are; do not correct or reword anything.";

/**
 * Step 9d's question: what kind of mail is this?
 *
 * With `previous`, the question is asked once more with the earlier answer and
 * `REASK` after it: a fresh answer that must pass the same verbatim check, not
 * an edit of the first.
 */
export async function classifyForLabel(
  apiKey: string,
  subject: string,
  from: string,
  body: string,
  previous?: PreviousAnswer,
): Promise<ClassifyOutcome<LabelKind>> {
  return request(apiKey, subject, from, body, "label", previous);
}
