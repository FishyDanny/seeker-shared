// Account management from the host shell.
//
//   npm run user -- list
//   npm run user -- add    --username alex --name "Alex Example" --profile alex [--admin]
//   npm run user -- grant  --username alex --profile alex
//   npm run user -- revoke --username alex --profile alex
//   npm run user -- passwd --username alex
//   npm run user -- remove --username alex
//
// This is the recommended way to create the first account, and the only way that
// does not involve a code travelling over the network. It exists for the reason
// `profile-new.ts` exists as a script rather than a wizard in the UI: the thing
// it writes is a file, and the person who should be able to write it is the
// person with shell access to the host.
//
// Passwords are read from a prompt with echo off, never from a flag. A password
// on the command line lands in the shell history and in the process table, where
// anybody else on the box can read it — which for a tool whose whole job is to
// stop the wrong person reading somebody's employment history would be an odd
// place to give up.

import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import {
  findUser,
  hashPassword,
  loadUsers,
  passwordProblem,
  saveUsers,
  USERNAME_PATTERN,
  type StoredUser,
  type UsersFile, emailOwner,} from "./auth.js";
import { listProfiles, profileDirs } from "./profiles.js";
import { INVITE_DAYS, loadInvites, newInvite, saveInvites } from "./invites.js";
import { randomBytes } from "node:crypto";
import { mailConfigured } from "./mail.js";

function fail(message: string): never {
  console.error(`user: ${message}`);
  process.exit(1);
}

function flag(argv: string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === `--${name}` && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3);
  }
  return undefined;
}

function has(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}

/**
 * Read a password without echoing it.
 *
 * Node's readline has no built-in silent mode, so this mutes the output stream
 * for the duration. On a terminal that does not support raw mode the fallback is
 * to say so and read it visibly rather than to silently echo a password
 * somebody believed was hidden.
 */
function prompt(question: string, silent: boolean): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, output: stdout, terminal: true });
    if (!silent) {
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer);
      });
      return;
    }

    // No TTY means no password can be read here at all, and saying so is the
    // whole point of this branch.
    //
    // It used to warn that the password "will be visible" and carry on. That is
    // false and it misdirects: with stdin attached to a null device the prompt
    // is printed, EOF is read immediately, and nothing is created. Anybody
    // running this through a wrapper, a task runner, an IDE terminal or a CI
    // step met that, and the message sent them looking for an echo problem.
    //
    // Deliberately not solved by accepting --password or reading stdin. The
    // header of this file records why: a password on the command line lands in
    // the shell history and in the process table, and that reasoning does not
    // weaken because a wrapper would find it convenient.
    if (stdin.isTTY !== true) {
      rl.close();
      console.error(
        "user: this is not an interactive terminal, so a password cannot be read here.\n" +
          "      Run it from a real terminal, or create the account from the first-run\n" +
          "      page in the dashboard.",
      );
      process.exit(1);
    }
    const canHide = true;

    stdout.write(question);
    let value = "";

    // Raw mode delivers keystrokes one at a time and unprocessed, so newline,
    // interrupt and backspace all have to be handled here rather than by the
    // terminal. Written as escapes rather than as literal control bytes: a raw
    // 0x03 in a source file is invisible in a diff, survives a copy-paste as
    // something else, and is exactly the kind of character an editor helpfully
    // strips.
    const ENTER = "\r";
    const NEWLINE = "\n";
    const CTRL_C = "\u0003";
    const CTRL_D = "\u0004";
    const DELETE = "\u007f";

    const onData = (chunk: Buffer): void => {
      const char = chunk.toString("utf8");

      if (char === ENTER || char === NEWLINE || char === CTRL_D) {
        if (canHide) stdin.setRawMode(false);
        stdin.removeListener("data", onData);
        stdout.write("\n");
        rl.close();
        resolve(value);
        return;
      }

      if (char === CTRL_C) {
        // Ctrl-C at a password prompt means stop, not "submit what I typed so
        // far". Raw mode has swallowed the signal, so exit explicitly.
        if (canHide) stdin.setRawMode(false);
        stdin.removeListener("data", onData);
        stdout.write("\n");
        rl.close();
        process.exit(130);
      }

      if (char === DELETE || char === "\b") {
        value = value.slice(0, -1);
        return;
      }

      value += char;
    };

    if (canHide) stdin.setRawMode(true);
    stdin.on("data", onData);
  });
}

async function readNewPassword(): Promise<string> {
  const first = await prompt("New password (at least 12 characters): ", true);
  const problem = passwordProblem(first);
  if (problem) fail(problem);
  const second = await prompt("Repeat it: ", true);
  if (first !== second) fail("Those do not match.");
  return first;
}

async function requireUser(file: UsersFile, username: string): Promise<StoredUser> {
  const user = findUser(file, username);
  if (!user) fail(`no account called "${username}". Run \`npm run user -- list\`.`);
  return user;
}

async function cmdList(): Promise<void> {
  const file = await loadUsers();
  if (file.users.length === 0) {
    console.log("No accounts yet. `npm run user -- add --username <name>` creates the first.");
    return;
  }
  const onDisk = (await listProfiles()).map((p) => p.slug);
  const owned = new Set(file.users.flatMap((u) => u.profiles));

  console.log(`${file.users.length} account(s):\n`);
  for (const user of file.users) {
    const flags = [
      user.admin ? "admin" : null,
      user.must_change_password ? "must change password" : null,
      user.tokens.length > 0 ? `${user.tokens.length} token(s)` : null,
    ].filter((f): f is string => f !== null);
    console.log(`  ${user.username.padEnd(16)} ${user.display_name}`);
    console.log(`  ${"".padEnd(16)} profiles: ${user.profiles.join(", ") || "(none)"}`);
    if (flags.length > 0) console.log(`  ${"".padEnd(16)} ${flags.join(", ")}`);
    console.log("");
  }

  // An unowned profile is not an error, but it is the thing somebody is looking
  // for when a friend says the dashboard is empty.
  const orphans = onDisk.filter((slug) => !owned.has(slug));
  if (orphans.length > 0) {
    console.log(`Profiles on disk that no account can open: ${orphans.join(", ")}`);
    console.log(`  Grant one with: npm run user -- grant --username <name> --profile <slug>`);
  }
}

async function cmdAdd(argv: string[]): Promise<void> {
  const username = (flag(argv, "username") ?? "").trim().toLowerCase();
  if (!USERNAME_PATTERN.test(username)) {
    fail("--username is 2-32 characters: lowercase letters, digits, dot, dash, underscore.");
  }

  const file = await loadUsers();
  if (findUser(file, username)) fail(`"${username}" already exists.`);

  const displayName = (flag(argv, "name") ?? username).trim();
  const profiles = (flag(argv, "profile") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  for (const slug of profiles) {
    if (!profileDirs(slug)) fail(`"${slug}" is not a usable profile slug.`);
  }

  const first = file.users.length === 0;
  const admin = has(argv, "admin") || first;
  if (first) console.log("This is the first account, so it is an administrator.");

  const password = await readNewPassword();
  const now = new Date().toISOString();
  file.users.push({
    id: `usr_${randomBytes(8).toString("hex")}`,
    username,
    display_name: displayName,
    profiles,
    admin,
    password: await hashPassword(password),
    // Typed by the account holder at this prompt, so nobody else knows it and
    // there is nothing to force a change of. That is the difference between this
    // path and the admin screen, which sets a password somebody else chose.
    must_change_password: false,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  });
  await saveUsers(file);

  console.log(`\nCreated ${username}${admin ? " (administrator)" : ""}.`);
  console.log(`Profiles: ${profiles.join(", ") || "(none yet)"}`);
  if (profiles.length === 0) {
    console.log(
      `\nThey can sign in but will see nothing until a profile is granted:\n` +
        `  npm run user -- grant --username ${username} --profile <slug>\n` +
        `and if the profile does not exist yet, create it first:\n` +
        `  cd ../pipeline && npm run profile-new -- --slug <slug> --name "<Name>" --discipline "<field>"`,
    );
  }
}

async function cmdGrant(argv: string[], revoke: boolean): Promise<void> {
  const username = (flag(argv, "username") ?? "").trim().toLowerCase();
  const slug = (flag(argv, "profile") ?? "").trim();
  if (username === "" || slug === "") fail("--username and --profile are both required.");
  if (!profileDirs(slug)) fail(`"${slug}" is not a usable profile slug.`);

  const file = await loadUsers();
  const user = await requireUser(file, username);

  if (revoke) {
    user.profiles = user.profiles.filter((s) => s !== slug);
  } else {
    const exists = (await listProfiles()).some((p) => p.slug === slug);
    if (!exists) {
      // A grant for a directory that is not there is not refused, because the
      // order "make the account, then scaffold the profile" is a reasonable one.
      // It is called out so it is not discovered later as an empty dashboard.
      console.warn(`user: profiles/${slug} does not exist yet. Granting anyway.`);
    }
    if (!user.profiles.includes(slug)) user.profiles.push(slug);
  }
  await saveUsers(file);
  console.log(
    `${user.username}: ${user.profiles.join(", ") || "(no profiles)"}`,
  );
}

async function cmdPasswd(argv: string[]): Promise<void> {
  const username = (flag(argv, "username") ?? "").trim().toLowerCase();
  if (username === "") fail("--username is required.");
  const file = await loadUsers();
  const user = await requireUser(file, username);

  const password = await readNewPassword();
  user.password = await hashPassword(password);
  user.must_change_password = false;
  // Signs out every existing session for this account, because the change
  // timestamp is inside the session signature. That is the point of running this
  // command after a scare.
  user.password_changed_at = new Date().toISOString();
  await saveUsers(file);
  console.log(`Password changed for ${user.username}. Existing sessions are signed out.`);
}

/**
 * Put an email address on an account.
 *
 * Every account made through the registration page has one from the moment it
 * exists. An account made with `add`, or made before the field existed, has
 * none -- and the only symptom is that a password reset silently reaches
 * nobody, because `/auth/forgot` answers the same 200 either way so that it
 * cannot be asked whether an account exists.
 *
 * It sets the account address rather than the notification preference. Those
 * are two different things: turning digests off must not remove the only way
 * back into an account.
 */
async function cmdEmail(argv: string[]): Promise<void> {
  const username = (flag(argv, "username") ?? "").trim().toLowerCase();
  if (username === "") fail("--username is required.");
  const address = (flag(argv, "email") ?? "").trim();
  if (address === "") fail("--email is required. Pass the address a reset should go to.");
  // Enough to catch a typed mistake, and no more. A stricter pattern rejects
  // addresses that work, and the cost of that here is locking somebody out.
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) {
    fail(`That does not look like an email address: ${address}`);
  }

  const file = await loadUsers();
  const user = await requireUser(file, username);

  // `emailOwner`, so the rule that decides whether an address is taken exists
  // once. It is a credential now -- sign-in resolves an account by it -- and two
  // copies of that check are two chances for one of them to be wrong.
  const clash = emailOwner(file, address, user.id);
  // Refused rather than allowed, because the reset lookup takes the first match
  // and two accounts sharing an address would make which one it finds an
  // accident of file order.
  if (clash !== null) fail(`${clash.username} already uses that address.`);

  const had = user.email ?? "";
  user.email = address;
  await saveUsers(file);
  console.log(
    had === ""
      ? `${user.username} can now reset their password by email at ${address}.`
      : `${user.username}: ${had} -> ${address}.`,
  );
  // Said out loud because it is the difference between this working and not,
  // and it is set on the host rather than in the file this command edits.
  if (!mailConfigured()) {
    console.log(
      "  This host has no way to send mail yet, so a reset will still reach nobody.",
    );
  }
}
async function cmdRemove(argv: string[]): Promise<void> {
  const username = (flag(argv, "username") ?? "").trim().toLowerCase();
  if (username === "") fail("--username is required.");
  const file = await loadUsers();
  const user = await requireUser(file, username);

  if (user.admin && file.users.filter((u) => u.admin).length === 1) {
    fail("That is the only administrator. Promote somebody else first.");
  }

  const confirm = await prompt(`Type "${user.username}" to confirm removal: `, false);
  if (confirm.trim() !== user.username) fail("Not confirmed. Nothing changed.");

  file.users = file.users.filter((u) => u.id !== user.id);
  await saveUsers(file);
  console.log(`Removed ${user.username}.`);
  // Said explicitly, because "remove the account" and "delete their career
  // record" are different acts and only one of them just happened.
  console.log(
    `profiles/${user.profiles.join(", profiles/") || "(none)"} and their sync output are untouched.`,
  );
}

/**
 * Generate a single-use invitation link.
 *
 * Printed once and never again: only a SHA-256 of the token is stored, which is
 * the rule access tokens already follow. If it is lost, generate another — the
 * old one expires on its own.
 *
 * The base URL is asked for rather than guessed. This install answers at a
 * tailnet name from one machine and, once there is a tunnel in front of it, at a
 * public hostname; a link printed with the wrong one looks right and does not
 * work, which is the most annoying possible failure to hand somebody.
 */
async function cmdInvite(argv: string[]): Promise<void> {
  const slug = flag(argv, "profile");
  const profiles = slug === undefined ? [] : [slug];
  const days = Number(flag(argv, "days") ?? String(INVITE_DAYS));
  if (!Number.isFinite(days) || days <= 0 || days > 90) {
    throw new Error("--days must be between 1 and 90");
  }

  const base = (flag(argv, "url") ?? process.env.SEEKER_PUBLIC_URL ?? "").replace(/\/+$/, "");
  if (base === "") {
    throw new Error(
      "give the address they will open it at: --url https://seeker.example.com " +
        "(or set SEEKER_PUBLIC_URL). Asked for rather than guessed, because this install " +
        "answers on more than one address and a link with the wrong one looks fine.",
    );
  }

  if (slug !== undefined) {
    const onDisk = (await listProfiles()).map((p) => p.slug);
    if (!onDisk.includes(slug)) {
      throw new Error(
        `no profile directory called "${slug}". Scaffold it first with ` +
          `npm run profile-new -- --profile ${slug}, so the invite grants something that exists.`,
      );
    }
  }

  const file = await loadInvites();
  const { plain, record } = newInvite({ createdBy: "cli", profiles, days });
  file.invites.push(record);
  await saveInvites(file);

  console.log("");
  console.log(`  ${base}/#/join/${plain}`);
  console.log("");
  console.log(`Single use. Expires ${record.expires_at.slice(0, 10)}.`);
  console.log(
    `Grants: ${profiles.length > 0 ? profiles.join(", ") : "no profile yet - grant one afterwards"}`,
  );
  console.log("");
  console.log("Shown once. Only a hash is stored, so it cannot be printed again.");
  console.log("They choose their own username and password; you will not learn either.");
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0] ?? "";

  switch (command) {
    case "list":
      return cmdList();
    case "add":
      return cmdAdd(argv);
    case "grant":
      return cmdGrant(argv, false);
    case "revoke":
      return cmdGrant(argv, true);
    case "passwd":
      return cmdPasswd(argv);
    case "invite":
      await cmdInvite(argv.slice(1));
      break;
    case "email":
      return cmdEmail(argv);
    case "remove":
      return cmdRemove(argv);
    default:
      console.log(
        [
          "Manage Seeker accounts.",
          "",
          "  npm run user -- list",
          '  npm run user -- add    --username alex --name "Alex Example" --profile alex [--admin]',
          "  npm run user -- grant  --username alex --profile alex",
        "  npm run user -- email  --username alex --email alex@example.com",
          "  npm run user -- revoke --username alex --profile alex",
          "  npm run user -- passwd --username alex",
          "  npm run user -- remove --username alex",
          '  npm run user -- invite --profile alex --url https://seeker.example.com',
          "",
          "Passwords are always prompted for, never passed as a flag.",
          "An invite link is printed once and stored only as a hash.",
        ].join("\n"),
      );
      process.exit(command === "" ? 0 : 1);
  }
}

main().catch((err: unknown) => {
  console.error("user:", err instanceof Error ? err.message : err);
  process.exit(1);
});
