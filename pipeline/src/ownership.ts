// Which profiles an account owns, read from config/users.json.
//
// The nightly and the autopilot consult this before touching a profile. Until
// 24 September 2026 they ran every directory with a USER.md in it, and removing
// an account deliberately leaves that directory behind -- so a removed person's
// record went on being scraped and, with their policy on, applied for in their
// name, with no account left to see it or stop it. Consent is recorded against
// an account; no account, no consent.
//
// Two rules, both the same shape as the server's `loadUsers`:
//
//   - An absent file means nothing is owned. The server refuses everything
//     without accounts, so nobody can have agreed to anything.
//   - Any other read failure throws. An unreadable file is a broken install,
//     not an empty one, and "nothing owned" from a permissions fault would
//     silently stop every profile on the host while looking like a quiet night.

import { readFile } from "node:fs/promises";

interface UsersFileShape {
  users?: Array<{ profiles?: unknown }>;
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "ENOENT";
}

/** Every slug listed against any account. Empty when no accounts file exists. */
export async function ownedSlugs(usersFile: string): Promise<Set<string>> {
  let raw: string;
  try {
    raw = await readFile(usersFile, "utf8");
  } catch (err) {
    if (isNotFound(err)) return new Set();
    throw err;
  }
  const parsed = JSON.parse(raw) as UsersFileShape;
  const out = new Set<string>();
  for (const user of parsed.users ?? []) {
    if (!Array.isArray(user.profiles)) continue;
    for (const slug of user.profiles) {
      if (typeof slug === "string" && slug !== "") out.add(slug);
    }
  }
  return out;
}

export async function isOwned(usersFile: string, slug: string): Promise<boolean> {
  return (await ownedSlugs(usersFile)).has(slug);
}

/**
 * Whether the account behind a personal token owns this profile, asked of the
 * server rather than of a local file.
 *
 * For a worker on somebody's own computer. The desktop app's data directory has
 * no `config/users.json` -- accounts live on the server, and a copy on a laptop
 * would be a second record of who owns what -- so `isOwned` there always read
 * "nobody", and the app's autopilot stopped with exit 3 on every run. The
 * server already answers the question exactly: `GET /api/profiles` lists the
 * profiles the token's own account owns, and nothing else.
 *
 * Throws on anything but an answer, for the reason `isOwned` does: "could not
 * ask" is not "not owned", and the caller stops either way.
 */
export async function isOwnedPerServer(apiBase: string, token: string, slug: string): Promise<boolean> {
  const res = await fetch(`${apiBase.replace(/\/+$/, "")}/api/profiles`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
  });
  if (!res.ok) throw new Error(`the server would not say which profiles this account owns (HTTP ${String(res.status)})`);
  const body = (await res.json()) as { profiles?: Array<{ slug?: unknown }> };
  if (!Array.isArray(body.profiles)) throw new Error("the server's list of profiles came back in a shape this does not understand");
  return body.profiles.some((p) => p.slug === slug);
}
