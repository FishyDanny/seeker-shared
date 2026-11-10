// One chat completion, asked for properly and read honestly.
//
// `email-scan.ts` and `draft-blocks.ts` each grew their own copy of this call
// and they disagree about several things that matter. This is the third caller,
// and rather than a third copy it is the shared one — the other two are left
// alone deliberately, because changing what a working mail classifier sends is
// not part of what this was written for.
//
// ## What it does that the other two do not
//
// **It reads `finish_reason`.** Neither existing caller does, and CLAUDE.md
// records what that cost: on 28 August 2026 a reasoning model spent all 120
// permitted tokens on `reasoning_content`, answered `"Here is the"` with
// `finish_reason: "length"`, and the caller read that as "no answer" — a
// truncated reply and a refusal are indistinguishable, and the fix applied at
// the time was to raise the budget rather than to look at the field. A truncated
// answer is a specific, reportable, retryable thing and this says so.
//
// **It distinguishes failures.** A discriminated `problem` rather than `null`,
// which is the shape `draft-blocks.ts` already uses and the shape that lets a
// caller tell "this host has no key" from "the provider is down" from "the model
// answered something that is not JSON".
//
// **It never retries a refusal.** A timeout or a 5xx is worth one retry because
// the same request may well succeed. A 400, a 401 or an unparseable answer is
// not: the same request produces the same answer, and a retry loop against a
// paid endpoint is somebody's money.

import { AsyncLocalStorage } from "node:async_hooks";
import { modelRoute, NO_ROUTE_DETAIL, type ModelRoute, type RouterPurpose } from "../model-route.js";
import { askClaudeCli, claudeCliInstrument } from "./claude-cli.js";
import { extractJsonObject, readJsonObject } from "./json-object.js";
import { BUILT_IN_PRICES, maxCallCostUsd } from "./prices.js";
import { recordUsage, type ReportedUsage } from "./usage.js";

export { extractJsonObject };

export type AskProblem =
  | "no_route"
  | "request_failed"
  | "bad_key"
  | "provider_error"
  | "truncated"
  | "empty_reply"
  | "unparseable"
  /**
   * Nothing was sent because the daily ceiling on research and writing has no
   * room for the call, or because the record of what was spent could not be
   * read. Expected on a busy day, and a reason to stop rather than to retry.
   */
  | "over_budget"
  /**
   * Nothing was sent because no profile is on the usage context to file the
   * call under. A call made anyway would be recorded outside the ceiling.
   */
  | "no_profile"
  /**
   * Claude's usage limit on Danny's subscription is reached (ai/claude-cli.ts).
   * Expected on a heavy day, as the ceiling is, and a reason to stop the run
   * cleanly rather than to retry: every later call would get the same answer
   * until the limit resets.
   */
  | "usage_limit"
  /**
   * The Claude CLI cannot answer on this host: not installed, not signed in,
   * or several exits in a row it did not explain and nothing else
   * (ai/claude-cli.ts, `counted`). It stops the run, because every later call
   * would fail the same way, and unlike the limit it is a fault somebody has
   * to fix. One exit it does not explain is that role's `provider_error`.
   */
  | "cli_failed"
  /**
   * Claude did not answer several calls in a row (ai/claude-cli.ts,
   * `UNANSWERED_LIMIT`), with a timeout, a 5xx or "Overloaded" among them. It
   * stops the run cleanly, as the limit does: an incident on Anthropic's side
   * is not a fault on this host, and every role it reached waits for the next
   * run.
   */
  | "claude_unavailable"
  /**
   * The API refused this one request through the Claude CLI: a 4xx other than
   * 429, or a prompt too long for the model (ai/claude-cli.ts). That role's
   * failure, recorded so it is not asked again today; not a role that waits,
   * which every cycle would choose and ask again (re-review Important 2,
   * 23 October 2026). Several in a row are this host's fault: `cli_failed`.
   */
  | "request_refused";

export interface AskFailure {
  ok: false;
  problem: AskProblem;
  detail: string;
}

export interface AskSuccess<T> {
  ok: true;
  value: T;
  /** What actually answered, for `scored_by` and `written_by`. */
  instrument: string;
}

export type AskResult<T> = AskSuccess<T> | AskFailure;

export interface AskOptions {
  system: string;
  user: string;
  /**
   * Generous by default, and generous for a reason.
   *
   * A reasoning model spends its budget thinking before it writes anything, so a
   * budget sized for the answer produces no answer at all. The failure is
   * silent unless `finish_reason` is read, which is why this is paired with
   * reading it.
   */
  maxTokens?: number;
  timeoutMs?: number;
  /** 0 for scoring. Slightly above it for prose, which is unreadable at 0. */
  temperature?: number;
  /**
   * How hard a reasoning model thinks before answering. Sent only to a model
   * that takes it (see `isReasoningModel`); ignored for every other.
   */
  reasoningEffort?: "minimal" | "low" | "medium" | "high";
}

/**
 * The gpt-5 and o-series families take a different request.
 *
 * Measured on 12 October 2026 against gpt-5.5: `max_tokens` is refused with a
 * 400 ("Use 'max_completion_tokens' instead") and a temperature other than the
 * default is refused too. `askJson` never retries a 400, correctly, so pointing
 * `SEEKER_OPENAI_MODEL` at one of these without this would stop every call of a
 * night at the first request. Their thinking is billed out of the completion
 * budget, so the default budget is larger as well.
 */
export function isReasoningModel(model: string): boolean {
  return /^(gpt-5|o\d)/.test(model);
}

/** The model-dependent half of a chat completion request. */
export function requestShape(model: string, options: AskOptions): Record<string, unknown> {
  if (isReasoningModel(model)) {
    return {
      max_completion_tokens: options.maxTokens ?? 16_000,
      ...(options.reasoningEffort === undefined ? {} : { reasoning_effort: options.reasoningEffort }),
    };
  }
  return { temperature: options.temperature ?? 0, max_tokens: options.maxTokens ?? 4000 };
}

/**
 * How an instrument names itself on the record.
 *
 * `api-key:gpt-4o-mini`, `local-router:big-pickle`. The family is what a policy
 * matches on and the model is what makes the row reproducible six weeks later —
 * CLAUDE.md's rule that two numbers on one scale from two instruments are not
 * the same measurement needs the second half to be true, and a policy that had
 * to name an exact model version would break on a provider bump.
 *
 * On the Claude CLI the route names an alias (`opus`), and the model it
 * resolves to is known only once the CLI has answered for it. So this names
 * the model that last answered for that alias in this process, or the alias
 * before any has (`claudeCliModel`): a record written after its answer, as
 * `written_by` and the reviewer's are, names what wrote it. With an effort set
 * it names that too, `claude-cli:<model>@<effort>` (`claudeCliInstrument`).
 */
export function instrumentName(route: ModelRoute): string {
  return route.kind === "claude-cli" ? claudeCliInstrument(route.model, route.effort ?? null) : `${route.kind}:${route.model}`;
}

/**
 * The route this host has, or a failure that says what to do about it.
 * `judge` asks the router for its judgement model (`SEEKER_ROUTER_JUDGE_MODEL`)
 * when it is the router that answers.
 */
export function resolveRoute(defaultModel: string, purpose: RouterPurpose = "default"): ModelRoute | AskFailure {
  const route = modelRoute(defaultModel, purpose);
  if (route === null) return { ok: false, problem: "no_route", detail: NO_ROUTE_DETAIL };
  return route;
}

interface ChatPayload {
  choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  usage?: ReportedUsage;
}

/** What an attempt is, as the gate is told it before the attempt is sent. */
export interface GatedAttempt {
  route: ModelRoute;
  /** The most the attempt may cost (`maxCallCostUsd`), which is what it is reserved at. */
  maxCostUsd: number;
}

/**
 * Asked before every attempt of a paid call: the reason it may not be made, or
 * the id it was recorded under before it is sent (`ai/usage.ts`), which the
 * line for its answer then settles.
 */
export type AttemptGate = (attempt: GatedAttempt) => Promise<AskFailure | { call: string }>;

/**
 * The gate in force for the calls `work` makes, held per async call chain.
 *
 * Added 21 October 2026 for the daily ceiling on research and writing
 * (`spend.ts`). A caller that writes a resume or a letter asks the ceiling
 * before it calls, and that is not enough on its own: `askJson` retries a
 * dropped connection, a 5xx and a cut-off answer by itself, and each retry is a
 * second paid request that a reading taken before the first one never saw. So
 * the gate is consulted here, at the start of every attempt, retries included,
 * and an attempt it refuses is not sent.
 *
 * A scope rather than a field on `AskOptions`, because the writers build their
 * options several calls down from the code that knows a ceiling applies; a
 * field every one of them had to remember to pass on is a field one of them
 * one day does not.
 *
 * Since 22 October 2026 the gate also records the attempt before it is sent,
 * at the most it may cost, and the answer's line settles it (`spend.ts`
 * `claimCall`). An attempt our own timeout aborts, or whose connection drops
 * after the provider started, is then still on the record, at its maximum,
 * and the next attempt asks the ceiling about a record that counts it.
 */
const attemptGate = new AsyncLocalStorage<AttemptGate>();

export function withAttemptGate<T>(gate: AttemptGate, work: () => Promise<T>): Promise<T> {
  return attemptGate.run(gate, async () => work());
}

/**
 * Ask for a JSON object and parse it.
 *
 * The generic is a promise about what the caller expects, not a check — nothing
 * here validates the shape, deliberately. Every caller validates against what it
 * is going to do with the answer, which is stricter than a schema check and is
 * the only kind that catches a plausible wrong value.
 */
export async function askJson<T>(
  route: ModelRoute,
  options: AskOptions,
  attempt = 0,
): Promise<AskResult<T>> {
  // Danny's subscription, through the CLI. It costs no dollars, so the
  // ceiling's gate is not asked and nothing is reserved: a spent ceiling must
  // not stop a call it would count as nothing. The CLI records its own line.
  if (route.kind === "claude-cli") return askJsonOnClaudeCli<T>(route, options);
  // Every attempt, the retries below included, is asked first, and recorded at
  // the most it may cost before it is sent. Nothing is sent when the answer is
  // no, so nothing is recorded either.
  const gate = attemptGate.getStore();
  let call: string | undefined;
  if (gate !== undefined) {
    const shape = requestShape(route.model, options);
    const outputBudget = Number(shape.max_completion_tokens ?? shape.max_tokens ?? 0);
    // The built-in router costs nothing per call, and its answer is counted at
    // nothing (spend.ts); its model has no price, so priced like a provider's it
    // was reserved at the unpriced amount and a timeout stood at that (re-review N5).
    const claimed = await gate({
      route,
      maxCostUsd:
        route.kind === "local-router"
          ? 0
          : maxCallCostUsd(route.model, BUILT_IN_PRICES, options.system.length + options.user.length, outputBudget),
    });
    if ("ok" in claimed) return claimed;
    call = claimed.call;
  }
  let response: Response;
  try {
    response = await fetch(route.url, {
      method: "POST",
      signal: AbortSignal.timeout(options.timeoutMs ?? 180_000),
      headers: {
        "content-type": "application/json",
        // Omitted rather than sent empty, as draft-blocks.ts records: a router
        // that checks would refuse a blank bearer with a message about a bad
        // key, which sends somebody to fix a key they never set.
        ...(route.apiKey === "" ? {} : { authorization: `Bearer ${route.apiKey}` }),
      },
      body: JSON.stringify({
        model: route.model,
        // Explicit. The local router streams by default, and a stream parsed as
        // one JSON body yields nothing at all.
        stream: false,
        ...requestShape(route.model, options),
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: options.system },
          { role: "user", content: options.user },
        ],
      }),
    });
  } catch (err: unknown) {
    const detail = String(err).slice(0, 200);
    // One retry, and only for a transport failure. The same request may well
    // succeed; a refused one will not, and looping on it spends somebody's money
    // to be told the same thing.
    if (attempt === 0) return askJson<T>(route, options, 1);
    return { ok: false, problem: "request_failed", detail };
  }

  if (!response.ok) {
    // The provider answered and refused: no usage, and nothing billed. A
    // reserved attempt is settled at no tokens, so the ceiling stops counting
    // its maximum.
    if (call !== undefined) await recordUsage(route, { prompt_tokens: 0, completion_tokens: 0 }, false, undefined, call);
    const body = (await response.text()).slice(0, 200);
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        problem: "bad_key",
        detail: `the provider refused the key (HTTP ${response.status}): ${body}`,
      };
    }
    if (response.status >= 500 && attempt === 0) return askJson<T>(route, options, 1);
    return {
      ok: false,
      problem: "provider_error",
      detail: `HTTP ${response.status}: ${body}`,
    };
  }

  let payload: ChatPayload;
  try {
    payload = (await response.json()) as ChatPayload;
  } catch (err: unknown) {
    return { ok: false, problem: "unparseable", detail: `the reply was not JSON: ${String(err).slice(0, 160)}` };
  }

  const choice = payload.choices?.[0];
  const content = choice?.message?.content;

  // Every answered response is metered, including the ones about to be
  // retried: each was a separate request and each was paid for. A refusal
  // before this point (a 4xx) is not billed; a reserved one was settled at no
  // tokens above. A dropped connection or a reply that would not parse leaves a
  // reserved attempt standing at its maximum. See ai/usage.ts for why absent
  // counts stay null.
  await recordUsage(
    route,
    payload.usage,
    choice?.finish_reason !== "length" && typeof content === "string" && content.trim() !== "",
    undefined,
    call,
  );

  // Read before the content is judged, so that a truncated answer is reported as
  // truncated rather than as nonsense. This is the field neither existing caller
  // looks at, and the one that made a whole class of failure invisible.
  if (choice?.finish_reason === "length") {
    const budget = options.maxTokens ?? (isReasoningModel(route.model) ? 16_000 : 4000);
    // Retried, and the reason is specific to how the router works rather than to
    // token arithmetic.
    //
    // `auto/best-fast` resolves to a different model on every call — the August
    // validation measured that directly, and it is why router-classified mail
    // was described as a coin flip per message. Some of what it lands on reasons
    // at length and never gets to an answer, and no budget fixes that: the same
    // request was refused at 8,000 tokens and again at 16,000, with a third of
    // the prompt removed in between.
    //
    // So the first retry doubles the room, in case the budget really was tight,
    // and the second simply asks again — which on this route is a fresh roll for
    // a different model. Three attempts and then it is reported, because a loop
    // against a paid endpoint is somebody's money and a loop against a free one
    // still holds the run open.
    if (attempt === 0) return askJson<T>(route, { ...options, maxTokens: budget * 2 }, 1);
    if (attempt === 1) return askJson<T>(route, options, 2);
    return {
      ok: false,
      problem: "truncated",
      detail:
        `the model ran out of room before finishing, three times (up to ${String(budget)} tokens). ` +
        "On this route the model is chosen per call, so some answer and some reason without " +
        "finishing; this role will be tried again on the next run.",
    };
  }

  if (typeof content !== "string" || content.trim() === "") {
    return { ok: false, problem: "empty_reply", detail: "the model returned no content" };
  }

  return parseJsonAnswer<T>(content, instrumentName(route));
}

/**
 * What every JSON call on the CLI is also told. `response_format` asks a
 * provider for JSON; the CLI has no such switch, so the request says it.
 */
export const CLI_JSON_ONLY = "Answer with the JSON object alone: nothing before it, nothing after it.";

/**
 * `askJson` on the Claude CLI: no tools, the prompt on stdin, the JSON object
 * taken out of the answer (`parseCliJsonAnswer`). No retry here: the CLI
 * path's failures are a role that waits (a timeout, a refusal), or a run that
 * stops (the limit, a CLI that cannot answer, several calls in a row
 * unanswered), and asking again would change neither.
 */
async function askJsonOnClaudeCli<T>(route: ModelRoute, options: AskOptions): Promise<AskResult<T>> {
  const answer = await askClaudeCli(route, {
    system: `${options.system}\n\n${CLI_JSON_ONLY}`,
    prompt: options.user,
    tools: "none",
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  if (!answer.ok) return answer;
  return parseCliJsonAnswer<T>(answer.text, answer.instrument);
}

/**
 * An answer from the Claude CLI, as JSON: the one object in it, taken out of
 * whatever prose or fence surrounds it and otherwise exactly as written, and
 * nothing when it holds two (ai/json-object.ts). For the CLI route only, where nothing asks for JSON but
 * the request's own words, and Claude closes a turn that searched with a
 * sentence before the object (review I2). A provider's answer is still read by
 * `parseJsonAnswer`, which takes off a fence and nothing else.
 */
export function parseCliJsonAnswer<T>(content: string, instrument: string): AskResult<T> {
  // Whatever reading it does, that role's answer is unreadable and the run goes
  // on: the answer is the model's, which an advertisement can steer, and a
  // throw here would end every role after it (security finding B).
  let why = "it could not be read";
  try {
    const reading = readJsonObject(content);
    if (reading.object !== null) return { ok: true, value: JSON.parse(reading.object) as T, instrument };
    why = reading.why;
  } catch {
    // Read below as no object.
  }
  // Why, then how it begins: the record keeps this and nothing else of the
  // answer, and the CLI keeps no transcript (Ferrero's review, 26 October 2026).
  return {
    ok: false,
    problem: "unparseable",
    detail: `the model's answer holds no JSON object (${why.slice(0, CLI_WHY_MAX)}); it begins: ${content.slice(0, 160)}`,
  };
}

/** The longest reason an unreadable CLI answer's detail carries. */
const CLI_WHY_MAX = 600;

/** A model's answer, as JSON, with a fence taken off and nothing else repaired. */
export function parseJsonAnswer<T>(content: string, instrument: string): AskResult<T> {
  try {
    return { ok: true, value: JSON.parse(unfence(content)) as T, instrument };
  } catch {
    return { ok: false, problem: "unparseable", detail: `the model's answer is not JSON: ${content.slice(0, 160)}` };
  }
}

/**
 * Take a markdown code fence off an answer that has one.
 *
 * `response_format: { type: "json_object" }` is a request, not a guarantee, and
 * several of the models the local router picks answer with the JSON wrapped in
 * ```json anyway. That is not a bad answer -- it is a correct answer in a
 * wrapper -- and rejecting it lost whole roles for a reason that has nothing to
 * do with their content.
 *
 * Deliberately narrow. It removes a fence and nothing else: no bracket
 * balancing, no extracting the first JSON-looking span out of prose, no
 * repairing a truncated object. Those would be guesses about what the model
 * meant, and a guess here lands in somebody's evaluation.
 */
export function unfence(raw: string): string {
  const text = raw.trim();
  if (!text.startsWith("```")) return text;
  const withoutOpen = text.replace(/^```[a-zA-Z]*\s*\n?/, "");
  return withoutOpen.replace(/\n?```\s*$/, "").trim();
}

/** One line, for a log, saying what went wrong and what to do. */
export function describeFailure(failure: AskFailure): string {
  switch (failure.problem) {
    case "no_route":
      return failure.detail;
    case "bad_key":
      return `${failure.detail} — set a working key on the AI page, or switch to the built-in model.`;
    case "truncated":
      return `${failure.detail} — this one was not scored and will be tried again.`;
    case "usage_limit":
      return `${failure.detail} — nothing more is asked of Claude until it resets.`;
    case "cli_failed":
    case "claude_unavailable":
    case "request_refused":
      return failure.detail;
    default:
      return `${failure.problem}: ${failure.detail}`;
  }
}
