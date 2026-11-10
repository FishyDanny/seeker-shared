// The Responses API's web_search tool, asked for properly and read honestly.
//
// The research step wants to know what an employer is, and a model with a search
// tool can find out. `probe-web-search.ts` made two real calls on 20 October
// 2026 and saved what came back (`test/fixtures/web-search-*.json`); this client
// is written against those payloads and not against the documentation. That
// probe is a one-off instrument and is not imported here. The URL, the key and
// the model come from the same route every other paid call uses.
//
// ## What the probe found, and what each finding does here
//
// - **JSON mode is refused beside the tool.** The API answers 400 "Web Search
//   cannot be used with JSON mode". So the two are never sent together:
//   `jsonMode: false` is the search call, in prose, and `jsonMode: true` is a
//   call with `text.format: json_object` and no tool, for structuring notes the
//   search call has already produced. Research is those two calls in that order.
// - **Only a `url_citation` annotation is a verified source.** A prompt that
//   asks for JSON naming its sources gets the URLs typed inside the answer and
//   no annotations at all; a URL the model typed is a claim, an annotation is
//   what the search actually returned. Anything else in the answer is not a
//   source, and an answer with no annotations is an answer with nothing
//   verifiable, not an error.
// - **The annotation's span covers the inline `([host](url))` marker, not the
//   claim.** So a citation here carries the sentence its marker sits in (or, as
//   the model usually writes it, right after), with the marker taken out: that
//   is the claim the source is offered for. A figure is sourced only when its
//   sentence is one of those.
// - **The cited URLs end in `?utm_source=openai`.** Stripped, from the citations
//   and from the answer text, before anything is stored or compared.
// - **`tool_usage.web_search.num_requests` and the `web_search_call` items
//   agree**, and the items are what is counted, because they are what the
//   response lists.
//
// ## Spending
//
// Every call here is research, so it is filed under `research` whatever step the
// caller is in, and it is held to the daily ceiling on research and writing
// (`spend.ts`): the ceiling is asked again before every attempt, retries
// included, because a reading taken before the first attempt is not a stop, and
// the attempt is reserved at the most it may cost before it is sent
// (`claimCall`). A call with no profile on the usage context is refused, since
// it would be recorded under no profile, and a record that cannot be read stops
// the call rather than reading as nothing spent. The number of searches one
// call may run is capped; a loop around a paid tool is somebody's money.
//
// Every response that was answered settles its reservation with the usage
// object as it arrived and the searches it ran. One the provider refused (an
// HTTP error) was not billed, and settles at no tokens. A request that got no
// answer at all (our own timeout, a dropped connection) leaves its reservation
// standing at its maximum: it may well have been billed.
//
// ## What the model is for
//
// It finds sources and proposes sentences. Nothing it proposes is used until
// `research/verify.ts` has read the page itself, because the provider's fetch
// cannot honour this install's robots.txt or private-address rules. And what is
// asked here is about an employer only: nothing about a candidate belongs in the
// request, and nothing about a candidate may come out of it.

import type { ModelRoute } from "../model-route.js";
import { CALL_ESTIMATE_USD, claimCall } from "../spend.js";
import { askClaudeCli } from "./claude-cli.js";
import { CLI_JSON_ONLY, instrumentName, isReasoningModel, parseCliJsonAnswer, unfence, type AskFailure, type AskProblem, type AskResult } from "./client.js";
import { BUILT_IN_PRICES, maxCallCostUsd } from "./prices.js";
import { currentUsageProfile, recordUsage, withUsageStep, type ReportedUsage } from "./usage.js";

/** One source the search itself returned, and the claim it was offered for. */
export interface WebCitation {
  /** The page, as a `url_citation` annotation gave it, with the tracking parameter removed. */
  url: string;
  title: string;
  /**
   * The sentence the citation's marker belongs to, with the markers taken out:
   * the sentence it sits inside, or the one just before it when it follows the
   * full stop. Empty when the annotation's span could not be placed in the
   * text; the source is still real, it just backs no sentence we can name.
   */
  text: string;
}

export interface WebSearchAnswer<T> {
  /**
   * The answer's text when `jsonMode` is false (so `T` is `string`), or the
   * parsed JSON when it is true.
   */
  value: T;
  citations: WebCitation[];
  /** Searches the response ran. Zero for a call that was sent no tool. */
  searches: number;
  /** What answered, as `api-key:gpt-5.5`. */
  instrument: string;
}

export interface WebSearchOptions {
  system: string;
  user: string;
  maxOutputTokens?: number;
  /** Sent only to a model that takes one. Default low. */
  reasoningEffort?: "low" | "medium" | "high";
  /**
   * False: search the web and answer in prose, which is the only way the
   * answer carries citations. True: no tool, a JSON object back, for the
   * structuring call. The API refuses the two together. A JSON request has to
   * contain the word JSON, as it does for any Responses call in JSON mode.
   */
  jsonMode: boolean;
}

/** The Responses endpoint beside a chat completions URL. Refuses a URL that is not one. */
export function responsesUrl(chatUrl: string): string {
  const suffix = "/chat/completions";
  const trimmed = chatUrl.trim().replace(/\/+$/, "");
  if (!trimmed.endsWith(suffix)) {
    throw new Error(`responsesUrl: not a chat completions URL, so there is no Responses URL beside it: ${chatUrl}`);
  }
  return `${trimmed.slice(0, trimmed.length - suffix.length)}/responses`;
}

// --- reading a response ---------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A cited URL without OpenAI's tracking parameter, or null when it is not an http(s) URL. */
function cleanCitedUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.searchParams.get("utm_source") === "openai") url.searchParams.delete("utm_source");
  return url.toString();
}

/** The same removal, for URLs inside a piece of text. */
function stripTracking(text: string): string {
  return text.replace(/\?utm_source=openai&/g, "?").replace(/[?&]utm_source=openai(?![\w-])/g, "");
}

interface Span {
  from: number;
  to: number;
}

/**
 * What the span of an annotation holds when it is the marker the model wrote:
 * a markdown link, in brackets and parentheses or without the outer pair.
 */
const MARKER_SHAPE = /^\(?\[[^\]]*\]\(\S+\)\)?$/;

/**
 * Where an annotation's marker is in the text, in UTF-16 units.
 *
 * The indices are read as UTF-16 units first and as code points second, and
 * accepted only when the slice they name is a marker holding the annotation's
 * own URL. That is the shape measured: the span is the marker. A slice that is
 * merely near it (an index off by the width of an emoji) is not accepted, and an
 * annotation whose span is no marker in either counting is not placed. A claim
 * is never guessed.
 */
function placeSpan(text: string, start: unknown, end: unknown, rawUrl: string): Span | null {
  if (typeof start !== "number" || typeof end !== "number" || !Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (start < 0 || end <= start) return null;
  const isMarker = (slice: string): boolean => MARKER_SHAPE.test(slice) && slice.includes(rawUrl);
  if (end <= text.length && isMarker(text.slice(start, end))) return { from: start, to: end };
  const points = Array.from(text);
  if (end <= points.length && isMarker(points.slice(start, end).join(""))) {
    const from = points.slice(0, start).join("").length;
    return { from, to: from + points.slice(start, end).join("").length };
  }
  return null;
}

/** Overlapping spans joined, in order. */
function mergeSpans(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of [...spans].sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last !== undefined && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
}

function tidy(sentence: string): string {
  return sentence
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim()
    .replace(/^[-*•]\s+/, "");
}

/** The sentence holding the character at `index`. A line break ends one too. */
function sentenceAt(text: string, index: number): string {
  let start = 0;
  for (const match of text.matchAll(/[.!?]+["')\]]*(?=\s|$)|\n/g)) {
    const end = (match.index ?? 0) + match[0].length;
    if (index < end) return tidy(text.slice(start, end));
    start = end;
  }
  return tidy(text.slice(start));
}

/**
 * The citations of one piece of answer text, in the order the annotations came.
 *
 * Only `url_citation` annotations count. The claim for each is found in the text
 * with every marker removed: the sentence holding the last character before the
 * marker, which is the sentence it follows when the model puts the marker after
 * the full stop (as it did in both measured answers) and the one it sits inside
 * when it does not.
 */
function citationsOf(text: string, annotations: unknown[]): WebCitation[] {
  const found: Array<{ url: string; title: string; span: Span | null }> = [];
  for (const annotation of annotations) {
    if (!isRecord(annotation) || annotation.type !== "url_citation" || typeof annotation.url !== "string") continue;
    const url = cleanCitedUrl(annotation.url);
    if (url === null) continue;
    found.push({
      url,
      title: typeof annotation.title === "string" ? annotation.title.trim() : "",
      span: placeSpan(text, annotation.start_index, annotation.end_index, annotation.url),
    });
  }

  const removed = mergeSpans(found.flatMap((f) => (f.span === null ? [] : [f.span])));
  let clean = "";
  let cursor = 0;
  for (const span of removed) {
    clean += text.slice(cursor, span.from);
    cursor = span.to;
  }
  clean += text.slice(cursor);

  /** A position in the text, as a position in the text with the markers taken out. */
  const cleanPosition = (position: number): number => {
    let shift = 0;
    for (const span of removed) {
      if (position >= span.to) shift += span.to - span.from;
      else if (position > span.from) return span.from - shift;
      else break;
    }
    return position - shift;
  };

  const seen = new Set<string>();
  const citations: WebCitation[] = [];
  for (const f of found) {
    let claim = "";
    if (f.span !== null) {
      const before = clean.slice(0, cleanPosition(f.span.from)).trimEnd();
      if (before !== "") claim = sentenceAt(clean, before.length - 1);
    }
    const key = `${f.url}\n${claim}`;
    if (seen.has(key)) continue;
    seen.add(key);
    citations.push({ url: f.url, title: f.title, text: claim });
  }
  return citations;
}

interface Inspected {
  status: string | null;
  incompleteReason: string | null;
  errorMessage: string | null;
  /** The answer, or null when the response holds none. */
  text: string | null;
  citations: WebCitation[];
  searches: number;
  usage: ReportedUsage;
}

/** Everything a Responses payload says, whether or not it holds an answer. */
function inspect(payload: unknown): Inspected | null {
  if (!isRecord(payload)) return null;
  const items: unknown[] = Array.isArray(payload.output) ? payload.output : [];

  const searches = items.filter((item) => isRecord(item) && item.type === "web_search_call").length;

  // A response can carry a message of commentary before the search and another
  // after it. Where the provider marks the answer, only that is the answer.
  const messages = items.filter((item): item is Record<string, unknown> => isRecord(item) && item.type === "message");
  const finals = messages.filter((m) => m.phase === "final_answer");
  const texts: string[] = [];
  const citations: WebCitation[] = [];
  for (const message of finals.length > 0 ? finals : messages) {
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (!isRecord(part) || part.type !== "output_text" || typeof part.text !== "string" || part.text.trim() === "") continue;
      texts.push(stripTracking(part.text));
      citations.push(...citationsOf(part.text, Array.isArray(part.annotations) ? part.annotations : []));
    }
  }

  return {
    status: typeof payload.status === "string" ? payload.status : null,
    incompleteReason: isRecord(payload.incomplete_details) && typeof payload.incomplete_details.reason === "string" ? payload.incomplete_details.reason : null,
    errorMessage: isRecord(payload.error) && typeof payload.error.message === "string" ? payload.error.message : null,
    text: texts.length === 0 ? null : texts.join("\n\n"),
    citations,
    searches,
    usage: isRecord(payload.usage) ? payload.usage : {},
  };
}

/**
 * The answer in a Responses payload, its sources, the searches it ran and the
 * usage it reported; or null when there is no complete answer in it.
 *
 * Null for anything that is not an object, a response that did not complete, and
 * one with no text in a message. Zero citations is not null: that is an answer
 * with nothing verifiable in it.
 */
export function parseWebSearchResponse(
  payload: unknown,
): { text: string; citations: WebCitation[]; searches: number; usage: ReportedUsage } | null {
  const read = inspect(payload);
  if (read === null || read.text === null) return null;
  if (read.status !== null && read.status !== "completed") return null;
  return { text: read.text, citations: read.citations, searches: read.searches, usage: read.usage };
}

// --- asking ----------------------------------------------------------------------

/**
 * The most searches one call may run. The probe's single search cost a cent and
 * used one; three is room to look a second and a third place up without letting
 * a prompt that says "keep looking" run the tool until the budget is gone.
 */
const MAX_SEARCHES_PER_CALL = 3;

/** A reasoning model spends part of this before it answers; the probe's answers used a few hundred. */
const DEFAULT_MAX_OUTPUT_TOKENS = 6000;

/** Two attempts at most: one retry for a transport failure, a 5xx or a cut-off answer. */
const MAX_ATTEMPTS = 2;

interface ResponsesRequest {
  model: string;
  instructions: string;
  input: string;
  max_output_tokens: number;
  store: false;
  reasoning?: { effort: "low" | "medium" | "high" };
  tools?: Array<{ type: "web_search"; user_location: { type: "approximate"; country: string } }>;
  max_tool_calls?: number;
  text?: { format: { type: "json_object" } };
}

function requestBody(route: ModelRoute, options: WebSearchOptions, maxOutputTokens: number): ResponsesRequest {
  const body: ResponsesRequest = {
    model: route.model,
    instructions: options.system,
    input: options.user,
    max_output_tokens: maxOutputTokens,
    // What is asked is about an employer, but there is no reason for the provider
    // to keep it.
    store: false,
  };
  if (isReasoningModel(route.model)) body.reasoning = { effort: options.reasoningEffort ?? "low" };
  if (options.jsonMode) {
    body.text = { format: { type: "json_object" } };
  } else {
    // The tool's default location is the US, which put an Australian employer's
    // own site below American namesakes in the probe. AU is what the probe's
    // prose call used.
    body.tools = [{ type: "web_search", user_location: { type: "approximate", country: "AU" } }];
    body.max_tool_calls = MAX_SEARCHES_PER_CALL;
  }
  return body;
}

function failure(problem: AskProblem, detail: string): AskFailure {
  return { ok: false, problem, detail };
}

/**
 * Text that is safe to put in a failure's detail: the key taken out, and no
 * control characters left in it.
 *
 * A request can fail in a way whose message quotes its own headers. Measured on
 * Node 24: an Authorization value holding a NUL, CR or LF makes the fetch throw
 * `Headers.append: "Bearer sk-..." is an invalid header value`, key and all.
 * The key is removed first, by value, and then anything that still looks like a
 * bearer credential, and only then are control characters replaced, so a key
 * that itself contains one is matched whole. Callers cut the text to length
 * after this, never before: a cut through the middle of a key would leave a
 * piece that no longer matches it.
 */
export function redactKey(text: string, key: string): string {
  let out = text;
  if (key !== "") out = out.split(key).join("[key]");
  return out.replace(/Bearer\s+[^\s"']*/gi, "Bearer [key]").replace(/[\u0000-\u001f\u007f]/g, " ");
}

/**
 * Room for one attempt under today's ceiling, reserved at the most the attempt
 * may cost: its id, or the failure that says there is no room.
 */
async function claimAttempt(
  route: ModelRoute,
  options: WebSearchOptions,
  maxOutputTokens: number,
  estimateUsd: number,
): Promise<AskFailure | { call: string }> {
  const searches = options.jsonMode ? 0 : MAX_SEARCHES_PER_CALL;
  const maxCostUsd = maxCallCostUsd(route.model, BUILT_IN_PRICES, options.system.length + options.user.length, maxOutputTokens, searches);
  const claimed = await claimCall({ route, estimateUsd, maxCostUsd, what: "this research call" });
  return "refused" in claimed ? failure("over_budget", claimed.refused) : claimed;
}

/** What the provider said was wrong, without risking the key: its own message, short. */
async function providerMessage(response: Response, key: string): Promise<string> {
  const body = (await response.text()).slice(0, 2000);
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === "string") {
      return redactKey(parsed.error.message, key).slice(0, 200);
    }
  } catch {
    // Not JSON: a gateway's page. The start of it is still the useful part.
  }
  return redactKey(body, key).slice(0, 200);
}

type Attempt<T> =
  | { done: true; result: AskResult<WebSearchAnswer<T>> }
  | { done: false; failure: AskFailure; moreRoom: boolean };

async function attemptOnce<T>(route: ModelRoute, options: WebSearchOptions, url: string, maxOutputTokens: number, call: string): Promise<Attempt<T>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(180_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${route.apiKey}` },
      body: JSON.stringify(requestBody(route, options, maxOutputTokens)),
    });
  } catch (err: unknown) {
    return { done: false, failure: failure("request_failed", redactKey(String(err), route.apiKey).slice(0, 200)), moreRoom: false };
  }

  if (!response.ok) {
    // Refused, so not billed: the reservation is settled at no tokens.
    await recordUsage(route, { input_tokens: 0, output_tokens: 0 }, false, undefined, call);
    // A 401 echoes part of the key in its message, so that one is never read.
    if (response.status === 401 || response.status === 403) {
      return { done: true, result: failure("bad_key", `the provider refused the key (HTTP ${String(response.status)})`) };
    }
    const problem = failure("provider_error", `HTTP ${String(response.status)}: ${await providerMessage(response, route.apiKey)}`);
    return response.status >= 500 ? { done: false, failure: problem, moreRoom: false } : { done: true, result: problem };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (err: unknown) {
    return { done: true, result: failure("unparseable", `the reply was not JSON: ${String(err).slice(0, 160)}`) };
  }
  const read = inspect(payload);
  if (read === null) return { done: true, result: failure("unparseable", "the reply was not a Responses object") };

  // Every answered response is metered, usable or not: each was paid for, and
  // its line settles the reservation. A call sent no tool has no search count,
  // and is recorded with none.
  const usable = read.status === "completed" && read.text !== null;
  await recordUsage(route, read.usage, usable, options.jsonMode ? undefined : { webSearchCalls: read.searches }, call);

  if (read.status === "incomplete") {
    if (read.incompleteReason === "max_output_tokens") {
      const truncated = failure(
        "truncated",
        `the model ran out of room before finishing, twice (up to ${String(maxOutputTokens)} tokens); this will be tried again on a later run.`,
      );
      return { done: false, failure: truncated, moreRoom: true };
    }
    return { done: true, result: failure("provider_error", `the response stopped early (${read.incompleteReason ?? "no reason given"})`) };
  }
  if (read.errorMessage !== null) return { done: true, result: failure("provider_error", read.errorMessage.slice(0, 200)) };
  if (read.status !== null && read.status !== "completed") {
    return { done: true, result: failure("provider_error", `the response did not complete (status ${read.status})`) };
  }
  if (read.text === null) return { done: true, result: failure("empty_reply", "the model returned no answer") };

  let value: unknown = read.text;
  if (options.jsonMode) {
    try {
      value = JSON.parse(unfence(read.text));
    } catch {
      return { done: true, result: failure("unparseable", `the model's answer is not JSON: ${read.text.slice(0, 160)}`) };
    }
  }
  const instrument = instrumentName(route);
  return {
    done: true,
    result: { ok: true, value: { value: value as T, citations: read.citations, searches: read.searches, instrument }, instrument },
  };
}

/**
 * Ask a provider's model, with or without its web search.
 *
 * `jsonMode: false` searches and answers in prose, and `T` is `string`.
 * `jsonMode: true` sends no tool and parses the answer as JSON into `T`.
 *
 * On the Claude CLI route only the JSON call is made, through the CLI, at no
 * cost (`askOnClaudeCli`). Otherwise refused before anything is sent when the
 * route is not a provider key (the local router has no search), when no profile is on the usage context, and when
 * the daily ceiling on research and writing has no room. The ceiling is read
 * again before the one retry, which is for a dropped connection, a 5xx or an
 * answer cut off by its length (asked again with twice the room).
 */
export async function askWithWebSearch<T>(route: ModelRoute, options: WebSearchOptions): Promise<AskResult<WebSearchAnswer<T>>> {
  const result = await ask<T>(route, options);
  // Whatever path a failure took to get here, its detail is checked once more
  // for the key before anybody can read it.
  return result.ok ? result : { ...result, detail: redactKey(result.detail, route.apiKey).slice(0, 400) };
}

/**
 * The JSON call on Danny's subscription, through the CLI with no tools: the
 * research notes are asked for this way. Filed under `research` as the
 * provider's call is, at no cost, and never asked of the ceiling.
 *
 * The search itself is not made here. The CLI returns no `url_citation`
 * annotations, so a prose answer from it would carry nothing verifiable;
 * `researchEmployer` asks the CLI for the facts and their pages directly and
 * checks every one against its page (research/employer-facts.ts).
 */
async function askOnClaudeCli<T>(route: ModelRoute, options: WebSearchOptions): Promise<AskResult<WebSearchAnswer<T>>> {
  if (!options.jsonMode) {
    return failure("no_route", "the Claude CLI researches an employer through researchEmployer, which asks for the facts and their pages; it has no prose search here");
  }
  return withUsageStep("research", async () => {
    const answer = await askClaudeCli(route, { system: `${options.system}\n\n${CLI_JSON_ONLY}`, prompt: options.user, tools: "none" });
    if (!answer.ok) return answer;
    const parsed = parseCliJsonAnswer<T>(answer.text, answer.instrument);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { value: parsed.value, citations: [], searches: 0, instrument: answer.instrument }, instrument: answer.instrument };
  });
}

async function ask<T>(route: ModelRoute, options: WebSearchOptions): Promise<AskResult<WebSearchAnswer<T>>> {
  if (route.kind === "claude-cli") return askOnClaudeCli<T>(route, options);
  if (route.kind !== "api-key") return failure("no_route", "web research needs a provider key");
  if (currentUsageProfile() === null) {
    return failure("no_profile", "research needs a profile on the usage context, so that its cost is recorded against it and counted against the daily ceiling");
  }
  let url: string;
  try {
    url = responsesUrl(route.url);
  } catch (err: unknown) {
    return failure("no_route", err instanceof Error ? err.message : String(err));
  }

  const estimateUsd = options.jsonMode ? CALL_ESTIMATE_USD.notes : CALL_ESTIMATE_USD.facts;

  return withUsageStep("research", async () => {
    let maxOutputTokens = options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    let last: AskFailure = failure("request_failed", "no attempt was made");
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const claimed = await claimAttempt(route, options, maxOutputTokens, estimateUsd);
      if ("ok" in claimed) return claimed;
      const outcome = await attemptOnce<T>(route, options, url, maxOutputTokens, claimed.call);
      if (outcome.done) return outcome.result;
      last = outcome.failure;
      if (outcome.moreRoom) maxOutputTokens *= 2;
    }
    return last;
  });
}
