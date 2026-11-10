/**
 * The daytime apply cycle, checked as text.
 *
 * pi-skill-apply.sh runs once a morning and does everything: scoring, letters,
 * rendering, applying. Ads posted after it ran waited a day, a session that
 * died at noon stayed dead until the next morning, and a letter written in the
 * afternoon waited a night. scripts/pi-apply-cycle.sh is the cheap half on its
 * own -- session, liveness, documents, autopilot -- run several times a day.
 * The autopilot's lock, its daily cap read from the ledger and the fourteen-day
 * no-form memory are what make a repeated run safe; this test pins the order
 * the script relies on and the timer that drives it.
 *
 * Since 21 October 2026 the documents are prepared just in time: the
 * autopilot sends only documents written from the role's current research
 * (research/fresh.ts), and each cycle runs `score:ai --prepare`, which
 * researches, writes and reviews the few roles the autopilot would reach next
 * inside the daily ceiling. The letters-only pass and the separate review are
 * gone: a letter written without research is never sent.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "..");
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const script = read("scripts/pi-apply-cycle.sh");
const daily = read("scripts/pi-daily.sh");
const timer = read("deploy/seeker-apply-cycle.timer");
const service = read("deploy/seeker-apply-cycle.service");
const installer = read("deploy/install-timers.sh");

check("script has no CRLF (it is baked into the image)", !script.includes("\r"));
check("pi-daily.sh has no CRLF either", !daily.includes("\r"));
check("profiles come from profiles:owned, never a hardcoded slug", script.includes("profiles:owned"));
check("zero owned profiles is a failure, not a quiet run", /no owned profiles[\s\S]*exit 1/.test(script));

const at = (needle: string): number => {
  const i = script.indexOf(needle);
  if (i === -1) throw new Error(`FAIL: script lacks ${needle}`);
  return i;
};
check("heartbeat runs before any sign-in", at("--heartbeat") < at("--auto-code"));
check("sign-in happens under Xvfb, the way pi-skill-apply.sh does it", /Xvfb[\s\S]*--seek-login --auto-code/.test(script));
check("no letters-only pass in the cycle", !script.includes("--letters-only"));
check("no research step in the cycle", !/npm run --silent research\b/.test(script));
const scoreCalls = script.split("\n").filter((line) => line.includes("score:ai"));
// The cycle still never scores: its one score:ai call is the prepare step, and
// the only render is of stale, sendable resumes.
check(
  "every score:ai call is --prepare; scoring is the morning's job",
  scoreCalls.length > 0 && scoreCalls.every((line) => line.includes("--prepare")) && !script.includes("npm run --silent score "),
);
check("the prepare step is bounded in time", /REVIEW_MAX_MINUTES[^\n]*--prepare/.test(script));
const renderCalls = script.split("\n").filter((line) => line.includes("npm run --silent render"));
check("the only render is of stale, sendable resumes", renderCalls.length === 1 && renderCalls.every((line) => line.includes("--stale --sendable")));
check(
  "liveness, then prepare, then render, then the autopilot",
  at("npm run --silent liveness") < at("--prepare") && at("--prepare") < at("--stale --sendable") && at("--stale --sendable") < at("--autopilot"),
);
check("the mailbox is read before the prepare step", at("email-scan") < at("--prepare"));
// Final review A, finding 10 (22 October 2026): prepare ran before the SEEK
// session was checked, so with the session dead for days the cycle went on
// paying to prepare roles the autopilot could not send, a few dollars a day.
check("the SEEK session is checked before anything is prepared", at("--heartbeat") < at("--prepare"));
check(
  "and a session still dead after the sign-in skips the prepare step as well as the autopilot",
  at("session is still dead") < at("--prepare") && /session is still dead[\s\S]*?continue[\s\S]*?--prepare/.test(script),
);
check("the mailbox is read every cycle, and prep documents follow it", at("email-scan") < at("prep-docs"));

// The hand-send queue (W13, 9 November 2026). Its roles are hand-overs, which
// need no SEEK session, so it runs before the session check: finding 10's rule
// is about documents only the autopilot could send. And before the cycle's own
// prepare, so his five are written first under the day's ceiling.
check("the hand-send queue runs every cycle", at("npm run --silent hand-send-queue") > 0);
check("before the SEEK session is checked, which it does not need", at("npm run --silent hand-send-queue") < at("--heartbeat"));
check("and before the cycle's own prepare", at("npm run --silent hand-send-queue") < at("--prepare"));
check("a failed queue step does not stop the cycle", /hand-send-queue -- --profile "\$SLUG" \|\| say/.test(script));
// Not in the morning: that run already reaches its four-hour limit, and the
// 13:00 cycle prepares the queue the same day.
check("the morning run does not prepare the queue", daily.indexOf("hand-send-queue") === -1);

// The morning run prepares too, but only three: a prepared role takes about
// five minutes and the morning already reaches its four-hour limit. The four
// daytime cycles prepare the rest.
check("the morning prepares at most three", /step "prepare"[^\n]*--prepare --limit 3/.test(daily));
check("the morning has no research or review step left", !/step "research"/.test(daily) && !/step "review"/.test(daily));
check("the morning prepares after scoring and before it renders", daily.indexOf('step "score"') < daily.indexOf('step "prepare"') && daily.indexOf('step "prepare"') < daily.indexOf('step "render"'));

check(
  "the cycle steps aside while the morning run is going, before it does anything",
  /pi-nightly-all\.sh[\s\S]*?exit 0/.test(script) && at("pi-nightly-all.sh") < at("npm run --silent liveness"),
);
check(
  "a morning container older than seven hours does not hold the cycle back",
  /MORNING_AGE" -lt 420 \][\s\S]*?exit 0[\s\S]*?running anyway/.test(script),
);
check(
  "the autopilot's budget is what is left of the unit's two hours, never a fixed hour",
  /CYCLE_T0=\$\(date \+%s\)/.test(script) && /BUDGET=\$\(\( 110 - ELAPSED \)\)/.test(script) && /AUTOPILOT_MAX_MINUTES="\$BUDGET"/.test(script),
);
check("a dead session after sign-in skips the autopilot by name", /session is still dead[\s\S]*continue/.test(script));
check("one profile's failure never stops another's", script.includes("continue") && !/set -e/.test(script));

check("timer fires more than once a day", /OnCalendar=.*\d+\/\d+:/.test(timer) || (timer.match(/OnCalendar=/g) ?? []).length > 1);
check("timer is persistent so a missed window runs at boot", timer.includes("Persistent=true"));
check("service is a oneshot with a ceiling shorter than the gap between firings", /Type=oneshot/.test(service) && /TimeoutStartSec=2h/.test(service));
check("service runs the cycle script", service.includes("scripts/pi-apply-cycle.sh"));
check("installer enables the new unit", /UNITS="[^"]*seeker-apply-cycle[^"]*"/.test(installer));

// The cycle records itself. Without a report of its own the Today strip's
// "last run" stayed the morning's whatever the afternoon did, so a dead
// session at 19:10, a held lock, a crashed autopilot and four roles blocked on
// questions all read as the morning's sentence.
check("the cycle takes a UTC start time per profile before anything runs", at("CYCLE_STARTED=\"$(date -u") < at("npm run --silent liveness"));
check("it records under its own label, beside the nightly rather than over it", /--label "apply cycle"/.test(script));
check("a session still dead after sign-in is recorded as an abort, not left silent", /session is still dead[\s\S]*?report 2 "no live SEEK session[\s\S]*?continue/.test(script));
check("exit 0 from the autopilot is recorded", /0\) report 0 ;;/.test(script));
check("a session that died before the autopilot (exit 2) is recorded with its reason", /2\)[\s\S]*?report 2 "the SEEK session died/.test(script));
check("a held lock (exit 4) is recorded with its reason", /4\)[\s\S]*?report 4 "another autopilot run held the lock/.test(script));
check("any other exit is recorded with its status", /\*\)[\s\S]*?report "\$AP"/.test(script));
check("a report that cannot be written says so rather than failing the cycle", /could not record this cycle/.test(script));
