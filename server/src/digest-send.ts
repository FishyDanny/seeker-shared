// Send the daily digests, or say why nothing was sent.
//
//   npm run digest                      build the morning messages and print them
//   npm run digest -- --send            send the administrator's "last night" message
//   npm run digest -- --evening --send  send each opted-in account its evening email
//
// The morning send (`seeker-daily.service`) carries only the "last night"
// message. What employers wrote now goes out once a day in the evening email,
// with the person's todos for today and tomorrow (`evening-digest.ts`,
// `seeker-digest.timer` at 18:00), because Danny asked on 20 October 2026 for
// one email rather than two.
//
// ## The transport is a command, and Seeker holds no credential
//
// `SEEKER_DIGEST_COMMAND` names a program. Each digest is written to its stdin
// and the recipient is passed as the single argument. Nothing else is
// configured here, and there is deliberately no SMTP client, no server address,
// no username and no password anywhere in this repository.
//
// That is the same position `apply-accounts.json` takes and for the same reason:
// a system that stores a credential is a system that can leak one, and the
// alternative costs one line of host configuration.
//
// The command is split on spaces and run without a shell. No digest content
// reaches an argument, so there is nothing for a subject line to inject into.
//
// **It has to exist inside the container this runs in**, which is the app
// container, because the digest reads and WRITES `config/users.json` — the
// opt-in, the address and the high-water mark — and that file is read-only in
// the pipeline service by design. So the obvious value does not work:
// `himalaya` is installed in the pipeline image and its config is mounted into
// the pipeline service. `docker-compose.yml` records the two honest ways to
// change that, and a missing command is reported by name as a configuration
// problem rather than as a failed delivery.
//
// ## What happens with no transport
//
// Everything except the send. The digests are built and printed in full, the
// skips are reported by reason, and the high-water marks are not advanced. That
// is the `skipped_no_letter` shape: the work is done, the result waits for the
// missing piece, and nothing pretends it happened.

import { spawn } from "node:child_process";
import { loadUsers, saveUsers, coerceNotify, type StoredUser } from "./auth.js";
import { planNightDigests, type Digest } from "./digest.js";
import { planEveningDigests, sydneyDateKey } from "./evening-digest.js";
import { mailCommand, mailConfigured, sendMail } from "./mail.js";

const DASHBOARD_URL = process.env.SEEKER_DASHBOARD_URL ?? "http://localhost:8082/";

/** Reasons in the order somebody wants to read them: problems before routine. */
const SKIP_ORDER = ["unreadable", "no_address", "no_profiles", "nothing_new", "already_sent_today", "not_opted_in"];

function transportCommand(): string[] | null {
  // Any transport mail.ts knows about counts. Kept as a command list for the
  // older `deliver` path the tests exercise; the send loop goes through sendMail.
  return mailConfigured() ? (mailCommand() ?? ["resend"]) : null;
}

export async function deliver(command: string[], digest: Digest): Promise<string | null> {
  const [program, ...args] = command;
  if (program === undefined || digest.to === null) return "no transport or no address";
  return new Promise<string | null>((done) => {
    const child = spawn(program, [...args, digest.to as string], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      // ENOENT here is a configuration problem, not a delivery failure, and the
      // two need different next moves. It is also the likeliest one: the command
      // has to exist inside the container the digest runs in, and the obvious
      // value -- himalaya -- lives in the pipeline image rather than this one.
      const code = (err as NodeJS.ErrnoException).code;
      done(
        code === "ENOENT"
          ? `SEEKER_DIGEST_COMMAND names "${program}", which does not exist in this ` +
              "container. Nothing was sent and no high-water mark moved."
          : err.message,
      );
    });
    child.on("close", (code) => {
      done(code === 0 ? null : `${program} exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`);
    });
    child.stdin.write(`Subject: ${digest.subject}\n\n${digest.body}\n`);
    child.stdin.end();
  });
}

async function main(): Promise<void> {
  const send = process.argv.includes("--send");
  const command = transportCommand();
  const file = await loadUsers();
  if (file === null) {
    console.error("digest: config/users.json could not be read. Nothing was built.");
    process.exitCode = 1;
    return;
  }

  const evening = process.argv.includes("--evening");
  const now = new Date();
  const plan: { digests: Digest[]; skipped: Array<{ username: string; reason: string; detail?: string }> } = evening
    ? await planEveningDigests(file.users, DASHBOARD_URL, now)
    : // The operator's "last night" message, one per administrator, every night.
      { digests: await planNightDigests(file.users, DASHBOARD_URL), skipped: [] };

  console.log(
    `digest: ${plan.digests.length} to send, ${plan.skipped.length} account(s) skipped, ` +
      `transport ${command === null ? "NOT configured" : `= ${command[0]}`}`,
  );

  // Every reason, every run, including the zeroes. "0 digests" is the same line
  // whether nobody opted in, nobody had new mail, or every signals file was
  // unreadable, and those have three different next moves.
  for (const reason of SKIP_ORDER) {
    const rows = plan.skipped.filter((s) => s.reason === reason);
    if (rows.length === 0) continue;
    console.log(`  ${reason}: ${rows.map((r) => r.username).join(", ")}`);
    for (const row of rows) if (row.detail !== undefined) console.log(`    ${row.detail}`);
  }

  for (const digest of plan.digests) {
    console.log("");
    console.log(`--- ${digest.username} — ${digest.subject}`);
    // The body -- employers' sentences about a person -- goes into the log
    // only on a dry run, where it is the whole point. On a send it goes to
    // the address and nowhere else.
    if (!send) console.log(digest.body);
  }

  if (!send || command === null) {
    console.log("");
    console.log(
      command === null
        ? "Nothing was sent: SEEKER_DIGEST_COMMAND is not set on this host. The digests above " +
            "are exactly what would go out, and no account's high-water mark has moved."
        : "Nothing was sent: --send was not passed.",
    );
    return;
  }

  let sent = 0;
  for (const digest of plan.digests) {
    // Through mail.ts, which knows every transport this host has -- the
    // command, or Resend. This file used to spawn only SEEKER_DIGEST_COMMAND
    // and so ignored a Resend key the rest of the server was sending with.
    const failure = await sendMail({ to: digest.to as string, subject: digest.subject, body: digest.body });
    if (failure !== null) {
      console.error(`  ${digest.username}: NOT sent — ${failure}`);
      // The high-water mark deliberately does not move. A digest recorded as
      // sent but never delivered is how somebody silently stops being told about
      // interview invitations, and re-sending one is a far smaller cost.
      continue;
    }
    sent += 1;
    // A night digest carries no signals and moves no high-water mark.
    if (digest.kind === "night") continue;
    const user = file.users.find((u: StoredUser) => u.username === digest.username);
    if (user !== undefined) {
      const prefs = coerceNotify(user.notify) ?? { signals: false, email: null };
      // The date is recorded only for what was actually delivered, so a failed
      // send is retried by the next run rather than counted as today's email.
      user.notify = {
        ...prefs,
        ...(digest.newest !== "" ? { last_notified: digest.newest } : {}),
        ...(digest.kind === "evening" ? { last_evening: sydneyDateKey(now) } : {}),
      };
    }
  }

  if (sent > 0) await saveUsers(file);
  console.log(`digest: ${sent} sent, ${plan.digests.length - sent} failed`);
  if (sent < plan.digests.length) process.exitCode = 1;
}

if (/[\\/]digest-send\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
