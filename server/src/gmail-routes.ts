// Connecting and disconnecting Gmail, from the dashboard.
//
// Four endpoints and all of them need a signed-in session, including the
// callback: Google redirects the person's own browser back here, so the cookie
// is present. Nothing about this is reachable without an account, which is why
// none of it is on `OPEN_PATHS`.

import type { Response } from "express";
import { randomBytes } from "node:crypto";
import type { AuthedRequest } from "./auth.js";
import {
  authorizeUrl,
  exchangeCode,
  forgetConnection,
  gmailConfig,
  saveConnection,
  status,
} from "./gmail.js";
import { coerceConsent, mayReadMailbox } from "./invites.js";

/**
 * In-flight authorisations, keyed by the opaque `state` Google hands back.
 *
 * In memory rather than on disk, and that is the safer half of the trade: a
 * restart loses an authorisation somebody is halfway through, which costs them
 * one more click, and it means there is no file of pending grants to replay. It
 * also binds the callback to the session that started it, so a `state` captured
 * from a URL cannot be redeemed by anybody else.
 */
const pending = new Map<string, { userId: string; startedAt: number }>();

/** Long enough for a person to read Google's consent screen, short enough to matter. */
const PENDING_MS = 10 * 60 * 1000;

function sweep(): void {
  const cutoff = Date.now() - PENDING_MS;
  for (const [state, entry] of pending) {
    if (entry.startedAt < cutoff) pending.delete(state);
  }
}

export async function getGmail(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  const view = await status(principal.user.id);
  res.json({
    ...view,
    // Whether reading is permitted at all, which is a different question from
    // whether Google has been asked. Reported together so the page can say
    // "connected, and not being read" rather than implying one from the other.
    consent: mayReadMailbox(coerceConsent(principal.user.consent?.mailbox_read)),
  });
}

export async function postGmailConnect(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  const config = gmailConfig();
  if (config === null) {
    res.status(503).json({
      error: "gmail_not_configured",
      detail:
        "This installation has no Google OAuth client. Whoever runs it needs to set " +
        "GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and GOOGLE_OAUTH_REDIRECT_URI.",
    });
    return;
  }

  // Refused before Google is involved, rather than after. Sending somebody to a
  // consent screen and then declining to use what they granted would be the
  // rudest possible ordering, and it would leave a live grant on their account
  // for something that never reads anything.
  if (!mayReadMailbox(coerceConsent(principal.user.consent?.mailbox_read))) {
    res.status(409).json({
      error: "consent_required",
      detail:
        "Agree to your application mail being read first, in Settings. Connecting Google " +
        "before that would leave you with access granted to something that will not use it.",
    });
    return;
  }

  sweep();
  const state = randomBytes(24).toString("base64url");
  pending.set(state, { userId: principal.user.id, startedAt: Date.now() });
  res.json({ url: authorizeUrl(config, state) });
}

export async function getGmailCallback(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).send("Sign in first, then connect Gmail from Settings.");
    return;
  }

  const error = typeof req.query.error === "string" ? req.query.error : "";
  if (error !== "") {
    // They pressed cancel, which is a legitimate answer and not a fault.
    res.status(200).send(
      `Nothing was connected (${error}). You can close this tab.`,
    );
    return;
  }

  sweep();
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const entry = pending.get(state);
  if (entry === undefined || entry.userId !== principal.user.id) {
    // Unknown, expired, or belonging to somebody else — one answer for all three,
    // because distinguishing them tells a caller which of its guesses landed.
    res.status(400).send("That authorisation could not be matched. Start again from Settings.");
    return;
  }
  pending.delete(state);

  const config = gmailConfig();
  if (config === null) {
    res.status(503).send("This installation has no Google OAuth client configured.");
    return;
  }

  const code = typeof req.query.code === "string" ? req.query.code : "";
  const exchanged = await exchangeCode(config, code);
  if (typeof exchanged.refresh_token !== "string") {
    console.error(`[gmail] exchange returned no refresh token: ${exchanged.error ?? "(no error)"}`);
    res.status(502).send(
      "Google did not return a refresh token. Nothing was saved. This usually means the " +
        "account had already granted access; revoking it in your Google account and trying " +
        "again gives a fresh one.",
    );
    return;
  }

  // The address is asked for rather than assumed from the account's own email:
  // somebody may well connect a different mailbox from the one they sign in
  // with, and showing them the wrong one would be a quiet lie about whose mail
  // is being read.
  let address = "";
  if (typeof exchanged.access_token === "string") {
    try {
      const profile = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
        headers: { authorization: `Bearer ${exchanged.access_token}` },
      });
      const body = (await profile.json()) as { emailAddress?: unknown };
      if (typeof body.emailAddress === "string") address = body.emailAddress;
    } catch {
      // Not fatal. An unknown address is shown as unknown rather than guessed.
    }
  }

  await saveConnection({
    user_id: principal.user.id,
    address,
    refresh_token: exchanged.refresh_token,
    connected_at: new Date().toISOString(),
  });
  console.log(`[gmail] ${principal.user.username} connected ${address || "(address unknown)"}`);

  res.status(200).send(
    `Connected${address ? ` ${address}` : ""}. You can close this tab and go back to Seeker.`,
  );
}

export async function deleteGmail(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  const forgotten = await forgetConnection(principal.user.id);
  console.log(`[gmail] ${principal.user.username} disconnected (had a connection: ${forgotten})`);
  res.json({
    forgotten,
    // Said plainly, because the opposite is a false assurance about their own
    // data: this removes the token from here and does not revoke anything at
    // Google. Somebody who wants the access gone has to do that themselves.
    detail:
      "Seeker has forgotten the connection and will not read that mailbox again. " +
      "This does not revoke access at Google — to do that, remove Seeker from " +
      "your Google account's connected apps.",
  });
}
