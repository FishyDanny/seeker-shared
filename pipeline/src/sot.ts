// Source of Truth parser. Reads a profile's USER.md into structured achievement
// blocks so the validator can mechanically enforce the CLAUDE.md guardrails
// instead of trusting the model's own self-check.

import { readFile } from "node:fs/promises";
import type { AchievementBlock } from "./types.js";

const PLACEHOLDER = /\[[A-Z0-9_]+\]/g;

/**
 * Split USER.md on `### block:<id>` headings. Everything up to the next heading
 * of the same or higher level belongs to that block.
 */
export function parseBlocks(markdown: string): AchievementBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: AchievementBlock[] = [];
  let currentId: string | null = null;
  let buffer: string[] = [];

  const flush = (): void => {
    if (currentId === null) return;
    const text = buffer.join("\n");
    const placeholders = Array.from(new Set(text.match(PLACEHOLDER) ?? []));
    blocks.push({
      id: currentId,
      text,
      available: placeholders.length === 0,
      placeholders,
    });
    buffer = [];
  };

  for (const line of lines) {
    const heading = line.match(/^#{1,3}\s+(block:[a-z0-9-]+)\s*$/i);
    if (heading) {
      flush();
      currentId = heading[1];
      continue;
    }
    // A non-block heading at h2 or higher ends the current block.
    if (/^#{1,2}\s+/.test(line)) {
      flush();
      currentId = null;
      continue;
    }
    if (currentId !== null) buffer.push(line);
  }
  flush();
  return blocks;
}

export async function loadBlocks(sotPath: string): Promise<AchievementBlock[]> {
  return parseBlocks(await readFile(sotPath, "utf8"));
}

/**
 * Every numeric token in the Source of Truth, normalised for comparison.
 * Used to enforce guardrail 5 (numbers are sacred): a figure in a generated
 * resume that is not in this set was invented.
 */
export function extractNumbers(text: string): Set<string> {
  const found = new Set<string>();
  const matches = text.match(/\d[\d,.]*/g) ?? [];
  for (const raw of matches) {
    const cleaned = raw.replace(/,/g, "").replace(/\.$/, "");
    if (cleaned.length > 0) found.add(cleaned);
  }
  return found;
}
