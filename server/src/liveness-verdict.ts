// "Is this ad closed?", for the server.
//
// The same rule as `isClosedVerdict` in pipeline/src/liveness-verdict.ts, and
// server/test/closed-verdict-drift.test.ts holds the two together. It lived in
// handovers.ts until 14 October 2026, when the board began filing closed roles
// away too (closures.ts) and needed it without importing the hand-over list,
// which imports the board.

/** The fields of a liveness entry this rule reads. */
export interface LivenessEntry {
  id?: unknown;
  live?: unknown;
  source?: unknown;
  reason?: unknown;
  url?: unknown;
}

/** A SEEK page, by host. */
export function isSeekUrl(url: string): boolean {
  try {
    return /(^|\.)seek\.com(\.au)?$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Closed, by `isClosedVerdict` in pipeline/src/liveness.ts: `live: false`,
 * except an autopilot entry that recorded a hand-off -- an ad whose Apply goes
 * to the employer, or a non-SEEK page -- which until 1 October 2026 it wrote as
 * `live: false`. Those are open.
 */
export function isClosedVerdict(v: LivenessEntry): boolean {
  if (v.live !== false) return false;
  if (v.source !== "autopilot") return true;
  const reason = typeof v.reason === "string" ? v.reason : "";
  if (reason.startsWith("applications go through the employer's own site")) return false;
  return isSeekUrl(typeof v.url === "string" ? v.url : "");
}
