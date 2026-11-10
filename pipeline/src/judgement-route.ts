// Who answers a judgement step (scoring, a cover letter, the document review)
// on a host whose operator's Claude Code session normally does.
//
// `config/seeker.json` `judgementBy: claude-code` hands those steps to a person's
// Claude Code session, which works through sittings scheduled before each apply
// cycle. Danny asked on 22 October 2026 for a fallback: if that session has not
// sat for thirty minutes, because it is closed or he is asleep, the key answers
// instead, so applications keep going overnight. `judgementFallbackMinutes` is
// that threshold; absent, nothing falls back and the session is the only route.
//
// The session says it is on duty by writing `claude-session.json` at the start
// and end of every sitting (`claude-session.ts`). Its age is the whole signal.
// Every caller asks `judgementRoute` and nothing re-derives the rule, so the
// nightly scorer, the cycle's letters and review, and any later step that
// spends the key all agree on who is answering, and say why in one line.
//
// The morning run scores about fourteen hours after the evening's last sitting,
// so with a threshold set it falls back nearly every day. `ai-score.ts` narrows a
// fallback score to the fields the policy sends and caps it; see
// `FALLBACK_SCORE_CAP` there.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG, type ModelAccess } from "./config.js";

export const SESSION_FILE = "claude-session.json";

export interface SessionHeartbeat {
  /** ISO time of the last sitting event. */
  at: string;
  event: "start" | "end";
  /** The instrument that sat, as `written_by` names it. */
  by: string;
}

export type JudgementRoute =
  /** `judgementBy` is not `claude-code`: the provider answers, as it always did. */
  | { route: "provider"; reason: string }
  /** The session sat recently: spend nothing, it is doing this. */
  | { route: "session"; reason: string }
  /** The session has been quiet past the threshold: the key answers, narrowed. */
  | { route: "fallback"; reason: string };

/** A heartbeat file that exists and will not parse is named, never read as absent. */
export type HeartbeatRead = SessionHeartbeat | null | { unreadable: string };

export async function readHeartbeat(syncRoot: string): Promise<HeartbeatRead> {
  let raw: string;
  try {
    raw = await readFile(join(syncRoot, SESSION_FILE), "utf8");
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "ENOENT") return null;
    return { unreadable: err instanceof Error ? err.message : String(err) };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SessionHeartbeat>;
    if (typeof parsed.at !== "string" || Number.isNaN(Date.parse(parsed.at))) {
      return { unreadable: "no valid `at` time" };
    }
    return {
      at: parsed.at,
      event: parsed.event === "start" ? "start" : "end",
      by: typeof parsed.by === "string" ? parsed.by : "claude-code",
    };
  } catch (err: unknown) {
    return { unreadable: err instanceof Error ? err.message : String(err) };
  }
}

function ago(minutes: number): string {
  if (minutes < 90) return `${Math.round(minutes)} minute(s) ago`;
  return `${(minutes / 60).toFixed(1)} hour(s) ago`;
}

/** The rule itself, with nothing read from disk, so it can be tested. */
export function decideRoute(
  judgementBy: ModelAccess,
  fallbackMinutes: number | null,
  heartbeat: HeartbeatRead,
  now: Date,
): JudgementRoute {
  if (judgementBy !== "claude-code") {
    return { route: "provider", reason: `judgementBy is ${judgementBy}` };
  }
  if (fallbackMinutes === null) {
    return { route: "session", reason: "judgementBy is claude-code and no fallback is set" };
  }
  if (heartbeat === null) {
    return { route: "fallback", reason: "no Claude Code sitting has ever been recorded" };
  }
  if ("unreadable" in heartbeat) {
    return { route: "fallback", reason: `${SESSION_FILE} could not be read (${heartbeat.unreadable})` };
  }
  const minutes = (now.getTime() - Date.parse(heartbeat.at)) / 60_000;
  if (minutes <= fallbackMinutes) {
    return { route: "session", reason: `the last Claude Code sitting ${heartbeat.event}ed ${ago(Math.max(0, minutes))}` };
  }
  return {
    route: "fallback",
    reason: `the last Claude Code sitting ${heartbeat.event}ed ${ago(minutes)}, past the ${fallbackMinutes}-minute fallback`,
  };
}

export async function judgementRoute(syncRoot: string, now: Date = new Date()): Promise<JudgementRoute> {
  if (CONFIG.judgementBy !== "claude-code") return decideRoute(CONFIG.judgementBy, null, null, now);
  return decideRoute(CONFIG.judgementBy, CONFIG.judgementFallbackMinutes, await readHeartbeat(syncRoot), now);
}
