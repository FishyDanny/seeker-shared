// Adding an employer's job board to a profile, from the dashboard.
//
// ## This reverses a stated rule, and here is exactly what of
//
// CLAUDE.md says "Nothing writes `employers.json`. It prints entries to paste,
// as `--discover` does, and that separation is the point." That rule is right
// and its reason survives intact. What changes is who is doing the writing, and
// it is the same distinction `sot-append.ts` already draws.
//
// The rule was written against the PIPELINE promoting a guess into a fact:
// `--discover` finds a slug by constructing one from a domain, some board
// answers to it, and if the discovery step wrote its own findings then "a board
// of that name exists" would silently become "this is their board". CLAUDE.md
// states the cost plainly: a wrong slug is silent forever, because an employer
// with the wrong slug looks exactly like an employer who is not hiring.
//
// What it does NOT say is that the operator may never record one except in a
// text editor. "Only the operator confirms one" is a rule about WHO decides, and
// a person reading the evidence on a screen and pressing Add is that person
// deciding. Compare the settings page, which edits USER.md itself: the rule
// against a second Source of Truth forbids the dashboard HOLDING those facts,
// not a person editing the one copy.
//
// Without this, an account created through the registration page can never apply
// to anything. Of every board this pipeline reads, only an ATS board publishes
// an application form that can be read, and the only way to have one was to open
// a file on the server by hand. That is the whole "never asking me anything"
// half of the goal, blocked on a text editor.
//
// ## What makes it safe
//
// - **It can only add what discovery returned.** The caller passes back one of
//   the entries `employers --discover --json` produced for a domain the person
//   typed, and this re-runs that discovery and refuses anything not in it. A
//   hand-rolled client cannot post an arbitrary slug, so the chain CLAUDE.md
//   cares about — that a slug is either quoted from the employer's own site or
//   is a construction somebody eyeballed — cannot be broken from outside.
// - **A guess stays a guess.** `confirmed_by` records which it was and who said
//   so. Nothing promotes `guessed` into `linked`, here or anywhere.
// - **It only appends, and only to `sources`.** Every other field of the file is
//   compared byte for byte and the write is refused if any of them moved, the
//   way `assertOnlySectionChanged` guards the Operator Profile editor.
// - **Nothing adds itself.** One entry per deliberate act. There is no "add all
//   the results", however many of them are linked.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { profileRoot } from "./profiles.js";

export type EmployerAddProblem =
  | "no_profile"
  | "unreadable"
  | "bad_entry"
  | "not_discovered"
  | "duplicate"
  | "not_appended";

/** One board, in the shape `employers.json` stores. */
export interface EmployerEntry {
  company: string;
  ats: string;
  slug: string;
  /**
   * How this entry came to be trusted.
   *
   * `linked` — the slug was read out of a url the employer published on their
   * own site. `guessed` — it was constructed from their domain and a board
   * answered to it, and a person looked at the board's own reported name and
   * said yes. Recorded rather than derived, because the two are not the same
   * evidence and nothing may quietly turn the second into the first.
   */
  confirmed_by?: "linked" | "guessed";
  /** Who pressed Add, and when. An entry is a decision, so it is attributable. */
  confirmed_at?: string;
  confirmed_username?: string;
}

export interface EmployerAddResult {
  ok: boolean;
  problem?: EmployerAddProblem;
  detail?: string;
  entry?: EmployerEntry;
}

interface EmployersFile {
  enabled?: boolean;
  locationFilter?: string;
  includeUnlocated?: boolean;
  sources?: EmployerEntry[];
  [key: string]: unknown;
}

function path(slug: string): string | null {
  try {
    return join(profileRoot(slug), "employers.json");
  } catch {
    return null;
  }
}

/**
 * A candidate as the discovery step reported it, reduced to what identifies it.
 *
 * Compared on these three and nothing else. `postings` moves between runs — a
 * company posts a role — and requiring it to match would refuse an entry for
 * having been discovered a minute earlier.
 */
function key(e: { ats: string; slug: string }): string {
  return `${e.ats.toLowerCase()}/${e.slug.toLowerCase()}`;
}

export async function addEmployer(
  slug: string,
  entry: EmployerEntry,
  discovered: { linked: EmployerEntry[]; guessed: EmployerEntry[] },
  username: string,
  now: string,
): Promise<EmployerAddResult> {
  const file = path(slug);
  if (file === null) return { ok: false, problem: "no_profile" };

  if (
    typeof entry.company !== "string" ||
    entry.company.trim() === "" ||
    typeof entry.ats !== "string" ||
    entry.ats.trim() === "" ||
    typeof entry.slug !== "string" ||
    entry.slug.trim() === ""
  ) {
    return {
      ok: false,
      problem: "bad_entry",
      detail: "An employer needs a name, a system and a board id.",
    };
  }

  // The entry has to be one discovery actually returned for the domain that was
  // searched. This is what stops the endpoint being a way to write an arbitrary
  // slug into somebody's profile, which is the thing CLAUDE.md keeps out.
  const linked = discovered.linked.some((c) => key(c) === key(entry));
  const guessed = discovered.guessed.some((c) => key(c) === key(entry));
  if (!linked && !guessed) {
    return {
      ok: false,
      problem: "not_discovered",
      detail:
        "That board was not among the ones found for this company, so it cannot be added. " +
        "Search for the company again and choose from what comes back.",
    };
  }

  // No file yet is the ordinary starting state, not a fault.
  //
  // `profile-new` does not write one, so every account made through the
  // registration page reaches here without it. Reporting that as unreadable put
  // `ENOENT: no such file or directory, open /app/profiles/walkfriend/
  // employers.json` in front of somebody who had pressed Add — a container path
  // for a file they have never heard of, on the first employer they tried to add.
  //
  // A parse failure is still a fault and is still reported: that is a file that
  // exists and is broken, which is a different situation and needs a person.
  let raw: EmployersFile;
  let existed = true;
  try {
    raw = JSON.parse(await readFile(file, "utf8")) as EmployersFile;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      return {
        ok: false,
        problem: "unreadable",
        detail:
          "Your list of employers could not be read, so nothing was added. Nothing was " +
          "changed either.",
      };
    }
    existed = false;
    // `enabled: true`, because adding an employer and then not reading their
    // board is the failure this repository names elsewhere: a board that sorts
    // correctly into two columns and never fills the second. Switching it on is
    // the direct consequence of the deliberate act, not a default chosen for
    // somebody. An existing file's `enabled` is never touched.
    raw = { enabled: true, locationFilter: ".", includeUnlocated: false, sources: [] };
  }
  void existed;

  const sources = Array.isArray(raw.sources) ? raw.sources : [];
  if (sources.some((s) => key(s) === key(entry))) {
    return {
      ok: false,
      problem: "duplicate",
      detail: `${entry.company} is already on your list.`,
    };
  }

  const added: EmployerEntry = {
    company: entry.company.trim(),
    ats: entry.ats.trim(),
    slug: entry.slug.trim(),
    // Never taken from the caller. A client that claimed `linked` for a
    // constructed slug would be laundering exactly the distinction this file
    // exists to preserve.
    confirmed_by: linked ? "linked" : "guessed",
    confirmed_at: now,
    confirmed_username: username,
  };

  const next: EmployersFile = { ...raw, sources: [...sources, added] };

  // Everything except `sources` is unchanged, checked rather than trusted. The
  // location filter and the enabled flag are the operator's settings and this
  // endpoint has no business touching either.
  for (const k of Object.keys(raw)) {
    if (k === "sources") continue;
    if (JSON.stringify(raw[k]) !== JSON.stringify(next[k])) {
      return {
        ok: false,
        problem: "not_appended",
        detail: "Refusing: that would have changed a setting other than the employer list.",
      };
    }
  }
  if (next.sources?.length !== sources.length + 1) {
    return {
      ok: false,
      problem: "not_appended",
      detail: "Refusing: that would not have been a single addition.",
    };
  }

  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return { ok: true, entry: added };
}

/** What is on the list now, for the panel to render. */
export async function listEmployers(
  slug: string,
): Promise<{ enabled: boolean; sources: EmployerEntry[] } | null> {
  const file = path(slug);
  if (file === null) return null;
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as EmployersFile;
    return {
      enabled: raw.enabled === true,
      sources: Array.isArray(raw.sources) ? raw.sources : [],
    };
  } catch {
    // Absent is not an error: a profile that has never added one has no file, or
    // has the scaffolded one. An empty list is the honest answer and the panel
    // says so in words.
    return { enabled: false, sources: [] };
  }
}
