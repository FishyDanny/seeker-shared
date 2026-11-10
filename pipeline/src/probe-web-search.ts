// Probe: what the Responses API's web_search tool answers with.
//
// The research step asks a model to look an employer up on the web before any
// document about a role is written. CLAUDE.md's rule for every new source is
// to probe it and write the adapter against the payload that came back, never
// against an imagined schema: an adapter written to a guessed shape finds
// nothing, and nothing is indistinguishable from an employer with nothing to
// say. This script makes that one call and prints the answer untouched.
//
// ## What it is
//
// A small script: node built-ins, the global fetch, and one pipeline import,
// `loadEnv` from ./env.js. It is copied beside env.ts in the Pi's app container
// and run there with the container's tsx, so `loadEnv` finds the root .env
// exactly as it does for every pipeline step (the app container's process
// environment does not hold the key; the mounted file does). It reads
// `OPENAI_API_KEY` and `SEEKER_WRITER_MODEL` (default gpt-5.5) and nothing
// else. It never prints, logs or echoes anything the loader read, and never
// the request headers. The model name it used goes to stderr.
//
// ## What it asks, and in what order
//
// At most two calls to `responsesUrl(...)` per run (`--no-json` makes the one
// plain call a later run needs). The first asks for
// `text.format: { type: "json_object" }` beside the web_search tool, because
// the research step would like a JSON answer and whether the tool allows one is
// not something to assume. If that is refused with a 400 naming the format, the
// second call repeats the request without it. Any other failure stops the
// probe: retrying a 401 or a 500 would spend a call learning nothing about the
// format.
//
// The request is capped (one search asked for, `max_tool_calls`, a low
// reasoning effort where the model takes one, `max_output_tokens`) so a probe
// costs cents. Json mode
// requires the word JSON to appear in the input, so the prompt says it; a 400
// for that reason would otherwise read as the tool refusing the format.
//
// ## Prose mode
//
// The first run (20 October 2026) learned two things: json_object is refused
// beside the tool ("Web Search cannot be used with JSON mode."), and a prompt
// that asks for JSON naming its sources gets the URLs written inside the JSON
// text with `annotations` left empty. `--prose` is the probe for citations:
// a plain question about a real Australian employer, no `text.format`, the
// tool's `user_location` set to country AU (the tool defaulted it to US), and
// exactly one call, never a retry.
//
// ## What it prints
//
// stdout is the response body of the call that succeeded, re-indented and
// otherwise unchanged. Redirect it into the fixture. stderr carries a
// `probe-result` line saying which call was accepted, what a refusal said, and
// the usage the response reported.

import { writeFile } from "node:fs/promises";
import { loadEnv } from "./env.js";

/** The chat completions URL the api-key route posts to; the Responses URL derives from it. */
const CHAT_URL = "https://api.openai.com/v1/chat/completions";

const DEFAULT_MODEL = "gpt-5.5";
const DEFAULT_COMPANY = "RecordPoint";

/** The Responses endpoint beside a chat completions URL. Refuses a URL that is not one. */
export function responsesUrl(chatUrl: string): string {
  const suffix = "/chat/completions";
  const trimmed = chatUrl.trim().replace(/\/+$/, "");
  if (!trimmed.endsWith(suffix)) {
    throw new Error(`responsesUrl: not a chat completions URL, so there is no Responses URL beside it: ${chatUrl}`);
  }
  return `${trimmed.slice(0, trimmed.length - suffix.length)}/responses`;
}

interface WebSearchTool {
  type: "web_search";
  user_location?: { type: "approximate"; country: string };
}

interface ResponsesRequest {
  model: string;
  input: string;
  tools: WebSearchTool[];
  reasoning?: { effort: "low" };
  max_output_tokens: number;
  max_tool_calls: number;
  text?: { format: { type: "json_object" } };
}

interface ResponsesUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

interface ResponsesPayload {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  usage?: ResponsesUsage;
}

interface ApiErrorBody {
  error?: { message?: string; type?: string; code?: string; param?: string };
}

interface Attempt {
  withJsonObject: boolean;
  status: number;
  ok: boolean;
  bodyText: string;
}

interface Refusal {
  status: number;
  message: string;
  param: string | null;
  code: string | null;
}

function promptFor(company: string, prose: boolean): string {
  if (prose) {
    return (
      `Use web search once to find out what ${company}, an Australian software company, does and where its head office is. ` +
      `Answer in two or three short sentences of plain prose and cite your sources.`
    );
  }
  return (
    `Use web search once to find out what ${company} does, where it is based and roughly how many people it employs. ` +
    `Reply with one JSON object with the keys "summary" and "sources", under 80 words in total.`
  );
}

/** The gpt-5 and o-series take a reasoning effort; every other model refuses one. Mirrors ai/client.ts. */
function takesReasoningEffort(model: string): boolean {
  return /^(gpt-5|o\d)/.test(model);
}

export function requestFor(model: string, company: string, withJsonObject: boolean, prose = false): ResponsesRequest {
  const request: ResponsesRequest = {
    model,
    input: promptFor(company, prose),
    tools: [prose ? { type: "web_search", user_location: { type: "approximate", country: "AU" } } : { type: "web_search" }],
    // A ceiling, not a target. A reasoning model spends part of it before it
    // answers, and a response cut off there is status "incomplete" with no
    // message item, which would spend the call and save nothing to test.
    max_output_tokens: 6000,
    max_tool_calls: 2,
  };
  if (takesReasoningEffort(model)) request.reasoning = { effort: "low" };
  if (withJsonObject) request.text = { format: { type: "json_object" } };
  return request;
}

async function post(url: string, key: string, request: ResponsesRequest): Promise<Attempt> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(180_000),
  });
  return {
    withJsonObject: request.text !== undefined,
    status: response.status,
    ok: response.ok,
    bodyText: await response.text(),
  };
}

function parseError(bodyText: string): ApiErrorBody["error"] {
  try {
    return (JSON.parse(bodyText) as ApiErrorBody).error;
  } catch {
    return undefined;
  }
}

/**
 * Whether a refusal is about the response format. Only a 400 whose own words
 * name the format earns the second call; the message of a 401 echoes a masked
 * part of the key, so it is never consulted.
 */
function namesTheFormat(attempt: Attempt): boolean {
  if (attempt.status !== 400) return false;
  const error = parseError(attempt.bodyText);
  const haystack = `${error?.message ?? ""} ${error?.param ?? ""} ${error?.code ?? ""}`;
  return /format|json_object/i.test(haystack);
}

function refusalOf(attempt: Attempt): Refusal {
  const error = parseError(attempt.bodyText);
  return {
    status: attempt.status,
    message: error?.message ?? "",
    param: error?.param ?? null,
    code: error?.code ?? null,
  };
}

/** What can be said about a failed call without risking the key: its status, type and code. */
function describeFailure(attempt: Attempt): string {
  const error = parseError(attempt.bodyText);
  const detail = attempt.status === 400 ? error?.message : undefined;
  return `HTTP ${attempt.status} type=${error?.type ?? "?"} code=${error?.code ?? "?"}${detail ? ` message=${detail}` : ""}`;
}

function argValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

async function main(args: string[]): Promise<number> {
  // Only the entry point loads the root .env, never an import of this file.
  loadEnv();
  const key = (process.env.OPENAI_API_KEY ?? "").trim();
  if (key === "") {
    console.error("probe: OPENAI_API_KEY is not set in the environment or the root .env, so no call was made.");
    return 2;
  }
  // Empty counts as unset: compose writes a blank variable on a host that does not set it.
  const model = (process.env.SEEKER_WRITER_MODEL ?? "").trim() || DEFAULT_MODEL;
  console.error(`probe: model=${model} reasoning_effort=${takesReasoningEffort(model) ? "low" : "not sent"}`);
  const company = argValue(args, "--company") ?? DEFAULT_COMPANY;
  const outPath = argValue(args, "--out");
  const url = responsesUrl(CHAT_URL);
  // --no-json skips the json_object attempt, so a second run can make the
  // plain call without editing this file on the host it runs on.
  // --prose implies it: prose mode asks no JSON and never retries.
  const prose = args.includes("--prose");
  const skipJsonObject = prose || args.includes("--no-json");

  let calls = 1;
  let accepted = await post(url, key, requestFor(model, company, !skipJsonObject, prose));
  let refusal: Refusal | null = null;

  if (!accepted.ok && accepted.withJsonObject && namesTheFormat(accepted)) {
    refusal = refusalOf(accepted);
    console.error(`probe: json_object beside web_search was refused: ${describeFailure(accepted)}`);
    calls = 2;
    accepted = await post(url, key, requestFor(model, company, false));
  }

  if (!accepted.ok) {
    console.error(`probe: the call failed after ${calls} call(s): ${describeFailure(accepted)}`);
    return 1;
  }

  const payload = JSON.parse(accepted.bodyText) as ResponsesPayload;
  const result = {
    model,
    company,
    mode: prose ? "prose" : "json",
    calls,
    // "not_tried" when --no-json skipped it; otherwise whether the call that
    // carried json_object was accepted.
    json_object_with_web_search: skipJsonObject ? "not_tried" : accepted.withJsonObject ? "accepted" : "refused",
    refusal,
    response_status: payload.status ?? null,
    incomplete_details: payload.incomplete_details ?? null,
    usage: payload.usage ?? null,
  };
  console.error(`probe-result: ${JSON.stringify(result)}`);

  const text = `${JSON.stringify(JSON.parse(accepted.bodyText), null, 2)}\n`;
  if (outPath !== undefined) {
    await writeFile(outPath, text, "utf8");
  } else {
    process.stdout.write(text);
  }
  return 0;
}

// Run only as the entry point. Importing this file for responsesUrl must make
// no call. The check is on the script name rather than import.meta so the same
// file also runs under a CommonJS loader, which is what a loose .ts file in a
// container's temp directory gets.
const entry = process.argv[1] ?? "";
if (/probe-web-search\.[cm]?[jt]s$/.test(entry.replace(/\\/g, "/"))) {
  main(process.argv.slice(2)).then(
    (code) => {
      // exitCode rather than exit(): a large body piped to stdout is not cut short.
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(`probe: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
