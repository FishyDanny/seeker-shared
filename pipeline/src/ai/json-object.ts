// The JSON object in an answer from the Claude CLI, taken out of whatever
// surrounds it.
//
// A provider is asked for JSON with `response_format`, and `parseJsonAnswer`
// (client.ts) takes off at most a fence: anything more would be a guess about
// what the model meant. The CLI has no such switch, and Claude closes a turn
// that used a tool the way a person writes: "Based on my searches, here is the
// JSON:", the object in a fence, then a sentence after it. A role whose
// research answered that way was charged as a failure for the day (review I2,
// 23 October 2026), for a reason that has nothing to do with what it said.
//
// So on the CLI route only, the object is cut out of the text and nothing else
// is done to it, and only when there is exactly one. The span returned is the
// text exactly as the model wrote it,
// from its opening brace to its matching closing one; nothing inside it is
// balanced, repaired or re-encoded, and a span that does not parse as an
// object is not returned. Every caller then checks the shape exactly as it
// checks a provider's answer.
//
// ## Bounded, whatever the answer is
//
// The answer is the model's, and an advertisement or an employer's page can
// steer what it says. So reading it is bounded (security finding B, 23 October
// 2026): the first version searched inside every span that did not parse by
// calling itself, and a hundred thousand unclosed braces overflowed the stack
// and threw into the run. Now it searches only inside spans never closed,
// keeps its own list of what is left to search,
// gives up on an answer longer than `MAX_ANSWER_CHARS`, and stops after
// `MAX_SPANS` spans or `MAX_STEPS` characters read, scanning and parsing
// together. Giving up is `null`: that role's answer is unreadable, as any
// answer with no object is, and the run goes on.
//
// ## Saying why there is none
//
// On 26 October 2026 Ferrero's review on the CLI came back "no verdict", and
// the record kept only "holds no JSON object" and the answer's first 160
// characters. The CLI keeps no transcript, so whether the answer held two
// objects, an object that was not valid JSON, or one cut off before it closed
// could never be known. `readJsonObject` makes the same reading and, when it
// finds no object, says which of those it met and where: the parser's own
// reason for a span that does not parse, with the text around the place it
// names written as JSON so a stray line break or quote shows. It changes
// nothing about what is accepted (`extractJsonObject` is its object), and the
// reason is for a person reading the record, never for repairing the answer.

/** The longest answer searched at all. Every real answer is a small fraction of it. */
export const MAX_ANSWER_CHARS = 200_000;

/** The most brace spans examined in one answer. */
export const MAX_SPANS = 2_000;

/** The most characters scanned or parsed in one answer, across every span. */
const MAX_STEPS = 4_000_000;

/** A part of the text: where it starts, and one past where it ends. */
interface Span {
  start: number;
  end: number;
}

/** How many characters either side of a parse error's position a reason shows. */
const WINDOW = 40;

/** The longest parser message a reason carries. */
const MESSAGE_MAX = 200;

/** What reading an answer found: its one object, or why it has none. */
export type JsonObjectReading = { object: string; why: null } | { object: null; why: string };

/**
 * Why `text` is not a JSON object, or null when it is one. The parser's own
 * message, with its control characters made spaces: some name the text they
 * failed on, and that text is the model's.
 */
function notAnObject(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return message.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, MESSAGE_MAX);
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? null : "it is JSON, but not an object";
}

/** Whether `text` is a JSON object. */
function isObjectText(text: string): boolean {
  return notAnObject(text) === null;
}

/**
 * A closed span that is not an object: the parser's reason, and the text
 * around the position it names, as JSON so a line break or a quote inside a
 * string shows.
 */
function badSpanReason(span: string, start: number, problem: string): string {
  const where = `the {...} at characters ${String(start)}-${String(start + span.length)} is not valid JSON (${problem})`;
  const at = /position (\d+)/.exec(problem);
  if (at === null) return where;
  const position = Number(at[1]);
  return `${where}, around ${JSON.stringify(span.slice(Math.max(0, position - WINDOW), position + WINDOW))}`;
}

/** A brace never closed, as the answer's end shows it. */
function unclosedReason(text: string, at: number): string {
  return `a { at character ${String(at)} is never closed (an answer cut off reads this way); the answer ends ${JSON.stringify(text.slice(-WINDOW))}`;
}

/**
 * The one JSON object in an answer, as the exact text the model wrote, or
 * null when there is none, when there is more than one, or when the answer is
 * past the bounds above.
 *
 * The whole answer first, when it is one object. Otherwise the one top-level
 * object in it, with a preface before it and a sentence after it. A fence needs
 * no rule of its own, since its markers are not braces.
 *
 * Two objects are two answers, and reading either is a guess (re-review
 * Important 1, 23 October 2026). The first version took the last: a reviewer
 * that answered `revise`, naming a claim as untrue, and then wrote out what an
 * approval would look like was read as approving, and the resume it had just
 * flagged would have been sent. An ambiguous answer is that role's unreadable
 * answer instead.
 *
 * A top-level span is a `{` to its matching `}`. Braces inside a JSON string
 * are not counted, and quotes are read as strings only inside a span, so a
 * stray quote in the prose before an object does not hide it. A span never
 * closed (a stray brace in the prose) is searched inside, from the character
 * after its brace. A closed span that does not parse is not: an object inside
 * it is an example within the prose, never the answer.
 */
export function extractJsonObject(text: string): string | null {
  return readJsonObject(text).object;
}

/**
 * `extractJsonObject`'s reading, with the reason when it finds no object:
 * the first closed span that did not parse and the parser's reason, the first
 * brace never closed, two objects and where each starts, or no brace at all.
 * Bounded exactly as the extractor is, and it accepts exactly what it does.
 */
export function readJsonObject(text: string): JsonObjectReading {
  const none = (why: string): JsonObjectReading => ({ object: null, why });
  if (text.length > MAX_ANSWER_CHARS) return none(`the answer is ${String(text.length)} characters, past the ${String(MAX_ANSWER_CHARS)} searched`);
  const trimmed = text.trim();
  if (isObjectText(trimmed)) return { object: trimmed, why: null };

  const pastSpans = `the answer holds more than ${String(MAX_SPANS)} brace spans, past what is searched`;
  const pastSteps = `reading the answer passed ${String(MAX_STEPS)} characters, past what is searched`;
  let steps = trimmed.length;
  let spans = 0;
  let found: Span | null = null;
  // For the reason only: the first closed span that did not parse, and the
  // first brace never closed. Neither changes what is read.
  let badSpan: string | null = null;
  let unclosedAt: number | null = null;
  const left: Span[] = [{ start: 0, end: text.length }];
  while (left.length > 0) {
    const range = left.pop() as Span;
    let depth = 0;
    let open = -1;
    let inString = false;
    let escaped = false;
    for (let i = range.start; i < range.end; i++) {
      steps += 1;
      if (steps > MAX_STEPS) return none(pastSteps);
      const c = text[i];
      if (depth === 0) {
        if (c === "{") {
          depth = 1;
          open = i;
          inString = false;
          escaped = false;
        }
        continue;
      }
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth > 0) continue;
        spans += 1;
        if (spans > MAX_SPANS) return none(pastSpans);
        steps += i + 1 - open;
        if (steps > MAX_STEPS) return none(pastSteps);
        const span = text.slice(open, i + 1);
        const problem = notAnObject(span);
        if (problem === null) {
          // A second object is a second answer, and reading either is a guess.
          if (found !== null) {
            const inside = unclosedAt === null ? "" : `; both are inside ${unclosedReason(text, unclosedAt)}`;
            return none(`two complete objects, at characters ${String(found.start)} and ${String(open)}: reading either would be a guess${inside}`);
          }
          found = { start: open, end: i + 1 };
        } else if (badSpan === null) {
          badSpan = badSpanReason(span, open, problem);
        }
        // A closed span that is not an object is not searched inside: an
        // object in it would be an example within prose, never the answer.
        open = -1;
      }
    }
    if (depth > 0 && open >= 0) {
      // Never closed: what follows its brace may still hold an object.
      spans += 1;
      if (spans > MAX_SPANS) return none(pastSpans);
      if (unclosedAt === null) unclosedAt = open;
      left.push({ start: open + 1, end: range.end });
    }
  }
  if (found !== null) return { object: text.slice(found.start, found.end), why: null };
  const why: string[] = [];
  if (badSpan !== null) why.push(badSpan);
  if (unclosedAt !== null) why.push(unclosedReason(text, unclosedAt));
  return none(why.length > 0 ? why.join("; ") : "there is no { in it");
}
