// Search across what has already been written about somebody.
//
// Three questions, all currently answered by walking a directory:
//
//   - Before an interview: what did I claim to *this* employer?
//   - After a block changes: which of the 168 stale artefacts actually assert
//     the part that moved?
//   - Consistency: do two applications to the same employer, months apart,
//     contradict each other?
//
// ## Substring, deliberately
//
// The corpus is a few thousand short documents on a Raspberry Pi and the
// questions are lexical — a company name, a metric, a block id. Nothing here is
// index-shaped or embedding-shaped, and adding either would be a dependency, a
// build step and a staleness problem in exchange for answering the same
// questions slightly differently.
//
// ## Isolation
//
// Every path comes from the `ProfileDirs` the caller was given, which came from
// `resolveDirs`. There is no slug in this file and no way to reach one profile's
// documents from another's request — the rule `docs/multi-user.md` states, in
// the place it would be easiest to break it silently, because a search endpoint
// that walked `sync/` itself would look completely normal.

import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { listDirectory } from "./storage.js";

/** How much text either side of a match to return. */
const CONTEXT = 90;

/** At most this many results, so one common word cannot return the whole corpus. */
const MAX_RESULTS = 200;

/** At most this many snippets from any one document, so a repeated word cannot crowd out other roles. */
const MAX_PER_DOCUMENT = 3;

export type DocumentKind = "resume" | "cover-letter" | "cover-letter-edit" | "evaluation" | "variant";

export interface SearchHit {
  /** The role this document belongs to, or null for a variant, which belongs to no role. */
  job_id: string | null;
  job_title: string | null;
  company: string | null;
  kind: DocumentKind;
  /** What to call the document in a list: a filename for a variant, the role for everything else. */
  label: string;
  /** The matching text with a little either side, and the match itself marked by offset. */
  snippets: { text: string; at: number; length: number }[];
  /** Source-of-truth block ids this document cites, when it records any. */
  blocks: string[];
}

export interface SearchResponse {
  query: string;
  block: string | null;
  /** Documents examined. Printed so a result of nothing is distinguishable from a corpus of nothing. */
  examined: number;
  /** Documents that matched, before the result cap. */
  matched: number;
  truncated: boolean;
  hits: SearchHit[];
  /** Every block id cited anywhere in this profile, so the filter can be a list rather than free text. */
  known_blocks: string[];
}

interface EvaluationShape {
  id: string;
  job_title?: string;
  company?: string;
  gap_analysis?: string | string[];
  talking_points?: { pitch?: string; evidence_block_id?: string }[];
  source_of_truth_blocks?: string[];
}

interface CoverLetterShape {
  job_id?: string;
  paragraphs?: string[];
  body?: string;
  source_of_truth_blocks?: string[];
  shape?: string;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Every occurrence of `needle` in `haystack`, with surrounding context.
 *
 * Case-insensitive and plain: no regular expression, because the query is
 * somebody's typing and a stray `(` in a company name should find that company
 * rather than throw.
 */
function findAll(haystack: string, needle: string): { text: string; at: number; length: number }[] {
  if (needle === "") return [];
  const lower = haystack.toLowerCase();
  const target = needle.toLowerCase();
  const out: { text: string; at: number; length: number }[] = [];
  let from = 0;
  while (out.length < MAX_PER_DOCUMENT) {
    const at = lower.indexOf(target, from);
    if (at === -1) break;
    const start = Math.max(0, at - CONTEXT);
    const end = Math.min(haystack.length, at + target.length + CONTEXT);
    out.push({
      text:
        (start > 0 ? "…" : "") +
        haystack.slice(start, end).replace(/\s+/g, " ").trim() +
        (end < haystack.length ? "…" : ""),
      at: at - start + (start > 0 ? 1 : 0),
      length: needle.length,
    });
    from = at + target.length;
  }
  return out;
}

interface Document {
  jobId: string | null;
  kind: DocumentKind;
  label: string;
  text: string;
  blocks: string[];
}

/**
 * Everything written about this profile, as text.
 *
 * Read fresh on every search rather than indexed. A few thousand short files on
 * an SD card is a second at worst, and an index would need invalidating on every
 * pipeline run — a stale index is a search that confidently reports a document
 * does not say something it says.
 */
async function collect(dirs: ProfileDirs): Promise<Document[]> {
  const documents: Document[] = [];

  // --- evaluations: the prose, and the citations ----------------------------
  const evaluationFiles = (
    await listDirectory(dirs.jobsDir, `${dirs.slug} evaluations`, readdir)
  ).filter((f) => f.endsWith(".json"));

  const titles = new Map<string, { title: string; company: string }>();

  for (const file of evaluationFiles) {
    const evaluation = await readJson<EvaluationShape>(join(dirs.jobsDir, file));
    if (!evaluation) continue;
    const id = evaluation.id ?? basename(file, ".json");
    titles.set(id, {
      title: evaluation.job_title ?? id,
      company: evaluation.company ?? "",
    });

    const gap = Array.isArray(evaluation.gap_analysis)
      ? evaluation.gap_analysis.join("\n")
      : evaluation.gap_analysis ?? "";
    const points = (evaluation.talking_points ?? []).map((p) => p.pitch ?? "").join("\n");
    const blocks = [
      ...new Set([
        ...(evaluation.source_of_truth_blocks ?? []),
        ...(evaluation.talking_points ?? [])
          .map((p) => p.evidence_block_id)
          .filter((b): b is string => typeof b === "string"),
      ]),
    ];
    documents.push({
      jobId: id,
      kind: "evaluation",
      label: `${evaluation.job_title ?? id} — ${evaluation.company ?? ""}`.trim(),
      text: [gap, points].filter((s) => s !== "").join("\n\n"),
      blocks,
    });
  }

  // --- resume bodies --------------------------------------------------------
  const resumeFiles = (
    await listDirectory(dirs.resumesDir, `${dirs.slug} resumes`, readdir).catch(() => [] as string[])
  ).filter((f) => f.endsWith(".txt"));
  for (const file of resumeFiles) {
    const text = await readText(join(dirs.resumesDir, file));
    if (text === null) continue;
    const id = basename(file, ".txt");
    const known = titles.get(id);
    documents.push({
      jobId: known ? id : null,
      kind: "resume",
      label: known ? `${known.title} — ${known.company}`.trim() : file,
      text,
      // A resume body records no citations of its own; the evaluation beside it
      // does, and that is the one the block filter should match.
      blocks: [],
    });
  }

  // --- cover letters, and what the operator typed over them -----------------
  const letterFiles = (
    await listDirectory(dirs.coverLettersDir, `${dirs.slug} cover letters`, readdir).catch(
      () => [] as string[],
    )
  ).filter((f) => f.endsWith(".json"));
  for (const file of letterFiles) {
    const letter = await readJson<CoverLetterShape>(join(dirs.coverLettersDir, file));
    if (!letter) continue;
    const id = letter.job_id ?? basename(file, ".json");
    const known = titles.get(id);
    documents.push({
      jobId: id,
      kind: "cover-letter",
      label: known ? `${known.title} — ${known.company}`.trim() : id,
      text: (letter.paragraphs ?? []).join("\n\n") || letter.body || "",
      blocks: letter.source_of_truth_blocks ?? [],
    });
  }

  const edits = await readJson<Record<string, { body?: string; paragraphs?: string[] }>>(
    dirs.coverLetterEditsFile,
  );
  for (const [id, edit] of Object.entries(edits ?? {})) {
    const text = (edit.paragraphs ?? []).join("\n\n") || edit.body || "";
    if (text === "") continue;
    const known = titles.get(id);
    documents.push({
      jobId: id,
      kind: "cover-letter-edit",
      label: known ? `${known.title} — ${known.company}`.trim() : id,
      text,
      // Deliberately no blocks. What the operator typed over a letter is theirs,
      // and attributing it to a source-of-truth block would be this system
      // claiming their words cite something. `validate.ts` draws the same line.
      blocks: [],
    });
  }

  // --- authored variants ----------------------------------------------------
  const variantFiles = (
    await listDirectory(dirs.variantsDir, `${dirs.slug} resume variants`, readdir).catch(
      () => [] as string[],
    )
  ).filter((f) => f.endsWith(".txt"));
  for (const file of variantFiles) {
    const text = await readText(join(dirs.variantsDir, file));
    if (text === null) continue;
    documents.push({
      jobId: null,
      kind: "variant",
      label: `resume-variants/${file}`,
      text,
      blocks: [],
    });
  }

  return documents;
}

export async function search(
  dirs: ProfileDirs,
  query: string,
  blockFilter: string | null,
): Promise<SearchResponse> {
  const documents = await collect(dirs);
  const knownBlocks = [...new Set(documents.flatMap((d) => d.blocks))].sort();

  const hits: SearchHit[] = [];
  let matched = 0;

  const titles = new Map<string, { title: string; company: string }>();
  for (const doc of documents) {
    if (doc.kind !== "evaluation" || doc.jobId === null) continue;
    const [title, company] = doc.label.split(" — ");
    titles.set(doc.jobId, { title: title ?? doc.label, company: company ?? "" });
  }

  for (const doc of documents) {
    if (blockFilter !== null && !doc.blocks.includes(blockFilter)) continue;
    // An empty query with a block filter is a legitimate search: "everything
    // citing this block". It is not a match-everything wildcard, because
    // reaching it requires naming a block.
    const snippets = query === "" ? [] : findAll(doc.text, query);
    if (query !== "" && snippets.length === 0) continue;
    matched += 1;
    if (hits.length >= MAX_RESULTS) continue;
    const known = doc.jobId === null ? undefined : titles.get(doc.jobId);
    hits.push({
      job_id: doc.jobId,
      job_title: known?.title ?? null,
      company: known?.company ?? null,
      kind: doc.kind,
      label: doc.label,
      snippets,
      blocks: doc.blocks,
    });
  }

  return {
    query,
    block: blockFilter,
    // The denominator, every time. Nothing found across 3,200 documents and
    // nothing found because the directory could not be read are different
    // answers, and only one of them means the search worked.
    examined: documents.length,
    matched,
    truncated: matched > hits.length,
    hits,
    known_blocks: knownBlocks,
  };
}

/**
 * How many documents cite each block, and which roles they belong to.
 *
 * Reuses `collect`, so it sees exactly the same corpus the search box does and
 * cannot drift from it. Answers the question the block mirror needs and the
 * search box cannot: not "what does this block say" but "how much rests on it".
 *
 * A block cited by a hundred documents in a file nobody has re-read for months
 * is the shape of the failure that prompted all this — the most-cited block in
 * one profile had been understating months of paid work, on every one of them.
 */
export async function blockCitations(dirs: ProfileDirs): Promise<Record<string, number>> {
  const documents = await collect(dirs);
  const counts: Record<string, number> = {};
  for (const doc of documents) {
    for (const id of doc.blocks) counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}
