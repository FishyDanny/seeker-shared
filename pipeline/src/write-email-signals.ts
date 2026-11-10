// Landing a mailbox scan that happened on somebody else's computer.
//
// ## Why this exists
//
// `email-scan.ts` used to run only on hosts the operator owns, so its output
// went straight to disk beside everything else. It now also runs in the desktop
// app, because that is the machine holding that person's mailbox credential --
// `desktop/src/core/mailbox.ts` records why the credential belongs there and
// nowhere else. The scan happens there and the result has to reach the dashboard
// somehow, or connecting a mailbox would be a setting that changed nothing.
//
// This is the same separation `write-raw.ts` has from `POST /api/raw`. The
// endpoint holds no writing logic; it hands the batch to this script, which is
// also the one a person can run by hand. The app "earns no privileges" is the
// rule, and it holds because this is the only writer either way.
//
// ## What is checked, and what deliberately is not
//
// Checked: the shape, and that every signal carries the two fields that make it
// answerable — a quote and a scanned time. `email-signals.ts` records why the
// quote is the single most important field: a classification without one is an
// assertion the operator has to take on trust, and most false hits on
// "unsuccessful" turn out to be newsletter boilerplate that a quote exposes in
// one glance. A signal with no quote is therefore refused rather than stored
// unquoted.
//
// Not checked: whether the classification is right. Nothing here can know that,
// and pretending to would be worse than saying so. That is what the quote is
// for, and what the operator clicking is for.
//
// ## It replaces rather than merges
//
// `email-signals.json` is a pipeline artefact that each host regenerates in
// full from a source both can reach, which is why `sync-pi.mjs` holds it back
// from syncing rather than merging it. The same reasoning applies here: a merge
// would need to decide which host's view of a message wins, and the answer is
// always "the one that just read the mailbox".
//
// **It carries no status.** `proposed_status` is a proposal the dashboard shows
// beside the employer's own sentence, and the operator clicks. Nothing here
// touches `status-overrides.json`, and nothing added here may.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadProfile } from "./profile.js";
import type { EmailSignal, EmailSignalsFile } from "./email-signals.js";

/** What the caller is told, in the shape `POST /api/raw` already answers in. */
export interface WriteResult {
  submitted: number;
  written: number;
  refused: number;
  reasons: string[];
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * One signal, or a reason it was refused.
 *
 * Field by field rather than a cast, for the reason `coerceUser` is written that
 * way: a key this does not name is dropped, and a shape nobody checked is a
 * shape that eventually arrives malformed from a client nobody has read.
 */
function coerce(raw: unknown, index: number): EmailSignal | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return `signal ${String(index)}: not an object`;
  }
  const s = raw as Record<string, unknown>;

  const id = str(s.id);
  if (id === "") return `signal ${String(index)}: no id`;

  const quote = str(s.quote);
  // The refusal that matters. See the header.
  if (quote === "") return `${id}: no quote, so nothing could be checked against the message`;

  const kind = str(s.kind);
  if (kind === "") return `${id}: no kind`;

  return {
    id,
    message_id: str(s.message_id),
    received_at: str(s.received_at),
    from: str(s.from),
    subject: str(s.subject),
    kind: kind as EmailSignal["kind"],
    quote,
    job_id: typeof s.job_id === "string" && s.job_id.trim() !== "" ? s.job_id.trim() : null,
    match: str(s.match) as EmailSignal["match"],
    company: typeof s.company === "string" && s.company.trim() !== "" ? s.company.trim() : null,
    // A status is a proposal and may legitimately be absent. Anything that is
    // not a string becomes null rather than being guessed at.
    proposed_status:
      typeof s.proposed_status === "string" && s.proposed_status.trim() !== ""
        ? (s.proposed_status.trim() as EmailSignal["proposed_status"])
        : null,
    classified_by: str(s.classified_by),
    scanned_at: str(s.scanned_at) === "" ? new Date().toISOString() : str(s.scanned_at),
  };
}

/**
 * Write a scan for one profile.
 *
 * An empty list is a legitimate result and is written: "the mailbox was read and
 * nobody had replied" is a different fact from "the mailbox has never been
 * read", and refusing to record the first would leave them indistinguishable —
 * which is the failure this whole area of the system is written against.
 */
export async function writeEmailSignals(
  slug: string,
  scan: { scanned_at?: unknown; since?: unknown; examined?: unknown; classified?: unknown; signals: unknown },
): Promise<WriteResult> {
  const profile = await loadProfile(slug);

  if (!Array.isArray(scan.signals)) {
    return { submitted: 0, written: 0, refused: 0, reasons: ["signals must be a list"] };
  }

  const good: EmailSignal[] = [];
  const reasons: string[] = [];
  for (const [i, raw] of scan.signals.entries()) {
    const result = coerce(raw, i);
    if (typeof result === "string") reasons.push(result);
    else good.push(result);
  }

  const now = new Date().toISOString();
  const file: EmailSignalsFile = {
    slug,
    scanned_at: str(scan.scanned_at) === "" ? now : str(scan.scanned_at),
    since: str(scan.since) === "" ? now : str(scan.since),
    examined: typeof scan.examined === "number" ? scan.examined : good.length,
    classified: typeof scan.classified === "number" ? scan.classified : good.length,
    signals: good,
  };

  const path = join(dirname(profile.jobsDir), "email-signals.json");
  await mkdir(dirname(path), { recursive: true });
  // Written beside and renamed, so an interrupted write cannot leave a
  // half-parsed file where a complete one was.
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await rename(tmp, path);

  return {
    submitted: scan.signals.length,
    written: good.length,
    refused: reasons.length,
    reasons,
  };
}

/** Run by hand: `npm run write-email-signals -- --profile <slug> < scan.json`. */
async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--profile");
  const slug = at === -1 ? "" : (argv[at + 1] ?? "");
  if (slug === "") {
    console.error("write-email-signals: --profile <slug> is required.");
    process.exitCode = 2;
    return;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text === "") {
    console.error("write-email-signals: nothing on stdin.");
    process.exitCode = 2;
    return;
  }

  const parsed: unknown = JSON.parse(text);
  const scan = parsed as { signals: unknown };
  const result = await writeEmailSignals(slug, scan);
  for (const reason of result.reasons) console.log(`REFUSED ${reason}`);
  // The one line the endpoint reads its counts back out of, exactly as
  // write-raw.ts does. A second count computed in the server is a second answer
  // to "how many landed", and the two eventually disagree in front of somebody.
  console.log(
    `${String(result.submitted)} submitted, ${String(result.written)} written, ${String(result.refused)} refused`,
  );
}

// Only when run directly, so importing it from the server does not start a read
// of stdin that never finishes.
if (process.argv[1] !== undefined && process.argv[1].includes("write-email-signals")) {
  void main();
}
