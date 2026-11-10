// What a digest may and may not contain.
//
// The rule from #28, and the one thing a notification can do that the dashboard
// cannot: **no status change is reachable from a digest**. A one-click "mark as
// rejected" in an email is a status change made by somebody who has not read the
// message, and the whole reason the dashboard shows the employer's own sentence
// beside the proposal is that somebody reads it first.
//
// That is an absence claim, so per docs/checks.md it needs a presence assertion
// beside it — otherwise a digest that failed to render at all would satisfy
// every line here.

import { planDigests, renderDigest, readNotifyPrefs, type StoredSignal } from "../src/digest.js";
import type { StoredUser } from "../src/auth.js";
import { deliver } from "../src/digest-send.js";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const user = (over: Partial<StoredUser> = {}): StoredUser =>
  ({
    id: "u1",
    username: "sam",
    display_name: "Sam",
    profiles: ["sam"],
    admin: false,
    password: { algo: "scrypt", salt: "s", hash: "h", n: 1, r: 1, p: 1, keylen: 1 },
    must_change_password: false,
    password_changed_at: "2026-01-01T00:00:00.000Z",
    tokens: [],
    created_at: "2026-01-01T00:00:00.000Z",
    ...over,
  }) as StoredUser;

const signal = (over: Partial<StoredSignal> = {}): StoredSignal => ({
  id: "s1",
  received_at: "2026-08-19 09:00+00:00",
  from: "Careers",
  subject: "Your application",
  kind: "interview-invitation",
  quote: "We would like to invite you to a first-round interview next week.",
  job_id: "some-role",
  match: "seek-tracking-link",
  company: "Aurora Systems",
  proposed_status: "Interviewing",
  ...over,
});

console.log("\nWhat a digest contains, and what it must never contain\n");

// --- the payload is the employer's own sentence ------------------------------
{
  const body = renderDigest(user(), [signal()], "http://seeker.local/");
  check(
    "the employer's own sentence appears verbatim",
    body.includes("We would like to invite you to a first-round interview next week."),
    body,
  );
  check("the employer is named", body.includes("Aurora Systems"), body);
  check("the kind is described in words, not as a status", body.includes("an interview invitation"), body);
  check(
    "the proposed status does NOT appear as an instruction",
    !body.includes("Interviewing"),
    "a proposal is for the dashboard, beside the full message",
  );
}

// --- no status change is reachable -------------------------------------------
{
  const body = renderDigest(
    user(),
    [signal(), signal({ id: "s2", kind: "rejection", quote: "we will not be progressing" })],
    "http://seeker.local/",
  );
  const links = [...body.matchAll(/https?:\/\/\S+/g)].map((m) => m[0]);
  check(
    "there is at least one link, so the assertions below are not vacuous",
    links.length > 0,
    JSON.stringify(links),
  );
  check(
    "and every link is the dashboard itself",
    links.every((l) => l.startsWith("http://seeker.local/")),
    JSON.stringify(links),
  );
  check(
    "no link carries a status, an action or a token",
    !/status|action|token|confirm|reject|archive|mark/i.test(links.join(" ")),
    JSON.stringify(links),
  );
  check(
    "and it says outright that nothing has been changed",
    body.includes("Nothing here has changed any status."),
    body,
  );
}

// --- a guessed match is labelled a guess -------------------------------------
{
  const strong = renderDigest(user(), [signal({ match: "seek-tracking-link" })], "http://x/");
  const weak = renderDigest(user(), [signal({ match: "employer-name" })], "http://x/");
  check(
    "a match by employer name is labelled a guess",
    weak.includes("which is a guess"),
    weak,
  );
  check(
    "and a tracking-link match is not, because it is a fact",
    !strong.includes("which is a guess"),
    strong,
  );
}

// --- ordering ----------------------------------------------------------------
{
  const body = renderDigest(
    user(),
    [
      signal({ id: "a", kind: "rejection", company: "Rejector", quote: "not progressing" }),
      signal({ id: "b", kind: "interview-invitation", company: "Inviter", quote: "come in" }),
    ],
    "http://x/",
  );
  check(
    "an invitation is listed above a rejection, whatever order they arrived in",
    body.indexOf("Inviter") < body.indexOf("Rejector"),
    body,
  );
}

// --- opt-in defaults ---------------------------------------------------------
{
  check("an account with no preferences is off", readNotifyPrefs(user()).signals === false);
  check("and has no address", readNotifyPrefs(user()).email === null);
  check(
    "a malformed preferences value is off rather than truthy",
    readNotifyPrefs(user({ notify: "yes please" } as Partial<StoredUser>)).signals === false,
  );
  check(
    "signals:true with no address still yields no address",
    readNotifyPrefs(user({ notify: { signals: true, email: null } } as Partial<StoredUser>)).email === null,
  );
}

// --- who gets one ------------------------------------------------------------
{
  const plan = await planDigests(
    [
      user({ id: "a", username: "off" }),
      user({ id: "b", username: "no-address", notify: { signals: true, email: null } } as Partial<StoredUser>),
      user({
        id: "c",
        username: "no-profiles",
        profiles: [],
        notify: { signals: true, email: "c@example.com" },
      } as Partial<StoredUser>),
    ],
    "http://x/",
    false,
  );
  check("nobody is sent a digest they did not ask for", plan.digests.length === 0);
  const reasons = plan.skipped.map((s) => s.reason).sort();
  check(
    "and each skip keeps its own reason rather than collapsing into one",
    JSON.stringify(reasons) === JSON.stringify(["no_address", "no_profiles", "not_opted_in"]),
    JSON.stringify(reasons),
  );
  check("the transport is reported as absent, not assumed", plan.transport === false);
}

// --- delivery ----------------------------------------------------------------
//
// The branch most likely to fire in practice, and the one nothing exercised: the
// transport has to exist inside the container the digest runs in, and the
// obvious value -- himalaya -- is in the pipeline image rather than this one.
{
  const digest = {
    username: "sam",
    to: "sam@example.com",
    subject: "1 new message about an application",
    body: "hello",
    signals: 1,
    profiles: ["sam"],
    newest: "2026-08-19 09:00+00:00",
  };

  const missing = await deliver(["definitely-not-a-real-command-xyz"], digest);
  check(
    "a transport that does not exist is reported by name",
    missing !== null && missing.includes("definitely-not-a-real-command-xyz"),
    String(missing),
  );
  check(
    "and as a configuration problem rather than a failed delivery",
    missing !== null && /does not exist in this container/.test(missing),
    String(missing),
  );
  check(
    "and it says outright that no high-water mark moved",
    missing !== null && /no high-water mark moved/.test(missing),
    String(missing),
  );

  // The presence half. Without it every assertion above is satisfied by a
  // deliver() that fails on everything, which is the shape being guarded against.
  const worked = await deliver([process.execPath, "-e", "process.stdin.resume()"], digest);
  check("a transport that runs and exits 0 reports success", worked === null, String(worked));

  const nonZero = await deliver([process.execPath, "-e", "process.exit(3)"], digest);
  check(
    "and a non-zero exit is reported with the code",
    nonZero !== null && nonZero.includes("3"),
    String(nonZero),
  );
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
