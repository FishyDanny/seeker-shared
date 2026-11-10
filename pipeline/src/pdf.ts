// Dependency-free multi-page PDF generator for tailored resumes.
//
// Produces an ATS-parseable, single-column PDF from the plain-text resume body
// the scoring step writes. It infers structure from the conventions that step
// already follows (see the block comment on parseResume) rather than taking a
// structured document, so the layout can be improved without re-scoring a single
// role: every existing .txt re-renders under the new template unchanged.
//
// ATS safety is structural here, not a prompt instruction. There is one column,
// no tables, no text in graphics, and reading order in the content stream matches
// visual order — including the right-aligned dates, which are drawn after the
// role they belong to. Bold and hairline rules are safe; multi-column is not, and
// this cannot produce one.

// A4, not US Letter: the letters were A4 and the resumes were not.
const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;

// Helvetica advance widths in 1/1000 em for ASCII 32-126, in code-point order.
const HELVETICA_WIDTHS: readonly number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667,
  778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556,
  556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
  334, 260, 334, 584,
];

// Helvetica-Bold, same order. Bold is 5-8% wider than regular, so measuring bold
// text against the regular table silently under-measures it: a long bold heading
// would overflow the margin and a right-aligned date would land at the wrong x.
const HELVETICA_BOLD_WIDTHS: readonly number[] = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  333, 333, 584, 584, 584, 611, 975,
  722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667,
  778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  333, 278, 333, 584, 556, 333,
  556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611,
  611, 389, 556, 333, 611, 556, 778, 556, 556, 500,
  389, 280, 389, 584,
];

type Weight = "regular" | "bold";

const DEFAULT_WIDTH = 556;

function charWidth(code: number, weight: Weight): number {
  const table = weight === "bold" ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  const index = code - 32;
  if (index < 0 || index >= table.length) return DEFAULT_WIDTH;
  return table[index];
}

/**
 * Width of a string in points.
 *
 * `tracking` is extra space added after every glyph by the Tc operator. It has to
 * be included or letterspaced section headings measure short.
 */
function measure(text: string, fontSize: number, weight: Weight, tracking = 0): number {
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    total += charWidth(text.charCodeAt(i), weight);
  }
  return (total * fontSize) / 1000 + tracking * text.length;
}

/**
 * Replace characters an ATS parser or WinAnsi encoding will mangle with plain
 * ASCII equivalents. Smart quotes and em dashes routinely survive a copy-paste
 * from a job ad; left alone they render as garbage in the PDF.
 *
 * Bullet characters become hyphens deliberately. A real bullet glyph would have
 * to be exempted from the printable-ASCII filter below, and hyphens are the
 * safer choice for ATS text extraction anyway.
 */
function normaliseText(text: string): string {
  return text
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/…/g, "...")
    .replace(/ /g, " ")
    .replace(/[•●▪]/g, "-")
    // WinAnsi covers Latin-1, so an accented name survives; anything beyond
    // it cannot be encoded and is dropped. It used to drop everything past
    // ASCII, José included.
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "");
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export interface Template {
  name: string;
  margin: number;
  /** Body copy. Everything else is expressed relative to the design, not this. */
  bodySize: number;
  bodyLeading: number;
  nameSize: number;
  headlineSize: number;
  contactSize: number;
  sectionSize: number;
  /** Extra per-glyph space on section headings, in points. */
  sectionTracking: number;
  roleSize: number;
  dateSize: number;
  /** Vertical gaps, in points. */
  spaceAfterHeader: number;
  spaceBeforeSection: number;
  spaceAfterSectionRule: number;
  spaceBeforeRole: number;
  spaceBetweenBullets: number;
  /** Hanging indent for bullet text. */
  bulletIndent: number;
  ruleWeight: number;
  /** 0 is black, 1 is white. Used for de-emphasised text and the rules. */
  mutedGrey: number;
  ruleGrey: number;
}

const CLASSIC: Template = {
  name: "classic",
  margin: 56,
  bodySize: 10,
  bodyLeading: 13,
  nameSize: 20,
  headlineSize: 11,
  contactSize: 9,
  sectionSize: 9.5,
  sectionTracking: 0.9,
  roleSize: 10.5,
  dateSize: 9.5,
  spaceAfterHeader: 16,
  spaceBeforeSection: 15,
  spaceAfterSectionRule: 7,
  spaceBeforeRole: 9,
  spaceBetweenBullets: 2,
  bulletIndent: 12,
  ruleWeight: 0.6,
  mutedGrey: 0.35,
  ruleGrey: 0.75,
};

/**
 * The same design at tighter metrics, for a resume that would otherwise spill a
 * few lines onto a second page. Nothing structural differs — only the numbers —
 * which is the point: a template is a metric set, not a separate layout.
 */
const COMPACT: Template = {
  ...CLASSIC,
  name: "compact",
  margin: 48,
  bodySize: 9.5,
  bodyLeading: 11.8,
  nameSize: 17,
  headlineSize: 10.5,
  sectionSize: 9,
  roleSize: 10,
  spaceAfterHeader: 12,
  spaceBeforeSection: 11,
  spaceAfterSectionRule: 5,
  spaceBeforeRole: 7,
  spaceBetweenBullets: 1,
};

export const TEMPLATES: Record<string, Template> = {
  classic: CLASSIC,
  compact: COMPACT,
};

export const DEFAULT_TEMPLATE = "classic";

// ---------------------------------------------------------------------------
// Parsing the resume body
// ---------------------------------------------------------------------------

interface NameBlock {
  kind: "name";
  text: string;
}
interface HeadlineBlock {
  kind: "headline";
  text: string;
}
interface ContactBlock {
  kind: "contact";
  text: string;
}
interface SectionBlock {
  kind: "section";
  text: string;
}
interface RoleBlock {
  kind: "role";
  text: string;
  /** Trailing parenthetical when it reads as a date range; drawn right-aligned. */
  dates: string;
}
interface BulletBlock {
  kind: "bullet";
  text: string;
}
interface BodyBlock {
  kind: "body";
  text: string;
}

type Block =
  | NameBlock
  | HeadlineBlock
  | ContactBlock
  | SectionBlock
  | RoleBlock
  | BulletBlock
  | BodyBlock;

/**
 * A heading is a short line with no lowercase letters, e.g. "EXPERIENCE".
 *
 * It must also start with a letter and hold a word of three letters or more.
 * An education line wrapped in USER.md left "67 C." on a line of its own, and
 * 24 resumes sent on 29 and 30 September 2026 printed it as a bold section
 * heading at the top of a second page: a grade, ruled off like "EXPERIENCE".
 */
function isSectionHeading(line: string): boolean {
  if (line.length < 3 || line.length > 40) return false;
  if (/[a-z]/.test(line)) return false;
  if (!/^[A-Z]/.test(line.trim())) return false;
  return /[A-Z]{3,}/.test(line);
}

/**
 * Sections whose entries are roles rather than prose.
 *
 * Without this, the first line under PROFESSIONAL SUMMARY would be promoted to a
 * bold role heading the moment a summary sentence happened to contain a spaced
 * hyphen — "Early-career engineer - currently at Harbourline Tax - looking for..." would
 * render as a job title. Matching on the section keeps the " - " shortcut where
 * it is unambiguous and leaves prose sections as prose.
 */
function sectionHoldsRoles(section: string): boolean {
  return /\b(EXPERIENCE|EMPLOYMENT|EDUCATION|PROJECTS?|CERTIFICATION|VOLUNTEER|LEADERSHIP|EXTRACURRICULAR)\b/.test(
    section,
  );
}

/**
 * Split a trailing "(...)" off a role line when it reads as a date range.
 *
 * "Systems Developer - Harbourline Tax (June 2026 - present)" yields dates; "Personal
 * Project - RecipeBrowser (social recipe sharing platform)" does not, because a
 * descriptive parenthetical is part of the title and moving it to the right
 * margin would read as a date that does not exist.
 */
function splitDates(line: string): { text: string; dates: string } {
  const match = line.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  if (!match) return { text: line, dates: "" };
  const inner = match[2];
  const looksLikeDates = /\b(19|20)\d{2}\b/.test(inner) || /\bpresent\b/i.test(inner);
  if (!looksLikeDates) return { text: line, dates: "" };
  return { text: match[1], dates: inner };
}

/**
 * Turn the plain-text resume body into blocks.
 *
 * The conventions are the ones `seek-intelligence` Step 5 writes, and they are
 * contract rather than habit: line 1 is the name, line 2 the target title, line 3
 * the contact line; an all-caps line is a section heading; a line starting with
 * "- " is a bullet; inside a section, a non-bullet line is a role heading if it
 * carries a date parenthetical or a " - " separator, otherwise body copy.
 *
 * Anything that does not match falls through to body copy, so an unexpected
 * resume still renders as readable text rather than losing lines.
 */
export function parseResume(lines: string[]): Block[] {
  const cleaned = lines.map((l) => normaliseText(l).replace(/\s+$/, ""));
  const blocks: Block[] = [];

  // The header is positional: the first three non-empty lines, before any
  // section heading appears.
  let cursor = 0;
  const headerKinds: ("name" | "headline" | "contact")[] = ["name", "headline", "contact"];
  for (const kind of headerKinds) {
    while (cursor < cleaned.length && cleaned[cursor].trim() === "") cursor += 1;
    if (cursor >= cleaned.length) break;
    if (isSectionHeading(cleaned[cursor])) break;
    blocks.push({ kind, text: cleaned[cursor].trim() });
    cursor += 1;
  }

  // A contact line may be continued on the lines immediately after it, so
  // profile links can sit on their own row under the address and phone. Only
  // lines directly touching it are taken: a blank line ends the header, which is
  // what stops a role heading in a resume that omits the blank being swallowed
  // as contact detail. Without this the fourth line fell through to body copy
  // and rendered in the wrong size, at the wrong colour, with paragraph spacing
  // above it.
  while (
    cursor < cleaned.length &&
    cleaned[cursor].trim() !== "" &&
    !isSectionHeading(cleaned[cursor])
  ) {
    blocks.push({ kind: "contact", text: cleaned[cursor].trim() });
    cursor += 1;
  }

  let currentSection = "";
  for (let i = cursor; i < cleaned.length; i += 1) {
    const line = cleaned[i];
    const trimmed = line.trim();
    if (trimmed === "") continue;

    if (isSectionHeading(trimmed)) {
      blocks.push({ kind: "section", text: trimmed });
      currentSection = trimmed;
      continue;
    }

    if (/^-\s+/.test(trimmed)) {
      blocks.push({ kind: "bullet", text: trimmed.replace(/^-\s+/, "") });
      continue;
    }

    // A role heading introduces a block of bullets. Outside a section there are
    // no roles, only stray body copy.
    const previous = blocks[blocks.length - 1];
    const startsGroup =
      previous === undefined || previous.kind === "section" || previous.kind === "bullet";
    const { text, dates } = splitDates(trimmed);
    // A date parenthetical is unambiguous anywhere. The looser " - " and
    // trailing-parenthetical forms only apply where roles actually live, so a
    // summary sentence containing a spaced hyphen stays prose.
    const looksLikeRole =
      dates !== "" ||
      (sectionHoldsRoles(currentSection) &&
        (/\s-\s/.test(trimmed) || /\([^()]*\)\s*$/.test(trimmed)));
    if (currentSection !== "" && startsGroup && looksLikeRole) {
      blocks.push({ kind: "role", text, dates });
      continue;
    }

    blocks.push({ kind: "body", text: trimmed });
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

interface TextOp {
  kind: "text";
  x: number;
  y: number;
  size: number;
  weight: Weight;
  text: string;
  tracking: number;
  grey: number;
}

interface RuleOp {
  kind: "rule";
  x: number;
  y: number;
  width: number;
  height: number;
  grey: number;
}

type DrawOp = TextOp | RuleOp;

/** A clickable region, derived from drawn text rather than declared by the caller. */
interface LinkRect {
  url: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * A bare URL in the resume body. Trailing punctuation is excluded by the final
 * character class so "see https://example.com/x." does not link the full stop,
 * and brackets are excluded so a parenthesised URL keeps its closing bracket.
 */
const URL_PATTERN = /https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?]/g;

/**
 * Find every URL already drawn on a page and give it a clickable rectangle.
 *
 * Deriving the rects from the text ops rather than from the block structure means
 * a link works wherever it appears — contact line, a bullet, a project entry —
 * and that the resume body stays plain text. The URL is still drawn as ordinary
 * characters, so an ATS extracts it exactly as before; the annotation is purely
 * additive for the human who opens the PDF.
 */
function collectLinks(ops: DrawOp[]): LinkRect[] {
  const links: LinkRect[] = [];
  for (const op of ops) {
    if (op.kind !== "text") continue;
    for (const match of op.text.matchAll(URL_PATTERN)) {
      const index = match.index ?? 0;
      const x0 = op.x + measure(op.text.slice(0, index), op.size, op.weight, op.tracking);
      const width = measure(match[0], op.size, op.weight, op.tracking);
      links.push({
        url: match[0],
        x0,
        // The op's y is the text baseline; pad for descenders and cap height so
        // the click target covers the glyphs rather than sitting under them.
        y0: op.y - op.size * 0.25,
        x1: x0 + width,
        y1: op.y + op.size * 0.9,
      });
    }
  }
  return links;
}

/**
 * One indivisible piece of the document: a heading with its rule, a role line
 * with its dates, or a bullet with every line it wraps to.
 *
 * Keeping a wrapped bullet whole is what removes orphans. The previous renderer
 * chunked rendered lines by a fixed count, which is how a resume ended up with a
 * second page holding one line of an education entry.
 */
interface Atom {
  spaceBefore: number;
  height: number;
  /** Must not be the last thing on a page — a heading with nothing under it. */
  keepWithNext: boolean;
  draw: (x: number, top: number, width: number) => DrawOp[];
}

function wrap(
  text: string,
  size: number,
  weight: Weight,
  maxWidth: number,
): string[] {
  if (text.trim() === "") return [""];
  if (measure(text, size, weight) <= maxWidth) return [text];

  const words = text.split(/\s+/).filter((w) => w.length > 0);
  const out: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current === "" ? word : `${current} ${word}`;
    if (measure(candidate, size, weight) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current !== "") {
      out.push(current);
      current = word;
      continue;
    }
    // A single word wider than the column: hard-split rather than overflow.
    let chunk = "";
    for (const ch of word) {
      if (measure(chunk + ch, size, weight) > maxWidth && chunk !== "") {
        out.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    current = chunk;
  }
  if (current !== "") out.push(current);
  return out;
}

function paragraphAtom(
  lines: string[],
  size: number,
  leading: number,
  weight: Weight,
  grey: number,
  indent: number,
  spaceBefore: number,
  bulletMark: string,
): Atom {
  return {
    spaceBefore,
    height: lines.length * leading,
    keepWithNext: false,
    draw: (x, top) => {
      const ops: DrawOp[] = [];
      if (bulletMark !== "") {
        ops.push({
          kind: "text",
          x,
          y: top - size,
          size,
          weight: "regular",
          text: bulletMark,
          tracking: 0,
          grey,
        });
      }
      lines.forEach((line, i) => {
        ops.push({
          kind: "text",
          x: x + indent,
          y: top - size - i * leading,
          size,
          weight,
          text: line,
          tracking: 0,
          grey,
        });
      });
      return ops;
    },
  };
}

function layout(blocks: Block[], t: Template, contentWidth: number): Atom[] {
  const atoms: Atom[] = [];
  let firstInSection = false;
  let seenSection = false;

  for (const block of blocks) {
    switch (block.kind) {
      case "name": {
        const lines = wrap(block.text, t.nameSize, "bold", contentWidth);
        atoms.push({
          spaceBefore: 0,
          height: lines.length * (t.nameSize + 4),
          keepWithNext: true,
          draw: (x, top) =>
            lines.map((line, i) => ({
              kind: "text" as const,
              x,
              y: top - t.nameSize - i * (t.nameSize + 4),
              size: t.nameSize,
              weight: "bold" as const,
              text: line,
              tracking: 0,
              grey: 0,
            })),
        });
        break;
      }

      case "headline": {
        const lines = wrap(block.text, t.headlineSize, "regular", contentWidth);
        atoms.push(
          paragraphAtom(lines, t.headlineSize, t.headlineSize + 3, "regular", t.mutedGrey, 0, 4, ""),
        );
        break;
      }

      case "contact": {
        const lines = wrap(block.text, t.contactSize, "regular", contentWidth);
        atoms.push(
          paragraphAtom(lines, t.contactSize, t.contactSize + 3, "regular", t.mutedGrey, 0, 3, ""),
        );
        break;
      }

      case "section": {
        // The gap under the name/contact header differs from the gap between
        // sections, so the first heading is spaced separately.
        const before = seenSection ? t.spaceBeforeSection : t.spaceAfterHeader;
        seenSection = true;
        atoms.push({
          spaceBefore: before,
          height: t.sectionSize + t.spaceAfterSectionRule + t.ruleWeight,
          keepWithNext: true,
          draw: (x, top, width) => [
            {
              kind: "text",
              x,
              y: top - t.sectionSize,
              size: t.sectionSize,
              weight: "bold",
              text: block.text,
              tracking: t.sectionTracking,
              grey: 0,
            },
            {
              kind: "rule",
              x,
              y: top - t.sectionSize - t.spaceAfterSectionRule,
              width,
              height: t.ruleWeight,
              grey: t.ruleGrey,
            },
          ],
        });
        firstInSection = true;
        break;
      }

      case "role": {
        const dateWidth =
          block.dates === "" ? 0 : measure(block.dates, t.dateSize, "regular") + 12;
        const titleWidth = contentWidth - dateWidth;
        const lines = wrap(block.text, t.roleSize, "bold", titleWidth);
        atoms.push({
          spaceBefore: firstInSection ? 0 : t.spaceBeforeRole,
          height: lines.length * (t.roleSize + 3.5),
          keepWithNext: true,
          draw: (x, top, width) => {
            const ops: DrawOp[] = lines.map((line, i) => ({
              kind: "text" as const,
              x,
              y: top - t.roleSize - i * (t.roleSize + 3.5),
              size: t.roleSize,
              weight: "bold" as const,
              text: line,
              tracking: 0,
              grey: 0,
            }));
            if (block.dates !== "") {
              // Drawn after the title so extraction order matches reading order.
              ops.push({
                kind: "text",
                x: x + width - measure(block.dates, t.dateSize, "regular"),
                y: top - t.roleSize,
                size: t.dateSize,
                weight: "regular",
                text: block.dates,
                tracking: 0,
                grey: t.mutedGrey,
              });
            }
            return ops;
          },
        });
        firstInSection = false;
        break;
      }

      case "bullet": {
        const lines = wrap(block.text, t.bodySize, "regular", contentWidth - t.bulletIndent);
        atoms.push(
          paragraphAtom(
            lines,
            t.bodySize,
            t.bodyLeading,
            "regular",
            0,
            t.bulletIndent,
            t.spaceBetweenBullets,
            "-",
          ),
        );
        firstInSection = false;
        break;
      }

      case "body": {
        const lines = wrap(block.text, t.bodySize, "regular", contentWidth);
        atoms.push(
          paragraphAtom(lines, t.bodySize, t.bodyLeading, "regular", 0, 0, t.spaceBetweenBullets, ""),
        );
        firstInSection = false;
        break;
      }
    }
  }

  return atoms;
}

/**
 * Chain atoms that must stay together onto one page.
 *
 * keepWithNext has to cascade, not look one step ahead. A section heading is kept
 * with the role under it and that role is kept with its first bullet; checking
 * only the immediate neighbour lets the role move to the next page on its own
 * account and strands the heading it was supposed to drag with it. Grouping until
 * the first atom that does not claim its successor makes "heading, role and at
 * least one bullet appear together" a property of the unit rather than of a
 * lookahead that can be defeated one link down the chain.
 */
function groupAtoms(atoms: Atom[]): Atom[][] {
  const groups: Atom[][] = [];
  let current: Atom[] = [];
  for (const atom of atoms) {
    current.push(atom);
    if (!atom.keepWithNext) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function groupHeight(group: Atom[]): number {
  return group.reduce(
    (total, atom, i) => total + atom.height + (i === 0 ? 0 : atom.spaceBefore),
    0,
  );
}

/**
 * Flow groups onto pages.
 *
 * Nothing splits, which is what guarantees no orphaned line: the previous
 * renderer chunked rendered lines by a fixed count per page, which is how a
 * resume ended up with a second page holding one line of an education entry. The
 * only escape hatch is a group taller than a whole page, which is placed anyway
 * so a pathological input cannot loop forever.
 */
function flow(atoms: Atom[], t: Template): DrawOp[][] {
  const contentWidth = PAGE_WIDTH - t.margin * 2;
  const topY = PAGE_HEIGHT - t.margin;
  const bottomY = t.margin;
  const usable = topY - bottomY;

  const pages: DrawOp[][] = [];
  let current: DrawOp[] = [];
  let y = topY;

  for (const group of groupAtoms(atoms)) {
    const height = groupHeight(group);
    const isPageStart = current.length === 0;
    const gap = isPageStart ? 0 : group[0].spaceBefore;

    if (!isPageStart && height <= usable && y - gap - height < bottomY) {
      pages.push(current);
      current = [];
      y = topY;
    } else if (!isPageStart) {
      y -= gap;
    }

    group.forEach((atom, i) => {
      if (i > 0) y -= atom.spaceBefore;
      current.push(...atom.draw(t.margin, y, contentWidth));
      y -= atom.height;
    });
  }

  if (current.length > 0) pages.push(current);
  return pages.length > 0 ? pages : [[]];
}

// ---------------------------------------------------------------------------
// PDF emission
// ---------------------------------------------------------------------------

function escapePdfText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function round(n: number): string {
  return (Math.round(n * 100) / 100).toString();
}

function buildContentStream(ops: DrawOp[]): string {
  const out: string[] = [];
  for (const op of ops) {
    if (op.kind === "rule") {
      out.push(`${round(op.grey)} g`);
      out.push(`${round(op.x)} ${round(op.y)} ${round(op.width)} ${round(op.height)} re f`);
      continue;
    }
    const font = op.weight === "bold" ? "/F2" : "/F1";
    out.push("BT");
    out.push(`${round(op.grey)} g`);
    out.push(`${font} ${round(op.size)} Tf`);
    if (op.tracking !== 0) out.push(`${round(op.tracking)} Tc`);
    out.push(`${round(op.x)} ${round(op.y)} Td`);
    out.push(`(${escapePdfText(op.text)}) Tj`);
    if (op.tracking !== 0) out.push("0 Tc");
    out.push("ET");
  }
  return `${out.join("\n")}\n`;
}

export interface RenderOptions {
  /** Key into TEMPLATES. Unknown names fall back to the default. */
  template?: string;
}

/**
 * Render a plain-text resume body to a paginated PDF.
 *
 * Callers pass the semantic lines of the .txt and nothing else; measuring,
 * wrapping, structure inference and pagination all happen here.
 */
export function buildResumePdf(inputLines: string[], options: RenderOptions = {}): Buffer {
  let t = TEMPLATES[options.template ?? DEFAULT_TEMPLATE] ?? TEMPLATES[DEFAULT_TEMPLATE];
  const parsed = parseResume(inputLines);
  let pages = flow(layout(parsed, t, PAGE_WIDTH - t.margin * 2), t);
  // Two pages is the cap. A body that spills past it at the classic metrics is
  // re-flowed at the compact ones rather than sent as a third page; 363 of the
  // resumes on disk were four pages.
  if (pages.length > 2 && t.name !== "compact") {
    t = TEMPLATES.compact;
    pages = flow(layout(parsed, t, PAGE_WIDTH - t.margin * 2), t);
  }

  // Object layout: 1 Catalog, 2 Pages, 3 Helvetica, 4 Helvetica-Bold, then a
  // Page and a content stream per page.
  const pageObjectIds: number[] = [];
  const bodies: string[] = [];
  const streams: Map<number, string> = new Map();

  const catalogId = 1;
  const pagesId = 2;
  const fontId = 3;
  const boldFontId = 4;
  let nextId = 5;

  for (const ops of pages) {
    const pageId = nextId;
    nextId += 1;
    const contentId = nextId;
    nextId += 1;
    pageObjectIds.push(pageId);

    // One annotation object per URL on the page. /Border [0 0 0] suppresses the
    // viewer's default box so a linked address looks like the rest of the line,
    // and /F 4 marks the annotation printable.
    const annotationIds: number[] = [];
    for (const link of collectLinks(ops)) {
      const annotationId = nextId;
      nextId += 1;
      annotationIds.push(annotationId);
      bodies[annotationId] =
        `<< /Type /Annot /Subtype /Link /F 4 /Border [0 0 0] ` +
        `/Rect [${round(link.x0)} ${round(link.y0)} ${round(link.x1)} ${round(link.y1)}] ` +
        `/A << /S /URI /URI (${escapePdfText(link.url)}) >> >>`;
    }
    const annots =
      annotationIds.length === 0
        ? ""
        : `/Annots [${annotationIds.map((id) => `${id} 0 R`).join(" ")}] `;

    const content = buildContentStream(ops);
    bodies[pageId] =
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
      `/Resources << /Font << /F1 ${fontId} 0 R /F2 ${boldFontId} 0 R >> >> ` +
      `${annots}/Contents ${contentId} 0 R >>`;
    bodies[contentId] = `<< /Length ${Buffer.byteLength(content, "latin1")} >>`;
    streams.set(contentId, content);
  }

  bodies[catalogId] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  // Title and Author, which an ATS reads before the body. The first line of
  // the resume is the person's name; the second is the headline.
  const infoId = nextId;
  nextId += 1;
  const name = normaliseText(inputLines[0] ?? "");
  const headline = normaliseText(inputLines[1] ?? "");
  bodies[infoId] =
    `<< /Title (${escapePdfText(headline === "" ? name : `${name} - ${headline}`)}) ` +
    `/Author (${escapePdfText(name)}) /Producer (Seeker) >>`;
  bodies[pagesId] =
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] ` +
    `/Count ${pageObjectIds.length} >>`;
  bodies[fontId] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  bodies[boldFontId] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

  const totalObjects = nextId - 1;
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];

  for (let id = 1; id <= totalObjects; id += 1) {
    offsets[id] = Buffer.byteLength(pdf, "latin1");
    pdf += `${id} 0 obj\n${bodies[id]}\n`;
    const stream = streams.get(id);
    if (stream !== undefined) pdf += `stream\n${stream}endstream\n`;
    pdf += "endobj\n";
  }

  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${totalObjects + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let id = 1; id <= totalObjects; id += 1) {
    pdf += `${offsets[id].toString().padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${totalObjects + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF`;

  // Latin-1 bytes: every character left by normaliseText is one WinAnsi byte,
  // and UTF-8 would turn "José" into "JosÃ©" on the page.
  return Buffer.from(pdf, "latin1");
}
