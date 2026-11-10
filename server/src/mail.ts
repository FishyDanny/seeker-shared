// One way out of this process for a message, and no credential in the repository.
//
// `SEEKER_MAIL_COMMAND` names a program. The message goes to its stdin and the
// recipient is the single argument. There is deliberately no SMTP client here,
// no server address, no username and no password — the same position
// `apply-accounts.json` takes about ATS logins, and `digest-send.ts` about the
// daily digest, for the same reason: a system that stores a credential is a
// system that can leak one, and the alternative costs one line of host
// configuration.
//
// The command is split on whitespace and run without a shell, so nothing in a
// subject line or a body can become an argument or reach an interpreter.
//
// ## Why this is separate from digest-send.ts
//
// That module builds digests, decides who gets one, and moves a high-water mark.
// This one only puts a message somewhere. A password reset needs the second
// without any of the first, and importing the digest module to reach its
// transport would drag account iteration and users.json writes into the sign-in
// path.
//
// `SEEKER_DIGEST_COMMAND` is honoured as a fallback because it is the same act
// through the same interface — an install that already configured a way to send
// mail should not have to configure a second one to get a reset email. Naming
// the new variable first means an install CAN separate them if it wants the
// reset mail to come from a different address.
//
// ## It has to exist inside the app container
//
// Same trap `digest-send.ts` records: `himalaya` is installed in the *pipeline*
// image, and this code runs in the app one. A command that is not there is a
// configuration problem rather than a delivery failure, and the two need
// different next moves, so ENOENT is reported by name.

import { spawn } from "node:child_process";

export interface Mail {
  to: string;
  subject: string;
  body: string;
}

/**
 * ## A second transport, which does hold a credential
 *
 * Everything above says there is deliberately no credential here. That reasoning
 * stands for SMTP — a server, a username and a password stored to be replayed —
 * and it cost this install the feature entirely: no `SEEKER_MAIL_COMMAND` was
 * ever set, `mail_configured` answered false, and the reset link had nowhere to
 * go for the whole life of the page that offers it.
 *
 * An API key for a send-only service is a narrower thing than a mailbox
 * password: it cannot read anything, it is revocable from a web page without
 * touching any other system, and it is scoped to one verb. The repository
 * already carries exactly this shape for `OPENAI_API_KEY` — gitignored `.env`,
 * per host, never baked into an image — and this follows it rather than
 * inventing a second arrangement.
 *
 * The command transport still wins where one is configured. An install that has
 * already said how it sends mail should not have that changed by a key someone
 * added for a different reason.
 */
function resendKey(): string {
  return (process.env.SEEKER_RESEND_KEY ?? "").trim();
}

/**
 * Who the mail says it is from.
 *
 * `onboarding@resend.dev` is Resend's shared sender and is the default for a
 * reason worth stating: until somebody verifies a domain, it is the ONLY sender
 * that works, and it will only deliver to the address that owns the Resend
 * account. So an install with a key and no verified domain can send to its
 * owner and nobody else — which is exactly what a person setting this up needs
 * to discover on their first test, rather than after inviting a friend.
 */
function resendFrom(): string {
  const configured = (process.env.SEEKER_MAIL_FROM ?? "").trim();
  return configured === "" ? "Seeker <onboarding@resend.dev>" : configured;
}

/** Send through Resend. Same contract as sendMail: null on success. */
async function sendViaResend(mail: Mail): Promise<string | null> {
  const key = resendKey();
  if (key === "") return "no transport is configured on this host";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: resendFrom(),
        to: [mail.to],
        subject: mail.subject,
        text: mail.body,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return null;
    // Reported verbatim into the log rather than reduced to "failed". The two
    // refusals that actually happen say precisely what to do — "the gmail.com
    // domain is not verified" and "you can only send testing emails to your own
    // email address" — and both need a person to go and change something.
    const detail = await res.text();
    return `Resend answered ${String(res.status)}: ${detail.slice(0, 300)}`;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** The transport, or null when this host has none. */
export function mailCommand(): string[] | null {
  const raw = (process.env.SEEKER_MAIL_COMMAND ?? process.env.SEEKER_DIGEST_COMMAND ?? "").trim();
  if (raw === "") return null;
  const parts = raw.split(/\s+/).filter((p) => p !== "");
  return parts.length === 0 ? null : parts;
}

/** Whether anything sent from this host can actually leave it. */
export function mailConfigured(): boolean {
  return mailCommand() !== null || resendKey() !== "";
}

/**
 * Send one message. Resolves with null on success, or a sentence on failure.
 *
 * It never throws. Every caller here is on a path where the failure must not
 * change what the requester is told — a reset that answers differently when the
 * transport is broken tells a stranger which usernames exist — so a thrown error
 * would have to be caught and discarded at every call site anyway.
 */
export async function sendMail(mail: Mail): Promise<string | null> {
  const command = mailCommand();
  // A configured command wins. An install that has already said how it sends
  // mail must not have that changed by a key added for another reason.
  if (command === null) return sendViaResend(mail);
  const [program, ...args] = command;
  if (program === undefined) return "no transport is configured on this host";

  return new Promise<string | null>((done) => {
    let settled = false;
    const finish = (result: string | null): void => {
      if (settled) return;
      settled = true;
      done(result);
    };

    const child = spawn(program, [...args, mail.to], {
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
    });

    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      finish(
        code === "ENOENT"
          ? `SEEKER_MAIL_COMMAND names "${program}", which does not exist in this container. ` +
              "Nothing was sent."
          : err.message,
      );
    });

    child.on("close", (code) => {
      finish(code === 0 ? null : `${program} exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`);
    });

    // A transport that accepts the message and never exits would otherwise hold
    // this promise open for the life of the process. The caller does not await
    // it, so nothing hangs on screen -- but the child would accumulate, one per
    // request, on an endpoint reachable from the open internet.
    const killer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(`${program} did not finish within 20s and was killed. Nothing was sent.`);
    }, 20_000);
    killer.unref?.();
    child.on("close", () => clearTimeout(killer));

    child.stdin.on("error", () => finish(`${program} closed its input before the message was written`));
    child.stdin.write(`Subject: ${mail.subject}\n\n${mail.body}\n`);
    child.stdin.end();
  });
}
