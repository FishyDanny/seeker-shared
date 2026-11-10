// Research notes as the Markdown file Danny keeps for each application.
//
// His `Research notes.md` has a title with the date, a bold judgement, what is
// known about the company with its sources listed, the angle for the
// application, the evidence to lead with, the gaps, and interview preparation.
// This writes the same file from the notes Seeker prepared, so the folder it
// builds for him looks like the ones he builds himself.
//
// ## It composes headings only
//
// Every line under a heading is a field of the notes, or a link assembled from a
// fact's own `url` and `title`. The renderer says nothing about the employer or
// the person itself. What it supplies besides headings is fixed scaffolding that
// states only what was and was not recorded: "None recorded.", the two notices
// for an employer with no facts, "(from the advertisement)" beside a fact
// that came from the ad, and the line under the angle saying it is the
// research model's suggestion and went to no writer. A file that reads like analysis because the renderer
// added some would be prose about a real person that no door checked.

import { localDay } from "../ai/usage.js";
import type { EmployerFact, RoleResearchNotes } from "./types.js";

export interface NotesContextForMarkdown {
  /** Other roles at this employer that Seeker has scored. */
  otherRoles: Array<{ id: string; title: string; status: string; score: number; sent: boolean }>;
  /** Block id to its `Role:` line, for the evidence list. */
  blockRoles: ReadonlyMap<string, string>;
  /** Where the application is made. Empty leaves the section out. */
  applyAt: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** `2026-10-14` as `14 October 2026`; `2025-11` as `November 2025`; `2025` as `2025`. Anything else, null. */
function longDate(iso: string): string | null {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(iso);
  if (match === null) return null;
  const [, year, month, day] = match;
  if (month === undefined) return year ?? null;
  const name = MONTHS[Number(month) - 1];
  if (name === undefined) return null;
  return day === undefined ? `${name} ${year ?? ""}` : `${String(Number(day))} ${name} ${year ?? ""}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A link's text without the brackets that would end it early. */
function linkText(text: string): string {
  return oneLine(text).replace(/[[\]]/g, "");
}

/** An address that cannot close the link's parenthesis early. */
function linkTarget(url: string): string {
  return url.trim().replace(/\s/g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

function bullets(lines: string[]): string[] {
  return lines.map((line) => `- ${oneLine(line)}`);
}

function factBullet(fact: EmployerFact): string {
  const when = fact.published === null ? null : longDate(fact.published);
  const label = fact.source === "ad" ? " (from the advertisement)" : "";
  return when === null ? `- ${oneLine(fact.claim)}${label}` : `- **${when}:** ${oneLine(fact.claim)}${label}`;
}

/**
 * The notes as Markdown.
 *
 * The date in the title is the day the notes were written, in the local day the
 * rest of the pipeline uses. A section with nothing to put under it is left out,
 * except the four that say what was and was not found: those say "none recorded"
 * so that an empty list cannot be mistaken for one nobody looked at.
 */
export function renderResearchNotes(notes: RoleResearchNotes, context: NotesContextForMarkdown): string {
  const writtenAt = new Date(notes.written_at);
  const date = Number.isNaN(writtenAt.getTime()) ? null : longDate(localDay(writtenAt));
  const out: string[] = [
    `# ${oneLine(notes.company)} - ${oneLine(notes.job_title)} - research notes${date === null ? "" : ` (${date})`}`,
    "",
    `**${oneLine(notes.summary)}**`,
    "",
  ];

  if (context.otherRoles.length > 0) {
    out.push(`## Other ${oneLine(notes.company)} roles Seeker has seen`);
    out.push(...bullets(context.otherRoles.map((r) => `${r.title} - ${r.status}, fit ${String(r.score)}, ${r.sent ? "sent" : "not sent"}`)));
    out.push("");
  }

  out.push("## The company");
  if (notes.facts.length > 0) {
    out.push(...notes.facts.map(factBullet));
    out.push("- Sources:");
    const seen = new Set<string>();
    for (const fact of notes.facts) {
      if (seen.has(fact.url)) continue;
      seen.add(fact.url);
      out.push(`  - [${linkText(fact.title === "" ? fact.url : fact.title)}](${linkTarget(fact.url)})`);
    }
  } else {
    out.push(
      notes.researchable
        ? "- No facts about this employer were found that could be checked."
        : "- This employer is not researched (an agency, or an advertiser who is not named).",
    );
  }
  out.push("");

  // The research model's sentence, for him to weigh. It is never handed to the
  // writer of a resume or letter, or to the reviewer (research/for-writers.ts),
  // so the heading says whose it is and that it went nowhere else.
  out.push("## The angle for this application");
  out.push("_The research model's suggestion, for you to weigh. It was not given to the writer of your resume or letter._");
  out.push("");
  out.push(oneLine(notes.angle));
  out.push("");

  out.push("## Evidence to lead with");
  out.push(...(notes.lead_with.length > 0 ? bullets(notes.lead_with.map((id) => {
    const role = context.blockRoles.get(id);
    return role === undefined ? id : `${oneLine(role)} (${id})`;
  })) : ["- None recorded."]));
  out.push("");

  out.push("## Gaps (for you; never in the letter)");
  out.push(...(notes.gaps.length > 0 ? bullets(notes.gaps) : ["- None recorded."]));
  out.push("");

  out.push("## Interview preparation");
  out.push(...(notes.interview_prep.length > 0 ? bullets(notes.interview_prep) : ["- None recorded."]));
  out.push("");

  if (context.applyAt.trim() !== "") {
    out.push("## How to apply");
    out.push(`- ${oneLine(context.applyAt)}`);
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}
