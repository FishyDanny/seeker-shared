// Bring the verbatim sections of unsent resumes up to date with USER.md.
//
// Two sections of a resume body are never written by a model: EDUCATION is
// copied from USER.md (see readResumeEducation), and PROFESSIONAL SUMMARY is the
// recorded `Resume summary`, verbatim. Neither is prose about the person that
// anything composed, so replacing them with what USER.md now says is the same
// act as copying them was, and it costs no model call.
//
// Written on 1 October 2026, when Danny read the resumes that had gone out and
// asked for a short EDUCATION block (it ran to thirteen graded subjects and a
// second page) and the software summary kept off retail, packing and admin
// resumes. Roughly 300 queued resumes carried the old block; rewriting them
// through a model would have paid for 300 fresh answers to change two sections
// that a model never wrote.
//
// 16 October 2026, three more, all selection rather than writing:
//
//   - PROFESSIONAL SUMMARY is now set on EVERY unsent resume, to the summary
//     USER.md records for the role's family (`Resume summary, for data
//     roles:`), else the general one on a technical role, else the
//     non-technical one, verbatim. A model-tailored summary is replaced too: the
//     general summary it was tailored from carried a claim Danny corrected.
//   - An entry for a block on the `Leave off resumes and letters:` line is
//     removed whole (its heading and its bullets), and a section left empty
//     goes with it. Nothing else in the entry list moves.
//   - A PROJECTS heading with nothing or "N/A" under it is removed.
//
// 18 October 2026, one exception to the first of those: a resume whose
// evaluation carries a `research_digest` was written for its role from research
// notes, and its summary is the writer's own and checked against the record
// (`summaryProblems`). Replacing it with the family's recorded summary is what
// made every software resume open with the same sentence, so it is left alone.
// Line 2, EDUCATION, the leave-off list and an empty PROJECTS are still
// refreshed. Line 2 now takes the titles the record holds (`heldTitles`).
//
// It never edits a sentence. A bullet the doors now refuse for its wording (a
// course-group code, "he") is left for `ai-score --rewrite-failing`, because
// cutting words out of a sentence is the repair pass CLAUDE.md forbids.
//
// It touches nothing else in a body, never touches a resume already sent (the
// submission ledger says which), and says what it changed. A changed resume no
// longer matches a review approval made of it (document-reviews.json is keyed
// on a digest of the text), and the count of those is printed. Render with
// `--stale` afterwards: the autopilot will not send a PDF older than its text.
//
//   npm run refresh-sections -- --profile danny [--dry-run] [--keep-approved]

import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadProfile } from "./profile.js";
import { heldTitles, loadProfileIndex, resumeEducationFor, resumeSummaryFor, type ProfileIndex } from "./scoring/profile-index.js";
import { classifyRole, technicalSummaryFits } from "./role-families.js";
import { resumeHeadline } from "./scoring/resume.js";
import { buildSignatures, sectionKind } from "./guardrail8.js";
import { emptyProjects } from "./land/document-quality.js";
import { documentDigest, readReviews, reviewMatches } from "./apply/document-review.js";
import type { JobOpportunity, RawAd } from "./types.js";

/** A section heading as the renderer reads one: capitals, starting with a letter. */
const HEADING = /^[A-Z][A-Z &/]{2,}$/;

/** Replace (or, with null, remove) one section's body, heading included when removed. */
function replaceSection(lines: string[], heading: RegExp, body: string[] | null): string[] {
  const at = lines.findIndex((l) => heading.test(l.trim()));
  if (at === -1) return lines;
  let end = at + 1;
  while (end < lines.length && !HEADING.test((lines[end] ?? "").trim())) end++;
  // Keep the blank line that separates this section from the next.
  let tail = end;
  while (tail > at + 1 && (lines[tail - 1] ?? "").trim() === "") tail--;
  if (body === null) {
    let start = at;
    while (start > 0 && (lines[start - 1] ?? "").trim() === "") start--;
    return [...lines.slice(0, start), ...lines.slice(end)];
  }
  return [...lines.slice(0, at + 1), ...body, ...lines.slice(tail)];
}

/**
 * Remove every entry whose heading names a block on the leave-off list, with its
 * bullets, and any EXPERIENCE, PROJECTS or LEADERSHIP heading left with nothing
 * under it. A block is recognised by a phrase unique to it in the profile, the
 * placement check's signatures; an entry it cannot place is left alone.
 */
export function removeLeftOffEntries(
  lines: string[],
  index: Pick<ProfileIndex, "blocks" | "leaveOff">,
): { lines: string[]; removed: string[] } {
  if (index.leaveOff.size === 0) return { lines, removed: [] };
  const signatures = buildSignatures(index.blocks);
  const phrases = [...index.leaveOff].flatMap((id) => [...(signatures.get(id) ?? [])].map((p) => ({ id, p })));
  if (phrases.length === 0) return { lines, removed: [] };
  const names = (line: string): string | undefined =>
    phrases.find(({ p }) =>
      new RegExp(`(?:^|[^A-Za-z0-9])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?:[^A-Za-z0-9]|$)`, "i").test(line),
    )?.id;

  const out: string[] = [];
  const removed: string[] = [];
  let kind = "other";
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (HEADING.test(line)) kind = sectionKind(line);
    const entry = i >= 3 && line !== "" && !HEADING.test(line) && !/^[-*•]\s/.test(line);
    const id = entry && (kind === "experience" || kind === "projects" || kind === "leadership") ? names(line) : undefined;
    if (id === undefined) {
      out.push(lines[i] ?? "");
      continue;
    }
    removed.push(id);
    while (i + 1 < lines.length && /^\s*[-*•]\s/.test(lines[i + 1] ?? "")) i++;
    // One blank line between entries: drop the one this entry's removal leaves doubled.
    if ((out[out.length - 1] ?? "").trim() === "" && (lines[i + 1] ?? "").trim() === "") i++;
  }

  // A section the removal emptied goes too, heading and all.
  let result = out;
  for (const heading of new Set(result.map((l) => l.trim()).filter((l) => HEADING.test(l)))) {
    const kindOf = sectionKind(heading);
    if (kindOf !== "experience" && kindOf !== "projects" && kindOf !== "leadership") continue;
    const at = result.findIndex((l) => l.trim() === heading);
    let end = at + 1;
    while (end < result.length && !HEADING.test((result[end] ?? "").trim())) end++;
    if (result.slice(at + 1, end).every((l) => l.trim() === "")) {
      const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = replaceSection(result, new RegExp(`^${escaped}$`), null);
    }
  }
  return { lines: result, removed };
}

/**
 * What one resume body becomes, and what changed. Pure: main() does the reading
 * and writing.
 *
 * A resume whose evaluation carries a `research_digest` was written for this
 * role from research notes, summary included, and its summary is left as it is
 * (18 October 2026): replacing it with the family's recorded one is the act that
 * made Danny's software resumes identical to each other. The headline, EDUCATION,
 * the leave-off list and an empty PROJECTS heading are still refreshed.
 */
export function refreshBody(
  text: string,
  index: ProfileIndex,
  markdown: string,
  ad: { title: string; company: string; body: string } | null,
  job: Pick<JobOpportunity, "research_digest"> | null = null,
): { text: string; education: boolean; summary: boolean; headline: boolean; leftOff: string[]; emptyProjects: boolean } {
  let lines = text.replace(/\r\n/g, "\n").split("\n");
  const role = ad === null || ad.title === "" ? null : classifyRole(ad.title, ad.company, ad.body);
  const family = role?.family?.id ?? null;
  const changed = { education: false, summary: false, headline: false, leftOff: [] as string[], emptyProjects: false };
  const step = (next: string[]): boolean => {
    const moved = next.join("\n") !== lines.join("\n");
    lines = next;
    return moved;
  };

  // The results chosen for this role, the average on graduate roles, and the
  // coursework the ad's words name.
  const eduLines =
    role === null
      ? index.resumeEducation
      : resumeEducationFor(markdown, { family, earlyCareer: role.earlyCareer }, `${ad?.title ?? ""}\n${ad?.body ?? ""}`);
  if (eduLines.length > 0) changed.education = step(replaceSection(lines, /^EDUCATION$/, eduLines));

  // Line 2 is the headline, always set by code rather than written by a model.
  // Rebuilt so a rule added to targetTitle or resumeHeadline reaches resumes
  // written before it.
  if (ad !== null && ad.title !== "" && lines.length > 1) {
    const headline = resumeHeadline(ad.title, ad.company, { family }, index.resumeHeadline, heldTitles(index));
    if (lines[1] !== headline) changed.headline = step([lines[0] ?? "", headline, ...lines.slice(2)]);
  }

  const writtenForTheRole = typeof job?.research_digest === "string" && job.research_digest !== "";
  if (ad !== null && ad.title !== "" && !writtenForTheRole) {
    const summary = resumeSummaryFor(index, { family, technical: technicalSummaryFits(ad.title, ad.company, ad.body) });
    if (lines.some((l) => /^PROFESSIONAL SUMMARY$/.test(l.trim()))) {
      changed.summary = step(replaceSection(lines, /^PROFESSIONAL SUMMARY$/, summary === "" ? null : [summary]));
    } else if (summary !== "" && lines.length > 3) {
      changed.summary = step([...lines.slice(0, 3), "", "PROFESSIONAL SUMMARY", summary, ...lines.slice(3)]);
    }
  }

  const left = removeLeftOffEntries(lines, index);
  if (left.removed.length > 0) {
    lines = left.lines;
    changed.leftOff = left.removed;
  }
  if (emptyProjects(lines)) {
    changed.emptyProjects = step(replaceSection(lines, /^(?:PERSONAL |SELECTED |KEY |RELEVANT |ACADEMIC )?PROJECTS?$/, null));
  }
  return { text: lines.join("\n"), ...changed };
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const dryRun = process.argv.includes("--dry-run");
  const keepApproved = process.argv.includes("--keep-approved");
  let keptApproved = 0;
  const index = await loadProfileIndex(profile.sotPath);
  const markdown = await readFile(profile.sotPath, "utf8");
  const syncRoot = dirname(profile.jobsDir);

  const sent = new Set<string>();
  try {
    const ledger = JSON.parse(await readFile(join(syncRoot, "submission-ledger.json"), "utf8")) as {
      entries?: Array<{ job_id?: unknown }>;
    };
    for (const e of ledger.entries ?? []) if (typeof e.job_id === "string") sent.add(e.job_id);
  } catch (err: unknown) {
    // Only a missing ledger is an empty one (CLAUDE.md).
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const reviews = await readReviews(syncRoot);

  let education = 0;
  let summaries = 0;
  let headlines = 0;
  let leftOff = 0;
  let projects = 0;
  let unapproved = 0;
  let skipped = 0;
  const files = (await readdir(profile.resumesDir)).filter((f) => f.endsWith(".txt"));
  for (const file of files) {
    const id = file.slice(0, -4);
    if (sent.has(id)) {
      skipped++;
      continue;
    }
    const path = join(profile.resumesDir, file);
    const before = await readFile(path, "utf8");

    let job: JobOpportunity | null = null;
    let ad: RawAd | null = null;
    try {
      job = JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as JobOpportunity;
      ad = JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as RawAd;
    } catch {
      // Without the ad the role cannot be classified; its summary and headline are left as they are.
    }
    const title = ad?.job_title ?? job?.job_title ?? "";
    const result = refreshBody(
      before,
      index,
      markdown,
      title === "" ? null : { title, company: ad?.company ?? job?.company ?? "", body: ad?.body ?? "" },
      job,
    );
    if (result.education) education++;
    if (result.summary) summaries++;
    if (result.headline) headlines++;
    if (result.leftOff.length > 0) leftOff++;
    if (result.emptyProjects) projects++;

    if (result.text !== before.replace(/\r\n/g, "\n")) {
      const approved = reviewMatches(reviews, id, await documentDigest(syncRoot, id));
      // --keep-approved leaves a resume the reviewer already passed as it is
      // (16 October 2026): rewriting 75 of 102 approved resumes would have
      // paid for 75 reviews again and held their sends for a day or two.
      if (approved && keepApproved) {
        keptApproved++;
        continue;
      }
      if (approved) unapproved++;
      if (!dryRun) await writeFile(path, result.text, "utf8");
    }
  }
  console.log(
    `refresh-sections [${profile.slug}]: ${education} EDUCATION block(s) brought up to date, ` +
      `${summaries} summary(ies) set from USER.md, ${headlines} headline(s) rebuilt, ` +
      `${leftOff} resume(s) lost an entry on the leave-off list, ${projects} empty PROJECTS heading(s) removed, ` +
      `${skipped} sent resume(s) left alone` +
      (dryRun ? " (dry run: nothing written)" : ". Render with --stale next."),
  );
  if (keptApproved > 0) {
    console.log(`refresh-sections [${profile.slug}]: ${keptApproved} approved resume(s) left as they were (--keep-approved).`);
  }
  if (unapproved > 0) {
    console.log(
      `refresh-sections [${profile.slug}]: ${unapproved} of the changed resume(s) had a review approval, which ` +
        `${dryRun ? "would no longer match" : "no longer matches"} the text; the reviewer reads them again before the autopilot sends them.`,
    );
  }
}

// Only when run as a CLI, so the functions above can be imported by tests.
if (/[\\/]refresh-resume-sections\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("refresh-sections failed:", err);
    process.exit(1);
  });
}
