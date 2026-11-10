// What an empty board should say, as a decision separate from how it is drawn.
//
// "No jobs scored yet" is true of four different situations that need four
// different things done about them, and for a while it was one sentence with
// one button under it. The one that mattered was the fourth: every ad found had
// been set aside as the wrong kind of work, and the screen offered to score
// them. Scoring runs the same pre-filter over the same ads, sets them aside
// again, and returns to this screen with the same sentence on it -- a button
// that reliably does nothing, which reads as broken software rather than as an
// answer.
//
// It lives here rather than inline in the JSX so it can be run over a real
// profile's real counts in a test. A branch that can only be reached by
// rendering is a branch that gets checked by looking at it.

/** The counts this decision needs, which is a subset of `ScrapeSummary`. */
export interface EmptyBoardCounts {
  /** Distinct roles found, after duplicates are collapsed. */
  unique: number;
  /** Kept by the pre-filter. */
  passed: number;
  /** Set aside by the pre-filter as not this person's field. */
  rejected: number;
  /** Never seen by the pre-filter, because it has not run over them. */
  unfiltered: number;
}

export type EmptyBoardAdvice =
  /** The profile is still being read; say nothing yet rather than guess. */
  | { kind: "checking" }
  /** Nothing citable in the profile, so scoring would refuse. Not a search problem. */
  | { kind: "profile_empty" }
  /** Ads are here and the last steps never ran over them. Finish, do not re-search. */
  | { kind: "found_unscored"; found: number }
  /** Ads are here and every one was the wrong field. Re-running changes nothing. */
  | { kind: "all_rejected"; found: number }
  /** Nothing has looked yet. This is not a picture of the job market. */
  | { kind: "never_searched" }
  /**
   * The request for what is on disk settled without an answer.
   *
   * Deliberately NOT folded into "checking". A failed read never resolves, so
   * "checking your profile" would sit there forever and read as a page that
   * hangs. And it must not fall through to "nothing has searched for you yet"
   * either, which is the false sentence this whole type exists to prevent --
   * not knowing what was found is a different thing from knowing nothing was.
   */
  | { kind: "counts_unavailable" };

/**
 * @param blocksAvailable Citable blocks in the profile, or null while unknown.
 *   This is the exact number the scorer refuses on, read from the same report,
 *   so the board and the pipeline cannot disagree about whether it is ready.
 * @param counts What is on disk; `undefined` while the request is in flight,
 *   `null` when it settled without an answer. The two are not the same and
 *   collapsing them loses the only distinction that matters here.
 */
export function emptyBoardAdvice(
  blocksAvailable: number | null | undefined,
  counts: EmptyBoardCounts | null | undefined,
): EmptyBoardAdvice {
  if (blocksAvailable === undefined) return { kind: "checking" };
  if (blocksAvailable === 0) return { kind: "profile_empty" };

  // Still in flight. Reading `undefined` as zero once put "nothing has searched
  // for you yet" over a profile with 64 ads on disk for the length of one
  // request -- on the screen written to stop precisely that sentence being
  // shown when it is not true.
  if (counts === undefined) return { kind: "checking" };
  if (counts === null) return { kind: "counts_unavailable" };

  const found = counts.unique;
  if (found === 0) return { kind: "never_searched" };

  // Deliberately keyed on `passed` and `unfiltered` rather than on `rejected`,
  // and the difference is the whole point. "Some were rejected" is true of a
  // half-finished run as well as of a finished one, so branching on it would
  // send somebody to widen a search that had in fact simply not got to the end.
  // Nothing left to filter AND nothing kept is the only state in which running
  // it again is guaranteed to produce this same screen.
  if (counts.unfiltered === 0 && counts.passed === 0) {
    return { kind: "all_rejected", found };
  }
  return { kind: "found_unscored", found };
}
