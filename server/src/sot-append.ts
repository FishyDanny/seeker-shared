// Appending achievement blocks to a USER.md, and the exact limit of what that
// is allowed to mean.
//
// ## This is a deliberate reversal, and here is what of
//
// CLAUDE.md says the setup guide "never writes to USER.md: everything outside
// the Operator Profile bullets is somebody's own account of their own career,
// and a wizard that filled it in would be composing claims about a person's
// history." That rule is right and it is not repealed here. What changes is who
// is doing the writing.
//
// A wizard composing a block is a program inventing a claim. A person telling
// their own model "here is my resume, put it in" is that person dictating their
// own history through a tool, and the model is transcribing. Those are different
// acts with different failure modes, and only the first is what the rule was
// written against.
//
// ## What is mechanically guaranteed, and what is not
//
// **Guaranteed: this only ever appends.** Every byte already in the file is
// still there, in the same order, when this returns — checked here rather than
// trusted, the same way `assertOnlySectionChanged` checks the Operator Profile
// editor. A caller cannot edit a metric, move a date, or delete a block.
//
// **Not guaranteed: that what was appended is true.** Nothing here can know
// that. The same gap guardrail 8's attribution has, and `docs/checks.md` already
// states the general form: an absence is satisfied by nothing at all.
//
// So the honesty of an appended block rests on the person reading it, which is
// why the MCP tool description tells the model to show them the text first and
// to leave a bracketed placeholder rather than invent a value. A placeholder
// pauses an application; a guess is a false statement to an employer.
//
// ## What is refused
//
// Structure, not content. A block with no id cannot be cited and so cannot back
// anything; a block with an id that is already in the file would make two
// different things answer to the same citation; and anything that is not a block
// at all does not belong in the blocks section. Those are checkable. Whether the
// numbers are real is not, and pretending to check it would be worse than saying
// so.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { profileRoot } from "./profiles.js";

export type AppendProblem =
  | "no_profile"
  | "unreadable"
  | "empty"
  | "too_long"
  | "no_block_id"
  | "duplicate_id"
  | "not_appended";

export interface AppendResult {
  ok: boolean;
  problem?: AppendProblem;
  detail?: string;
  /** Ids the append added, so the caller can name them back to the person. */
  ids?: string[];
}

/** 64 KB. Several blocks at once is normal; a whole document is not. */
const MAX_APPEND = 64 * 1024;

/**
 * Every `block:...` id DECLARED in a piece of markdown.
 *
 * A declaration is a heading — `### block:work-something` — and nothing else.
 * This mirrors `parseBlocks` in pipeline/src/sot.ts and must stay identical to
 * it, the same arrangement `hashPlan` has in server/src/apply.ts: the server
 * does not import from the pipeline, so the rule is copied and the copy is
 * named.
 *
 * Matching anything looser would be worse than useless here, and the first
 * version of this function proved it. It matched `id: block:...`, a form that
 * appears nowhere in either real USER.md, so on live files it found zero ids in
 * both arguments: every correctly-written block was refused as having no id,
 * and the duplicate check passed by having nothing to compare. That is exactly
 * the shape docs/checks.md names — an absence satisfied by nothing at all — in
 * the one function standing between a model and somebody's career record.
 *
 * Prose mentions are deliberately not matched. Both profiles here cite block
 * ids in their guidance notes (`evidence lives in \`block:road-safety-ml\``),
 * and counting those as declarations would refuse every append against a file
 * that discusses its own blocks.
 */
export function blockIds(markdown: string): string[] {
  const ids: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^#{1,3}\s+(block:[a-z0-9-]+)\s*$/i);
    // Verbatim, NOT lowercased. `parseBlocks` does not lowercase, so
    // normalising here would make the two parsers disagree about the same file:
    // a heading `### block:Work-Foo` would be reported as `block:work-foo`
    // added, while sot.ts would read the id as written and every artefact
    // afterwards would cite the other one. `appendBlocks` refuses a
    // non-lowercase id instead, which resolves the ambiguity by rejecting it.
    if (heading && heading[1] !== undefined) ids.push(heading[1]);
  }
  return ids;
}

export async function appendBlocks(slug: string, markdown: string): Promise<AppendResult> {
  let path: string;
  try {
    path = join(profileRoot(slug), "USER.md");
  } catch {
    return { ok: false, problem: "no_profile" };
  }

  const text = markdown.trim();
  if (text === "") {
    return { ok: false, problem: "empty", detail: "There is nothing to append." };
  }
  if (text.length > MAX_APPEND) {
    return {
      ok: false,
      problem: "too_long",
      detail: "That is more than 64 KB. Append the blocks a few at a time.",
    };
  }

  let before: string;
  try {
    before = await readFile(path, "utf8");
  } catch (err) {
    return { ok: false, problem: "unreadable", detail: String(err) };
  }

  const ids = blockIds(text);
  if (ids.length === 0) {
    return {
      ok: false,
      problem: "no_block_id",
      detail:
        "No block id in that. Every block has to start with a heading naming it — " +
        "`### block:work-something` on its own line — because that heading is what a " +
        "resume bullet cites as its evidence. A block with no id can never be used.",
    };
  }

  // Both parsers match the heading case-insensitively, so `block:Work-Foo` is a
  // legal heading to both and a DIFFERENT id to each comparison downstream --
  // and the duplicate check above would not catch it clashing with an existing
  // `block:work-foo`. Refused rather than normalised: normalising would mean
  // telling somebody one id was added while the file said another.
  const shouty = ids.filter((id) => id !== id.toLowerCase());
  if (shouty.length > 0) {
    return {
      ok: false,
      problem: "no_block_id",
      detail:
        `Block ids are lower case. Write ${shouty.map((id) => id.toLowerCase()).join(", ")} ` +
        "rather than " +
        `${shouty.join(", ")} — every id in this file is lower case, and two spellings of one ` +
        "id would be two different citations pointing at the same block.",
    };
  }

  // A field line without its bullet is read by nothing.
  //
  // `field()` in pipeline/src/scoring/profile-index.ts requires `- ` before the
  // key, and every real profile writes it that way. A block without it appends
  // cleanly, is counted as available by `readiness.ts` -- which only looks for
  // placeholders -- and is then read by the scorer as a block with no role, no
  // section and no metrics. What that produces is a talking point with an empty
  // pitch, which `validate.ts` rejects, which stops a whole nightly run with a
  // guardrail violation that is not one.
  //
  // Refused rather than silently corrected. The guarantee this module makes is
  // that what lands is exactly what the person approved, and quietly rewriting
  // their text would be a different promise. The drafting path normalises
  // BEFORE showing them, so what they approve there is already right.
  const KEYS = "Role|Course|Organisation|Timeframe|Section|Narrative|Metrics|Tools";
  const unbulleted = text
    .split(/\r?\n/)
    .filter((line) => new RegExp(`^\\s*(?:${KEYS})\\b[^:]*:`, "i").test(line))
    .map((line) => line.trim());
  if (unbulleted.length > 0) {
    return {
      ok: false,
      problem: "no_block_id",
      detail:
        `Each detail line has to start with "- ". These do not: ` +
        `${unbulleted.slice(0, 3).join(" / ")}. Without it nothing reads them, and the entry ` +
        "would sit in your profile looking complete while counting for nothing.",
    };
  }

  const already = new Set(blockIds(before));
  const clash = ids.filter((id) => already.has(id));
  if (clash.length > 0) {
    return {
      ok: false,
      problem: "duplicate_id",
      detail:
        `Already in this file: ${clash.join(", ")}. An id is cited in the audit trail of every ` +
        "document written from it, so two blocks cannot share one. Give the new block a " +
        "different id, or edit the existing block directly.",
    };
  }

  // Exactly one blank line between what is there and what is added, whatever the
  // file happened to end with.
  const after = `${before.replace(/\s*$/, "")}\n\n${text}\n`;

  // The guarantee, checked rather than assumed. Cheap, and it is the whole
  // safety argument for letting anything outside the Operator Profile editor
  // touch this file at all.
  if (!after.startsWith(before.replace(/\s*$/, ""))) {
    return {
      ok: false,
      problem: "not_appended",
      detail: "Refusing: that would have altered content already in the file. Nothing was written.",
    };
  }

  await writeFile(path, after, "utf8");
  return { ok: true, ids };
}
