// Which older scored roles are checked for closure on a run. See
// src/recheck-closed.ts: older than 30 days, untouched, not rolling intake, not
// checked in the last 10 days, best fit first, capped.

import type { Page } from "playwright";
import { checkOne } from "../src/liveness.js";
import { adForCheck, chooseNamedRechecks, chooseRechecks, MAX_NAMED, namedIds, ROLLING_INTAKE, type HeldVerdict, type RecheckCandidate } from "../src/recheck-closed.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

const NOW = Date.parse("2026-10-14T00:00:00Z");
const daysAgo = (n: number): string => new Date(NOW - n * 86_400_000).toISOString();
const role = (id: string, over: Partial<RecheckCandidate> = {}): RecheckCandidate => ({
  id,
  url: `https://www.seek.com.au/job/${id}`,
  job_title: "Analyst",
  company: "Acme",
  fitness_score: 50,
  found: daysAgo(40),
  status: "New Match",
  ...over,
});
const verdict = (live: boolean, checkedDaysAgo: number): HeldVerdict => ({
  live,
  reason: live ? "ad page still serving the listing" : "page says \"no longer advertised\"",
  checked_at: daysAgo(checkedDaysAgo),
  url: "https://www.seek.com.au/job/x",
  http_status: 200,
});

const roles = [
  role("young", { found: daysAgo(10) }),
  role("applied", { status: "Applied" }),
  role("closed"),
  role("recent-open"),
  role("stale-open"),
  role("rolling"),
  role("low", { fitness_score: 20 }),
  role("high", { fitness_score: 90 }),
  // An ad he pasted in: old, untouched and the best fit of all, so only the skip keeps it out.
  role("pasted", { fitness_score: 99, pasted: true, url: "http://127.0.0.1:8082/api/health" }),
];
const held: Record<string, HeldVerdict> = {
  closed: verdict(false, 20),
  "recent-open": verdict(true, 3),
  "stale-open": verdict(true, 11),
};
const plan = chooseRechecks(roles, held, (id) => id === "rolling", NOW, 10);
const ids = plan.chosen.map((r) => r.id);

check("a role found under 30 days ago is not checked", !ids.includes("young"));
check("a role the person acted on is not checked", !ids.includes("applied"));
check("a role already found closed is not checked again", !ids.includes("closed") && plan.alreadyClosed === 1);
check("a role found open in the last 10 days waits", !ids.includes("recent-open") && plan.inCooldown === 1);
check("a role found open more than 10 days ago is checked again", ids.includes("stale-open"));
check("a rolling intake is never checked", !ids.includes("rolling") && plan.rolling === 1);
check("the best fit is checked first", ids[0] === "high", ids.join(","));
check("the counts say how many untouched roles are old", plan.old === 6, String(plan.old));
check("a pasted ad is never checked, though it is old and the best fit", !ids.includes("pasted") && ids[0] === "high", ids.join(","));
check("and is counted as left alone, not as old", plan.pasted === 1, String(plan.pasted));
check(
  "the same role not pasted is checked first",
  chooseRechecks([role("same", { fitness_score: 99 }), role("high", { fitness_score: 90 })], {}, () => false, NOW, 10).chosen[0]?.id === "same",
);
check(
  "a pasted ad that was checked before, or marked closed, is still left alone",
  chooseRechecks([role("pasted", { pasted: true })], { pasted: verdict(false, 20) }, () => false, NOW, 10).pasted === 1,
);
check("a pasted ad the person has acted on is not counted", chooseRechecks([role("pasted", { pasted: true, status: "Applied" })], {}, () => false, NOW, 10).pasted === 0);

// A raw ad that is missing or will not parse says nothing of where the ad came
// from, and the job record keeps the pasted link as its url. Not knowing is not
// safe to open, so such a role is left alone and counted.
{
  const unreadable = role("no-raw", { rawUnreadable: true, fitness_score: 99 });
  const planned = chooseRechecks([unreadable, role("readable", { fitness_score: 50 })], {}, () => false, NOW, 10);
  check("a role whose raw ad cannot be read is never checked, whatever its fit", planned.chosen.map((r) => r.id).join() === "readable", planned.chosen.map((r) => r.id).join());
  check("and is counted as left alone, not as old", planned.noRawAd === 1 && planned.old === 1, JSON.stringify(planned));
  check("the same role with a readable raw ad is checked first", chooseRechecks([role("no-raw", { fitness_score: 99 }), role("readable", { fitness_score: 50 })], {}, () => false, NOW, 10).chosen[0]?.id === "no-raw");
  check("a role the person acted on is not counted either way", chooseRechecks([role("acted", { rawUnreadable: true, status: "Applied" })], {}, () => false, NOW, 10).noRawAd === 0);
}

// The ad handed to checkOne carries the pasted source, so checkOne's own guard
// is armed for this caller: it was not, which made "the last line" untrue here.
{
  const loaded: string[] = [];
  const page = {
    goto: async (url: string): Promise<{ status: () => number }> => {
      loaded.push(url);
      return { status: () => 200 };
    },
    evaluate: async (): Promise<string> => "A real job advertisement with plenty of readable text. ".repeat(10),
  } as unknown as Page;
  const pastedRole = role("pasted", { pasted: true, url: "http://127.0.0.1:8082/api/health" });
  check("a pasted role's ad carries its source", adForCheck(pastedRole).source === "pasted");
  check("a scraped role's ad carries none", adForCheck(role("scraped")).source === undefined);
  const verdict = await checkOne(page, adForCheck(pastedRole));
  check("so checkOne opens nothing for it, even if it were handed one", loaded.length === 0 && verdict.unchecked === true, loaded.join());
  await checkOne(page, adForCheck(role("scraped", { url: "https://careers.example/jobs/1" })));
  check("while a scraped role's ad is opened (the control)", loaded.join() === "https://careers.example/jobs/1", loaded.join());
}

const capped = chooseRechecks(roles, held, () => false, NOW, 2);
check("the cap leaves the rest for the next run", capped.chosen.length === 2 && capped.deferred === 2, JSON.stringify(capped));

check("rolling intake is read from the ad's own words", ROLLING_INTAKE.test("Applications will be reviewed on a rolling basis, so apply early."));
check("a talent pool is rolling", ROLLING_INTAKE.test("Join our talent pool for future opportunities"));
check("an ordinary closing date is not rolling", !ROLLING_INTAKE.test("Applications close 30 October 2026."));

// `--ids` (W13, 9 November 2026): the hand-send queue's roles, checked now,
// whatever their age or cooldown, and never one a page must not be opened for.
{
  const young = role("young-named", { found: daysAgo(2) });
  const justChecked = role("just-checked", { found: daysAgo(3) });
  const named = chooseNamedRechecks(
    [young, justChecked, role("named-closed"), role("named-applied", { status: "Applied" }), role("named-pasted", { pasted: true }), role("named-noraw", { rawUnreadable: true }), role("named-rolling")],
    ["young-named", "just-checked", "named-closed", "named-applied", "named-pasted", "named-noraw", "named-rolling", "named-missing"],
    { "just-checked": verdict(true, 1), "named-closed": verdict(false, 5) },
    (id) => id === "named-rolling",
  );
  check("a role found two days ago is checked when named", named.chosen.some((r) => r.id === "young-named"), JSON.stringify(named));
  check("so is one checked yesterday: the cooldown is waived", named.chosen.some((r) => r.id === "just-checked"));
  check("only those two are chosen", named.chosen.length === 2, named.chosen.map((r) => r.id).join());
  check("the sweep itself would check neither", chooseRechecks([young, justChecked], { "just-checked": verdict(true, 1) }, () => false, NOW, 10).chosen.length === 0);
  check("a role already found closed is not opened again, and is named", named.alreadyClosed.join() === "named-closed");
  check("nor one the person moved on", named.notNewMatch.join() === "named-applied");
  check("nor a pasted ad", named.pasted.join() === "named-pasted");
  check("nor one with no readable raw ad", named.noRawAd.join() === "named-noraw");
  check("nor a rolling intake", named.rolling.join() === "named-rolling");
  check("an id with no evaluation is named, not dropped", named.unknown.join() === "named-missing");

  check("no --ids is the nightly sweep", namedIds(["--limit", "3"]) === null);
  check("--ids splits, trims and de-duplicates", JSON.stringify(namedIds(["--ids", "a1, b2,a1"])) === JSON.stringify(["a1", "b2"]));
  const refused = (argv: string[]): boolean => {
    try {
      namedIds(argv);
      return false;
    } catch {
      return true;
    }
  };
  check(`more than ${String(MAX_NAMED)} ids is refused`, refused(["--ids", "a,b,c,d,e,f"]));
  check(`${String(MAX_NAMED)} is not`, !refused(["--ids", "a,b,c,d,e"]));
  check("an id that could leave the directory is refused", refused(["--ids", "../x"]));
  check("an empty list is refused", refused(["--ids", ","]) && refused(["--ids"]));
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
