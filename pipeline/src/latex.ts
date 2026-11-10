// LaTeX generation for cover letters.
//
// Unlike the resume renderer, which emits PDF operators directly, a cover letter
// is prose on a page and LaTeX sets prose better than a hand-rolled layout engine
// does. The trade is that the operator's typed text now passes through a compiler
// with its own metacharacters, so escaping here is a correctness requirement
// rather than a nicety: one raw "&" in "Marketing & Communications Intern" is a
// hard compile failure, and that exact title is on the current shortlist.
//
// The preamble is deliberately boring. Every package used ships with any TeX
// distribution, so a first run on a fresh machine cannot stall on MiKTeX's
// install-on-demand prompt.

export interface LetterTemplate {
  name: string;
  /** Extra preamble lines, after the shared ones. */
  preamble: string[];
  /** Rule under the letterhead. */
  letterheadRule: boolean;
  /** Point size for the document class. */
  fontSize: 10 | 11 | 12;
  margin: string;
}

const CLASSIC: LetterTemplate = {
  name: "classic",
  preamble: [],
  letterheadRule: false,
  fontSize: 11,
  margin: "2.5cm",
};

/** The same letter in Helvetica, to sit beside a Helvetica resume. */
const SANS: LetterTemplate = {
  name: "sans",
  preamble: ["\\usepackage{helvet}", "\\renewcommand{\\familydefault}{\\sfdefault}"],
  letterheadRule: false,
  fontSize: 11,
  margin: "2.5cm",
};

/** Sans with a rule under the letterhead and a wider measure. */
const MODERN: LetterTemplate = {
  name: "modern",
  preamble: ["\\usepackage{helvet}", "\\renewcommand{\\familydefault}{\\sfdefault}"],
  letterheadRule: true,
  fontSize: 11,
  margin: "2.2cm",
};

/** Tighter, for a letter that would otherwise spill onto a second page. */
const COMPACT: LetterTemplate = {
  ...CLASSIC,
  name: "compact",
  fontSize: 10,
  margin: "2cm",
};

export const LETTER_TEMPLATES: Record<string, LetterTemplate> = {
  classic: CLASSIC,
  sans: SANS,
  modern: MODERN,
  compact: COMPACT,
};

export const DEFAULT_LETTER_TEMPLATE = "sans";

/**
 * Fold typography an ASCII-only pipeline cannot carry into plain equivalents.
 *
 * Job ads are copy-pasted, so smart quotes and en dashes arrive routinely. Left
 * alone under [T1]{fontenc} they either compile to the wrong glyph or fail; folded
 * here they read correctly and escape cleanly below.
 */
function normalise(text: string): string {
  return text
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/…/g, "...")
    .replace(/ /g, " ")
    .replace(/[•●▪]/g, "-");
}

/**
 * The ten characters LaTeX reserves, and what each becomes.
 *
 * Three of them — backslash, caret and tilde — expand into control sequences that
 * themselves contain braces. That rules out the obvious chained-`.replace()`
 * implementation: turning "\" into "\textbackslash{}" hands the following brace
 * rule a pair of braces to escape, producing "\textbackslash\{\}", which typesets
 * the word rather than the character. Doing the whole thing as one table-driven
 * pass means no replacement is ever fed back through another rule.
 */
const LATEX_ESCAPES: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "^": "\\textasciicircum{}",
  "~": "\\textasciitilde{}",
  "&": "\\&",
  "%": "\\%",
  $: "\\$",
  "#": "\\#",
  _: "\\_",
  "{": "\\{",
  "}": "\\}",
};

/** Escape every LaTeX metacharacter in one non-re-entrant pass. */
export function escapeLatex(text: string): string {
  return normalise(text).replace(/[\\^~&%$#_{}]/g, (ch: string) => LATEX_ESCAPES[ch] ?? ch);
}

/**
 * Render the contact block, honouring deliberate line breaks in it.
 *
 * A newline in `sender.contact` becomes a real line break, so profile links can
 * be placed on their own row under the address, phone and email rather than
 * being left to fall wherever the measure happens to run out.
 *
 * Each resulting line is still set ragged-right with a break opportunity after
 * every separator, because a deliberate break is a layout choice and not a
 * guarantee about width — a line that is still too long has to wrap rather than
 * run into the margin. `\allowbreak` offers TeX a break point without adding
 * space; a plain space is already there and TeX was declining to use it under
 * justified setting.
 */
function contactBlock(rawContact: string, e: (s: string) => string): string {
  return rawContact
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => e(line).replace(/\s*\|\s*/g, " |\\allowbreak\\ "))
    .join("\\\\\n");
}

export interface LetterSender {
  name: string;
  /** One line: email, phone, suburb. Rendered under the name. */
  contact: string;
}

/** Everything the renderer needs. Field names match the dashboard's text boxes. */
export interface LetterContent {
  sender: LetterSender;
  /** "Hiring Manager", or a named person when the ad gives one. */
  recipient: string;
  company: string;
  job_title: string;
  /** Display date, e.g. "2 August 2026". Free text so the operator can clear it. */
  date: string;
  /** "Dear Hiring Manager," */
  greeting: string;
  /** Body paragraphs, in order. Blank entries are dropped. */
  paragraphs: string[];
  /** "Kind regards," */
  sign_off: string;
}

/**
 * Build the .tex source for one letter.
 *
 * Everything that reaches the document is escaped at the point of interpolation
 * rather than at the boundary, so a field added later cannot be forgotten by
 * inheriting an "already escaped" assumption.
 */
export function buildLetterTex(content: LetterContent, template: LetterTemplate): string {
  const e = escapeLatex;
  const lines: string[] = [
    `\\documentclass[${template.fontSize}pt,a4paper]{article}`,
    "\\usepackage[T1]{fontenc}",
    "\\usepackage[utf8]{inputenc}",
    `\\usepackage[margin=${template.margin}]{geometry}`,
    "\\usepackage{parskip}",
    ...template.preamble,
    "\\pagestyle{empty}",
    "\\setlength{\\parskip}{0.8em}",
    "\\begin{document}",
    "",
    // Letterhead.
    `{\\Large\\bfseries ${e(content.sender.name)}}\\\\[0.2em]`,
    // The contact line is set ragged-right with an explicit break opportunity
    // after each separator.
    //
    // Without both, it runs into the right margin rather than wrapping.
    // Measured on 17 August 2026: a 111-character line — suburb, phone, email
    // and two profile URLs — produced `Overfull \hbox (59.58pt too wide)`, which
    // is about 2.1cm of text sitting outside the page margin on a document going
    // to an employer. pdflatex will not break inside an email address or a URL,
    // and justified setting would rather overrun than break at a space it does
    // not like, so it needs to be told where breaking is allowed.
    //
    // The comment on `LetterSender.contact` says "one line", and the design note
    // in CLAUDE.md says the cover letter contact line is deliberately shorter
    // than the resume one. Both still hold — a short line is better typography
    // and stays on one line here. This only stops a long one being silently
    // malformed, which is what happens when a profile states no separate letter
    // contact line and the longer resume one is used for both.
    `{\\small\\raggedright ${contactBlock(content.sender.contact, e)}\\par}`,
  ];

  if (template.letterheadRule) {
    lines.push("\\vspace{0.4em}", "\\hrule", "\\vspace{0.6em}");
  }

  lines.push("");
  if (content.date.trim() !== "") lines.push(`${e(content.date)}\\par`);

  // Recipient block. A blank line between entries would start a new paragraph,
  // so the address lines are joined with explicit breaks.
  const recipientLines = [content.recipient, content.company].filter((l) => l.trim() !== "");
  if (recipientLines.length > 0) {
    lines.push("", `${recipientLines.map(e).join("\\\\")}\\par`);
  }

  if (content.job_title.trim() !== "") {
    lines.push("", `\\textbf{Re: ${e(content.job_title)}}\\par`);
  }

  if (content.greeting.trim() !== "") lines.push("", `${e(content.greeting)}\\par`);

  for (const paragraph of content.paragraphs) {
    if (paragraph.trim() === "") continue;
    lines.push("", `${e(paragraph)}\\par`);
  }

  if (content.sign_off.trim() !== "") {
    lines.push("", `${e(content.sign_off)}\\\\[1.5em]`, `${e(content.sender.name)}\\par`);
  }

  lines.push("", "\\end{document}", "");
  return lines.join("\n");
}
