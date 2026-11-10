// The model and the web, stubbed, for tests of the prepare step.
//
// `stubModel` replaces `globalThis.fetch` with a provider that answers by what
// was asked, never by the order calls arrive in:
//
//   - a Responses call with the web_search tool is the research search. It
//     answers in prose, one sentence for each fact in `replies.research`, with
//     a `url_citation` annotation on each, in the shape the probe measured on
//     20 October 2026 (`fixtures/web-search-prose-response.json`);
//   - a Responses call in JSON mode is the structuring call or the notes call,
//     told apart by their instructions, and answers `replies.research` or
//     `replies.notes` as JSON;
//   - a chat completion is the reviewer (by its system prompt), or a resume, a
//     letter or a why-this-role answer (by the reply contract in the request:
//     "resume_body", "letter_paragraphs" or "why_this_role_answer"), or a
//     score ("fitness_score", and none of the others) when `replies.score` is
//     given.
//
// Any reply may be a function of the request, so one stub can answer two roles
// differently, or a writer can answer differently each time it is asked.
//
// Anything else is recorded in `calls` as `unexpected <url>` and refused, so a
// test asserting on `calls` sees it; nothing reaches the network.
//
// Research reads the pages it cites through its own pinned transport, never
// `globalThis.fetch`, so the pages are served by `research`, which a test hands
// to `runAiScoring` as `researchTransport`. Leave it out and research would read
// the real web. Each page read is recorded in `calls` as `page <url>`; robots.txt
// is answered 404 (no file, so everything is allowed) and not recorded.
//
// No runtime import of anything under src/: a test sets SEEKER_ROOT before it
// imports the pipeline, and a module imported here would fix the paths first.

/** What was asked, as the stub read it. */
export interface StubRequest {
  kind: StubKind;
  url: string;
  /** The system prompt or the Responses instructions. */
  system: string;
  /** The user message or the Responses input. */
  user: string;
  body: Record<string, unknown>;
}

export type StubKind = "research" | "structure" | "notes" | "resume" | "letter" | "review" | "answer" | "score";

/** A fact the stubbed search finds, as the structuring call sets it out. */
export interface StubFact {
  url: string;
  claim: string;
  quote: string;
  published?: string | null;
}

export interface StubReplies {
  /**
   * What the search found: `{ facts: StubFact[] }`, or a function of the
   * request returning that. The search's prose cites each fact's page, and the
   * structuring call returns the same object as JSON. No facts is a search that
   * cited nothing, so no structuring call follows.
   */
  research: unknown;
  /** The notes call's JSON answer, or a function of the request returning it. */
  notes: unknown;
  /** The resume body, or a function of the request returning it. */
  resume: string | ((request: StubRequest) => string);
  /** The letter call's JSON answer (`letter_shape`, `letter_paragraphs`, `fact_ids`, `close_fact_id`), or a function returning it. */
  letter: unknown;
  /** The reviewer's JSON answer, or a function of the request returning it. */
  review: unknown;
  /**
   * The why-this-role answer's JSON (`why_this_role_answer`, `fact_ids`), or a
   * function returning it. Prepare asks for one for a role whose family has a
   * recorded motivation line; with none given here, that request is unexpected.
   */
  answer?: unknown;
  /**
   * The scorer's JSON (`fitness_score`, `talking_points` and the rest), or a
   * function returning it. Asked for only when a role has no score from a
   * model; with none given here, that request is unexpected.
   */
  score?: unknown;
}

/** The page reads behind research, in the shape `researchTransport` takes. */
export interface StubTransport {
  deps: {
    lookup: (host: string) => Promise<Array<{ address: string }>>;
    fetch: typeof fetch;
  };
  throttle: { sleep: (ms: number) => Promise<void>; clock: () => number };
}

export interface ModelStub {
  restore: () => void;
  /** Every request, in order: its kind, `page <url>`, or `unexpected <url>`. */
  calls: string[];
  /** Pass as `researchTransport`, so research reads `pages` and nothing else. */
  research: StubTransport;
}

/** What each answered response reports it cost: small, and never null (null counts as unpriced). */
const USAGE_RESPONSES = { input_tokens: 1000, output_tokens: 400 };
const USAGE_CHAT = { prompt_tokens: 1000, completion_tokens: 400 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function answer(reply: unknown, request: StubRequest): unknown {
  return typeof reply === "function" ? (reply as (r: StubRequest) => unknown)(request) : reply;
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function factsOf(value: unknown): StubFact[] {
  if (!isRecord(value) || !Array.isArray(value.facts)) return [];
  return value.facts.filter((f): f is StubFact => isRecord(f) && typeof f.url === "string" && typeof f.claim === "string");
}

/** The search's answer: each claim followed by a cited marker, as the provider writes them. */
function searchPayload(facts: StubFact[]): Record<string, unknown> {
  let text = "";
  const annotations: Array<Record<string, unknown>> = [];
  if (facts.length === 0) text = "Nothing recent about this employer could be found.";
  for (const fact of facts) {
    if (text !== "") text += " ";
    text += `${fact.claim} `;
    const cited = `${fact.url}${fact.url.includes("?") ? "&" : "?"}utm_source=openai`;
    const marker = `([${new URL(fact.url).hostname}](${cited}))`;
    annotations.push({ type: "url_citation", start_index: text.length, end_index: text.length + marker.length, title: fact.claim, url: cited });
    text += marker;
  }
  return {
    status: "completed",
    output: [
      { type: "web_search_call", status: "completed" },
      { type: "message", phase: "final_answer", content: [{ type: "output_text", text, annotations }] },
    ],
    usage: USAGE_RESPONSES,
  };
}

function jsonAnswer(value: unknown): Record<string, unknown> {
  return {
    status: "completed",
    output: [{ type: "message", phase: "final_answer", content: [{ type: "output_text", text: JSON.stringify(value), annotations: [] }] }],
    usage: USAGE_RESPONSES,
  };
}

/** A chat answer sent exactly as written, for an answer that is not JSON. */
export class RawReply {
  constructor(readonly text: string) {}
}

function chatAnswer(value: unknown): Record<string, unknown> {
  const content = value instanceof RawReply ? value.text : JSON.stringify(value);
  return { choices: [{ message: { content }, finish_reason: "stop" }], usage: USAGE_CHAT };
}

export function stubModel(replies: StubReplies, pages: ReadonlyMap<string, string>): ModelStub {
  const original = globalThis.fetch;
  const calls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = urlOf(input);
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(String(init?.body ?? "{}"));
      if (isRecord(parsed)) body = parsed;
    } catch {
      body = {};
    }

    if (url.endsWith("/v1/responses")) {
      const system = typeof body.instructions === "string" ? body.instructions : "";
      const user = typeof body.input === "string" ? body.input : "";
      const searched = Array.isArray(body.tools) && body.tools.length > 0;
      const kind: StubKind | null = searched
        ? "research"
        : system.startsWith("You set out a researcher's notes")
          ? "structure"
          : system.startsWith("You prepare research notes")
            ? "notes"
            : null;
      if (kind === null) {
        calls.push(`unexpected ${url}`);
        throw new Error(`stubModel: a Responses call it does not know (${system.slice(0, 60)})`);
      }
      calls.push(kind);
      const request: StubRequest = { kind, url, system, user, body };
      if (kind === "research") return json(searchPayload(factsOf(answer(replies.research, request))));
      if (kind === "structure") return json(jsonAnswer(answer(replies.research, request)));
      return json(jsonAnswer(answer(replies.notes, request)));
    }

    if (url.endsWith("/v1/chat/completions")) {
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const contentOf = (i: number): string => {
        const m: unknown = messages[i];
        return isRecord(m) && typeof m.content === "string" ? m.content : "";
      };
      const system = contentOf(0);
      const user = contentOf(1);
      const kind: StubKind | null = system.startsWith("You review a job application")
        ? "review"
        : user.includes('"why_this_role_answer"')
          ? replies.answer === undefined
            ? null
            : "answer"
          : user.includes('"resume_body"')
          ? "resume"
          : user.includes('"letter_paragraphs"')
            ? "letter"
            : user.includes('"fitness_score"') && replies.score !== undefined
              ? "score"
              : null;
      if (kind === null) {
        calls.push(`unexpected ${url}`);
        throw new Error("stubModel: a chat completion it does not know");
      }
      calls.push(kind);
      const request: StubRequest = { kind, url, system, user, body };
      if (kind === "resume") return json(chatAnswer({ resume_body: answer(replies.resume, request) }));
      if (kind === "letter") return json(chatAnswer(answer(replies.letter, request)));
      if (kind === "answer") return json(chatAnswer(answer(replies.answer, request)));
      if (kind === "score") return json(chatAnswer(answer(replies.score, request)));
      return json(chatAnswer(answer(replies.review, request)));
    }

    calls.push(`unexpected ${url}`);
    throw new Error(`stubModel: unexpected request to ${url}`);
  }) as typeof fetch;

  const research: StubTransport = {
    deps: {
      // A public address, so the guarded fetch's address check passes and the
      // pages below are read.
      lookup: async () => [{ address: "93.184.216.34" }],
      fetch: (async (input: RequestInfo | URL): Promise<Response> => {
        const url = urlOf(input);
        if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
        calls.push(`page ${url}`);
        const page = pages.get(url);
        return page === undefined ? new Response("", { status: 404 }) : new Response(page, { status: 200, headers: { "content-type": "text/html" } });
      }) as typeof fetch,
    },
    // Nothing waits for real between two reads of one host.
    throttle: { sleep: async () => undefined, clock: () => 0 },
  };

  return {
    restore: () => {
      globalThis.fetch = original;
    },
    calls,
    research,
  };
}
