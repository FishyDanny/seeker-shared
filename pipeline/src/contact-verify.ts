// Does this address exist? Almost always: nobody can tell you, and this file's
// job is to say so honestly rather than to produce a confident answer.
//
// Two checks, with very different strength:
//
//   MX lookup asks DNS whether the domain accepts mail at all. It is fast, it
//   costs the domain nothing, and it is conclusive in one direction only — a
//   domain with no MX cannot receive mail, so every address at it is dead. A
//   domain WITH MX has told you nothing about any particular mailbox.
//
//   The SMTP probe opens a conversation with the receiving server and asks it to
//   accept a recipient without sending anything. In 1998 that answered the
//   question. Today the two providers most Australian employers use accept every
//   recipient at the edge and bounce later, so the usual honest answer is
//   "accept all", which is not evidence. It is off by default and stays off
//   unless the operator turns it on for a domain they know runs its own server.
//
// Nothing here ever upgrades a guess into a fact. A constructed address that
// passes an SMTP probe is a constructed address whose domain accepted a
// recipient — the panel still shows it as constructed, because the probe cannot
// distinguish "this mailbox exists" from "this server accepts everything".

import { Resolver } from "node:dns/promises";
import { createConnection, type Socket } from "node:net";
import { randomBytes } from "node:crypto";
import type { ContactVerification } from "./types.js";

/** Per-lookup ceiling. A slow resolver must not stall a whole discovery run. */
const DNS_TIMEOUT_MS = 5_000;
const SMTP_TIMEOUT_MS = 8_000;
const SMTP_PORT = 25;

const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 });

/** Domain -> whether it publishes MX, cached for the life of the process. */
const mxCache = new Map<string, string[] | null>();

/**
 * The domain's mail exchangers, lowest preference first, or null when the lookup
 * failed outright.
 *
 * An empty array and null are deliberately different. Empty means DNS answered
 * and the domain publishes no MX — real evidence that mail there bounces. Null
 * means the question could not be asked, which is not evidence of anything and
 * must not be reported as "no mail server".
 */
export async function lookupMx(domain: string): Promise<string[] | null> {
  const key = domain.toLowerCase();
  const cached = mxCache.get(key);
  if (cached !== undefined) return cached;

  let result: string[] | null;
  try {
    const records = await resolver.resolveMx(key);
    result = records
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.exchange)
      .filter((e) => e !== "" && e !== ".");
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code ?? "";
    // NOTFOUND and NODATA are answers: the domain exists but publishes no MX,
    // or does not exist at all. Anything else is a failed question.
    result = code === "ENOTFOUND" || code === "ENODATA" ? [] : null;
  }
  mxCache.set(key, result);
  return result;
}

/** True when the domain accepts mail, false when it provably does not, null when unknown. */
export async function domainAcceptsMail(domain: string): Promise<boolean | null> {
  const mx = await lookupMx(domain);
  if (mx === null) return null;
  return mx.length > 0;
}

interface SmtpReply {
  code: number;
  text: string;
}

/**
 * Hold one SMTP conversation, issuing each command only after the previous reply
 * has arrived.
 *
 * Written against the socket directly rather than pulled in as a dependency: the
 * pipeline's only production dependency is Playwright, and an SMTP client for
 * four commands is not worth changing that.
 */
class SmtpSession {
  private socket: Socket | null = null;
  private buffer = "";
  private resolvePending: ((reply: SmtpReply) => void) | null = null;
  private rejectPending: ((err: Error) => void) | null = null;
  /** Set once the socket dies, so a later command fails instead of hanging. */
  private failure: Error | null = null;

  constructor(
    private readonly host: string,
    private readonly heloName: string,
  ) {}

  async connect(): Promise<SmtpReply> {
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: this.host, port: SMTP_PORT });
      socket.setTimeout(SMTP_TIMEOUT_MS);
      this.socket = socket;

      socket.on("data", (chunk: Buffer) => this.onData(chunk));
      socket.on("error", (err: Error) => this.fail(err));
      socket.on("timeout", () => this.fail(new Error("smtp timeout")));
      socket.on("close", () => this.fail(new Error("smtp connection closed")));

      // The greeting arrives unprompted, so it is read as the first reply.
      this.resolvePending = resolve;
      this.rejectPending = reject;
    });
  }

  /**
   * Kill the session and reject whatever is waiting.
   *
   * A dead socket with nothing rejecting the outstanding promise is a hang, and
   * a hang inside a discovery run over twenty roles is indistinguishable from a
   * crash — so every path that can end the connection lands here.
   */
  private fail(err: Error): void {
    if (this.failure === null) this.failure = err;
    const reject = this.rejectPending;
    this.resolvePending = null;
    this.rejectPending = null;
    if (reject) reject(err);
    this.socket?.destroy();
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString("utf8");
    // A reply is complete when its last line has a space rather than a hyphen
    // after the status code — multi-line replies use "250-" until the final one.
    const lines = this.buffer.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\d{3} /.test(line)) {
        const reply: SmtpReply = {
          code: Number(line.slice(0, 3)),
          text: lines.slice(0, i + 1).join("\n"),
        };
        this.buffer = lines.slice(i + 1).join("\n");
        const resolve = this.resolvePending;
        this.resolvePending = null;
        this.rejectPending = null;
        if (resolve) resolve(reply);
        return;
      }
    }
  }

  private send(command: string): Promise<SmtpReply> {
    return new Promise((resolve, reject) => {
      if (this.failure) {
        reject(this.failure);
        return;
      }
      const socket = this.socket;
      if (!socket) {
        reject(new Error("smtp not connected"));
        return;
      }
      this.resolvePending = resolve;
      this.rejectPending = reject;
      socket.write(`${command}\r\n`, (err) => {
        if (err) this.fail(err);
      });
    });
  }

  async handshake(): Promise<void> {
    const ehlo = await this.send(`EHLO ${this.heloName}`);
    if (ehlo.code >= 400) await this.send(`HELO ${this.heloName}`);
    // A null return path is the correct sender for a probe that will never
    // deliver anything; it is what bounce messages themselves use.
    await this.send("MAIL FROM:<>");
  }

  /** Ask the server whether it would accept this recipient. Nothing is sent. */
  async rcpt(email: string): Promise<SmtpReply> {
    return this.send(`RCPT TO:<${email}>`);
  }

  close(): void {
    try {
      // Marked failed first: the close handler would otherwise reject a promise
      // nobody is waiting on and log an unhandled rejection on a clean exit.
      this.failure = this.failure ?? new Error("session closed");
      this.resolvePending = null;
      this.rejectPending = null;
      if (this.socket && !this.socket.destroyed) {
        this.socket.write("QUIT\r\n");
        this.socket.end();
      }
    } catch {
      // Closing a probe socket cleanly is courtesy, not correctness.
    }
    this.socket?.destroy();
    this.socket = null;
  }
}

export interface ProbeResult {
  verification: ContactVerification;
  /** What the server actually said, so an odd verdict can be read back. */
  detail: string;
}

/**
 * Probe one address, checking first whether the server accepts everything.
 *
 * The catch-all check runs BEFORE the real one and is not optional. Without it a
 * server that accepts every recipient reports every guessed address as accepted,
 * and the panel fills with green ticks that mean nothing — which is worse than
 * no check at all, because the operator would believe them.
 */
export async function probeAddress(
  email: string,
  heloName = "seeker.local",
): Promise<ProbeResult> {
  const at = email.lastIndexOf("@");
  if (at < 0) return { verification: "inconclusive", detail: "not an address" };
  const domain = email.slice(at + 1);

  const mx = await lookupMx(domain);
  if (mx === null) {
    return { verification: "inconclusive", detail: `MX lookup for ${domain} failed` };
  }
  if (mx.length === 0) {
    return { verification: "no_mx", detail: `${domain} publishes no MX records` };
  }

  const session = new SmtpSession(mx[0], heloName);
  try {
    await session.connect();
    await session.handshake();

    // A random local part nobody could have registered. If this is accepted,
    // acceptance carries no information.
    const decoy = `seeker-probe-${randomBytes(8).toString("hex")}@${domain}`;
    const decoyReply = await session.rcpt(decoy);
    if (decoyReply.code >= 200 && decoyReply.code < 300) {
      return {
        verification: "catch_all",
        detail: `${mx[0]} accepted a random recipient, so it accepts every address`,
      };
    }

    const reply = await session.rcpt(email);
    if (reply.code >= 200 && reply.code < 300) {
      return { verification: "smtp_accepted", detail: `${mx[0]} accepted the recipient` };
    }
    if (reply.code >= 500 && reply.code < 600) {
      return { verification: "smtp_rejected", detail: reply.text.trim().slice(0, 200) };
    }
    // 4xx is greylisting or rate limiting — a "come back later", not a verdict.
    return {
      verification: "inconclusive",
      detail: `${mx[0]} deferred: ${reply.text.trim().slice(0, 160)}`,
    };
  } catch (err: unknown) {
    // Port 25 outbound is blocked on most residential connections, which is the
    // usual cause here and is a fact about the operator's network, not the address.
    return {
      verification: "inconclusive",
      detail: `could not probe ${mx[0]}: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    session.close();
  }
}

/**
 * Verify one address as far as the configuration allows.
 *
 * With the probe off this can only ever return no_mx or mx_ok, and mx_ok is
 * explicitly not a claim that the mailbox exists. The distinction is carried in
 * the type rather than in a comment on a boolean for exactly that reason.
 */
export async function verifyAddress(
  email: string,
  smtpProbe: boolean,
): Promise<{ verification: ContactVerification; detail: string }> {
  const at = email.lastIndexOf("@");
  if (at < 0) return { verification: "inconclusive", detail: "not an address" };
  const domain = email.slice(at + 1);

  const accepts = await domainAcceptsMail(domain);
  if (accepts === null) {
    return { verification: "inconclusive", detail: `MX lookup for ${domain} failed` };
  }
  if (!accepts) {
    return { verification: "no_mx", detail: `${domain} publishes no MX records` };
  }
  if (!smtpProbe) {
    return {
      verification: "mx_ok",
      detail: `${domain} accepts mail; whether this mailbox exists was not checked`,
    };
  }
  return probeAddress(email);
}
