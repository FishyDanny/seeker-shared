// A role refused for its questions is refused again until something that
// answers questions changes.
//
// The autopilot walked Praemium's form seven times in eight runs on 30
// September and 1 October 2026, each time refused for the same six questions,
// each walk preceded by a 90-300 second pause. A form read is the scarce thing
// in a run: forty minutes buys about nine of them. Spending them re-learning a
// refusal starves the roles that could actually be sent.
//
// So a refusal is remembered against a digest of everything that decides an
// answer: USER.md, the operator's answer bank, and the source of the matching
// rules. Change any of them and every remembered refusal is forgotten at once,
// because any of them may now answer the question. The memory only ever skips
// a read; it never answers anything, so the failure available to it is a role
// waiting a little longer, never a claim made to an employer.
//
// When the rule sources cannot be read (a bundled build with no source on
// disk), there is no digest and nothing is remembered. A digest that silently
// ignored the rules would keep a role refused after the rule that answers it
// shipped, which is the quiet failure this repository is written against.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HonestyRefusal } from "./honesty.js";

/** How long a refusal is remembered when nothing has changed. */
export const HONESTY_MEMORY_DAYS = 7;

// seek-form.ts reads the question a SEEK field carries, so a change there can
// answer a question as surely as a new rule can (16 October 2026).
const RULE_SOURCES = ["match.ts", "answers.ts", "honesty.ts", "plan.ts", "fields.ts", "seek-form.ts"];

export interface RememberedRefusal {
  /** When the form was last read and refused. */
  at: string;
  reason: string;
  refusals: HonestyRefusal[];
}

interface RunReportShape {
  started_at?: unknown;
  outcomes?: Array<{
    job_id?: unknown;
    outcome?: unknown;
    reason?: unknown;
    refusals?: unknown;
    bank_digest?: unknown;
    refused_at?: unknown;
  }>;
}

async function readOrEmpty(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw err;
  }
}

/**
 * Digest of what decides an answer, or null when the rules cannot be read.
 */
export async function answerBankDigest(sotPath: string, answersFile: string): Promise<string | null> {
  let here: string;
  try {
    here = dirname(fileURLToPath(import.meta.url));
  } catch {
    return null;
  }
  const hash = createHash("sha256");
  for (const name of RULE_SOURCES) {
    let text: string;
    try {
      text = await readFile(join(here, name), "utf8");
    } catch {
      return null;
    }
    hash.update(`${name}\n${text}\n`);
  }
  hash.update(`USER.md\n${await readFile(sotPath, "utf8")}\n`);
  hash.update(`answers\n${await readOrEmpty(answersFile)}\n`);
  return hash.digest("hex").slice(0, 16);
}

/**
 * Refusals recorded under this digest in the last `days` days, newest per role.
 */
export async function rememberedRefusals(
  applyRunsDir: string,
  digest: string,
  now: Date,
  days: number = HONESTY_MEMORY_DAYS,
): Promise<Map<string, RememberedRefusal>> {
  const out = new Map<string, RememberedRefusal>();
  let names: string[];
  try {
    names = (await readdir(applyRunsDir)).filter((n) => n.startsWith("autopilot-") && n.endsWith(".json")).sort();
  } catch {
    return out;
  }
  const since = now.getTime() - days * 86_400_000;
  for (const name of names) {
    let report: RunReportShape;
    try {
      report = JSON.parse(await readFile(join(applyRunsDir, name), "utf8")) as RunReportShape;
    } catch {
      continue;
    }
    const started = typeof report.started_at === "string" ? report.started_at : "";
    for (const o of report.outcomes ?? []) {
      if (o.outcome !== "skipped_honesty" || o.bank_digest !== digest || typeof o.job_id !== "string") continue;
      // Dated from the read itself, so a remembered skip re-recorded by a
      // later run does not renew the window: the form is read again a week
      // after it was last actually seen.
      const at = typeof o.refused_at === "string" ? o.refused_at : started;
      const t = Date.parse(at);
      if (!Number.isFinite(t) || t < since) continue;
      const previous = out.get(o.job_id);
      if (previous !== undefined && previous.at > at) continue;
      out.set(o.job_id, {
        at,
        // The read's own reason. A remembered skip records its reason behind a
        // "form read on ... and refused" prefix, and reading that back made
        // the prefix grow by one copy a run: nine on 16 October 2026.
        reason: typeof o.reason === "string" ? o.reason.replace(/^(form read on \S+ and refused; nothing that answers questions has changed since\. )+/, "") : "",
        refusals: Array.isArray(o.refusals) ? (o.refusals as HonestyRefusal[]) : [],
      });
    }
  }
  return out;
}
