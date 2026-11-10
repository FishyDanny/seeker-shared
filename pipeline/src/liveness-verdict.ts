// One definition of "closed" for everything that reads liveness.json.
//
// Kept apart from liveness.ts so a reader does not import a browser to answer
// a question about a JSON file.
/**
 * Whether a liveness verdict says the ad is closed.
 *
 * `live: false`, except an autopilot entry that recorded a hand-off rather than
 * a closure: until 1 October 2026 the autopilot wrote `live: false` for an ad
 * whose Apply goes to the employer's own site, and for any non-SEEK page, which
 * never has SEEK's control. Those entries must not read as closed. See
 * `controlVerdict`. A real closure the autopilot recorded is carried across the
 * liveness step's rewrites for a while (`carriedClosures`); these are not.
 */
export function isClosedVerdict(v: { live?: unknown; source?: unknown; reason?: unknown; url?: unknown }): boolean {
  if (v.live !== false) return false;
  if (v.source !== "autopilot") return true;
  const reason = typeof v.reason === "string" ? v.reason : "";
  if (reason.startsWith("applications go through the employer's own site")) return false;
  let seek = false;
  try {
    seek = /(^|\.)seek\.com(\.au)?$/i.test(new URL(typeof v.url === "string" ? v.url : "").hostname);
  } catch {
    seek = false;
  }
  return seek;
}
