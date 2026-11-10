// The saved verdict of the last real check of the SEEK session.
//
// The dashboard judged the session by the age of seek-session.json, and the
// Settings page by the token expiry inside it, and on 24 September 2026 the
// two disagreed on one screen: Today said "Signed in", Settings said "the
// access token expired". Neither was a check. This is the record of one --
// written by `apply --heartbeat`, and by the autopilot when it opens the
// session and finds it dead -- and it is the only thing the dashboard reads
// for "is the session alive".
//
// Absent means no check has been recorded, which is not "live".

import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../atomic-write.js";

export interface SessionVerdict {
  checked_at: string;
  live: boolean;
  /** Whether a token was present at all; false is "no token", not "expired". */
  present: boolean;
  expires_at: string | null;
  /** Which check wrote it, so a reader knows what kind of check it was. */
  checked_by: "heartbeat" | "autopilot" | "probe";
}

export function sessionStatePath(syncRoot: string): string {
  return join(syncRoot, "session-state.json");
}

export async function writeSessionVerdict(syncRoot: string, verdict: SessionVerdict): Promise<void> {
  await writeFileAtomic(sessionStatePath(syncRoot), `${JSON.stringify(verdict, null, 2)}\n`);
}

export async function readSessionVerdict(syncRoot: string): Promise<SessionVerdict | null> {
  try {
    const raw = JSON.parse(await readFile(sessionStatePath(syncRoot), "utf8")) as Partial<SessionVerdict>;
    if (typeof raw.checked_at !== "string" || typeof raw.live !== "boolean") return null;
    return {
      checked_at: raw.checked_at,
      live: raw.live,
      present: raw.present === true,
      expires_at: typeof raw.expires_at === "string" ? raw.expires_at : null,
      checked_by: raw.checked_by === "autopilot" || raw.checked_by === "probe" ? raw.checked_by : "heartbeat",
    };
  } catch {
    return null;
  }
}
