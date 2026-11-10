// The three read endpoints: outcomes, search and export.
//
// Each of them reads across a whole profile, which makes them the three most
// likely places for the isolation rule to break silently — a search that walked
// `sync/` itself, or an export that resolved its own slug, would look completely
// normal from the dashboard and would hand one person another person's record.
//
// So most of what is asserted here is what these endpoints must NOT do:
//
//   - reach a profile the account does not own
//   - put another profile, or any account file, inside an archive
//   - run at all while somebody is being impersonated
//   - print a rate over a cell too small to support one
//
// Run against the same scratch root as the other suites. It writes nothing.

import { mkdir, writeFile, readdir, readFile } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { freshCode, loadAdminTwoFactor, saveAdminTwoFactor } from "./smoke-two-factor.mjs";

const BASE = process.env.BASE ?? "http://127.0.0.1:4399";
const ROOT = process.env.SEEKER_ROOT ?? "";
// The checkout, not the data root. The documents and the dashboard source both
// live with the code rather than with the profiles.
const ROOT_REPO = join(import.meta.dirname, "..", "..");

let passed = 0;
let failed = 0;

function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function signIn(username, password, code) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(code === undefined ? { username, password } : { username, password, code }),
  });
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

/**
 * The administrator, signed in with two-step sign-in as every admin route now
 * requires. auth.smoke.mjs enrolled it through the real endpoints and left the
 * secret under SEEKER_ROOT; a code is taken from a step it has not spent.
 */
async function signInAdmin() {
  const state = loadAdminTwoFactor();
  check(
    "the administrator's two-step secret is here from the auth suite",
    state !== null,
    "run the suites through scripts/run-smoke.sh, which runs auth.smoke.mjs first",
  );
  if (state === null) return "";
  const { code, step } = await freshCode(state.secret, state.lastUsedStep);
  const cookie = await signIn("smoke_admin", "smoke-test-password-admin", code);
  saveAdminTwoFactor({ ...state, lastUsedStep: step });
  check("the administrator signs in with a code", cookie.includes("seeker_session"), cookie.slice(0, 40));
  return cookie;
}

async function call(path, cookie) {
  const res = await fetch(`${BASE}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
  const text = await res.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text.slice(0, 160);
    }
  }
  return { status: res.status, body };
}

/**
 * Entry names in a zip, read out of the central directory.
 *
 * Parsed rather than shelled out to `unzip`, which is not on every machine this
 * runs on. It reads the central directory from the end backwards, which is what
 * the format is designed for and what any real reader does.
 */
function zipEntryNames(buffer) {
  // End of central directory: signature 0x06054b50, within the last 64KB.
  let end = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66_000; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end === -1) return null;
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const names = [];
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) return null;
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    names.push(buffer.subarray(at + 46, at + 46 + nameLength).toString("utf8"));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

const run = async () => {
  console.log(`\nSeeker reads smoke test against ${BASE}\n`);

  if (ROOT === "") {
    console.log("  SEEKER_ROOT is not set; refusing to run against a real install.");
    process.exit(1);
  }

  // A document in each profile with a word unique to it, so "did this search
  // cross a profile boundary" has an unambiguous answer rather than resting on
  // two directories happening to differ.
  for (const [slug, word] of [
    ["smoke_one", "PANGOLIN"],
    ["smoke_two", "AARDVARK"],
  ]) {
    const dir = join(ROOT, "sync", slug, "resumes");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "smoke-doc.txt"), `A resume body mentioning ${word}.\n`, "utf8");
  }

  const a = await signIn("smoke_a", "smoke-test-password-a");
  const admin = await signInAdmin();

  // --- search ---------------------------------------------------------------
  const own = await call("/api/search?profile=smoke_one&q=PANGOLIN", a);
  check(
    "search finds a document in the profile the account owns",
    own.status === 200 && own.body?.matched >= 1,
    JSON.stringify(own.body).slice(0, 160),
  );
  check(
    "and reports how many documents it examined, not only what it found",
    typeof own.body?.examined === "number" && own.body.examined > 0,
    JSON.stringify(own.body?.examined),
  );

  const crossed = await call("/api/search?profile=smoke_one&q=AARDVARK", a);
  check(
    "search cannot see the other profile's documents",
    crossed.status === 200 && crossed.body?.matched === 0,
    JSON.stringify(crossed.body).slice(0, 160),
  );

  const forbidden = await call("/api/search?profile=smoke_two&q=AARDVARK", a);
  check(
    "and asking for a profile this account does not own is 404, not 403",
    forbidden.status === 404,
    `got ${forbidden.status}`,
  );

  const nothingAsked = await call("/api/search?profile=smoke_one", a);
  check(
    "an empty query is not answered as a search that found nothing",
    nothingAsked.status === 200 && nothingAsked.body?.examined === 0,
    JSON.stringify(nothingAsked.body).slice(0, 120),
  );

  // --- outcomes -------------------------------------------------------------
  const outcomes = await call("/api/outcomes?profile=smoke_one", a);
  check("outcomes answers", outcomes.status === 200, `got ${outcomes.status}`);
  check(
    "and states how small a cell has to be before it refuses a rate",
    typeof outcomes.body?.min_cell === "number" && outcomes.body.min_cell > 1,
    JSON.stringify(outcomes.body?.min_cell),
  );
  const cells = [
    ...(outcomes.body?.by_document ?? []),
    ...(outcomes.body?.by_letter ?? []),
    ...(outcomes.body?.by_board ?? []),
    ...(outcomes.body?.by_score ?? []).flatMap((g) => g.cells),
  ];
  check(
    "no cell under the threshold prints a rate",
    cells.every((c) => c.applications >= (outcomes.body?.min_cell ?? 0) || c.rate === null),
    JSON.stringify(cells.filter((c) => c.rate !== null && c.applications < 8)),
  );
  check(
    "and every cell carries its denominator",
    cells.every((c) => typeof c.applications === "number"),
    "",
  );

  const outcomesForbidden = await call("/api/outcomes?profile=smoke_two", a);
  check(
    "outcomes cannot be read for a profile this account does not own",
    outcomesForbidden.status === 404,
    `got ${outcomesForbidden.status}`,
  );

  // --- watched graduate programmes -------------------------------------------
  const programmes = await call("/api/programmes?profile=smoke_one", a);
  check(
    "the watched programmes answer for a profile the account owns",
    programmes.status === 200 && (programmes.body?.record === "never" || programmes.body?.record === "read"),
    `got ${programmes.status} ${JSON.stringify(programmes.body).slice(0, 120)}`,
  );
  const programmesForbidden = await call("/api/programmes?profile=smoke_two", a);
  check(
    "and cannot be read for a profile this account does not own",
    programmesForbidden.status === 404,
    `got ${programmesForbidden.status}`,
  );

  // --- the hand-send queue (W13, 9 November 2026) -------------------------
  const ownQueue = await call("/api/handovers/queue?profile=smoke_one", a);
  check(
    "the hand-send queue answers for this account's own profile",
    ownQueue.status === 200 && Array.isArray(ownQueue.body?.items),
    `got ${ownQueue.status} ${JSON.stringify(ownQueue.body).slice(0, 120)}`,
  );
  const theirQueue = await call("/api/handovers/queue?profile=smoke_two", a);
  check(
    "and cannot be read for a profile this account does not own: 404, not 403",
    theirQueue.status === 404,
    `got ${theirQueue.status}`,
  );
  const theirSkip = await fetch(`${BASE}/api/handovers/queue/acme-engineer-1/skip?profile=smoke_two`, {
    method: "POST",
    headers: { Cookie: a },
  });
  check(
    "nor can a role be marked \"not sending\" in another account's profile",
    theirSkip.status === 404 && (await theirSkip.json().catch(() => ({})))?.error === "no_such_profile",
    `got ${theirSkip.status}`,
  );

  // --- export ---------------------------------------------------------------
  const plan = await call("/api/export/plan?profile=smoke_one", a);
  check(
    "the export plan says how many files and how many bytes, before anything downloads",
    plan.status === 200 && typeof plan.body?.files === "number" && typeof plan.body?.bytes === "number",
    JSON.stringify(plan.body),
  );
  // The presence assertion beside the absence assertions below. Every "the
  // archive does not contain X" check is trivially true over an empty archive.
  check(
    "and there is something in it, so the checks below are checking something",
    (plan.body?.files ?? 0) > 0,
    JSON.stringify(plan.body),
  );

  const download = await fetch(`${BASE}/api/export?profile=smoke_one`, { headers: { Cookie: a } });
  const archive = Buffer.from(await download.arrayBuffer());
  check("the export downloads", download.status === 200, `got ${download.status}`);
  check(
    "as a zip, named for the profile and the day",
    (download.headers.get("content-type") ?? "").includes("zip") &&
      (download.headers.get("content-disposition") ?? "").includes("smoke_one"),
    `${download.headers.get("content-type")} ${download.headers.get("content-disposition")}`,
  );

  const names = zipEntryNames(archive);
  check("and it is a readable archive", Array.isArray(names) && names.length > 0, `${names}`);
  check(
    "with a README a person can read",
    (names ?? []).includes("README.md"),
    (names ?? []).slice(0, 10).join(", "),
  );
  check(
    "containing their own Source of Truth",
    (names ?? []).some((n) => n === "profile/USER.md"),
    (names ?? []).filter((n) => n.startsWith("profile/")).join(", "),
  );
  check(
    "and nothing about any account",
    !(names ?? []).some((n) => /users\.json|session-secret|sign-in-attempts/.test(n)),
    (names ?? []).filter((n) => /users|session|sign-in/.test(n)).join(", "),
  );
  check(
    "and no trace of the other profile",
    !(names ?? []).some((n) => n.includes("smoke_two")),
    (names ?? []).filter((n) => n.includes("smoke_two")).join(", "),
  );

  const exportForbidden = await fetch(`${BASE}/api/export?profile=smoke_two`, {
    headers: { Cookie: a },
  });
  check(
    "an account cannot export a profile it does not own",
    exportForbidden.status === 404,
    `got ${exportForbidden.status}`,
  );

  // --- impersonation --------------------------------------------------------
  const start = await fetch(`${BASE}/api/auth/impersonate`, {
    method: "POST",
    headers: { "content-type": "application/json", Cookie: admin },
    body: JSON.stringify({ username: "smoke_a" }),
  });
  const viewing = [admin, (start.headers.get("set-cookie") ?? "").split(";")[0]]
    .filter(Boolean)
    .join("; ");
  check("an administrator can start viewing as somebody", start.status === 200, `got ${start.status}`);

  const viewedSearch = await call("/api/search?profile=smoke_one&q=PANGOLIN", viewing);
  check(
    "viewing as them, search still works — it is what they can see",
    viewedSearch.status === 200,
    `got ${viewedSearch.status}`,
  );

  const viewedExport = await fetch(`${BASE}/api/export?profile=smoke_one`, {
    headers: { Cookie: viewing },
  });
  check(
    "but an export is refused while viewing as somebody else",
    viewedExport.status === 403,
    `got ${viewedExport.status}`,
  );
  const refusal = await viewedExport.json().catch(() => null);
  check(
    "and says it is their record to take rather than yours to fetch",
    typeof refusal?.detail === "string" && refusal.detail.includes("theirs to take"),
    JSON.stringify(refusal),
  );

  const viewedPlan = await fetch(`${BASE}/api/export/plan?profile=smoke_one`, {
    headers: { Cookie: viewing },
  });
  check(
    "including the plan, so the size of somebody's record is not readable either",
    viewedPlan.status === 403,
    `got ${viewedPlan.status}`,
  );

  await fetch(`${BASE}/api/auth/impersonate`, { method: "DELETE", headers: { Cookie: viewing } });

  // --- the stage timeline ---------------------------------------------------
  // Operator-owned, so what is asserted is that it stays that way: refused
  // wholesale when malformed rather than half-written, not readable across a
  // profile boundary, and read-only while somebody is being viewed.
  const put = async (cookie, slug, stages) =>
    fetch(`${BASE}/api/jobs/a-role/stages?profile=${slug}`, {
      method: "PUT",
      headers: { "content-type": "application/json", Cookie: cookie },
      body: JSON.stringify({ stages }),
    });

  const good = await put(a, "smoke_one", [
    { kind: "assessment-centre", on: "2026-09-30", expected: true, prepare: "STAR examples" },
  ]);
  check("a stage can be recorded", good.status === 200, `got ${good.status}`);

  const readBack = await call("/api/jobs/a-role/stages?profile=smoke_one", a);
  check(
    "and reads back",
    readBack.body?.stages?.length === 1 && readBack.body.stages[0].kind === "assessment-centre",
    JSON.stringify(readBack.body),
  );

  const badKind = await put(a, "smoke_one", [{ kind: "made-up", on: "2026-09-30" }]);
  check("an unknown stage kind is refused", badKind.status === 400, `got ${badKind.status}`);
  const badDate = await put(a, "smoke_one", [{ kind: "interview", on: "next tuesday" }]);
  check("and so is a date that is not a date", badDate.status === 400, `got ${badDate.status}`);

  const stillThere = await call("/api/jobs/a-role/stages?profile=smoke_one", a);
  check(
    "a refused write leaves the existing timeline alone",
    stillThere.body?.stages?.length === 1,
    JSON.stringify(stillThere.body),
  );

  const upcoming = await call("/api/upcoming?profile=smoke_one", a);
  check(
    "an expected stage appears in the diary",
    upcoming.status === 200 && (upcoming.body?.stages ?? []).length === 1,
    JSON.stringify(upcoming.body),
  );
  check(
    "and carries how far away it is, negative when it has passed",
    typeof upcoming.body?.stages?.[0]?.days_away === "number",
    JSON.stringify(upcoming.body?.stages?.[0]),
  );

  const past = await put(a, "smoke_one", [{ kind: "interview", on: "2020-01-01", expected: true }]);
  const stillListed = await call("/api/upcoming?profile=smoke_one", a);
  check(
    "a date that has passed is still listed rather than quietly dropped",
    past.status === 200 &&
      (stillListed.body?.stages ?? []).length === 1 &&
      stillListed.body.stages[0].days_away < 0,
    JSON.stringify(stillListed.body),
  );

  const crossProfile = await put(a, "smoke_two", [{ kind: "interview", on: "2026-09-30" }]);
  check(
    "a timeline cannot be written to a profile this account does not own",
    crossProfile.status === 404,
    `got ${crossProfile.status}`,
  );

  // --- a stage as a calendar file (9 November 2026) ------------------------
  const timed = await put(a, "smoke_one", [
    { kind: "interview", on: "2026-11-12", expected: true, time: "14:30", result: "pending" },
  ]);
  check("a stage with a time and a result can be recorded", timed.status === 200, `got ${timed.status}`);
  const ics = await fetch(`${BASE}/api/jobs/a-role/stages/0.ics?profile=smoke_one`, { headers: { Cookie: a } });
  const icsText = await ics.text();
  check(
    "its calendar file downloads, timed in Sydney",
    ics.status === 200 &&
      (ics.headers.get("content-type") ?? "").startsWith("text/calendar") &&
      icsText.includes("DTSTART;TZID=Australia/Sydney:20261112T143000"),
    `got ${ics.status} ${icsText.slice(0, 80)}`,
  );
  check("and carries no attendee", !/ATTENDEE|ORGANIZER/.test(icsText));
  const icsMissing = await fetch(`${BASE}/api/jobs/a-role/stages/5.ics?profile=smoke_one`, { headers: { Cookie: a } });
  check("a stage that is not there is 404", icsMissing.status === 404, `got ${icsMissing.status}`);
  const icsCross = await fetch(`${BASE}/api/jobs/a-role/stages/0.ics?profile=smoke_two`, { headers: { Cookie: a } });
  check("a calendar file cannot be read from a profile this account does not own", icsCross.status === 404, `got ${icsCross.status}`);

  // --- debriefs (9 November 2026) ------------------------------------------
  const putDebriefs = async (cookie, slug, entries) =>
    fetch(`${BASE}/api/jobs/a-role/debriefs?profile=${slug}`, {
      method: "PUT",
      headers: { "content-type": "application/json", Cookie: cookie },
      body: JSON.stringify({ entries }),
    });
  const debriefOk = await putDebriefs(a, "smoke_one", [{ kind: "interview", date: "2026-11-12", asked: "Why us?" }]);
  check("a debrief can be recorded", debriefOk.status === 200, `got ${debriefOk.status}`);
  const debriefBack = await call("/api/jobs/a-role/debriefs?profile=smoke_one", a);
  check("and reads back", debriefBack.body?.entries?.[0]?.asked === "Why us?", JSON.stringify(debriefBack.body));
  const debriefBad = await putDebriefs(a, "smoke_one", [{ kind: "phone", date: "2026-11-12" }]);
  check("a debrief of an unknown kind is refused", debriefBad.status === 400, `got ${debriefBad.status}`);
  const debriefCrossWrite = await putDebriefs(a, "smoke_two", [{ kind: "interview", date: "2026-11-12" }]);
  check("a debrief cannot be written to a profile this account does not own", debriefCrossWrite.status === 404, `got ${debriefCrossWrite.status}`);
  const debriefCrossRead = await call("/api/jobs/a-role/debriefs?profile=smoke_two", a);
  check("nor read from one", debriefCrossRead.status === 404, `got ${debriefCrossRead.status}`);
  await writeFile(join(ROOT, "sync", "smoke_one", "debriefs.json"), "{ not json", "utf8");
  const debriefBroken = await call("/api/jobs/a-role/debriefs?profile=smoke_one", a);
  check("a debriefs file that will not read is an error, not an empty list", debriefBroken.status === 500 && debriefBroken.body?.error === "debriefs_unreadable", JSON.stringify(debriefBroken.body));
  const debriefOver = await putDebriefs(a, "smoke_one", [{ kind: "interview", date: "2026-11-12" }]);
  check(
    "and is not written over",
    debriefOver.status === 500 && readFileSync(join(ROOT, "sync", "smoke_one", "debriefs.json"), "utf8") === "{ not json",
    `got ${debriefOver.status}`,
  );
  await writeFile(join(ROOT, "sync", "smoke_one", "debriefs.json"), "{}\n", "utf8");

  const cleared = await put(a, "smoke_one", []);
  check("a timeline can be cleared", cleared.status === 200, `got ${cleared.status}`);

  // --- notification preferences ---------------------------------------------
  // Opt-in, off by default, and the caller's own. The last one is the property
  // worth testing: whether somebody wants mail and at which address is a
  // personal detail that has nothing to do with administering profiles.
  const notifyDefault = await call("/api/notifications", a);
  check(
    "an account that has never chosen has notifications off",
    notifyDefault.status === 200 && notifyDefault.body?.signals === false,
    JSON.stringify(notifyDefault.body),
  );
  check(
    "and no address",
    notifyDefault.body?.email === null,
    JSON.stringify(notifyDefault.body),
  );
  check(
    "and the host says whether it could actually send, rather than implying it",
    typeof notifyDefault.body?.transport_configured === "boolean",
    JSON.stringify(notifyDefault.body),
  );

  const setNotify = async (cookie, payload) =>
    fetch(`${BASE}/api/notifications`, {
      method: "PUT",
      headers: { "content-type": "application/json", Cookie: cookie },
      body: JSON.stringify(payload),
    });

  const noAddress = await setNotify(a, { signals: true, email: "" });
  check(
    "turning notifications on with no address is refused",
    noAddress.status === 400,
    `got ${noAddress.status}`,
  );
  const badAddress = await setNotify(a, { signals: true, email: "not-an-address" });
  check(
    "and so is an address that is not one, because a nightly failure looks like a quiet mailbox",
    badAddress.status === 400,
    `got ${badAddress.status}`,
  );

  const stillOff = await call("/api/notifications", a);
  check(
    "a refused change leaves the preference alone",
    stillOff.body?.signals === false && stillOff.body?.email === null,
    JSON.stringify(stillOff.body),
  );

  const on = await setNotify(a, { signals: true, email: "smoke@example.com" });
  check("a valid opt-in is accepted", on.status === 200, `got ${on.status}`);
  const notifyReadBack = await call("/api/notifications", a);
  check(
    "and reads back",
    notifyReadBack.body?.signals === true && notifyReadBack.body?.email === "smoke@example.com",
    JSON.stringify(notifyReadBack.body),
  );

  // The one field a client must not be able to write. It records what was
  // delivered; accepting it here would let a client mark mail as sent that never
  // went, which is the single way this feature can silently stop working.
  await setNotify(a, {
    signals: true,
    email: "smoke@example.com",
    last_notified: "2099-01-01 00:00+00:00",
  });
  const afterForge = await call("/api/notifications", a);
  check(
    "a client cannot set the high-water mark of what has been sent",
    afterForge.body?.last_notified !== "2099-01-01 00:00+00:00",
    JSON.stringify(afterForge.body),
  );

  const off = await setNotify(a, { signals: false, email: "smoke@example.com" });
  check("and it can be turned off again", off.status === 200, `got ${off.status}`);

  // The administrator is a different account, and being an administrator grants
  // no view of somebody's address. "May manage accounts" is not "may read
  // everyone", and this is a personal detail rather than a profile one.
  const adminNotify = await call("/api/notifications", admin);
  check(
    "another account's preference is their own, not the one just set",
    adminNotify.status === 200 && adminNotify.body?.email === null,
    JSON.stringify(adminNotify.body),
  );

  // --- redeeming an invitation ----------------------------------------------
  // The signup path. Everything here is unauthenticated, because somebody
  // redeeming an invite has no account yet, so what is asserted is mostly what
  // it refuses.
  const INVITE = "seeker_inv_smoketestinvitetoken000000000";
  const inviteHash = createHash("sha256").update(INVITE).digest("hex");
  await writeFile(
    join(ROOT, "config", "invites.json"),
    JSON.stringify({
      version: 1,
      invites: [
        {
          id: "inv_smoke",
          hash: inviteHash,
          created_at: new Date().toISOString(),
          created_by: "smoke",
          expires_at: new Date(Date.now() + 86400000).toISOString(),
          profiles: ["smoke_one"],
        },
      ],
    }),
    "utf8",
  );

  const look = await call(`/api/auth/invite/${INVITE}`);
  check("a valid invite can be looked at with no session", look.status === 200, `got ${look.status}`);
  check(
    "and says what it grants",
    JSON.stringify(look.body?.profiles) === JSON.stringify(["smoke_one"]),
    JSON.stringify(look.body?.profiles),
  );
  check(
    "and carries the consent wording and its digest",
    typeof look.body?.consent?.text === "string" &&
      look.body.consent.text.length > 200 &&
      typeof look.body.consent.sha === "string",
    JSON.stringify(look.body?.consent?.sha),
  );

  // The three ways an invite fails must be indistinguishable from outside, or
  // the endpoint is an oracle: "already redeemed" confirms a token that existed.
  const bogus = await call("/api/auth/invite/seeker_inv_thisisnotarealtokenatall");
  check("an unknown invite is refused", bogus.status === 404, `got ${bogus.status}`);
  check(
    "with the same body a used one would give, so it is not an oracle",
    bogus.body?.error === "invite_not_usable",
    JSON.stringify(bogus.body),
  );

  const redeem = async (payload) =>
    fetch(`${BASE}/api/auth/invite/redeem`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

  const weak = await redeem({
    token: INVITE,
    username: "smoke_friend",
    password: "short",
    consent: false,
  });
  check("a weak password is refused", weak.status === 400, `got ${weak.status}`);

  const staleConsent = await redeem({
    token: INVITE,
    username: "smoke_friend",
    password: "a-long-enough-password",
    consent: true,
    consent_sha: "not-the-digest-they-were-shown",
  });
  check(
    "agreeing to wording this server does not hold is refused",
    staleConsent.status === 409,
    `got ${staleConsent.status}`,
  );

  const stillUnused = await call(`/api/auth/invite/${INVITE}`);
  check(
    "and a refused redemption does not consume the invite",
    stillUnused.status === 200,
    `got ${stillUnused.status}`,
  );

  const done = await redeem({
    token: INVITE,
    username: "smoke_friend",
    display_name: "Smoke Friend",
    password: "a-long-enough-password",
    notify_email: "friend@example.com",
    consent: true,
    consent_sha: look.body?.consent?.sha,
  });
  check("a valid redemption creates the account", done.status === 201, `got ${done.status}`);
  const created = await done.json().catch(() => ({}));
  check(
    "granting the profile the invite named",
    JSON.stringify(created.profiles) === JSON.stringify(["smoke_one"]),
    JSON.stringify(created),
  );
  check("and recording the mailbox consent", created.mailbox_consent === true, JSON.stringify(created));

  const friend = await signIn("smoke_friend", "a-long-enough-password");
  check("the new account can sign in with the password they chose", friend !== "", friend);

  const friendSession = await call("/api/auth/session", friend);
  check(
    "an invited account is NOT an administrator",
    friendSession.body?.user?.admin !== true,
    JSON.stringify(friendSession.body?.user),
  );
  check(
    "and is not forced to change a password nobody else set",
    friendSession.body?.user?.must_change_password !== true,
    JSON.stringify(friendSession.body?.user),
  );

  const friendOther = await call("/api/jobs?profile=smoke_two", friend);
  check(
    "and sees only the profile it was granted",
    friendOther.status === 404,
    `got ${friendOther.status}`,
  );

  const again = await redeem({
    token: INVITE,
    username: "smoke_friend_two",
    password: "a-long-enough-password",
    consent: false,
  });
  check("the invite is single use", again.status === 404, `got ${again.status}`);

  // --- receiving step 1 output from a worker elsewhere -----------------------
  //
  // POST /api/raw over real HTTP, with a real session, which is the half no unit
  // test reaches: pipeline/test/write-raw.test.mjs drives the script directly
  // and never crosses the route, the auth check or the spawn.
  //
  // The ordinary case is asserted first and the refusal second, in that order,
  // because "a snippet is refused" is satisfied completely by a route that
  // refuses everything -- and a worker whose every ad is rejected looks exactly
  // like a night with nothing advertised.
  // Built by repetition so the length is obvious rather than something to count
  // by eye. write-raw.ts refuses anything under 900 characters, and a fixture
  // that quietly fell under that floor failed this twice while it was written.
  const REAL_AD_PARAGRAPH =
    "We are hiring a software engineer for the platform team. You will work across " +
    "the API, the data pipelines and the internal tools the rest of the business " +
    "depends on, with real ownership of what you build. Take part in on-call, " +
    "review code, and help the graduates who joined this year.\n\n";
  const REAL_AD_BODY = `About the role\n\n${REAL_AD_PARAGRAPH.repeat(6)}`;

  const postRaw = async (ads, cookie) =>
    fetch(`${BASE}/api/raw?profile=smoke_one`, {
      method: "POST",
      headers: { "content-type": "application/json", Cookie: cookie },
      body: JSON.stringify({ ads }),
    });

  const goodAd = {
    id: "smoke-ingest-real-ad",
    source: "seek",
    job_title: "Software Engineer",
    company: "Smoke Co",
    url: "https://www.seek.com.au/job/999",
    body: REAL_AD_BODY,
  };

  const ingested = await postRaw([goodAd], a);
  const ingestBody = await ingested.json();
  check(
    "a worker can push a real ad and it is written",
    ingested.status === 200 && ingestBody.written === 1,
    `${ingested.status} ${JSON.stringify(ingestBody).slice(0, 200)}`,
  );
  check(
    "the reply reports refusals as an empty list rather than omitting the field",
    Array.isArray(ingestBody.reasons),
    JSON.stringify(ingestBody.reasons),
  );

  // The real 109-character Jora boilerplate out of danny's store: an agency
  // strapline where an advertisement should be. It was scored and tailored for.
  const snippet = await postRaw(
    [
      {
        ...goodAd,
        id: "smoke-ingest-snippet",
        body:
          "Our team of recruitment revolutionaries are on a mission to connect " +
          "exceptional people with great businesses.",
      },
    ],
    a,
  );
  const snippetBody = await snippet.json();
  check(
    "a snippet is refused with 422, not 500 and not 200",
    snippet.status === 422 && snippetBody.written === 0,
    `${snippet.status} ${JSON.stringify(snippetBody).slice(0, 200)}`,
  );
  check(
    "and the reason comes back verbatim so the worker can print it",
    (snippetBody.reasons ?? []).some((r) => /floor|snippet/i.test(r)),
    JSON.stringify(snippetBody.reasons),
  );

  // The isolation rule, at the newest write path. resolveDirs is the only thing
  // enforcing it and a route that resolved its own slug would look completely
  // normal from the dashboard.
  const intoTheirs = await fetch(`${BASE}/api/raw?profile=smoke_two`, {
    method: "POST",
    headers: { "content-type": "application/json", Cookie: a },
    body: JSON.stringify({ ads: [goodAd] }),
  });
  check(
    "one account cannot push ads into another account's profile",
    intoTheirs.status === 404,
    `got ${intoTheirs.status}`,
  );

  const noAds = await postRaw([], a);
  check("an empty batch is refused as a bad request", noAds.status === 400, `got ${noAds.status}`);

  // --- settings that belong to the whole installation ------------------------
  //
  // The API key and the judgement route are one per host, shared by everybody on
  // it. `adminAllowed` returns true whenever SEEKER_ADMIN_TOKEN is unset, which
  // is the ordinary state of every install -- so before this was fixed, any
  // signed-in account could replace the key everybody's mailbox scanning and
  // resume drafting runs on. The dashboard only DREW those cards for
  // administrators, which is presentation, not a check.
  //
  // The presence assertion first and in the same block, because "an ordinary
  // account is refused" is satisfied completely by an endpoint that refuses
  // everybody -- and an install where the administrator cannot set the key
  // either is a different bug with the same test result.
  const keyAsAdmin = await fetch(`${BASE}/api/settings/key`, {
    method: "PUT",
    headers: { "content-type": "application/json", Cookie: admin },
    body: JSON.stringify({ key: "sk-smoke-test-not-a-real-key" }),
  });
  check(
    "an administrator can set the installation's key",
    keyAsAdmin.status === 200,
    `got ${keyAsAdmin.status}`,
  );

  const keyAsThem = await fetch(`${BASE}/api/settings/key`, {
    method: "PUT",
    headers: { "content-type": "application/json", Cookie: a },
    body: JSON.stringify({ key: "sk-someone-elses-key" }),
  });
  check(
    "an ordinary account cannot set the installation's key",
    keyAsThem.status === 403,
    `got ${keyAsThem.status}`,
  );

  const clearAsThem = await fetch(`${BASE}/api/settings/key`, {
    method: "DELETE",
    headers: { Cookie: a },
  });
  check(
    "nor remove it",
    clearAsThem.status === 403,
    `got ${clearAsThem.status}`,
  );

  // Taken out again, so the suites after this one do not run with a key that
  // looks real and is not: a spawned step finding it would call a provider
  // with it. Also the other half of "nor remove it": somebody can.
  const clearAsAdmin = await fetch(`${BASE}/api/settings/key`, {
    method: "DELETE",
    headers: { Cookie: admin },
  });
  check("the administrator can remove the key again", clearAsAdmin.status === 200, `got ${clearAsAdmin.status}`);

  const modeAsThem = await fetch(`${BASE}/api/settings/model-access`, {
    method: "PUT",
    headers: { "content-type": "application/json", Cookie: a },
    body: JSON.stringify({ mode: "api-key" }),
  });
  check(
    "nor switch how the whole installation gets its judgement",
    modeAsThem.status === 403,
    `got ${modeAsThem.status}`,
  );

  // Their OWN settings stay theirs. Requiring an administrator here would mean
  // nobody could switch their own applying on, which is exactly the decision
  // that has to be theirs and nobody else's.
  const ownPolicy = await fetch(`${BASE}/api/settings/policy?profile=smoke_one`, {
    method: "PUT",
    headers: { "content-type": "application/json", Cookie: a },
    body: JSON.stringify({ minScore: 72 }),
  });
  check(
    "but an ordinary account can still change its own applying settings",
    ownPolicy.status === 200,
    `got ${ownPolicy.status}`,
  );

  // --- the shared submission ledger ------------------------------------------
  //
  // The only record that an application was actually sent, and the thing that
  // stops a second one going to the same employer. It became shareable so a
  // laptop can check what the server already sent before it applies -- so what
  // matters here is that sharing it cannot lose anything.
  //
  // The vacuous shape: "appending never loses an entry" is satisfied by an
  // endpoint that refuses every write. So the first assertion is that a write
  // lands, and every guarantee below is checked against a ledger known to have
  // something in it.
  const ledgerUrl = `${BASE}/api/submission-ledger?profile=smoke_one`;
  const postLedger = (entries, cookie = a) =>
    fetch(ledgerUrl, {
      method: "POST",
      headers: { "content-type": "application/json", Cookie: cookie },
      body: JSON.stringify({ entries }),
    });

  const entryOne = {
    id: "ledger-entry-one",
    company_key: "acme",
    title_key: "software-engineer",
    company: "Acme",
    title: "Software Engineer",
    board: "seek",
    job_id: "acme-software-engineer-1",
    submitted_at: "2026-08-20T01:00:00.000Z",
  };
  const entryTwo = { ...entryOne, id: "ledger-entry-two", submitted_at: "2026-08-21T01:00:00.000Z" };

  const empty = await (await fetch(ledgerUrl, { headers: { Cookie: a } })).json();
  check(
    "a profile that has never applied reads as an empty record, not an error",
    Array.isArray(empty.entries) && empty.entries.length === 0,
    JSON.stringify(empty).slice(0, 120),
  );

  const wrote = await postLedger([entryOne]);
  const wroteBody = await wrote.json();
  check("an entry can be recorded", wrote.status === 200 && wroteBody.added === 1, JSON.stringify(wroteBody));

  const afterOne = await (await fetch(ledgerUrl, { headers: { Cookie: a } })).json();
  check("and it reads back", afterOne.entries.length === 1, JSON.stringify(afterOne.entries).slice(0, 120));

  // The same entry again. A worker that crashed after sending re-pushes on its
  // next run, and that must not add the application twice.
  const repush = await (await postLedger([entryOne])).json();
  check(
    "pushing the same entry again adds nothing",
    repush.added === 0 && repush.total === 1,
    JSON.stringify(repush),
  );

  // A second machine writing must not erase the first one's entry. This is the
  // whole reason there is no replace: overwriting one host's copy with another's
  // "does not lose a file, it re-applies to an employer".
  const merged = await (await postLedger([entryTwo])).json();
  check("a second entry merges rather than replacing", merged.added === 1 && merged.total === 2, JSON.stringify(merged));

  const afterBoth = await (await fetch(ledgerUrl, { headers: { Cookie: a } })).json();
  check(
    "and both are still there",
    afterBoth.entries.length === 2 &&
      afterBoth.entries.some((e) => e.id === "ledger-entry-one") &&
      afterBoth.entries.some((e) => e.id === "ledger-entry-two"),
    JSON.stringify(afterBoth.entries.map((e) => e.id)),
  );

  // A push that carries an entry with a field the server does not model must not
  // drop it: this file is the record, and half a record is worse than none.
  await postLedger([{ ...entryOne, id: "ledger-entry-three", document: "resume.pdf", cover_letter: "yes" }]);
  const withExtras = await (await fetch(ledgerUrl, { headers: { Cookie: a } })).json();
  const three = withExtras.entries.find((e) => e.id === "ledger-entry-three");
  check(
    "fields the server does not model are carried across untouched",
    three?.document === "resume.pdf" && three?.cover_letter === "yes",
    JSON.stringify(three),
  );

  const noId = await postLedger([{ company: "Acme", submitted_at: "2026-08-22T01:00:00.000Z" }]);
  check("an entry with no id is refused, since it could never be deduplicated", noId.status === 422, `got ${noId.status}`);

  const theirs = await fetch(`${BASE}/api/submission-ledger?profile=smoke_two`, { headers: { Cookie: a } });
  check(
    "one account cannot read another's record of what they have applied for",
    theirs.status === 404,
    `got ${theirs.status}`,
  );

  // --- the record of approaches (W18, 9 November 2026) -----------------------
  //
  // Who was written to and who asked not to be: other people's addresses, in
  // the person's own record. Reached only through resolveDirs.
  const ownOutreach = await call("/api/outreach?profile=smoke_one", a);
  check(
    "an account reads its own notes to recruiters and follow-ups",
    ownOutreach.status === 200 && Array.isArray(ownOutreach.body?.notes) && Array.isArray(ownOutreach.body?.followups),
    `got ${ownOutreach.status} ${JSON.stringify(ownOutreach.body).slice(0, 120)}`,
  );
  const theirOutreach = await call("/api/outreach?profile=smoke_two", a);
  check("one account cannot read another's notes to recruiters", theirOutreach.status === 404, `got ${theirOutreach.status}`);
  for (const path of ["/api/outreach/sent", "/api/outreach/opt-out"]) {
    const res = await fetch(`${BASE}${path}?profile=smoke_two`, {
      method: "POST",
      headers: { Cookie: a, "content-type": "application/json" },
      body: JSON.stringify({ kind: "recruiter-note", job_id: "x", address: "someone@example.test" }),
    });
    check(`nor write to another's record of approaches through ${path}`, res.status === 404, `got ${res.status}`);
  }
  const notOffered = await fetch(`${BASE}/api/outreach/sent?profile=smoke_one`, {
    method: "POST",
    headers: { Cookie: a, "content-type": "application/json" },
    body: JSON.stringify({ kind: "recruiter-note", job_id: "no-such-role" }),
  });
  check("a note the page is not offering cannot be recorded as sent", notOffered.status === 400, `got ${notOffered.status}`);

  // Speculative letters (W18 part 3): the same record, the same door.
  const ownSpeculative = await call("/api/speculative?profile=smoke_one", a);
  check(
    "an account reads its own speculative letters",
    ownSpeculative.status === 200 && Array.isArray(ownSpeculative.body?.targets) && ownSpeculative.body?.state === "never",
    `got ${ownSpeculative.status} ${JSON.stringify(ownSpeculative.body).slice(0, 120)}`,
  );
  const theirSpeculative = await call("/api/speculative?profile=smoke_two", a);
  check("one account cannot read another's speculative letters", theirSpeculative.status === 404, `got ${theirSpeculative.status}`);
  for (const path of ["/api/speculative/sent", "/api/speculative/skip", "/api/speculative/opt-out"]) {
    const res = await fetch(`${BASE}${path}?profile=smoke_two`, {
      method: "POST",
      headers: { Cookie: a, "content-type": "application/json" },
      body: JSON.stringify({ employer_key: "acme" }),
    });
    check(`nor write to another's record through ${path}`, res.status === 404, `got ${res.status}`);
  }
  const specNotOffered = await fetch(`${BASE}/api/speculative/sent?profile=smoke_one`, {
    method: "POST",
    headers: { Cookie: a, "content-type": "application/json" },
    body: JSON.stringify({ employer_key: "no-such-employer" }),
  });
  check("a speculative letter the page is not offering cannot be recorded as sent", specNotOffered.status === 400, `got ${specNotOffered.status}`);

  // There is no delete and none may be added. Asserted rather than assumed,
  // because it is the guarantee everything above rests on.
  const deleted = await fetch(ledgerUrl, { method: "DELETE", headers: { Cookie: a } });
  check("there is no way to delete from it", deleted.status === 404 || deleted.status === 405, `got ${deleted.status}`);

  // --- running the whole search, not a third of it --------------------------
  //
  // Until this existed the only button in the dashboard ran a SEEK sweep and
  // stopped, so a new account got raw ads on one tab and an empty Roles tab
  // forever -- a screen that looks like a quiet job market and is actually a
  // pipeline that stopped a third of the way through.
  const runState = await (await fetch(`${BASE}/api/run?profile=smoke_one`, { headers: { Cookie: a } })).json();
  check(
    "the server offers a whole-search sequence, not only single steps",
    Array.isArray(runState.sequences) && runState.sequences.some((s) => s.id === "find_jobs"),
    JSON.stringify(runState.sequences),
  );
  // The presence assertion beside it: the steps it is made of are real steps
  // this server runs, so the sequence cannot be a name pointing at nothing.
  check(
    "and the steps it is built from are ones the server actually runs",
    ["scrape_seek", "prefilter", "dedupe", "score"].every((id) =>
      runState.steps.some((s) => s.id === id),
    ),
    JSON.stringify(runState.steps.map((s) => s.id)),
  );
  check(
    "nothing that applies to a job is offered as a sequence",
    !JSON.stringify(runState.sequences).match(/apply|autopilot|submit/i),
    JSON.stringify(runState.sequences),
  );

  const badSequence = await fetch(`${BASE}/api/run/sequence/delete_everything?profile=smoke_one`, {
    method: "POST",
    headers: { "content-type": "application/json", Cookie: a },
  });
  check("an unknown sequence is refused", badSequence.status === 404, `got ${badSequence.status}`);

  const theirSequence = await fetch(`${BASE}/api/run/sequence/find_jobs?profile=smoke_two`, {
    method: "POST",
    headers: { "content-type": "application/json", Cookie: a },
  });
  check(
    "and one account cannot start a search on another account's profile",
    theirSequence.status === 404,
    `got ${theirSequence.status}`,
  );
  // The sequence the empty board offers when ads are already on disk.
  //
  // Its name is a bare string passed from a button, and an unknown sequence is
  // answered 404 -- the same answer asserted twice just above. So a misspelling
  // on the button is indistinguishable from the refusals this file already
  // checks, and the only symptom is a control that does nothing.
  check(
    "the sequence the board offers for already-found ads exists under that exact name",
    runState.sequences.some((s) => s.id === "score_found"),
    JSON.stringify(runState.sequences.map((s) => s.id)),
  );
  // The screen says it "does not go looking again", which is a claim about what
  // this sequence contains and has to stay true of it.
  const scoreFound = runState.sequences.find((s) => s.id === "score_found");
  check(
    "and it contains no board sweep, which is what the screen promises",
    Array.isArray(scoreFound?.steps) &&
      scoreFound.steps.length > 0 &&
      !scoreFound.steps.some((id) => /scrape|jora|workforce|employers/i.test(id)),
    JSON.stringify(scoreFound?.steps),
  );
  // The presence assertion for the two 404s above: a valid sequence on your own
  // profile is ACCEPTED. Without this, a server that refused every sequence
  // would pass both refusal checks perfectly.
  const mineSequence = await fetch(`${BASE}/api/run/sequence/score_found?profile=smoke_one`, {
    method: "POST",
    headers: { "content-type": "application/json", Cookie: a },
  });
  check(
    "and starting it on your own profile is accepted, so the refusals above mean something",
    mineSequence.status < 400,
    `got ${mineSequence.status}`,
  );

  // --- the greeting does not assert a fact it never looked up ---------------
  //
  // The first-run overlay said flatly "Right now your record is a blank form".
  // It is shown to anybody who has not dismissed it, and it looked at nothing:
  // an account with 127 entries in its profile was told its record was blank,
  // on top of a board that was showing those entries scored.
  const firstRun = readFileSync(
    new URL("../../dashboard/src/components/FirstRun.tsx", import.meta.url),
    "utf8",
  );
  const blankAt = firstRun.indexOf("your record is a blank form");
  // The denominator. If the sentence is gone this check has nothing to guard,
  // and "it is not asserted unconditionally" would be satisfied by deleting it
  // -- which is not the fix, because for a genuinely new account it is true and
  // is the most useful thing on the screen.
  check(
    "the greeting still tells a new account its record is empty",
    blankAt !== -1,
    "the sentence is gone entirely",
  );
  check(
    "and only says it after checking how many entries the record actually has",
    blankAt !== -1 && firstRun.slice(Math.max(0, blankAt - 400), blankAt).includes("blocksAvailable === 0"),
    firstRun.slice(Math.max(0, blankAt - 200), blankAt).replace(/\s+/g, " ").slice(-160),
  );

  // --- nothing sends somebody off to ask a person ---------------------------
  //
  // The app opens on "Where is your dashboard?" and answered it with "whoever
  // invited you will have sent you the address" -- the product telling a new
  // person to go and ask, for a fact the download page is being served from.
  const shell = readFileSync(
    new URL("../../desktop/static/shell.html", import.meta.url),
    "utf8",
  );
  const dlView = readFileSync(
    new URL("../../dashboard/src/components/DownloadView.tsx", import.meta.url),
    "utf8",
  );
  // The presence assertion first: the app really does still ask for an address,
  // so the rest of this is about a question somebody is actually asked.
  check(
    "the app does ask where the dashboard is",
    /Where is your dashboard/i.test(shell),
    "the question is gone; this check needs rewriting rather than deleting",
  );
  check(
    "and does not answer it by telling them to ask whoever invited them",
    !/invited you will have sent you the address/i.test(shell),
    "the app still sends them off to ask a person",
  );
  check(
    "while the page they downloaded it from shows that address",
    /window\.location\.origin/.test(dlView) && /After you open it/i.test(dlView),
    "the download page does not surface its own origin",
  );

  // --- what the product promises about sending ------------------------------
  //
  // The download page said "It can apply" flatly. True of a SEEK role, driven
  // through a session the person signed in to themselves — and false of every
  // employer running their own board, which are the ones a newly registered
  // account is most likely to have added. Those forms carry a captcha, measured
  // on the live pages: Greenhouse serves GOOGLE_RECAPTCHA_INVISIBLE_KEY, Lever
  // serves hCaptcha. Nothing may submit one, so nothing may say it will.
  const dl = readFileSync(
    new URL("../../dashboard/src/components/DownloadView.tsx", import.meta.url),
    "utf8",
  );
  // Presence first: the page still describes applying. Deleting the claim is not
  // the fix — it is the most consequential thing the app does.
  check(
    "the download page still says the app can send applications",
    /can send applications/i.test(dl),
    "the claim is gone entirely",
  );
  check(
    "and says which board that is true of, rather than claiming it flatly",
    /can send applications on SEEK/i.test(dl),
    "the promise is unscoped, so it is false for every employer board",
  );
  check(
    "and says what happens everywhere else, so it is not a silent limit",
    /fills the form in and you send it/i.test(dl) && /human/i.test(dl),
    "nothing tells them they will be pressing send themselves",
  );

  // And no submitter was quietly built for a board whose form is behind one.
  const applyDir = new URL("../../pipeline/src/apply/", import.meta.url);
  const drivers = readdirSync(applyDir).filter((f) => /driver/i.test(f));
  check(
    "the only application driver is the one for the board that permits it",
    drivers.length === 1 && drivers[0] === "seek-driver.ts",
    JSON.stringify(drivers),
  );

  // --- the app cannot say "Ready" when applying is switched off -------------
  //
  // Two things stand between the app and an application being sent: a SEEK
  // session on that machine, and the standing policy on this server. The panel
  // read only the first, so a person whose policy is off — which every new
  // account's is, since it stays off until they type a phrase here — was told
  // "Ready", pressed Apply now and got nothing. Switched off and nothing
  // eligible looked identical.
  const shellTs = readFileSync(new URL("../../desktop/src/shell.ts", import.meta.url), "utf8");
  const mainTs = readFileSync(new URL("../../desktop/src/main.ts", import.meta.url), "utf8");
  // Presence first: the panel still reports readiness at all.
  check(
    "the app still tells somebody whether it is ready to apply",
    /applyState/.test(shellTs) && /Ready/.test(shellTs),
    "the readiness message is gone",
  );
  check(
    "and it asks whether applying is switched on, not only whether SEEK is signed in",
    /applyingOn/.test(shellTs) && /applyingOn/.test(mainTs),
    "the panel reads only the SEEK session",
  );
  // Unreachable is not off. Drawing it as off sends somebody to switch on
  // something already on, which is the same false claim pointing the other way.
  check(
    "and an unreachable server is not drawn as switched off",
    /applyingOn === false/.test(shellTs) && /applyingOn === null/.test(shellTs),
    "the two are collapsed, so a network fault reads as a setting",
  );
  // The switch itself must stay on the website, behind its typed phrase.
  check(
    "while the app offers no way to switch it on itself",
    !/enable_confirmation|applyPolicy\(|enabled: true/.test(shellTs + mainTs),
    "the app can turn applying on, which is a second authorisation",
  );

  // --- connecting Claude with a URL rather than a file -----------------------
  //
  // The old route was: download a .mjs, remember where you put it, and name an
  // absolute path in a config. This is the same protocol over HTTP, and the
  // property that matters is that it is a transport and not a permission —
  // every tool is forwarded back through this same API as a bearer token, so it
  // meets the ownership check like any other request.
  const rpc = async (bodyIn, headers = {}) =>
    (
      await fetch(`${BASE}/api/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(bodyIn),
      })
    ).json();

  const mcpTools = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  // The denominator: it really does offer tools. Every refusal asserted below
  // holds vacuously against a server that offers none.
  check(
    "the URL offers the same tools the file did",
    (mcpTools.result?.tools ?? []).length >= 10,
    JSON.stringify((mcpTools.result?.tools ?? []).length),
  );

  // A token that belongs to somebody, minted the way the AI page mints one.
  const madeToken = await (
    await fetch(`${BASE}/api/auth/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", Cookie: a },
      body: JSON.stringify({ name: "mcp smoke" }),
    })
  ).json();

  const mine = await rpc(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "seeker_source_of_truth", arguments: { profile: "smoke_one" } },
    },
    { "x-api-key": madeToken.token },
  );
  check(
    "a token reaches its own profile through it",
    mine.result?.isError === false,
    JSON.stringify(mine).slice(0, 200),
  );

  // The one that matters. Isolation lives in resolveDirs, and this is another
  // door onto it — a door that answered differently would be a hole with no
  // other symptom, because the dashboard would still look right.
  const notMine = await rpc(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "seeker_source_of_truth", arguments: { profile: "smoke_two" } },
    },
    { "x-api-key": madeToken.token },
  );
  check(
    "and cannot reach a profile its account does not own",
    notMine.result?.isError === true,
    JSON.stringify(notMine).slice(0, 200),
  );
  // 404 rather than 403, for the reason CLAUDE.md gives: a 403 confirms it
  // exists.
  check(
    "and does not confirm that the other profile exists",
    !/forbidden|403/i.test(JSON.stringify(notMine)),
    JSON.stringify(notMine).slice(0, 200),
  );

  const anonymous = await rpc({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "seeker_profiles", arguments: {} },
  });
  check(
    "while no token at all is refused in words a model can act on",
    anonymous.result?.isError === true && /x-api-key/i.test(JSON.stringify(anonymous)),
    JSON.stringify(anonymous).slice(0, 200),
  );

  // --- the setup guide names controls that have to exist --------------------
  //
  // The guide is the screen a new account is sent to, and it tells people which
  // button to press. It said "There is a Look for jobs button on the Jobs page";
  // the button says "Find jobs for me". Somebody who cannot find the control
  // they were sent to press has no way to tell a renamed button from a feature
  // that is missing, and nothing here compared the two.
  const setupRes = await fetch(`${BASE}/api/setup?profile=smoke_one`, { headers: { Cookie: a } });
  const setupBody = await setupRes.json();
  const setupText = JSON.stringify(setupBody);
  check(
    "the setup guide answers for a real profile",
    setupRes.status === 200 && Array.isArray(setupBody.steps) && setupBody.steps.length > 0,
    `status ${setupRes.status}`,
  );

  // Every "<Name> button" the guide mentions, read out of the SERVED text rather
  // than the source, so a build shipping different words is caught too.
  const named = [...setupText.matchAll(/([A-Z][A-Za-z0-9]*(?: [a-z0-9]+){0,4}) button/g)].map(
    (m) => m[1],
  );
  // The denominator. A regex matching nothing would satisfy the line below by
  // having nothing to check -- the failure shape docs/checks.md names.
  check(
    "and it does name at least one button, so the check below has something to check",
    named.length > 0,
    JSON.stringify(named),
  );

  const dashSrc = (() => {
    const dir = new URL("../../dashboard/src/", import.meta.url);
    const out = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = new URL(e.name + (e.isDirectory() ? "/" : ""), d);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name)) out.push(readFileSync(p, "utf8"));
      }
    };
    walk(dir);
    return out.join(String.fromCharCode(10));
  })();

  // Matched as a WHOLE control name, not as a substring. The first version used
  // `includes`, and the wrong name it was written to catch -- "Look for jobs" --
  // passed, because a different button on a different tab is labelled "Look for
  // jobs now" and contains it. A check that a name appears SOMEWHERE cannot tell
  // a correct label from a prefix of an unrelated one, which is the whole thing
  // being checked.
  const controls = new Set(
    [
      ...dashSrc.matchAll(/label=\{?"([^"]{2,40})"/g),
      ...dashSrc.matchAll(/>\s*([A-Z][^<>{}\n]{1,40}?)\s*<\/(?:button|a)>/g),
    ].map((m) => m[1].trim()),
  );
  const missing = named.filter((label) => !controls.has(label));
  check(
    "and every button it tells somebody to press exists in the dashboard by that name",
    missing.length === 0,
    `not found: ${missing.join(", ")} — controls seen: ${[...controls].slice(0, 12).join(" | ")}`,
  );

  // --- the desktop installers ------------------------------------------------
  //
  // Open by design: the person reading the download page was just invited and
  // has no account. So the first thing asserted is that it answers WITHOUT a
  // cookie -- and the second is that opening it did not open anything else.
  const noBuildsYet = await fetch(`${BASE}/api/downloads`);
  const noBuildsBody = await noBuildsYet.json();
  check(
    "the download list answers without signing in",
    noBuildsYet.status === 200,
    `got ${noBuildsYet.status}`,
  );
  check(
    "an install with no installers answers an empty list, not an error",
    Array.isArray(noBuildsBody.builds) && noBuildsBody.builds.length === 0,
    JSON.stringify(noBuildsBody).slice(0, 160),
  );

  // Now put one there. The empty case above is satisfied by an endpoint that
  // always returns nothing, which would be a download page that never offers
  // anything and looks exactly like a site with no builds published.
  const dlDir = join(ROOT, "downloads");
  await mkdir(dlDir, { recursive: true });
  await writeFile(join(dlDir, "Seeker-Setup-0.1.0.exe"), "not really an installer", "utf8");
  await writeFile(join(dlDir, "notes.txt"), "should never be offered", "utf8");

  const listed = await (await fetch(`${BASE}/api/downloads`)).json();
  check(
    "an installer that is there is offered",
    listed.builds.length === 1 && listed.builds[0].platform === "win",
    JSON.stringify(listed.builds),
  );
  check(
    "and it carries a size, so the page can say how big it is",
    /\d/.test(String(listed.builds[0]?.size ?? "")),
    String(listed.builds[0]?.size),
  );
  check(
    "a file that is not an installer is not offered",
    !JSON.stringify(listed.builds).includes("notes.txt"),
    JSON.stringify(listed.builds),
  );

  const gotFile = await fetch(`${BASE}${listed.builds[0].url}`);
  check(
    "the installer itself downloads without signing in",
    gotFile.status === 200 && (await gotFile.text()).includes("not really an installer"),
    `got ${gotFile.status}`,
  );

  // The name is matched against the published listing rather than joined onto a
  // directory, so every one of these is the same miss.
  for (const attempt of [
    "notes.txt",
    "..%2f..%2fconfig%2fusers.json",
    "..%5c..%5cconfig%5cusers.json",
    "Seeker-Setup-0.1.0.exe.bak",
  ]) {
    const res = await fetch(`${BASE}/api/downloads/${attempt}`);
    check(`downloading "${attempt}" is refused`, res.status === 404, `got ${res.status}`);
  }

  // Opening the downloads path must not have opened its neighbours.
  const stillClosed = await fetch(`${BASE}/api/jobs?profile=smoke_one`);
  check(
    "opening downloads did not open the rest of the API",
    stillClosed.status === 401,
    `got ${stillClosed.status}`,
  );

  // --- the documentation, served from the checkout --------------------------
  // The person who most needs the getting-started guide has an account on this
  // machine and no checkout, so it is served here rather than linked to GitHub.
  //
  // Two assertions, and the second is the one that was missing while this was an
  // `express.static` mount: that the escape attempts fail, AND that the files
  // reachable without escaping are only the two intended. A traversal test on a
  // whole-directory mount passes perfectly while the directory itself is public,
  // which is what it did -- `docs/browser-automation.md` describes how the Pi
  // signs in unattended and was served to anyone who reached the port.
  const guide = await fetch(`${BASE}/docs/getting-started.md`);
  const guideText = await guide.text();
  check(
    "the getting-started guide is served without a checkout",
    guide.status === 200 && guideText.includes("Getting started with Seeker"),
    `got ${guide.status}, ${guideText.slice(0, 60)}`,
  );
  const example = await (await fetch(`${BASE}/docs/example-profile/USER.md`)).text();
  check(
    "and the worked example profile with it, saying plainly that it is fictional",
    example.includes("Sam Okonkwo does not exist"),
    example.slice(0, 80),
  );
  // Every /docs/ link the dashboard actually draws, resolved against the running
  // server. The allow-list is the right design and it has one failure mode: a
  // link added to a page while the filename is not added here, which 404s for
  // the person the document was written for and for nobody testing it. The
  // Dockerfile records the same bug in its packaging form -- docs/ was missing
  // from the image entirely, and every friend clicking "Read the guide first"
  // got a 404 while the browser suite passed, because it runs against a working
  // tree where docs/ is simply there.
  //
  // Read out of the dashboard source rather than listed here, so a link added
  // tomorrow is covered without anybody remembering this file exists.
  const dashboardSrc = join(ROOT_REPO, "dashboard", "src");
  const linked = new Set();
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name)) continue;
      const text = await readFile(full, "utf8");
      for (const m of text.matchAll(/href="(\/docs\/[^"]+)"/g)) linked.add(m[1]);
    }
  };
  try {
    await walk(dashboardSrc);
  } catch {
    // Left empty, and reported as such below rather than passing quietly.
  }
  check(
    "the dashboard does link to documents at all",
    linked.size > 0,
    "no /docs/ href found in dashboard/src — this check saw nothing",
  );
  for (const href of linked) {
    const res = await fetch(`${BASE}${href}`);
    check(`${href} is actually served`, res.status === 200, `got ${res.status}`);
  }

  for (const attempt of [
    "/docs/../server/src/index.ts",
    "/docs/%2e%2e/server/src/index.ts",
    "/docs/..%2fserver%2fsrc%2findex.ts",
  ]) {
    const escaped = await (await fetch(`${BASE}${attempt}`)).text();
    check(
      `${attempt} does not reach outside docs/`,
      !escaped.includes('from "express"') && !escaped.includes("require("),
      escaped.slice(0, 80),
    );
  }

  // Real files, in the same directory as the two that are published, that no
  // link points at. Each names something operational: the unattended sign-in and
  // the VNC flags, the driver contract and the ledger, and what the admin token
  // does and does not gate. Nothing stops a later document being added here, so
  // what is asserted is the rule rather than these three names -- a third public
  // document means editing PUBLIC_DOCS and this list together, deliberately.
  for (const unlisted of [
    "browser-automation.md",
    "auto-apply.md",
    "multi-user.md",
    "checks.md",
  ]) {
    const res = await fetch(`${BASE}/docs/${unlisted}`);
    check(
      `docs/${unlisted} is not published just for sitting in docs/`,
      res.status === 404,
      `got ${res.status}`,
    );
  }
  // And the denominator: a directory that answers 404 to everything would pass
  // every line above. The two published files returning 200 is asserted higher
  // up, so this states the pairing rather than repeating the fetch.
  check(
    "the two published documents did answer, so the 404s above mean something",
    guide.status === 200 && example.includes("Sam Okonkwo"),
    `guide ${guide.status}`,
  );

  // Whether this install can authorise an unattended application, reported to
  // the screen that offers to switch unattended applying on.
  //
  // The autopilot posts every authorisation back here as the one principal
  // allowed across profiles, and with no shared secret that post is refused.
  // That refusal is correct and completely silent: the run reads every form and
  // sends nothing, which is what a night with no eligible roles also looks like.
  // On the live install the secret was empty and the only place saying so was a
  // line printed at startup.
  const sess = await (await fetch(`${BASE}/api/auth/session`, { headers: { Cookie: a } })).json();
  // The presence assertion first. `service_token_configured === false` is also
  // what an error body gives you, since it has no such field at all -- so
  // without this the interesting line below passes against a 401.
  check(
    "the session payload is a real signed-in one, not an error body",
    sess.authenticated === true && sess.user !== null,
    JSON.stringify(sess).slice(0, 160),
  );
  check(
    "and it states whether this machine can authorise an application at all",
    typeof sess.service_token_configured === "boolean",
    JSON.stringify(sess.service_token_configured),
  );
  check(
    "and says so truthfully — this harness sets no shared secret",
    sess.service_token_configured === ((process.env.SEEKER_SERVICE_TOKEN ?? "").trim() !== ""),
    `env ${JSON.stringify(process.env.SEEKER_SERVICE_TOKEN ?? "")}, said ${String(sess.service_token_configured)}`,
  );

  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("reads smoke test crashed:", err);
  process.exit(1);
});
