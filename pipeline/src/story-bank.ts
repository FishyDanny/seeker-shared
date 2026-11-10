// The story bank: a file of the person's own words, quoted beside a matching question.
//
//   profiles/<slug>/story-bank.md
//
// Added 2 November 2026 (recommendation 5 of sync/danny/reports/2026-11-02-career-ops-gap.md).
// "STAR answers are the person's to give" (CLAUDE.md, step 9c) forbids composing
// them. It never forbade keeping them. This is the keeping, and it is held to the
// rule that makes it only that:
//
//   - **Written by him and by nothing else.** Nothing in this repository creates,
//     appends to or edits the file, and this module imports nothing that could. A
//     test refuses a writer being added here. docs/story-bank-template.md shows the
//     format with empty slots and no stories in it.
//   - **Read by one step.** `prep-docs.ts` quotes a story beside the question it is
//     headed with, byte for byte. No scorer, writer, reviewer or letter reads it, and
//     none may: a sentence from it in a document sent to an employer would be a claim
//     that never passed a `land/` door. A test refuses any other file naming this one.
//   - **Safe when absent.** No file is a bank with no stories, and the document comes
//     out exactly as it did before this existed. A file that is there and cannot be
//     read is `unreadable`, said in the document, and never read as absent.
//
// Format: a `## ` heading is the question, and everything under it up to the next
// `# ` or `## ` heading is the answer, kept as written (a `### ` inside it stays).
// A heading with nothing under it is an empty slot and is not quoted. An HTML
// comment is a note to himself and is not quoted. Text above the first heading is
// his and is ignored. A question matches on its words, without regard to case or
// punctuation, and on nothing less: a partial phrase quotes nothing.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const STORY_BANK_FILE = "story-bank.md";

/** One answer, under the question it is headed with. */
export interface Story {
  question: string;
  /** His words, as written. Never empty. */
  text: string;
}

/**
 * `absent`: no file, which is the ordinary case. `read`: the file, parsed.
 * `unreadable`: there is a file and it could not be read (`problem` says why); it
 * is not "no stories", and the next-steps document says so.
 */
export interface StoryBank {
  state: "absent" | "read" | "unreadable";
  stories: Story[];
  problem?: string;
}

/** A question's words only: lower case, letters and digits, single spaces. */
export function normaliseQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The stories headed with this question. */
export function storiesFor(question: string, stories: readonly Story[]): Story[] {
  const wanted = normaliseQuestion(question);
  if (wanted === "") return [];
  return stories.filter((s) => normaliseQuestion(s.question) === wanted);
}

/** The stories in a story-bank.md. Pure; see the header for the format. */
export function parseStoryBank(markdown: string): Story[] {
  const withoutNotes = markdown.replace(/<!--[\s\S]*?-->/g, "");
  const lines = withoutNotes.split(/\r?\n/);
  const stories: Story[] = [];
  let question: string | null = null;
  let body: string[] = [];
  const close = (): void => {
    if (question === null) return;
    const text = body.join("\n").replace(/^(?:[ \t]*\n)+/, "").replace(/(?:\n[ \t]*)+$/, "");
    if (text.trim() !== "") stories.push({ question, text });
  };
  for (const line of lines) {
    const heading = /^(#{1,2})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (heading !== null) {
      close();
      question = heading[1] === "##" ? (heading[2] ?? "").trim() : null;
      body = [];
      continue;
    }
    if (question !== null) body.push(line);
  }
  close();
  return stories;
}

/**
 * A short digest of the stories, so a next-steps document can tell the bank it was
 * written with from the bank now. "none" for no stories, which is also what a
 * document written before the bank existed reads as.
 */
export function digestOf(stories: readonly Story[]): string {
  if (stories.length === 0) return "none";
  const hash = createHash("sha1");
  for (const s of stories) hash.update(`${s.question}\n${s.text}\n\u0000`);
  return hash.digest("hex").slice(0, 10);
}

/**
 * The bank in a profile's directory. Only a missing file is `absent`; any other
 * failure to read is named, because "I could not read it" and "he has written
 * nothing" are different things to tell somebody before an interview.
 */
export async function loadStoryBank(profileDir: string): Promise<StoryBank> {
  let text: string;
  try {
    text = await readFile(join(profileDir, STORY_BANK_FILE), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent", stories: [] };
    const code = (err as NodeJS.ErrnoException).code;
    return { state: "unreadable", stories: [], problem: typeof code === "string" ? code : String(err).slice(0, 120) };
  }
  return { state: "read", stories: parseStoryBank(text) };
}
