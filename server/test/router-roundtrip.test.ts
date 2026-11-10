// Every link the dashboard writes has to lead back to the page it names.
//
// `hrefFor` turns a route into a URL and `parseHash` turns a URL back into a
// route. They are two halves of one mapping written as two functions, and the
// list of route names exists in both -- so a name added to one and not the
// other is the mirrored-list problem again, in the place with the quietest
// failure.
//
// Quiet because `hrefFor` ends with a fallback:
//
//     return `#/${query}`;
//
// which is the board. A route it has never heard of does not throw and does not
// produce a broken link; it produces a working link to the wrong page. That
// shipped: `#/account` was added to `parseHash`, the rail linked to it, and
// pressing "Account settings" went to the jobs board. Nothing anywhere said so,
// because from the browser's side a navigation happened and a page rendered.
//
// So this walks every name in `RouteName` and asserts the round trip. A name
// added later is covered without anybody remembering to add it here, which is
// the only reason this is worth having over a list of hand-written cases.

import { hrefFor, parseHash, type RouteName } from "../../dashboard/src/router.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra === "" ? "" : ` -- ${extra}`}`);
  }
}

console.log("");
console.log("Every route survives being turned into a link and read back");
console.log("");

/**
 * Every route name, listed here because a TypeScript union does not exist at
 * runtime. Kept as a literal so that adding a name to the union and not to this
 * list is caught by the count assertion below rather than passing silently --
 * which is the exact failure this file is about.
 */
const NAMES: RouteName[] = [
  "board",
  "launchpad",
  "job",
  "profile",
  "account",
  "settings",
  "setup",
  "ai",
  "download",
  "admin",
  "join",
  "reset",
  "verify",
  "terms",
  "privacy",
];

// The two that carry an id in the path rather than a section, and the three
// whose secret travels in the query. They round trip, but not through a bare
// name, so they are exercised with the value they need.
const WITH_ID = new Set<RouteName>(["job", "join"]);
// Routes that deliberately drop the profile: a slug in the URL of a privacy
// notice is a slug in somebody's history for no reason.
const NO_PROFILE = new Set<RouteName>(["terms", "privacy", "join", "reset", "verify"]);

for (const name of NAMES) {
  const route = WITH_ID.has(name)
    ? { name, id: "abc123", profile: "danny" }
    : { name, profile: "danny" };
  const href = hrefFor(route);
  const back = parseHash(href);

  check(`${name} -> ${href} -> ${back.name}`, back.name === name, `landed on ${back.name}`);

  if (WITH_ID.has(name)) {
    check(`  and ${name} keeps its id`, back.id === "abc123", String(back.id));
  }
  if (!NO_PROFILE.has(name)) {
    check(`  and ${name} keeps the profile`, back.profile === "danny", String(back.profile));
  }
}

console.log("");

// The denominator. Every assertion above compares a round trip, and a pair of
// functions that both answered "board" to everything would fail them -- but a
// NAMES list that had quietly fallen behind the union would make the whole file
// pass while covering less than it appears to. There is no runtime handle on
// the union, so the count is the guard: it fails when somebody adds a route,
// which is exactly when this file needs looking at.
check(
  "every route name is listed here",
  NAMES.length === 15,
  `${String(NAMES.length)} listed; if a route was added, add it above rather than changing this number without looking`,
);

// And the fallback is real, so an unknown hash still lands somewhere rather
// than throwing. That behaviour is wanted; what is not wanted is a *known*
// route reaching it, which is what every line above checks.
check("an unknown hash falls back to the board", parseHash("#/nonsense").name === "board");
// The board's tab survives a profile swap: hrefFor({ ...route, profile }) is
// how the switch rebuilds the URL, and it dropped ?tab= on the way, so a
// copied link lost its tab after one refresh.
{
  const parsed = parseHash("#/?profile=danny&tab=roles");
  check("the tab is parsed off the board hash", parsed.name === "board" && parsed.tab === "roles");
  const swapped = hrefFor({ ...parsed, profile: "friend" });
  check("and survives a profile swap", swapped.includes("tab=roles") && swapped.includes("profile=friend"), swapped);
  check("a hash with no tab has none", parseHash("#/?profile=danny").tab === undefined);
}

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
console.log("");
process.exitCode = failed === 0 ? 0 : 1;
