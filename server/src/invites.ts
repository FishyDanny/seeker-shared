// Single-use invitations, and the consent an account records when it redeems one.
//
// Until now an account was created by `npm run user -- add` on the host, or by
// the one-time bootstrap. Both are the operator at a terminal, which does not
// extend past the person who wrote it — and is half the reason two issues about
// other people using this have sat open.
//
// ## Why an invite rather than open signup
//
// Once #40 puts a public hostname in front of this, an open signup form is a
// stranger creating an account on a machine in somebody's house that holds
// several people's employment histories. An invite is the smallest thing that
// makes the reachable surface deliberate: no link, no account.
//
// ## The token is stored as a hash and shown once
//
// The same rule access tokens follow, for the same reason: a file that can be
// read is a file that can leak, and an invite is a credential for exactly one
// act. `mintInvite` returns the plain text once and stores a SHA-256 of it. No
// endpoint returns one, and none may be added.
//
// ## Where it lives
//
// `config/invites.json`, beside `users.json`, and **per-host for the same
// reason**. `deploy-pi.mjs` carries `users.json` and `session-secret` in neither
// direction because pushing them would delete other people's accounts; an invite
// redeemed on one host and replayed on another would be worse, because it looks
// like it worked.

import { randomBytes, createHash } from "node:crypto";
import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ROOT } from "./profiles.js";

const INVITES_FILE = join(ROOT, "config", "invites.json");

/** How long an unredeemed invite stays good. */
export const INVITE_DAYS = 7;

const PREFIX = "seeker_inv_";

export interface StoredInvite {
  id: string;
  /** SHA-256 of the plain token. The plain text is never stored. */
  hash: string;
  created_at: string;
  /** Username of whoever generated it, for the record. */
  created_by: string;
  expires_at: string;
  /** Profiles this invite grants. Usually one; may be none. */
  profiles: string[];
  redeemed_at?: string;
  redeemed_by?: string;
}

export interface InvitesFile {
  version: 1;
  invites: StoredInvite[];
}

// ---------------------------------------------------------------------------
// The consent
// ---------------------------------------------------------------------------

/**
 * The exact words somebody agrees to, and its version.
 *
 * Held here as a constant rather than in the page, because what is recorded
 * against an account is a digest of *this string*. That is what makes "what did
 * they actually agree to" answerable a year later instead of reconstructed from
 * whatever the page happens to say by then.
 *
 * **Changing this text must change `CONSENT_VERSION`.** An account carrying a
 * digest that matches no known version reads as consent to something nobody can
 * produce, which is worse than no record at all.
 */
export const CONSENT_VERSION = "2026-11-10.1";

export const CONSENT_TEXT = `Seeker reads the job-application email you point it at, and this is what that means.

WHAT IT READS
Messages about applications you have sent. For each candidate message it makes one
small model call to classify it, and records three things: what kind of reply it is,
the employer's own sentence verbatim, and which application it appears to be about.

WHAT IT DOES NOT DO
It never changes anything about your applications on its own. A classified message
shows up beside the employer's own words and you decide what it means. Nothing is
ever inferred from silence.

WHERE IT LIVES
On a Raspberry Pi run by whoever administers this install. Not a cloud service, not a
company.

WHO CAN SEE IT
You. And the administrator of the machine: they can open your dashboard as you for
up to an hour, read-only, with a banner naming both of you the whole time and a line
in the log for every request. They cannot change anything while doing it, and they cannot
see your password or your access tokens. This exists so "it says nothing here yet"
can be looked at rather than guessed at over a message.

DELETING IT
Ask, and your profile directory and your account are removed. What has already been
sent to an employer is gone from your side only; Seeker cannot unsend anything.

YOU CAN WITHDRAW THIS
Turn it off in Settings and no mailbox of yours is read again. What was already
recorded stays until you ask for it to go.`;

export function consentDigest(text: string = CONSENT_TEXT): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * What an account records when it agrees.
 *
 * Absent means **no**, exactly as an absent `notify` block means off. Nothing
 * infers this from anything: not from an address being present, not from an
 * invite being redeemed, not from a mailbox being reachable.
 */
export interface MailboxConsent {
  granted_at: string;
  version: string;
  /** Digest of the wording as it stood. See CONSENT_TEXT. */
  wording_sha: string;
  /** Set when withdrawn. The record is kept rather than deleted. */
  withdrawn_at?: string;
}

export function coerceConsent(value: unknown): MailboxConsent | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const r = value as Record<string, unknown>;
  if (typeof r.granted_at !== "string" || typeof r.wording_sha !== "string") return undefined;
  const out: MailboxConsent = {
    granted_at: r.granted_at,
    version: typeof r.version === "string" ? r.version : "unknown",
    wording_sha: r.wording_sha,
  };
  if (typeof r.withdrawn_at === "string") out.withdrawn_at = r.withdrawn_at;
  return out;
}

/**
 * Whether this account's mail may be read.
 *
 * The one function anything reading a mailbox has to call, and the rule it
 * enforces is the same shape as every other absence rule here: **no record
 * means no.** Not "probably fine", not "they redeemed an invite so presumably",
 * and not "there is an address configured so they must have meant it".
 *
 * Withdrawal wins over the grant regardless of dates. A record that says both
 * granted and withdrawn is somebody who changed their mind, and the safe reading
 * of an ambiguous consent record is the one that reads less mail.
 */
export function mayReadMailbox(consent: MailboxConsent | undefined): boolean {
  if (consent === undefined) return false;
  if (consent.withdrawn_at !== undefined) return false;
  return true;
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

function empty(): InvitesFile {
  return { version: 1, invites: [] };
}

export async function loadInvites(): Promise<InvitesFile> {
  let text: string;
  try {
    text = await readFile(INVITES_FILE, "utf8");
  } catch {
    return empty();
  }
  try {
    const raw = JSON.parse(text) as { invites?: unknown };
    if (!Array.isArray(raw.invites)) return empty();
    const invites: StoredInvite[] = [];
    for (const entry of raw.invites) {
      if (typeof entry !== "object" || entry === null) continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.id !== "string" || typeof e.hash !== "string") continue;
      invites.push({
        id: e.id,
        hash: e.hash,
        created_at: typeof e.created_at === "string" ? e.created_at : new Date(0).toISOString(),
        created_by: typeof e.created_by === "string" ? e.created_by : "unknown",
        expires_at: typeof e.expires_at === "string" ? e.expires_at : new Date(0).toISOString(),
        profiles: Array.isArray(e.profiles)
          ? e.profiles.filter((p): p is string => typeof p === "string")
          : [],
        redeemed_at: typeof e.redeemed_at === "string" ? e.redeemed_at : undefined,
        redeemed_by: typeof e.redeemed_by === "string" ? e.redeemed_by : undefined,
      });
    }
    return { version: 1, invites };
  } catch {
    // A malformed file is not an empty one, and the difference matters: returning
    // empty here would silently invalidate every outstanding invite and read as
    // "nobody has been invited". Refuse instead.
    throw new Error(`config/invites.json exists but could not be parsed`);
  }
}

export async function saveInvites(file: InvitesFile): Promise<void> {
  await mkdir(dirname(INVITES_FILE), { recursive: true });
  await writeFile(INVITES_FILE, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  try {
    await chmod(INVITES_FILE, 0o600);
  } catch {
    // Best effort, as with users.json. Close to a no-op on Windows.
  }
}

// ---------------------------------------------------------------------------
// Minting and redeeming
// ---------------------------------------------------------------------------

export function mintInvite(): { plain: string; hash: string; id: string } {
  const plain = `${PREFIX}${randomBytes(24).toString("base64url")}`;
  return {
    plain,
    hash: createHash("sha256").update(plain).digest("hex"),
    id: `inv_${randomBytes(6).toString("hex")}`,
  };
}

export function hashInvite(plain: string): string {
  return createHash("sha256").update(plain).digest("hex");
}

/** Why an invite cannot be used. Each is a different situation. */
export type InviteProblem = "unknown" | "expired" | "redeemed";

export interface InviteLookup {
  invite: StoredInvite | null;
  problem: InviteProblem | null;
}

/**
 * Find an invite by its plain token.
 *
 * The three problems are kept apart internally and deliberately collapsed at the
 * endpoint: a caller probing tokens must not learn that one existed and was
 * already used, because that is the difference between a guess and a confirmed
 * hit. The distinction is for the log and for the person holding a real link.
 */
export function lookupInvite(file: InvitesFile, plain: string, now: Date): InviteLookup {
  if (typeof plain !== "string" || !plain.startsWith(PREFIX)) {
    return { invite: null, problem: "unknown" };
  }
  const hash = hashInvite(plain);
  const invite = file.invites.find((i) => i.hash === hash);
  if (invite === undefined) return { invite: null, problem: "unknown" };
  if (invite.redeemed_at !== undefined) return { invite, problem: "redeemed" };
  if (new Date(invite.expires_at).getTime() <= now.getTime()) {
    return { invite, problem: "expired" };
  }
  return { invite, problem: null };
}

export function newInvite(opts: {
  createdBy: string;
  profiles: string[];
  days?: number;
  now?: Date;
}): { plain: string; record: StoredInvite } {
  const now = opts.now ?? new Date();
  const { plain, hash, id } = mintInvite();
  const expires = new Date(now.getTime() + (opts.days ?? INVITE_DAYS) * 24 * 60 * 60 * 1000);
  return {
    plain,
    record: {
      id,
      hash,
      created_at: now.toISOString(),
      created_by: opts.createdBy,
      expires_at: expires.toISOString(),
      profiles: [...opts.profiles],
    },
  };
}
