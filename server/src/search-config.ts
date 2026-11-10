// What this person is looking for, edited from the app.
//
// `profiles/<slug>/search.json` decides which boards are read and which ads
// survive the pre-filter. Until now it was a file you edited in a terminal,
// which is fine for the person who wrote Seeker and is the end of the road for
// somebody who was handed an account: their search stays whatever the scaffold
// put there, quietly, and the board fills with roles in the wrong discipline in
// the wrong city.
//
// ## Words, not a regular expression
//
// `prefilter.titleAllowlist` is a regex. Nobody who is not a programmer is going
// to write one, and asking them to is the same as not offering the setting.
//
// So the app takes **keywords** and builds the pattern. Every keyword is escaped
// before it goes in, so a full stop or a bracket in "B.Eng" or "C++" cannot
// change what the pattern means — the failure that would otherwise be silent is
// a pattern that matches everything or nothing, and both look like the board
// working.
//
// The generated pattern is `\b(one|two|three)\b`, which is what the existing
// hand-written ones look like. A profile whose allowlist was hand-written and is
// not of that shape is left alone and reported as such rather than being
// rewritten into something smaller — see `keywordsFrom`.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { profileRoot } from "./profiles.js";

export interface BoardView {
  seek: boolean;
  jora: boolean;
  workforce: boolean;
  workable: boolean;
}

/**
 * One kind of work somebody is looking for, as the app edits it.
 *
 * `keywords` is empty and `customPattern` set when the allowlist was written by
 * hand -- danny's software track is sixty deliberate terms with lookarounds in
 * it, and rewriting that into whatever this form could express would silently
 * narrow his search. Such a track is shown read-only, exactly as a hand-written
 * single allowlist already was.
 */
export interface TrackView {
  id: string;
  label: string;
  keywords: string[];
  customPattern: string | null;
}

export interface SearchView {
  boards: BoardView;
  /** Where they want to work, as the boards phrase it. */
  location: string;
  /** Plain words. See the header. */
  keywords: string[];
  /** Set when the allowlist was hand-written and is not a plain keyword list. */
  customPattern: string | null;
  /**
   * Every declared track, or empty for a profile that declares none.
   *
   * Empty means "this profile has one search, edited through `keywords` above"
   * rather than "this profile searches for nothing" -- the same distinction
   * `tracksOf` makes in the pipeline, and for the same reason: a UI that read
   * empty as "no searches" would show somebody a screen implying their board is
   * meant to be blank.
   */
  tracks: TrackView[];
}

interface RawSearch {
  [key: string]: unknown;
}


/**
 * The words behind an allowlist, when they were recorded.
 *
 * Recorded rather than recovered. An earlier version parsed the pattern back
 * into words, which worked until a keyword contained a metacharacter and then
 * quietly did not -- and "quietly" is the whole problem, because a narrowed
 * search looks exactly like a slow week.
 *
 * So `writeSearch` stores the words the person typed alongside the pattern it
 * derived from them. The pattern stays the thing the pipeline reads; the words
 * are what the app shows. A profile whose allowlist was hand-written has no
 * recorded words, gets null, and is shown read-only rather than rewritten into
 * whatever a parser could make of it.
 */
export function keywordsFrom(recorded: unknown): string[] | null {
  if (!Array.isArray(recorded)) return null;
  const words = recorded.filter((w): w is string => typeof w === "string" && w.trim() !== "");
  return words.length > 0 ? words : null;
}

/** Escape every regex metacharacter, so a keyword is only ever a literal. */
export function escapeKeyword(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One alternative, with word boundaries only where they can match.
 *
 * `\b` asserts a word character on one side, so wrapping the whole group in it
 * breaks any keyword starting or ending with something else. `back-end*` became
 * a perfectly valid pattern that matched nothing, because the trailing boundary
 * needed a word character after the `*` and there is a space there.
 *
 * Found by a test asserting each keyword matches itself, which is the assertion
 * worth having: an invalid pattern is loud, and a valid pattern that matches
 * nothing is a board that looks like a quiet week.
 */
function alternative(word: string): string {
  const escaped = escapeKeyword(word);
  const lead = /^\w/.test(word) ? "\\b" : "";
  // No closing boundary. A trailing \\b made the pattern reject the single most
  // likely title for the person who typed the words: "graphic design" does not
  // match "Graphic Designer", because there is no word boundary between "design"
  // and "er". Walking the live install as a designer, that is exactly what
  // happened -- 155 ads found, 154 rejected, and the one that survived was the
  // only title containing the phrase with a space after it.
  //
  // The opening boundary stays, because that is what stops a word matching
  // inside a longer one it has nothing to do with. Ending open matches the
  // ordinary shapes of a job title -- designer, engineering, analytics -- and
  // CLAUDE.md is explicit about which direction to err in: too narrow returns
  // nothing, and nothing looks exactly like a quiet fortnight on the boards.
  return `${lead}${escaped}`;
}

export function patternFrom(keywords: string[]): string {
  const cleaned = keywords.map((w) => w.trim()).filter((w) => w !== "");
  if (cleaned.length === 0) {
    // An empty allowlist would let everything through, which is not "no
    // preference" -- it is a board full of roles in other disciplines. The
    // caller refuses before it gets here; this is the second line.
    throw new Error("at least one keyword is needed");
  }
  // Each phrase, and also its individual words. Somebody types their field the
  // way they would say it -- "graphic design", "registered nursing" -- and job
  // titles carry one half or the other: "Junior Designer", "Design Assistant",
  // "Nurse Unit Manager". Matching only the whole phrase asks for titles nobody
  // writes.
  const words = cleaned
    .flatMap((phrase) => phrase.split(/\s+/))
    .map((w) => w.trim())
    // Short words match inside everything. "IT" is the reason this is a length
    // rule rather than a stop-word list -- it is a real field and a substring of
    // a hundred unrelated titles, so it is kept only as part of its phrase.
    .filter((w) => w.length > 3);
  const all = [...new Set([...cleaned, ...words])];
  return `(${all.map(alternative).join("|")})`;
}

function file(slug: string): string | null {
  // `profileRoot` validates the slug the same way `profileDirs` does and throws
  // on a bad one, which is the behaviour wanted here: a slug that got this far
  // has already passed ownership, so a malformed one is a bug rather than a
  // request to answer politely.
  try {
    return join(profileRoot(slug), "search.json");
  } catch {
    return null;
  }
}

/**
 * The profile's `search.json`, verbatim.
 *
 * `readSearch` above returns a SearchView -- a shape built for the settings
 * panel, with keywords split out of the allowlist and boards flattened. That is
 * the right thing for a person editing it and the wrong thing for a worker,
 * which needs the file the pipeline's own `coerceSearch` parses.
 *
 * Verbatim rather than reconstructed, for the reason `/api/sot` returns USER.md
 * verbatim: a rebuilt file is a second writer of a format, and the two drift.
 * A track this view does not model, or a field added later, would be silently
 * dropped on the way through -- and a dropped track is a whole discipline that
 * stops being searched for, with a board that sorts correctly into one column
 * and never fills the second.
 */
export async function readSearchFile(slug: string): Promise<string | null> {
  const path = file(slug);
  if (path === null) return null;
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export async function readSearch(slug: string): Promise<SearchView | null> {
  const path = file(slug);
  if (path === null) return null;
  let raw: RawSearch;
  try {
    raw = JSON.parse(await readFile(path, "utf8")) as RawSearch;
  } catch {
    return null;
  }
  const obj = (key: string): Record<string, unknown> =>
    typeof raw[key] === "object" && raw[key] !== null ? (raw[key] as Record<string, unknown>) : {};

  const seek = obj("seek");
  const jora = obj("jora");
  const pre = obj("prefilter");
  const allowlist = typeof pre.titleAllowlist === "string" ? pre.titleAllowlist : "";
  const words = keywordsFrom(pre.keywords);

  return {
    boards: {
      seek: seek.enabled !== false,
      jora: jora.enabled !== false,
      workforce: obj("workforce").enabled === true,
      workable: obj("workable").enabled === true,
    },
    // SEEK's location and Jora's differ in format; the app edits one field and
    // writes both, because a person does not have two answers to "where".
    location: typeof seek.location === "string" ? seek.location : "",
    keywords: words ?? [],
    customPattern: words === null && allowlist !== "" ? allowlist : null,
    tracks: tracksFrom(raw.tracks),
  };
}

/** Every declared track, ignoring entries too malformed to show. */
function tracksFrom(raw: unknown): TrackView[] {
  if (!Array.isArray(raw)) return [];
  const out: TrackView[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const id = typeof e.id === "string" ? e.id.trim() : "";
    if (id === "") continue;
    const pattern = typeof e.titleAllowlist === "string" ? e.titleAllowlist : "";
    const words = keywordsFrom(e.keywords);
    out.push({
      id,
      label: typeof e.label === "string" && e.label.trim() !== "" ? e.label : id,
      keywords: words ?? [],
      customPattern: words === null && pattern !== "" ? pattern : null,
    });
  }
  return out;
}

export interface TrackEdit {
  id: string;
  label: string;
  /** Empty leaves the existing allowlist alone, which is how a hand-written one survives. */
  keywords: string[];
}

export interface SearchEdit {
  boards: BoardView;
  location: string;
  keywords: string[];
  /** Absent leaves whatever tracks the file has untouched. */
  tracks?: TrackEdit[];
}

export type SearchProblem =
  | "no_profile"
  | "unreadable"
  | "no_keywords"
  | "no_location"
  | "bad_track";

/**
 * Write the edit back, touching only the keys it owns.
 *
 * Read, modify, write — never replace. `search.json` carries fields this app
 * does not edit (occupation codes, page caps, the discipline sentence) and a
 * whole-file write would drop them. Same argument as the Operator Profile
 * editor comparing every line outside its section: the safety of editing
 * somebody's file from a web form is that it only touches what it claims to.
 */
export async function writeSearch(
  slug: string,
  edit: SearchEdit,
): Promise<{ ok: true } | { ok: false; problem: SearchProblem }> {
  const path = file(slug);
  if (path === null) return { ok: false, problem: "no_profile" };

  const words = edit.keywords.map((w) => w.trim()).filter((w) => w !== "");
  if (words.length === 0) return { ok: false, problem: "no_keywords" };
  const location = edit.location.trim();
  if (location === "") return { ok: false, problem: "no_location" };

  let raw: RawSearch;
  try {
    raw = JSON.parse(await readFile(path, "utf8")) as RawSearch;
  } catch {
    return { ok: false, problem: "unreadable" };
  }

  const section = (key: string): Record<string, unknown> => {
    const existing = raw[key];
    return typeof existing === "object" && existing !== null
      ? (existing as Record<string, unknown>)
      : {};
  };

  // The words have to reach the board, not only the filter.
  //
  // This wrote the keywords into `prefilter` and left `seek.classification`
  // alone, so editing what you are looking for changed what was KEPT and not
  // what was FETCHED. A graphic designer whose profile was scaffolded against
  // the technology listings could set their words to "graphic design", watch the
  // run report ninety-six ads found, and still see an empty board -- because the
  // sweep was still bringing back ICT roles and the new filter was correctly
  // rejecting every one of them. CLAUDE.md already names this shape: a board
  // that sorts correctly into two columns and never fills the second.
  //
  // `scrape.ts` prefers `keywords` over `classification` when both are present,
  // so writing them here is what makes the edit reach SEEK. The classification is
  // left in place rather than deleted: it is what the sweep falls back to if the
  // words are ever cleared, and removing somebody's existing scope as a side
  // effect of editing a different field is the kind of quiet loss this file is
  // careful about elsewhere.
  raw.seek = { ...section("seek"), enabled: edit.boards.seek, location, keywords: words };
  raw.jora = { ...section("jora"), enabled: edit.boards.jora, location };
  // The same words, for the same reason they are written into `seek`: a board
  // that is enabled and never told what to look for either refuses or returns
  // the whole country. Occupation codes, where somebody has them, are left
  // alone and still win.
  raw.workforce = { ...section("workforce"), enabled: edit.boards.workforce, searchText: words };
  raw.workable = { ...section("workable"), enabled: edit.boards.workable, location };
  raw.prefilter = {
    ...section("prefilter"),
    // Both: the pattern for the pipeline, the words for the app. Deriving
    // one from the other in either direction is what made this fragile.
    keywords: words,
    titleAllowlist: patternFrom(words),
  };

  if (edit.tracks !== undefined) {
    const existing = Array.isArray(raw.tracks) ? (raw.tracks as Record<string, unknown>[]) : [];
    const byId = new Map(
      existing
        .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
        .map((e) => [typeof e.id === "string" ? e.id : "", e]),
    );

    const seen = new Set<string>();
    const next: Record<string, unknown>[] = [];
    for (const track of edit.tracks) {
      const id = track.id.trim().toLowerCase();
      // The same slug rule the pipeline's own loader applies. Refused rather
      // than sanitised: a silently renamed track orphans the label on every ad
      // already scored under the old id.
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || seen.has(id)) {
        return { ok: false, problem: "bad_track" };
      }
      seen.add(id);

      const words = track.keywords.map((w) => w.trim()).filter((w) => w !== "");
      const before = byId.get(id) ?? {};
      const hadPattern = typeof before.titleAllowlist === "string" ? before.titleAllowlist : "";

      // No words and no existing pattern is a track that matches nothing, which
      // is not a narrower search -- it is a discipline that silently stops being
      // looked for, and the only symptom is a board with none of it on.
      if (words.length === 0 && hadPattern === "") return { ok: false, problem: "bad_track" };

      // Read-modify-write per track, exactly as the file itself is: a track
      // carries board overrides this form does not edit, and rebuilding it from
      // the four fields shown would drop them.
      next.push({
        ...before,
        id,
        label: track.label.trim() !== "" ? track.label.trim() : id,
        ...(words.length > 0
          ? { keywords: words, titleAllowlist: patternFrom(words) }
          : // Left exactly as it was. This is how a hand-written allowlist
            // survives being edited through a form that cannot express it.
            {}),
      });
    }
    raw.tracks = next;
  }

  await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
  return { ok: true };
}
