// The web search client: what it reads from the Responses API, what it sends,
// and when it refuses to spend.
//
// Written against the three payloads `probe-web-search.ts` saved from the real
// API on 20 October 2026 (`test/fixtures/web-search-*.json`), never an imagined
// shape. Five things were measured there and each is held here:
//
// - a prose prompt brings `url_citation` annotations back and a prompt that asks
//   for JSON does not, so only an annotation is a verified source;
// - the annotation's span covers the inline `([host](url))` marker, not the
//   claim, so the sentence a marker backs is worked out here;
// - the cited URLs carry OpenAI's `utm_source=openai`, which is stripped;
// - JSON mode is refused beside the tool, so the two are never sent together;
// - the response's own usage and its search calls are what get metered.
//
// The spending rules are the other half. A call is refused, with nothing sent,
// when the route is not a provider key, when no profile is on the usage context
// (the call would be filed outside the daily ceiling), and when the ceiling is
// spent; and the ceiling is read again before every retry, because a snapshot
// taken before the first attempt is not a stop.
//
// Nothing here touches the network: `globalThis.fetch` is stubbed and restored.

import { appendFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Set before any date is read, so the local day below is Sydney's on every host.
process.env.TZ = "Australia/Sydney";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-websearch-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "sync"), { recursive: true });
await mkdir(join(ROOT, "profiles"), { recursive: true });
// The ceiling is one total for the host since 22 October 2026, so every case
// below shares it. A high one, so the calls the cases make (and the attempts
// that got no answer, which count at their maximum) never reach it by
// accident; the cases that test the stop spend far past it on purpose, and
// take their spending away again after.
await mkdir(join(ROOT, "config"), { recursive: true });
await writeFile(join(ROOT, "config", "seeker.json"), JSON.stringify({ dailyWritingBudgetUsd: 100 }), "utf8");

const HERE = dirname(fileURLToPath(import.meta.url));
const { askWithWebSearch, parseWebSearchResponse, responsesUrl } = await import("../src/ai/web-search.js");
const { localDay, setUsageContext } = await import("../src/ai/usage.js");
type ModelRoute = import("../src/model-route.js").ModelRoute;
type WebSearchOptions = import("../src/ai/web-search.js").WebSearchOptions;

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

async function fixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(HERE, "fixtures", name), "utf8")) as unknown;
}

/** Text built from pieces and markers, with the annotations that go with it. */
interface Marker {
  url: string;
  title?: string;
  label?: string;
}
function cited(parts: Array<string | Marker>): { text: string; annotations: Array<Record<string, unknown>> } {
  let text = "";
  const annotations: Array<Record<string, unknown>> = [];
  for (const part of parts) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    const marker = `([${part.label ?? "example.com"}](${part.url}))`;
    annotations.push({ type: "url_citation", start_index: text.length, end_index: text.length + marker.length, title: part.title ?? "A page", url: part.url });
    text += marker;
  }
  return { text, annotations };
}

/** A completed Responses payload holding only an answer, with no search before it. */
function answerOnly(text: string): Record<string, unknown> {
  return {
    status: "completed",
    output: [{ type: "message", phase: "final_answer", content: [{ type: "output_text", text, annotations: [] }] }],
    usage: { input_tokens: 100, output_tokens: 20 },
  };
}

/** A completed Responses payload with one search and one answer. */
function payload(text: string, annotations: unknown[] = [], over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: "completed",
    output: [
      { type: "web_search_call", status: "completed", action: { type: "search", query: "q" } },
      {
        type: "message",
        status: "completed",
        phase: "final_answer",
        role: "assistant",
        content: [{ type: "output_text", text, annotations }],
      },
    ],
    usage: { input_tokens: 100, output_tokens: 20 },
    ...over,
  };
}

console.log("\nThe Responses URL sits beside the chat URL\n");
{
  check(
    "the Responses URL replaces the chat path",
    responsesUrl("https://api.openai.com/v1/chat/completions") === "https://api.openai.com/v1/responses",
  );
  check("a trailing slash does not matter", responsesUrl("https://api.openai.com/v1/chat/completions/") === "https://api.openai.com/v1/responses");
  let refused = false;
  try {
    responsesUrl("https://router.local/v1/models");
  } catch {
    refused = true;
  }
  check("a URL that is not a chat URL is refused rather than posted to", refused);
}

console.log("\nThe measured payloads are read as they came back\n");
{
  const prose = parseWebSearchResponse(await fixture("web-search-prose-response.json"));
  check("the prose fixture parses", prose !== null);
  const [first, second] = prose?.citations ?? [];
  check("it carries both url_citation annotations", prose?.citations.length === 2, String(prose?.citations.length));
  check("and the search it ran", prose?.searches === 1, String(prose?.searches));
  check("and the usage as it arrived", prose?.usage.input_tokens === 10770 && prose?.usage.output_tokens === 116, JSON.stringify(prose?.usage));
  check(
    "the cited URLs have OpenAI's tracking parameter stripped",
    first?.url === "https://www.recordpoint.com/about-us" && second?.url === "https://au.linkedin.com/company/recordpoint",
    `${first?.url} ${second?.url}`,
  );
  check("the page titles are kept", first?.title === "RecordPoint - Data & Records Management Software for Enterprise" && second?.title === "RecordPoint | LinkedIn");
  check(
    "a citation's text is the sentence the marker sits after, without the marker",
    first?.text.startsWith("RecordPoint makes enterprise data") === true &&
      first.text.endsWith("risk reduction.") &&
      !first.text.includes("Its listed headquarters") &&
      !first.text.includes("]("),
    first?.text,
  );
  check(
    "and the second marker backs the second sentence",
    second?.text.startsWith("Its listed headquarters is in Bellevue") === true && second.text.endsWith("Sydney and Melbourne."),
    second?.text,
  );
  check("the answer text keeps its markers, with no tracking parameter in them", (prose?.text.includes("([recordpoint.com](https://www.recordpoint.com/about-us))") ?? false) && !(prose?.text.includes("utm_source") ?? true));

  const asked = parseWebSearchResponse(await fixture("web-search-response.json"));
  check("the JSON-prompt fixture parses", asked !== null && asked.text.startsWith("{"));
  check("it has no annotations, so no verified source", asked?.citations.length === 0, String(asked?.citations.length));
  check("but it did search, and says what it used", asked?.searches === 1 && asked.usage.input_tokens === 8559);
}

console.log("\nOnly a url_citation is a source, and a citation is only as placed as it can be\n");
{
  const a = cited(["Acme builds ledgers for banks. ", { url: "https://acme.example/about?utm_source=openai" }, " It has a Sydney office. ", { url: "https://acme.example/contact?x=1&utm_source=openai" }]);
  const parsed = parseWebSearchResponse(payload(a.text, a.annotations));
  check("a tracking parameter that is the only one leaves a URL with no query", parsed?.citations[0]?.url === "https://acme.example/about", parsed?.citations[0]?.url);
  check("one that follows another is stripped and the other kept", parsed?.citations[1]?.url === "https://acme.example/contact?x=1", parsed?.citations[1]?.url);

  const lead = cited(["Acme is a bank. ", { url: "https://acme.example/a?utm_source=openai&x=1" }]);
  check("a leading tracking parameter leaves the others", parseWebSearchResponse(payload(lead.text, lead.annotations))?.citations[0]?.url === "https://acme.example/a?x=1");

  const frag = cited(["Acme is a bank. ", { url: "https://acme.example/a?utm_source=openai#team" }]);
  check("a fragment survives", parseWebSearchResponse(payload(frag.text, frag.annotations))?.citations[0]?.url === "https://acme.example/a#team");

  const other = cited(["Acme is a bank. ", { url: "https://acme.example/a?utm_source=newsletter" }]);
  check("another source of traffic is left alone", parseWebSearchResponse(payload(other.text, other.annotations))?.citations[0]?.url === "https://acme.example/a?utm_source=newsletter");

  const mid = cited(["Acme builds ledgers ", { url: "https://acme.example/about" }, " for banks. It has fifty staff."]);
  const midParsed = parseWebSearchResponse(payload(mid.text, mid.annotations));
  check("a marker inside a sentence backs that whole sentence", midParsed?.citations[0]?.text === "Acme builds ledgers for banks.", midParsed?.citations[0]?.text);

  const mixed = [
    ...cited(["Acme is a bank. ", { url: "https://acme.example/a" }]).annotations,
    { type: "file_citation", url: "https://acme.example/file", title: "f", start_index: 0, end_index: 4 },
    { type: "url_citation", url: "javascript:alert(1)", title: "x", start_index: 0, end_index: 4 },
    { type: "url_citation", url: "ftp://acme.example/x", title: "x", start_index: 0, end_index: 4 },
    { type: "url_citation", title: "no url", start_index: 0, end_index: 4 },
    "not an annotation",
  ];
  const filtered = parseWebSearchResponse(payload("Acme is a bank. ([example.com](https://acme.example/a))", mixed));
  check("a file citation, a non-http URL and a malformed entry are not sources", filtered?.citations.length === 1 && filtered.citations[0]?.url === "https://acme.example/a", JSON.stringify(filtered?.citations));

  const twice = cited(["Acme is a bank. ", { url: "https://acme.example/a" }, { url: "https://acme.example/a?utm_source=openai" }]);
  check("the same URL for the same sentence is listed once", parseWebSearchResponse(payload(twice.text, twice.annotations))?.citations.length === 1);

  const sameUrlTwoClaims = cited(["Acme is a bank. ", { url: "https://acme.example/a" }, " It has fifty staff. ", { url: "https://acme.example/a" }]);
  check("but the same URL backing two sentences is listed for each", parseWebSearchResponse(payload(sameUrlTwoClaims.text, sameUrlTwoClaims.annotations))?.citations.length === 2);

  const lost = parseWebSearchResponse(payload("Acme is a bank. ([example.com](https://acme.example/a))", [{ type: "url_citation", url: "https://acme.example/a", title: "t", start_index: 400, end_index: 500 }]));
  check("a span that cannot be placed keeps the source and claims nothing", lost?.citations.length === 1 && lost.citations[0]?.text === "", JSON.stringify(lost?.citations));

  const emoji = "\u{1F642} Acme is a bank. ";
  const marker = "([example.com](https://acme.example/a))";
  const emojiText = `${emoji}${marker}`;
  const utf16Start = emoji.length;
  const unitIndexed = parseWebSearchResponse(payload(emojiText, [{ type: "url_citation", url: "https://acme.example/a", title: "t", start_index: utf16Start, end_index: utf16Start + marker.length }]));
  const codePointStart = Array.from(emoji).length;
  const pointIndexed = parseWebSearchResponse(payload(emojiText, [{ type: "url_citation", url: "https://acme.example/a", title: "t", start_index: codePointStart, end_index: codePointStart + marker.length }]));
  check("indices in UTF-16 units place the marker", unitIndexed?.citations[0]?.text.endsWith("Acme is a bank.") === true, unitIndexed?.citations[0]?.text);
  check("indices in code points place it too", pointIndexed?.citations[0]?.text.endsWith("Acme is a bank.") === true, pointIndexed?.citations[0]?.text);

  const noAnnotations = parseWebSearchResponse(payload("Acme is a bank, and that is all we found.", []));
  check("zero annotations is an answer with nothing verifiable, not a failure", noAnnotations !== null && noAnnotations.citations.length === 0 && noAnnotations.text !== "");

  const commentary = payload("final", [], {
    output: [
      { type: "message", phase: "commentary", content: [{ type: "output_text", text: "Let me search.", annotations: [] }] },
      { type: "web_search_call", status: "completed" },
      { type: "web_search_call", status: "completed" },
      { type: "message", phase: "final_answer", content: [{ type: "output_text", text: "The answer.", annotations: [] }] },
    ],
  });
  const final = parseWebSearchResponse(commentary);
  check("a commentary message before the answer is not part of it", final?.text === "The answer.", final?.text);
  check("every search call is counted", final?.searches === 2, String(final?.searches));

  check("a response that is not an object is nothing", parseWebSearchResponse(null) === null && parseWebSearchResponse("text") === null && parseWebSearchResponse(42) === null);
  check("so is one with no output", parseWebSearchResponse({}) === null && parseWebSearchResponse({ output: "x" }) === null);
  check("so is one with no message", parseWebSearchResponse({ status: "completed", output: [{ type: "web_search_call" }] }) === null);
  check("so is a message with no text", parseWebSearchResponse(payload("   ", [])) === null);
  check("so is one that was cut off", parseWebSearchResponse(payload("partial", [], { status: "incomplete" })) === null);
  check("and a response with no usage reports an empty one", Object.keys(parseWebSearchResponse(payload("ok", [], { usage: undefined }))?.usage ?? { x: 1 }).length === 0);
}

// --- the call -------------------------------------------------------------------

const route: ModelRoute = { kind: "api-key", model: "gpt-5.5", url: "https://api.openai.com/v1/chat/completions", apiKey: "test-key-not-real" };
const prose: WebSearchOptions = { system: "You research employers.", user: "What does Acme do?", jsonMode: false };
const json: WebSearchOptions = { system: "Reply with JSON.", user: "Structure these notes as JSON.", jsonMode: true };

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}
type Reply = () => Response | Promise<Response>;

/** Replace fetch with one that answers from `replies` in order and records what it was sent. */
function stubFetch(replies: Reply[]): { calls: Call[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
    });
    const reply = replies[calls.length - 1];
    if (reply === undefined) throw new Error("unexpected extra request");
    return reply();
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

const ok = (body: unknown): Reply => () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const status = (code: number, body = "{}"): Reply => () => new Response(body, { status: code });
const drop: Reply = () => {
  throw new Error("socket hang up");
};

async function allLines(profile: string): Promise<Array<Record<string, unknown>>> {
  try {
    const raw = await readFile(join(ROOT, "sync", profile, "ai-usage.jsonl"), "utf8");
    return raw.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
}

/**
 * The lines for answers: every line but the reservations, which a call under
 * the ceiling writes before it is sent (since 22 October 2026).
 */
async function usageLines(profile: string): Promise<Array<Record<string, unknown>>> {
  return (await allLines(profile)).filter((l) => l.reserved_usd === undefined);
}

/** The reservations a profile's calls wrote, settled or not. */
async function reservations(profile: string): Promise<Array<Record<string, unknown>>> {
  return (await allLines(profile)).filter((l) => l.reserved_usd !== undefined);
}

/** A usage line for today that costs more than the whole daily ceiling: $125. */
function spentLine(step: string): string {
  return `${JSON.stringify({ at: localDay(new Date()), profile: "x", step, route: "api-key", model: "gpt-5.5", prompt_tokens: 1_000_000, completion_tokens: 4_000_000, ok: true, web_search_calls: null })}\n`;
}

async function withFetch<T>(replies: Reply[], work: (calls: Call[]) => Promise<T>): Promise<T> {
  const stub = stubFetch(replies);
  try {
    return await work(stub.calls);
  } finally {
    stub.restore();
  }
}

console.log("\nA provider key is the only route that can search\n");
{
  setUsageContext({ profile: "alex", step: "score" });
  const router: ModelRoute = { kind: "local-router", model: "auto/best-fast", url: "http://r/v1/chat/completions", apiKey: "" };
  await withFetch([], async (calls) => {
    const result = await askWithWebSearch(router, prose);
    check("the router route has no web research", !result.ok && result.problem === "no_route" && /provider key/.test(result.detail), JSON.stringify(result));
    check("and nothing was sent", calls.length === 0);
  });
  check("and nothing was recorded", (await usageLines("alex")).length === 0);
}

console.log("\nNo profile, no call: it would be filed outside the ceiling\n");
{
  await withFetch([], async (calls) => {
    setUsageContext(null);
    const none = await askWithWebSearch(route, prose);
    check("with no usage context the call is refused", !none.ok && none.problem === "no_profile", JSON.stringify(none));
    setUsageContext({ profile: "", step: "score" });
    const blank = await askWithWebSearch(route, prose);
    check("so is a blank profile", !blank.ok && blank.problem === "no_profile");
    setUsageContext({ profile: "../escape", step: "score" });
    const unsafe = await askWithWebSearch(route, json);
    check("so is one that is not a slug, which would be filed as unattributed", !unsafe.ok && unsafe.problem === "no_profile");
    check("and nothing was sent for any of them", calls.length === 0, String(calls.length));
  });
  check("and nothing was recorded", (await usageLines("_unattributed")).length === 0 && (await usageLines("")).length === 0);
}

console.log("\nThe ceiling is a stop, and it is read before every attempt\n");
{
  await mkdir(join(ROOT, "sync", "broke"), { recursive: true });
  await writeFile(join(ROOT, "sync", "broke", "ai-usage.jsonl"), spentLine("research"), "utf8");
  setUsageContext({ profile: "broke", step: "score" });
  await withFetch([], async (calls) => {
    const result = await askWithWebSearch(route, prose);
    check("a spent ceiling refuses the call", !result.ok && result.problem === "over_budget", JSON.stringify(result));
    check("and sends nothing", calls.length === 0);
  });
  check("and records nothing", (await allLines("broke")).length === 1);
  await rm(join(ROOT, "sync", "broke", "ai-usage.jsonl"));

  await mkdir(join(ROOT, "sync", "writer"), { recursive: true });
  await writeFile(join(ROOT, "sync", "writer", "ai-usage.jsonl"), spentLine("write"), "utf8");
  setUsageContext({ profile: "writer", step: "score" });
  await withFetch([], async (calls) => {
    const result = await askWithWebSearch(route, json);
    check("writing counts against the same ceiling, for the JSON call as well", !result.ok && result.problem === "over_budget" && calls.length === 0);
  });
  await rm(join(ROOT, "sync", "writer", "ai-usage.jsonl"));

  // The ceiling is the host's: one profile's spending stops another's research.
  await mkdir(join(ROOT, "sync", "spender"), { recursive: true });
  await writeFile(join(ROOT, "sync", "spender", "ai-usage.jsonl"), spentLine("write"), "utf8");
  setUsageContext({ profile: "neighbour", step: "score" });
  await withFetch([], async (calls) => {
    const result = await askWithWebSearch(route, prose);
    check("another profile's writing counts against the same ceiling: it is the host's", !result.ok && result.problem === "over_budget" && calls.length === 0, JSON.stringify(result));
  });
  await rm(join(ROOT, "sync", "spender", "ai-usage.jsonl"));

  await mkdir(join(ROOT, "sync", "scorer"), { recursive: true });
  await writeFile(join(ROOT, "sync", "scorer", "ai-usage.jsonl"), spentLine("score"), "utf8");
  setUsageContext({ profile: "scorer", step: "score" });
  await withFetch([ok(payload("Acme is a bank.", []))], async (calls) => {
    const result = await askWithWebSearch(route, prose);
    check("scoring does not: it is outside the ceiling", result.ok && calls.length === 1, JSON.stringify(result));
  });

  await mkdir(join(ROOT, "sync", "garbled"), { recursive: true });
  await writeFile(join(ROOT, "sync", "garbled", "ai-usage.jsonl"), `not json\n${spentLine("research")}`, "utf8");
  setUsageContext({ profile: "garbled", step: "score" });
  await withFetch([], async (calls) => {
    const result = await askWithWebSearch(route, prose);
    check(
      "a record that cannot be read stops the call, and says so",
      !result.ok && result.problem === "over_budget" && /cannot be read|will not parse|line 1/.test(result.detail) && calls.length === 0,
      JSON.stringify(result),
    );
  });
  await rm(join(ROOT, "sync", "garbled", "ai-usage.jsonl"));

  // The retry. The first attempt fails with a 500 and, while it was going,
  // other work spent the rest of the day. A snapshot taken before the first
  // attempt would let the second one through.
  await mkdir(join(ROOT, "sync", "racing"), { recursive: true });
  setUsageContext({ profile: "racing", step: "score" });
  await withFetch(
    [
      async () => {
        await appendFile(join(ROOT, "sync", "racing", "ai-usage.jsonl"), spentLine("research"), "utf8");
        return new Response("{}", { status: 503 });
      },
    ],
    async (calls) => {
      const result = await askWithWebSearch(route, prose);
      check("a retry asks the ceiling again and is refused when the day was spent meanwhile", !result.ok && result.problem === "over_budget", JSON.stringify(result));
      check("so only the first attempt was sent", calls.length === 1, String(calls.length));
    },
  );
  await rm(join(ROOT, "sync", "racing", "ai-usage.jsonl"));
}

console.log("\nWhat is sent, and what is recorded for it\n");
{
  setUsageContext({ profile: "alex", step: "score" });
  const proseFixture = await fixture("web-search-prose-response.json");
  await withFetch([ok(proseFixture)], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a provider key searches", result.ok, JSON.stringify(result));
    const sent = calls[0];
    check("it posts to the Responses endpoint beside the chat URL", sent?.url === "https://api.openai.com/v1/responses", sent?.url);
    check("with the key as a bearer token", sent?.headers.authorization === "Bearer test-key-not-real");
    check("for the model the route names", sent?.body.model === "gpt-5.5");
    check(
      "with the web_search tool located in Australia",
      JSON.stringify(sent?.body.tools) === JSON.stringify([{ type: "web_search", user_location: { type: "approximate", country: "AU" } }]),
      JSON.stringify(sent?.body.tools),
    );
    check("and no text.format, which the API refuses beside the tool", sent?.body.text === undefined);
    check("the instructions and the question are sent as given", sent?.body.instructions === prose.system && sent?.body.input === prose.user);
    check("the number of searches is capped", typeof sent?.body.max_tool_calls === "number" && sent.body.max_tool_calls >= 1 && sent.body.max_tool_calls <= 5, String(sent?.body.max_tool_calls));
    check("the answer has a ceiling on its length", sent?.body.max_output_tokens === 6000);
    check("a reasoning model is told how hard to think", (sent?.body.reasoning as { effort?: string } | undefined)?.effort === "low");
    check("the response is not stored on the provider's side", sent?.body.store === false);
    check("nothing is sent that names the key", !JSON.stringify(sent?.body).includes("test-key-not-real"));

    if (result.ok) {
      check("the value is the answer's text", result.value.value.startsWith("RecordPoint makes enterprise data"));
      check("with its citations, searches and the instrument that answered", result.value.citations.length === 2 && result.value.searches === 1 && result.value.instrument === "api-key:gpt-5.5");
      check("the instrument on the result is the route's", result.instrument === "api-key:gpt-5.5");
    }
  });
  const lines = await usageLines("alex");
  const line = lines[0];
  check("one response is one usage line", lines.length === 1, String(lines.length));
  const reserved = await reservations("alex");
  check(
    "and before it was sent, it was reserved at the most it could cost, under the same id",
    reserved.length === 1 && reserved[0]?.step === "research" && typeof reserved[0]?.call === "string" && reserved[0]?.call === line?.call && Number(reserved[0]?.reserved_usd) > 0,
    JSON.stringify(reserved),
  );
  check("filed under research, whatever step the caller was in", line?.step === "research", String(line?.step));
  check("against the profile", line?.profile === "alex");
  check("with the searches it ran", line?.web_search_calls === 1, String(line?.web_search_calls));
  check("and the tokens the Responses API reported", line?.prompt_tokens === 10770 && line?.completion_tokens === 116, JSON.stringify(line));
  check("as a usable response on the provider's route", line?.ok === true && line?.route === "api-key" && line?.model === "gpt-5.5");
  setUsageContext({ profile: "alex", step: "score" });

  const small: ModelRoute = { ...route, model: "gpt-4.1" };
  await withFetch([ok(payload("Acme is a bank.", []))], async (calls) => {
    await askWithWebSearch<string>(small, { ...prose, reasoningEffort: "high" });
    check("a model that takes no reasoning effort is not sent one", calls[0]?.body.reasoning === undefined);
  });
  await withFetch([ok(payload("Acme is a bank.", []))], async (calls) => {
    await askWithWebSearch<string>(route, { ...prose, reasoningEffort: "high", maxOutputTokens: 1234 });
    check("the caller may raise the effort and set the ceiling", (calls[0]?.body.reasoning as { effort?: string } | undefined)?.effort === "high" && calls[0]?.body.max_output_tokens === 1234);
  });

  setUsageContext({ profile: "json", step: "score" });
  await withFetch([ok(answerOnly('{"employs": "about fifty"}'))], async (calls) => {
    const result = await askWithWebSearch<{ employs: string }>(route, json);
    const sent = calls[0];
    check("the JSON call asks for a JSON object", (sent?.body.text as { format?: { type?: string } } | undefined)?.format?.type === "json_object");
    check("and sends no tool, because the API refuses the two together", sent?.body.tools === undefined && sent?.body.max_tool_calls === undefined, JSON.stringify(sent?.body.tools));
    check("the answer is parsed", result.ok && result.value.value.employs === "about fifty", JSON.stringify(result));
    check("with no citations, because there was no search", result.ok && result.value.citations.length === 0 && result.value.searches === 0);
  });
  const jsonLine = (await usageLines("json"))[0];
  check("it is filed under research too, with no search count", jsonLine?.step === "research" && jsonLine?.web_search_calls === null, JSON.stringify(jsonLine));

  setUsageContext({ profile: "fenced", step: "score" });
  await withFetch([ok(answerOnly('```json\n{"a": 1}\n```'))], async () => {
    const result = await askWithWebSearch<{ a: number }>(route, json);
    check("a JSON answer in a code fence is read", result.ok && result.value.value.a === 1, JSON.stringify(result));
  });
  setUsageContext({ profile: "notjson", step: "score" });
  await withFetch([ok(answerOnly("Sorry, no."))], async () => {
    const result = await askWithWebSearch<unknown>(route, json);
    check("an answer that is not JSON is unparseable", !result.ok && result.problem === "unparseable", JSON.stringify(result));
  });
  check("and was still paid for, so it is recorded once", (await usageLines("notjson")).length === 1);
}

console.log("\nFailures are told apart as askJson tells them apart\n");
{
  setUsageContext({ profile: "fails", step: "score" });
  await withFetch([status(401, '{"error":{"message":"Incorrect API key provided: sk-proj-****abcd."}}')], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a refused key is bad_key", !result.ok && result.problem === "bad_key", JSON.stringify(result));
    check("and its detail does not repeat what the provider said, which can echo part of the key", !result.ok && !/sk-proj|abcd/.test(result.detail), JSON.stringify(result));
    check("and is not retried", calls.length === 1);
  });
  await withFetch([status(403)], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a 403 is a refused key too", !result.ok && result.problem === "bad_key" && calls.length === 1);
  });
  await withFetch([status(400, '{"error":{"message":"Web Search cannot be used with JSON mode.","type":"invalid_request_error","param":"response_format"}}')], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a 400 is a provider_error that says why", !result.ok && result.problem === "provider_error" && /JSON mode/.test(result.detail), JSON.stringify(result));
    check("and is never retried", calls.length === 1);
  });
  await withFetch([status(429)], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a 429 is not retried either", !result.ok && result.problem === "provider_error" && calls.length === 1);
  });
  const refused = await allLines("fails");
  const { spentOn } = await import("../src/spend.js");
  check(
    "none of those was paid for: each reservation is settled at no tokens, so the ceiling counts nothing for them",
    refused.length === 8 && Math.abs(spentOn(refused as unknown as Parameters<typeof spentOn>[0], localDay(new Date()))) < 1e-12,
    JSON.stringify(refused),
  );

  setUsageContext({ profile: "flaky", step: "score" });
  await withFetch([status(500), ok(payload("Acme is a bank.", []))], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a 5xx is tried once more", result.ok && calls.length === 2, JSON.stringify(result));
  });
  await withFetch([status(502), status(502)], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("and then reported", !result.ok && result.problem === "provider_error" && calls.length === 2);
  });
  await withFetch([drop, ok(payload("Acme is a bank.", []))], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a dropped connection is tried once more", result.ok && calls.length === 2);
  });
  await withFetch([drop, drop], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("and then reported as a failed request", !result.ok && result.problem === "request_failed" && calls.length === 2, JSON.stringify(result));
  });
  await withFetch([() => new Response("<html>gateway</html>", { status: 200 })], async () => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a reply that is not JSON is unparseable", !result.ok && result.problem === "unparseable");
  });

  setUsageContext({ profile: "cutoff", step: "score" });
  const incomplete = (): Reply => ok({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [{ type: "web_search_call" }], usage: { input_tokens: 9000, output_tokens: 6000 } });
  await withFetch([incomplete(), ok(payload("Acme is a bank.", []))], async (calls) => {
    const result = await askWithWebSearch<string>(route, { ...prose, maxOutputTokens: 3000 });
    check("an answer cut off by its length is asked for once more, with twice the room", result.ok && calls.length === 2 && calls[1]?.body.max_output_tokens === 6000, JSON.stringify(calls.map((c) => c.body.max_output_tokens)));
  });
  await withFetch([incomplete(), incomplete()], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("and reported as truncated when the second is cut off too", !result.ok && result.problem === "truncated" && calls.length === 2, JSON.stringify(result));
  });
  const cutLines = await usageLines("cutoff");
  check("every response that was answered was recorded, the cut-off ones as unusable", cutLines.length === 4 && cutLines.slice(0, 1).every((l) => l.ok === false) && cutLines[1]?.ok === true, JSON.stringify(cutLines.map((l) => l.ok)));

  setUsageContext({ profile: "blocked", step: "score" });
  await withFetch([ok({ status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [] })], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("an answer stopped for another reason is a provider_error and is not retried", !result.ok && result.problem === "provider_error" && /content_filter/.test(result.detail) && calls.length === 1, JSON.stringify(result));
  });

  setUsageContext({ profile: "silent", step: "score" });
  await withFetch([ok({ status: "completed", output: [{ type: "web_search_call" }], usage: { input_tokens: 5000, output_tokens: 10 } })], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a response with no answer in it is an empty_reply, not retried", !result.ok && result.problem === "empty_reply" && calls.length === 1, JSON.stringify(result));
  });
  const silentLine = (await usageLines("silent"))[0];
  check("and it is recorded, with the search it ran", silentLine?.ok === false && silentLine?.web_search_calls === 1, JSON.stringify(silentLine));

  setUsageContext({ profile: "errored", step: "score" });
  await withFetch([ok({ status: "failed", error: { message: "The model produced an invalid tool call." }, output: [] })], async (calls) => {
    const result = await askWithWebSearch<string>(route, prose);
    check("a response that failed says what it said", !result.ok && result.problem === "provider_error" && /invalid tool call/.test(result.detail) && calls.length === 1, JSON.stringify(result));
  });
  check("and is recorded, because it was answered", (await usageLines("errored")).length === 1);

  setUsageContext({ profile: "nocitations", step: "score" });
  await withFetch([ok(payload("Acme is a bank, and that is all that could be found.", []))], async () => {
    const result = await askWithWebSearch<string>(route, prose);
    check("an answer with no citations is an answer", result.ok && result.value.citations.length === 0 && result.value.value !== "", JSON.stringify(result));
  });
}

console.log("\nNo failure can carry the key\n");
{
  // A key that holds a NUL and a line break. The writers of the key refuse both,
  // so this is the case that gets past them: on Node 24 such a header makes the
  // fetch throw a message that quotes the whole header value.
  const secret = "sk-test-SECRETONE\u0000SECRETTWO\nSECRETTHREE";
  const keyed: ModelRoute = { ...route, apiKey: secret };
  const leaks = (detail: string): boolean => /SECRET|sk-test/.test(detail) || /[\u0000-\u001f]/.test(detail);
  const echo = (preamble = ""): Reply => () => {
    throw new TypeError(`${preamble}Headers.append: "Bearer ${secret}" is an invalid header value.`);
  };

  setUsageContext({ profile: "keyecho", step: "score" });
  await withFetch([echo(), echo()], async (calls) => {
    const result = await askWithWebSearch<string>(keyed, prose);
    check("a header error that quotes the key does not put it in the detail", !result.ok && result.problem === "request_failed" && !leaks(result.detail), JSON.stringify(result));
    check("and says what happened without it", !result.ok && /invalid header value/.test(result.detail) && /Bearer \[key\]/.test(result.detail), JSON.stringify(result));
    check("the retry is the same", calls.length === 2);
  });
  // The cut at 200 characters falls inside the key: a piece of it that no longer
  // matches the whole must not survive either.
  await withFetch([echo("x".repeat(150)), echo("x".repeat(150))], async () => {
    const result = await askWithWebSearch<string>(keyed, prose);
    check("a message cut through the middle of the key leaks no piece of it", !result.ok && !leaks(result.detail), JSON.stringify(result));
  });
  await withFetch([status(400, JSON.stringify({ error: { message: `Incorrect API key provided: ${secret}.` } }))], async () => {
    const result = await askWithWebSearch<string>(keyed, prose);
    check("a provider message that quotes the key does not carry it", !result.ok && result.problem === "provider_error" && !leaks(result.detail), JSON.stringify(result));
  });
  await withFetch([status(400, `<html>bad gateway for Authorization: Bearer ${secret}</html>`)], async () => {
    const result = await askWithWebSearch<string>(keyed, prose);
    check("nor does a gateway's page", !result.ok && !leaks(result.detail), JSON.stringify(result));
  });
  await withFetch([ok({ status: "failed", error: { message: `the credential ${secret} cannot call this tool` }, output: [] })], async () => {
    const result = await askWithWebSearch<string>(keyed, prose);
    check("nor does an error the response itself carries", !result.ok && !leaks(result.detail), JSON.stringify(result));
  });

  const { redactKey } = await import("../src/ai/web-search.js");
  check("the key is removed by value", redactKey(`bad key ${secret} given`, secret) === "bad key [key] given");
  check("a bearer credential is removed even when it is not the key", redactKey("Authorization: Bearer abc123def", "other") === "Authorization: Bearer [key]");
  check("control characters become spaces", redactKey("a\u0000b\rc\nd", "") === "a b c d");
  check("text with nothing to hide is left alone", redactKey("HTTP 500: upstream timed out", route.apiKey) === "HTTP 500: upstream timed out");
}

setUsageContext(null);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
