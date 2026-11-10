// The Responses API's web search, as it really answered.
//
// The research step asks a model to look an employer up with the web_search
// tool, and its adapter reads what comes back. CLAUDE.md's rule for a new
// source is to probe it first and write against the payload that returned,
// never an imagined schema: an adapter written against a guessed shape finds
// nothing, and nothing looks exactly like an employer with nothing to say.
//
// Three fixtures, all saved by `src/probe-web-search.ts` on 20 October 2026
// (gpt-5.5, one search for RecordPoint) with nothing added to the payloads:
//
// - `web-search-response.json`: the prompt asked for a JSON object naming its
//   sources. The model put the URLs inside the JSON text and left
//   `annotations` empty. A prompt that asks for JSON therefore loses the
//   citations.
// - `web-search-prose-response.json`: a plain-prose prompt, no text.format,
//   `user_location` country AU. This is where `url_citation` annotations are,
//   and the shape the research adapter should read.
// - `web-search-json-mode-refusal.json`: what the first call was told when it
//   asked for text.format json_object beside the tool. The probe's parsed
//   fields, not the raw error body.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

interface UrlCitation {
  type: string;
  url?: string;
  title?: string;
  start_index?: number;
  end_index?: number;
}

interface MessageContent {
  type: string;
  text?: string;
  annotations?: UrlCitation[];
}

interface OutputItem {
  type: string;
  status?: string;
  action?: { type?: string; query?: string; queries?: string[] };
  content?: MessageContent[];
}

interface ResponsePayload {
  status: string;
  model: string;
  output: OutputItem[];
  usage: { input_tokens: number; output_tokens: number; total_tokens?: number };
  tool_usage?: { web_search?: { num_requests?: number } };
  tools?: Array<{ type: string; user_location?: { type?: string; country?: string } }>;
  text?: { format?: { type?: string } };
}

interface JsonModeRefusal {
  request_asked_for: { text: { format: { type: string } } };
  refusal: { status: number; message: string; param: string | null; code: string | null };
}

interface AnswerShape {
  summary?: string;
  sources?: string[];
}

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

async function load<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(join(HERE, "fixtures", name), "utf8")) as T;
}

/** The checks both answers share: it completed, searched, and reported usage. */
function checkBasics(label: string, payload: ResponsePayload): OutputItem[] {
  check(`${label}: the response completed`, payload.status === "completed", payload.status);
  const searches = payload.output.filter((o) => o.type === "web_search_call");
  check(`${label}: at least one search was made`, searches.length >= 1);
  check(
    `${label}: a search records the query it ran`,
    searches.every((s) => s.action?.type === "search" && typeof s.action.query === "string" && s.action.query !== ""),
  );
  check(
    `${label}: the tool usage counts the search`,
    payload.tool_usage?.web_search?.num_requests === searches.length,
    String(payload.tool_usage?.web_search?.num_requests),
  );
  check(
    `${label}: usage reports input and output tokens`,
    typeof payload.usage.input_tokens === "number" && typeof payload.usage.output_tokens === "number",
  );
  return payload.output;
}

function outputText(output: OutputItem[]): MessageContent[] {
  const message = output.find((o) => o.type === "message");
  return (message?.content ?? []).filter((c) => c.type === "output_text");
}

// --- the JSON-prompt sample ---------------------------------------------------

const jsonPayload = await load<ResponsePayload>("web-search-response.json");
const jsonContent = outputText(checkBasics("json prompt", jsonPayload));

check("json prompt: the answer is a message item with output_text", jsonContent.length >= 1);
check("json prompt: output_text carries an annotations array", jsonContent.every((c) => Array.isArray(c.annotations)));

// The prompt asked for JSON with a "sources" key, so the sources are in the text.
let answer: AnswerShape = {};
try {
  answer = JSON.parse(jsonContent[0]?.text ?? "") as AnswerShape;
} catch {
  answer = {};
}
check("json prompt: the answer text parses as the JSON the prompt asked for", typeof answer.summary === "string" && Array.isArray(answer.sources));
check(
  "json prompt: the sources the model names are http(s) URLs",
  (answer.sources ?? []).length >= 1 && (answer.sources ?? []).every((u) => /^https?:\/\//.test(u)),
);
// Pinned on purpose: asking for JSON gave the model somewhere else to put the
// URLs, and it left the annotations empty. Those sources are the model's own
// text, not tied to a search result.
check(
  "json prompt: no url_citation annotation came back (the URLs are only in the JSON text)",
  jsonContent.flatMap((c) => c.annotations ?? []).length === 0,
);

// --- the prose sample, where the citations are --------------------------------

const prosePayload = await load<ResponsePayload>("web-search-prose-response.json");
const proseContent = outputText(checkBasics("prose prompt", prosePayload));

check("prose prompt: the answer is a message item with output_text", proseContent.length >= 1);
check("prose prompt: no text.format was sent (the echo says text)", prosePayload.text?.format?.type === "text");
check(
  "prose prompt: the tool's user_location was set to AU and echoed back",
  prosePayload.tools?.[0]?.type === "web_search" && prosePayload.tools[0].user_location?.country === "AU",
  JSON.stringify(prosePayload.tools?.[0]?.user_location),
);

const proseText = proseContent[0]?.text ?? "";
const citations = proseContent.flatMap((c) => c.annotations ?? []);
check("prose prompt: the message carries at least one url_citation", citations.some((a) => a.type === "url_citation"), `${citations.length} annotations`);
check(
  "prose prompt: every annotation is a url_citation with a url, a title and an index span",
  citations.length >= 1 &&
    citations.every(
      (a) =>
        a.type === "url_citation" &&
        typeof a.url === "string" &&
        /^https?:\/\//.test(a.url) &&
        typeof a.title === "string" &&
        a.title !== "" &&
        Number.isInteger(a.start_index) &&
        Number.isInteger(a.end_index),
    ),
);
check(
  "prose prompt: start_index and end_index are a span inside the answer text",
  citations.every((a) => (a.start_index ?? -1) >= 0 && (a.end_index ?? 0) > (a.start_index ?? 0) && (a.end_index ?? 0) <= proseText.length),
);
// The span is the inline markdown marker the model wrote, "([host](url))", not
// the cited sentence. Cutting the answer at start_index removes the markers.
check(
  "prose prompt: the span covers the inline marker that holds the url",
  citations.every((a) => proseText.slice(a.start_index, a.end_index).includes(a.url ?? "\u0000")),
);
// The url the annotation gives still has OpenAI's tracking parameter on it.
check(
  "prose prompt: the citation urls carry utm_source=openai",
  citations.length >= 1 && citations.every((a) => /[?&]utm_source=openai$/.test(a.url ?? "")),
);

// --- the refusal --------------------------------------------------------------

const refusal = await load<JsonModeRefusal>("web-search-json-mode-refusal.json");
check("json_object beside web_search was refused with a 400", refusal.refusal.status === 400);
check("the refusal names JSON mode", /JSON mode/.test(refusal.refusal.message), refusal.refusal.message);
check("the refused request is the one that asked for json_object", refusal.request_asked_for.text.format.type === "json_object");

// --- the probe's request and URL ----------------------------------------------

// The probe's helpers are what the research step posts with. Importing the
// module must make no call, so this also holds that the script runs only when
// it is the entry point.
const { requestFor, responsesUrl } = await import("../src/probe-web-search.js");
check(
  "the Responses URL replaces the chat path",
  responsesUrl("https://api.openai.com/v1/chat/completions") === "https://api.openai.com/v1/responses",
  responsesUrl("https://api.openai.com/v1/chat/completions"),
);
let refusedNonChatUrl = false;
try {
  responsesUrl("https://router.local/v1/models");
} catch {
  refusedNonChatUrl = true;
}
check("a URL that is not a chat URL is refused rather than posted to", refusedNonChatUrl);

const proseRequest = requestFor("gpt-5.5", "RecordPoint", false, true);
check("the prose request sends no text.format", proseRequest.text === undefined);
check("the prose request locates the search in AU", proseRequest.tools[0]?.user_location?.country === "AU");
check("the prose request does not ask for JSON", !/json/i.test(proseRequest.input), proseRequest.input);
check("the json request asks for json_object beside the tool", requestFor("gpt-5.5", "RecordPoint", true).text?.format.type === "json_object");
check("a model that takes no reasoning effort is not sent one", requestFor("gpt-4.1", "RecordPoint", false).reasoning === undefined);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
