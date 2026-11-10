// HTML to plain text, deterministically and without a dependency.
//
// Every tier of the extractor ends up holding a description as HTML: an ATS API
// returns `content` or `descriptionHtml`, and a schema.org JobPosting's
// `description` is a serialised HTML fragment. The scoring step reads that as
// prose against the Source of Truth, so it has to arrive as text.
//
// This is not a general-purpose HTML parser and does not try to be. It is a
// block-level linebreaker plus an entity decoder, which is the whole of what a
// job description needs: the markup in one is headings, paragraphs and bullet
// lists. Anything cleverer would be a parser dependency added to a pipeline
// whose other steps have none.

/**
 * The named entities that actually turn up in job ads, plus the five that must
 * be handled for correctness. Everything else goes through the numeric path.
 *
 * A short explicit table rather than a full HTML5 entity set: the long tail of
 * named entities does not appear in employer copy, and a wrong expansion is
 * worse than a literal `&sdot;` surviving into the text.
 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  hellip: "...",
  bull: "-",
  middot: "-",
  trade: "(TM)",
  reg: "(R)",
  copy: "(C)",
  deg: " degrees",
  eacute: "e",
};

/**
 * Expand HTML entities.
 *
 * `&amp;` is expanded along with everything else rather than last, which matters
 * for Greenhouse: its `content` field is HTML that has been entity-escaped once
 * on the way out, so `<p>` arrives as `&lt;p&gt;` and a caller decodes before
 * stripping tags. Doing that in two passes is intentional and is documented at
 * the call site.
 */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (match, body: string) => {
    if (body.startsWith("#")) {
      const codePoint = body.startsWith("#x") || body.startsWith("#X")
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return match;
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

/**
 * Collapse the whitespace of an already-plain string into the shape the rest of
 * the pipeline expects: no trailing spaces, no run of more than one blank line.
 *
 * Shared with the plain-text ATS fields (Lever's `descriptionPlain`, Ashby's
 * `descriptionPlain`) so a body looks the same whichever tier produced it. The
 * three existing board scrapers already normalise this way; matching them keeps
 * `body_hash` comparable across sources, which is what dedupe.ts leans on.
 */
export function normaliseText(input: string): string {
  return input
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t ]+/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Tags after which a line break belongs, because they end a block. */
const BLOCK_END =
  /<\/(p|div|section|article|header|footer|h[1-6]|li|ul|ol|tr|table|blockquote|pre)\s*>/gi;

export function htmlToText(html: string): string {
  if (html === "") return "";

  const text = html
    // Script and style carry no prose and their contents would otherwise land in
    // the body as source code.
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    // A list item becomes a dash bullet. Job ads are mostly bullet lists, and
    // losing the boundary between two requirements runs them into one sentence
    // that the scoring step then reads as a single requirement.
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    // Block openers as well as closers: employers routinely emit unclosed <p>.
    .replace(/<(p|div|h[1-6]|tr|ul|ol|blockquote)\b[^>]*>/gi, "\n")
    .replace(BLOCK_END, "\n")
    .replace(/<td\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "");

  return normaliseText(decodeEntities(text));
}

/** True when a string still holds tags or entities worth another pass. */
function looksLikeMarkup(value: string): boolean {
  return (
    /<\/?[a-z][a-z0-9]*\b[^>]*>/i.test(value) ||
    /&(?:#x?[0-9a-f]+|[a-z][a-z0-9]{1,31});/i.test(value)
  );
}

/**
 * Turn a description of unknown flavour into text.
 *
 * Callers frequently cannot tell whether a field holds HTML or plain text —
 * Lever's `descriptionPlain` is plain, its `description` is HTML, and a
 * schema.org `description` is whichever the publisher felt like emitting. Running
 * plain text through `htmlToText` would mangle a bare `a < b`, so the markup test
 * comes first.
 *
 * It runs to a fixed point rather than once, because escaping happens more than
 * once in the wild. Greenhouse entity-escapes an HTML fragment on the way out, so
 * `<p>` arrives as `&lt;p&gt;` and one pass leaves literal tags in the prose. A
 * Workforce Australia ad found the same problem one layer deeper: the employer
 * had pasted `&nbsp;` runs into the editor, which were escaped again on storage,
 * so a single decode produced 1440 characters of visible "&nbsp;" inside the ad
 * body — text the scoring step would have read as part of the requirements.
 *
 * Bounded at three passes and stops as soon as a pass changes nothing, so an
 * unknown entity like `&sdot;` survives intact instead of spinning.
 */
export function toText(value: string): string {
  let current = value;
  for (let pass = 0; pass < 3; pass += 1) {
    if (!looksLikeMarkup(current)) break;
    const next = htmlToText(current);
    if (next === current) break;
    current = next;
  }
  return normaliseText(current);
}
