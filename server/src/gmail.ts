// Reading a person's application mail through Gmail, with their permission.
//
// `docs/email-signals.md` records the limit this replaces: one mailbox per host,
// `HIMALAYA_ACCOUNT` defaulting to "work", an app password in a `chmod 600` file.
// That works for the operator's own mailbox and does not extend to anybody else,
// and the obvious extension — collecting other people's app passwords — is the
// one option ruled out. It would store somebody else's mailbox credential on a
// Raspberry Pi and grant access to their whole inbox rather than to application
// mail, which is precisely what `apply-accounts.json` and `docs/auto-apply.md`
// were written to prevent.
//
// OAuth is better on every axis that matters: scoped to reading, revocable by
// them from their own Google account without telling anyone, and visible to them
// in a list of connected apps.
//
// ## It is still a credential, and this file treats it as one
//
//   - Refresh tokens live in `config/gmail-tokens.json`, beside `users.json`,
//     **per-host**. `deploy-pi.mjs` carries that directory in neither direction
//     and must never carry this one either.
//   - **No function here returns a token and none may be added.** `status()`
//     reports presence and the connected address, which is the same contract
//     `apply-accounts.json` has for logins and the settings page has for the API
//     key.
//   - Access tokens are exchanged on demand and held in memory only.
//
// ## Consent is checked here, not by the caller
//
// The check lives at the point of reading rather than at the point of asking,
// because a caller that forgets is a caller that reads somebody's mail without
// permission. `readMessageIds` refuses when `mayReadMailbox` says no, whatever
// the tokens say — a stored refresh token is evidence that Google was asked, not
// that this system was permitted.
//
// ## What is probed and what is not
//
// The OAuth endpoints and the Gmail list/get shapes below are written from
// Google's published API. **They have not been run against a real project**,
// because that needs an OAuth client this repository does not have. That is the
// rule `pipeline/src/extract/` states for adapters, unmet, and it is recorded
// here rather than discovered: the first real connection is a probe, and
// `gmail-check` exists to be that probe rather than having the first live run be
// a nightly one that reports a quiet mailbox.

import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ROOT } from "./profiles.js";
import { mayReadMailbox, coerceConsent } from "./invites.js";
import type { StoredUser } from "./auth.js";

const TOKENS_FILE = join(ROOT, "config", "gmail-tokens.json");

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";

/**
 * Read-only, and only Gmail.
 *
 * `gmail.readonly` is a **restricted scope**: fine for a handful of named test
 * users on an unpublished OAuth client, and a verification process with a
 * security assessment attached for anything wider. Worth knowing before it is a
 * surprise. There is deliberately no scope here that can send, modify or delete.
 */
export const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export interface StoredGmailToken {
  /** The account this belongs to. */
  user_id: string;
  /** The address Google says it is. Shown; never used as a credential. */
  address: string;
  refresh_token: string;
  connected_at: string;
}

interface TokensFile {
  version: 1;
  tokens: StoredGmailToken[];
}

/** What a caller may be told. Deliberately does not include the token. */
export interface GmailStatus {
  connected: boolean;
  address: string | null;
  connected_at: string | null;
  /** Whether this host can do OAuth at all. Reported rather than implied. */
  configured: boolean;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface GmailConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/**
 * The OAuth client, or nothing.
 *
 * Absent means this whole file is inert, which is every host until somebody
 * creates a Google Cloud project. Same shape as `SEEKER_DIGEST_COMMAND` and
 * `SEEKER_STORE_URL`: unset is off, and off says so rather than failing in a way
 * that reads as a mailbox with nothing in it.
 */
export function gmailConfig(): GmailConfig | null {
  const clientId = (process.env.GOOGLE_OAUTH_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? "").trim();
  const redirectUri = (process.env.GOOGLE_OAUTH_REDIRECT_URI ?? "").trim();
  if (clientId === "" || clientSecret === "" || redirectUri === "") return null;
  return { clientId, clientSecret, redirectUri };
}

// ---------------------------------------------------------------------------
// The token file
// ---------------------------------------------------------------------------

function empty(): TokensFile {
  return { version: 1, tokens: [] };
}

async function loadTokens(): Promise<TokensFile> {
  let text: string;
  try {
    text = await readFile(TOKENS_FILE, "utf8");
  } catch {
    return empty();
  }
  try {
    const raw = JSON.parse(text) as { tokens?: unknown };
    if (!Array.isArray(raw.tokens)) return empty();
    const tokens: StoredGmailToken[] = [];
    for (const entry of raw.tokens) {
      if (typeof entry !== "object" || entry === null) continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.user_id !== "string" || typeof e.refresh_token !== "string") continue;
      tokens.push({
        user_id: e.user_id,
        address: typeof e.address === "string" ? e.address : "",
        refresh_token: e.refresh_token,
        connected_at:
          typeof e.connected_at === "string" ? e.connected_at : new Date(0).toISOString(),
      });
    }
    return { version: 1, tokens };
  } catch {
    // Not an empty file. Returning empty would silently disconnect everybody and
    // read as "nobody has connected", which is the failure this repository keeps
    // meeting. Refuse instead.
    throw new Error("config/gmail-tokens.json exists but could not be parsed");
  }
}

async function saveTokens(file: TokensFile): Promise<void> {
  await mkdir(dirname(TOKENS_FILE), { recursive: true });
  await writeFile(TOKENS_FILE, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  try {
    await chmod(TOKENS_FILE, 0o600);
  } catch {
    // Best effort, as with users.json.
  }
}

/**
 * What is connected for this account.
 *
 * Presence and the address. **Never the token.** There is no variant of this
 * that returns one and none may be added — the same rule the settings page
 * follows for the API key, and for the same reason.
 */
export async function status(userId: string): Promise<GmailStatus> {
  const configured = gmailConfig() !== null;
  let file: TokensFile;
  try {
    file = await loadTokens();
  } catch {
    return { connected: false, address: null, connected_at: null, configured };
  }
  const found = file.tokens.find((t) => t.user_id === userId);
  return {
    connected: found !== undefined,
    address: found?.address ?? null,
    connected_at: found?.connected_at ?? null,
    configured,
  };
}

export async function saveConnection(token: StoredGmailToken): Promise<void> {
  const file = await loadTokens();
  const rest = file.tokens.filter((t) => t.user_id !== token.user_id);
  await saveTokens({ version: 1, tokens: [...rest, token] });
}

/**
 * Forget a connection.
 *
 * Local only. It does **not** revoke at Google, and saying so matters: somebody
 * who wants the access gone rather than merely forgotten has to do it in their
 * own Google account, and telling them otherwise would be a false assurance
 * about their own data. The disconnect endpoint says this in as many words.
 */
export async function forgetConnection(userId: string): Promise<boolean> {
  const file = await loadTokens();
  const before = file.tokens.length;
  const kept = file.tokens.filter((t) => t.user_id !== userId);
  if (kept.length === before) return false;
  await saveTokens({ version: 1, tokens: kept });
  return true;
}

// ---------------------------------------------------------------------------
// The OAuth dance
// ---------------------------------------------------------------------------

/**
 * Where to send somebody to grant access.
 *
 * `access_type=offline` and `prompt=consent` because a refresh token is only
 * issued on the first grant otherwise, and an account that reconnects would come
 * back with nothing to store and no error to show for it.
 */
export function authorizeUrl(config: GmailConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

export interface TokenExchange {
  refresh_token?: string;
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

/** Swap the one-time code for tokens. */
export async function exchangeCode(config: GmailConfig, code: string): Promise<TokenExchange> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: "authorization_code",
    }).toString(),
  });
  return (await res.json()) as TokenExchange;
}

/** Swap a refresh token for a short-lived access token. Held in memory only. */
export async function accessToken(
  config: GmailConfig,
  refreshToken: string,
): Promise<string | null> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "refresh_token",
    }).toString(),
  });
  const body = (await res.json()) as TokenExchange;
  if (typeof body.access_token !== "string") {
    // A revoked grant lands here. The caller reports it as revoked rather than
    // as an empty mailbox, which is the whole difference that matters.
    console.error(
      `[gmail] could not refresh: ${body.error ?? "no access_token in the response"}` +
        `${body.error_description ? ` (${body.error_description})` : ""}`,
    );
    return null;
  }
  return body.access_token;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Why a read did not happen. Each is a different situation and none is "empty". */
export type ReadRefusal =
  | "not_configured"
  | "not_connected"
  | "no_consent"
  | "revoked"
  | "failed";

export interface ReadResult {
  /** Message ids matching the query, or null when nothing was read. */
  ids: string[] | null;
  refusal: ReadRefusal | null;
  detail?: string;
}

/**
 * Message ids for this account's application mail.
 *
 * The consent check is here rather than in the caller, deliberately. A caller
 * that forgets is a caller that reads somebody's mail without permission, and
 * there will be more than one caller. **A stored refresh token is evidence that
 * Google was asked, not that this system was permitted** — those are different
 * questions and only the second is recorded in `users.json`.
 *
 * Returns `ids: null` for every refusal. An empty array means the mailbox was
 * genuinely read and held nothing matching, and the two must never merge.
 */
export async function readMessageIds(
  user: StoredUser,
  query: string,
  limit = 50,
): Promise<ReadResult> {
  const consent = coerceConsent(user.consent?.mailbox_read);
  if (!mayReadMailbox(consent)) {
    return {
      ids: null,
      refusal: "no_consent",
      detail: `${user.username} has not agreed to their mail being read, so it was not read.`,
    };
  }

  const config = gmailConfig();
  if (config === null) {
    return {
      ids: null,
      refusal: "not_configured",
      detail: "This host has no Google OAuth client configured.",
    };
  }

  let file: TokensFile;
  try {
    file = await loadTokens();
  } catch (err) {
    return { ids: null, refusal: "failed", detail: err instanceof Error ? err.message : String(err) };
  }
  const stored = file.tokens.find((t) => t.user_id === user.id);
  if (stored === undefined) {
    return { ids: null, refusal: "not_connected", detail: `${user.username} has not connected Gmail.` };
  }

  const token = await accessToken(config, stored.refresh_token);
  if (token === null) {
    return {
      ids: null,
      refusal: "revoked",
      detail:
        `Google refused to refresh ${stored.address}. The most likely reason is that access ` +
        "was revoked, which is theirs to do and needs reconnecting rather than fixing.",
    };
  }

  const url = new URL(`${GMAIL_API}/messages`);
  url.searchParams.set("q", query);
  url.searchParams.set("maxResults", String(limit));
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) {
    return {
      ids: null,
      refusal: "failed",
      detail: `Gmail answered ${res.status} to a message list.`,
    };
  }
  const body = (await res.json()) as { messages?: Array<{ id?: unknown }> };
  const ids = Array.isArray(body.messages)
    ? body.messages.map((m) => m.id).filter((id): id is string => typeof id === "string")
    : [];
  return { ids, refusal: null };
}
