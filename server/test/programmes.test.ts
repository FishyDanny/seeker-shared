// The watched graduate programmes, read for To do and the evening email.
//
// The record is written by pipeline/src/programme-watch.ts. These tests write
// it with that very function, over a fake web, so a change to what the step
// writes that this reader cannot read fails here rather than on the Pi.
//
// What must not go wrong: an unreadable record shown as an empty list; a
// programme that opened this week not first; a programme that opened listed
// in two evening emails, or in none; another account's programmes readable
// through the route.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-programmes-"));
process.env.SEEKER_ROOT = ROOT;
for (const slug of ["watcher", "nobody", "broken"]) {
  await mkdir(join(ROOT, "profiles", slug), { recursive: true });
  await mkdir(join(ROOT, "sync", slug), { recursive: true });
}
await mkdir(join(ROOT, "config"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { programmeWatchView, programmesOpenedForEmail, ProgrammeWatchUnreadable, readProgrammeWatch } = await import("../src/programmes.js");
const { watchProgrammes } = await import("../../pipeline/src/programme-watch.js");
type FetchDeps = import("../../pipeline/src/extract/guarded-fetch.js").FetchDeps;

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

const watcher = profileDirs("watcher");
const nobody = profileDirs("nobody");
const broken = profileDirs("broken");
if (!watcher || !nobody || !broken) throw new Error("fixture slugs did not resolve");

const OPEN_PAGE = `<h1>Graduate Program</h1><p>Applications for our 2028 Graduate Program are now open.</p>
<p>Applications close 10 March 2027.</p><p>You should be graduating within the next 12 to 18 months.</p>`;
const CLOSED_PAGE = `<p>Applications for the 2027 Graduate Program are now closed.</p>`;

const pages = new Map<string, string>([
  ["https://opens.example.com/grad", CLOSED_PAGE],
  ["https://shut.example.com/grad", CLOSED_PAGE],
]);
const deps: FetchDeps = {
  lookup: async () => [{ address: "93.184.216.34" }],
  fetch: (async (input: string | URL | Request) => {
    const body = pages.get(String(input));
    return body === undefined ? new Response("", { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch,
};
const LIST = [
  { employer: "Shut Co", programme: "Graduate program", url: "https://shut.example.com/grad" },
  { employer: "Opens Insurance", programme: "Actuarial graduate program", url: "https://opens.example.com/grad" },
];

const DAY1 = new Date("2027-02-01T00:00:00Z");
const DAY2 = new Date("2027-02-02T00:00:00Z");
const first = await watchProgrammes(LIST, { updated_at: null, programmes: [] }, DAY1, { fetchDeps: deps, pause: async () => {} });
pages.set("https://opens.example.com/grad", OPEN_PAGE);
const second = await watchProgrammes(LIST, first.record, DAY2, { fetchDeps: deps, pause: async () => {} });
await writeFile(join(watcher.syncRoot, "programme-watch.json"), JSON.stringify(second.record, null, 2));
await writeFile(join(ROOT, "profiles", "watcher", "programmes.json"), JSON.stringify({ programmes: LIST }));

// ---------------------------------------------------------------------------
console.log("\nThe page's list\n");
{
  const soon = new Date("2027-02-03T00:00:00Z");
  const view = await programmeWatchView(watcher, soon);
  check("the record the step wrote is read", view.record === "read" && view.programmes.length === 2, JSON.stringify(view).slice(0, 300));
  check("it knows the list exists", view.listed);
  const top = view.programmes[0];
  check("the programme that opened this week is first", top?.employer === "Opens Insurance" && top.opened_recently && view.opened_recently === 1, JSON.stringify(top));
  check("with the opening sentence, the close date and who may apply, as the page said them", top?.quote === "Applications for our 2028 Graduate Program are now open." && top.closes?.date === "2027-03-10" && top.eligibility.some((e) => e.quote === "You should be graduating within the next 12 to 18 months."));
  check("and its link", top?.link === "https://opens.example.com/grad");
  check("the closed one follows, with its state and checked date", view.programmes[1]?.state === "closed" && view.programmes[1]?.checked_at === DAY2.toISOString());

  const later = await programmeWatchView(watcher, new Date("2027-02-20T00:00:00Z"));
  check("after a week it is still open but no longer at the top as new", later.programmes[0]?.state === "open" && later.programmes[0]?.opened_recently === false && later.opened_recently === 0);

  const none = await programmeWatchView(nobody, soon);
  check("a profile with no record and no list says never and not listed", none.record === "never" && !none.listed && none.programmes.length === 0);

  await writeFile(join(broken.syncRoot, "programme-watch.json"), "{ half", "utf8");
  let threw = false;
  try {
    await programmeWatchView(broken, soon);
  } catch (err) {
    threw = err instanceof ProgrammeWatchUnreadable && /will not parse/.test(err.message);
  }
  check("a record that will not parse is an error, not an empty list", threw);
  check("and readProgrammeWatch says the same", await readProgrammeWatch(broken).then(() => false, (e: unknown) => e instanceof ProgrammeWatchUnreadable));

  const odd = profileDirs("nobody");
  if (odd === null) throw new Error("no dirs");
  await writeFile(join(odd.syncRoot, "programme-watch.json"), JSON.stringify({ programmes: [{ employer: "X", programme: "Y", state: "open", url: "javascript:alert(1)" }] }));
  const oddView = await programmeWatchView(odd, soon);
  check("a link that is not http or https is not handed to the page", oddView.programmes[0]?.link === null);
  await writeFile(join(odd.syncRoot, "programme-watch.json"), JSON.stringify({ programmes: [{ employer: "X", programme: "Y", state: "maybe" }] }));
  check("an entry with no valid state makes the record unreadable", await programmeWatchView(odd, soon).then(() => false, (e: unknown) => e instanceof ProgrammeWatchUnreadable));
}

// ---------------------------------------------------------------------------
console.log("\nThe evening email\n");
{
  const evening = new Date("2027-02-02T07:00:00Z"); // 6pm in Sydney, the day it opened
  const sinceYesterday = await programmesOpenedForEmail(watcher, "2027-02-01", evening);
  check("a programme that opened today is in today's email", sinceYesterday.count === 1 && sinceYesterday.lines.some((l) => l.includes("Opens Insurance")), JSON.stringify(sinceYesterday));
  check("with its sentence quoted", sinceYesterday.lines.some((l) => l.includes('"Applications for our 2028 Graduate Program are now open."')));
  check("and the graduation window quoted", sinceYesterday.lines.some((l) => l.includes("12 to 18 months")));
  check("and no link but the dashboard's", !sinceYesterday.lines.some((l) => /https?:\/\//.test(l)));
  check("the closed one is not listed", !sinceYesterday.lines.some((l) => l.includes("Shut Co")));

  const nextDay = await programmesOpenedForEmail(watcher, "2027-02-02", new Date("2027-02-03T07:00:00Z"));
  check("the next evening's email does not list it again", nextDay.count === 0 && nextDay.lines.length === 0, JSON.stringify(nextDay));

  await mkdir(join(ROOT, "sync", "late"), { recursive: true });
  const lateDirs = profileDirs("late");
  if (lateDirs === null) throw new Error("no dirs");
  await writeFile(
    join(lateDirs.syncRoot, "programme-watch.json"),
    JSON.stringify({ programmes: [{ employer: "Late Co", programme: "Graduate", url: "https://late.example.com/", state: "open", changed_at: "2027-02-02T08:30:00Z" }] }),
  );
  const late = await programmesOpenedForEmail(lateDirs, "2027-02-02", new Date("2027-02-03T07:00:00Z"));
  check("one that opened after 6pm on the last email's day is in the next email", late.count === 1, JSON.stringify(late));
  const early = await programmesOpenedForEmail(watcher, "2027-02-02", new Date("2027-02-03T07:00:00Z"));
  check("one that opened that morning is not", early.count === 0);

  const firstEver = await programmesOpenedForEmail(watcher, undefined, evening);
  check("a first email lists what opened in the last day", firstEver.count === 1);

  await mkdir(join(ROOT, "sync", "empty"), { recursive: true });
  const emptyDirs = profileDirs("empty");
  if (emptyDirs === null) throw new Error("no dirs");
  const noRecord = await programmesOpenedForEmail(emptyDirs, undefined, evening);
  check("no record is no lines, silently", noRecord.count === 0 && noRecord.lines.length === 0);

  const bad = await programmesOpenedForEmail(broken, undefined, evening);
  check("an unreadable record is a line in the email, not a throw", bad.count === 0 && bad.lines.length === 1 && /could not be read/.test(bad.lines[0] ?? ""));

  const { planEveningDigests } = await import("../src/evening-digest.js");
  type StoredUser = import("../src/auth.js").StoredUser;
  const danny = { id: "u-danny", username: "danny", display_name: "Danny", profiles: ["watcher"], notify: { signals: true, email: "danny@example.test", last_evening: "2027-02-01" } } as unknown as StoredUser;
  const plan = await planEveningDigests([danny], "https://seeker.example.test/", evening);
  const body = plan.digests[0]?.body ?? "";
  check("the evening email carries the section", /Graduate programmes that opened/.test(body) && body.includes("Opens Insurance"), body.slice(0, 600));
  check("and counts it as a thing today", /Seeker: 1 thing today|Seeker: \d+ things today/.test(plan.digests[0]?.subject ?? ""), plan.digests[0]?.subject ?? "");
}

// ---------------------------------------------------------------------------
console.log("\nThe route\n");
{
  // resolveDirs is the only place ownership is enforced, and it is not
  // exported, so the route is held to calling it first. The live 404 for
  // another account's profile is asserted in reads.smoke.mjs.
  const here = dirname(fileURLToPath(import.meta.url));
  const source = await readFile(join(here, "..", "src", "index.ts"), "utf8");
  const route = /app\.get\("\/api\/programmes",\s*async\s*\(req(?::\s*AuthedRequest)?,\s*res\)\s*=>\s*\{\s*([^\n]+)\n\s*([^\n]+)/.exec(source);
  check("GET /api/programmes exists", route !== null);
  check("and its first statement is resolveDirs, so an unowned profile is 404", route?.[1]?.trim() === "const dirs = await resolveDirs(req, res);" && route?.[2]?.trim() === "if (!dirs) return;", JSON.stringify(route?.slice(1)));
  check("the route is registered once", source.split('app.get("/api/programmes"').length === 2);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
