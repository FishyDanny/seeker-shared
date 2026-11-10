// Whether the visitor's own computer is among the builds that were published.
//
// The download page had two states: builds, or no builds at all. The third is
// the one a friend actually hits -- builds exist, and none of them is for the
// machine they are reading this on. That rendered as a list with a Windows
// download on it and nothing else said, so somebody on a Mac downloads 109 MB
// of Windows application and finds out when it will not open.
//
// It lives apart from the component so the decision can be run over the real
// payload in a test. Rendering is not a way of checking something.

/** One published build, as `/api/downloads` reports it. */
export interface PublishedBuild {
  platform: string;
  url: string;
  size: string;
}

export type PlatformAvailability =
  /** Nothing published at all. The page already said this well. */
  | { kind: "none_published" }
  /** Something for this visitor's machine is in the list. */
  | { kind: "have_yours" }
  /**
   * Builds exist and none is for this machine.
   *
   * Named separately from `none_published` because the two need different
   * things said. "Nothing has been built yet" is a fact about the install;
   * "nothing has been built for a Mac" is a fact about this person, and only
   * the second explains why the list in front of them is no use to them.
   */
  | { kind: "none_for_yours"; theirs: string }
  /**
   * Builds exist and we cannot tell what machine this is.
   *
   * Deliberately not folded into `none_for_yours`. Telling somebody there is no
   * build for their computer when we do not know what their computer is would
   * be a guess presented as a finding, and the list is still perfectly usable
   * by a person who knows what they are running.
   */
  | { kind: "unknown_platform" };

/**
 * @param builds What the server published, or null while the request is in
 *   flight. Undefined is not accepted: the caller already distinguishes
 *   loading from failed, and collapsing them here would lose that.
 * @param mine The visitor's platform id, or "" when the browser did not say.
 */
export function platformAvailability(
  builds: PublishedBuild[],
  mine: string,
): PlatformAvailability {
  if (builds.length === 0) return { kind: "none_published" };
  if (mine === "") return { kind: "unknown_platform" };
  // A zip is still a build for that platform. Without this a Windows visitor
  // is told there is nothing for Windows while looking at a Windows download.
  const have = builds.some((b) => b.platform === mine || b.platform === `${mine}-zip`);
  return have ? { kind: "have_yours" } : { kind: "none_for_yours", theirs: mine };
}
