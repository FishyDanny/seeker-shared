// Step 1k: the graduate programmes a person listed, read once a day, open or
// closed only from what the page says.
//
// What is asserted is what must not go wrong: a closed page with an "Apply
// now" button read as open; Taylor Fry's "Applications open in February each
// year" read as open; a page that would not load recorded as closed, or as a
// change; an eligibility sentence paraphrased; a page fetched twice in a day;
// an unreadable record read as empty. Nothing here touches the network:
// `FetchDeps` is injected and records every URL it was asked for.

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FetchDeps } from "../src/extract/guarded-fetch.js";
import {
  coerceProgrammes,
  dateIn,
  loadProgrammes,
  readPage,
  readWatchRecord,
  watchProgrammes,
  type ProgrammeEntry,
  type WatchRecord,
} from "../src/programme-watch.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

function throwsWith(fn: () => unknown, pattern: RegExp): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    return pattern.test(err instanceof Error ? err.message : String(err));
  }
}

async function rejectsWith(promise: Promise<unknown>, pattern: RegExp): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch (err) {
    return pattern.test(err instanceof Error ? err.message : String(err));
  }
}

// ---------------------------------------------------------------------------
console.log("\nThe list he writes\n");

{
  const good = coerceProgrammes(
    { programmes: [{ employer: "Taylor Fry", programme: "Graduate program", url: "https://www.taylorfry.com.au/graduate-program/", note: "from the notes" }] },
    "programmes.json",
  );
  check("a well-formed list is read", good.length === 1 && good[0]?.employer === "Taylor Fry" && good[0]?.note === "from the notes");
  check("an empty list is a list of nothing, not an error", coerceProgrammes({ programmes: [] }, "p").length === 0);
  check("a missing url names the entry", throwsWith(() => coerceProgrammes({ programmes: [{ employer: "A", programme: "B" }] }, "p"), /p\.programmes\[0\]\.url/));
  check("an entry that is not an object names its index", throwsWith(() => coerceProgrammes({ programmes: [{ employer: "A", programme: "B", url: "https://a.example/" }, "x"] }, "p"), /programmes\[1\] is not an object/));
  check("a URL that is not http is refused", throwsWith(() => coerceProgrammes({ programmes: [{ employer: "A", programme: "B", url: "file:///etc/passwd" }] }, "p"), /http or https/));
  check("a URL with credentials is refused", throwsWith(() => coerceProgrammes({ programmes: [{ employer: "A", programme: "B", url: "https://u:p@a.example/" }] }, "p"), /credentials/));
  check(
    "the same URL twice is refused",
    throwsWith(() => coerceProgrammes({ programmes: [{ employer: "A", programme: "B", url: "https://a.example/x" }, { employer: "C", programme: "D", url: "https://a.example/x" }] }, "p"), /listed twice/),
  );
  check("a misspelt field is refused, not ignored", throwsWith(() => coerceProgrammes({ programmes: [{ employer: "A", programme: "B", link: "https://a.example/" }] }, "p"), /unknown field "link"/));
  check("a top level that is not the shape is refused", throwsWith(() => coerceProgrammes([], "p"), /not an object/) && throwsWith(() => coerceProgrammes({ programmes: {} }, "p"), /must be an array/));

  // The template in docs/ is what he copies; it must be a list the step accepts,
  // and every URL in it must say it came from the research notes unchecked.
  const template = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "programmes-template.json");
  const listed = await loadProgrammes(template, "docs/programmes-template.json");
  check("docs/programmes-template.json is a list the step accepts", listed !== null && listed.length > 0, String(listed?.length));
  check("and every entry says its URL is from the research notes, not checked", (listed ?? []).every((p) => p.note === "URL from research notes, not checked"));

  const dir = await mkdtemp(join(tmpdir(), "seeker-programmes-"));
  check("an absent file is no programmes, said as null", (await loadProgrammes(join(dir, "programmes.json"), "p")) === null);
  await writeFile(join(dir, "bad.json"), "{ not json", "utf8");
  check("a file that will not parse is an error, not an empty list", await rejectsWith(loadProgrammes(join(dir, "bad.json"), "p"), /not valid JSON/));
}

// ---------------------------------------------------------------------------
console.log("\nOpen, closed or unknown, from the page's own words\n");

const OPEN_PAGE = `<html><body><nav><a href="/">Home</a></nav>
<h1>Graduate Program 2028</h1>
<p>Applications for our 2028 Graduate Program are now open.</p>
<p>Applications close at 11:59pm AEDT on Wednesday 10 March 2027.</p>
<p>You should be graduating within the next 12 to 18 months.</p>
<p>You must be an Australian citizen or permanent resident at the time of applying.</p>
<p>We welcome graduates with a degree in actuarial studies, mathematics or statistics.</p>
</body></html>`;

const CLOSED_PAGE = `<html><body><header><a class="btn" href="/jobs">Apply now</a></header>
<h1>Graduate Program</h1>
<p>Applications for the 2027 Graduate Program are now closed.</p>
<p>Applications open in February each year for one month.</p>
</body></html>`;

const SCHEDULE_ONLY = `<p>Applications open in February each year for one month.</p><p>Applicants should be graduating within the next 12 to 18 months.</p>`;
const REGISTER = `<h1>Graduate Program</h1><p>Register your interest for our 2028 program and we will tell you when it opens.</p>`;
const UNKNOWN_PAGE = `<h1>Careers</h1><p>Our people are our greatest asset.</p>`;
const YEARS = `<p>Applications for our 2027 intake have closed.</p><p>Applications for the 2028 Graduate Program are now open!</p>`;
const MIXED = `<p>Applications are now open.</p><p>Applications have closed.</p>`;
const APPLY_GRAD = `<h2>Graduate Data Analyst</h2><p>Join our graduate team.</p><a>Apply now</a>`;
const ASD = `<p>To be eligible you must have completed a bachelor degree within five years of starting the program.</p><p>You must be an Australian citizen.</p><p>A minimum credit average is required.</p>`;

{
  const open = readPage(OPEN_PAGE);
  check("a page that says applications are now open reads open", open.state === "open", JSON.stringify(open));
  check("and quotes the sentence that said so, word for word", open.quote === "Applications for our 2028 Graduate Program are now open.", String(open.quote));
  check("its closing date is read from the closing sentence", open.closes?.date === "2027-03-10", JSON.stringify(open.closes));
  check("and the closing sentence is quoted", open.closes?.quote === "Applications close at 11:59pm AEDT on Wednesday 10 March 2027.", JSON.stringify(open.closes));

  const closed = readPage(CLOSED_PAGE);
  check("a closed page with an Apply now button reads closed", closed.state === "closed", JSON.stringify(closed));
  check("quoting the closed sentence", closed.quote === "Applications for the 2027 Graduate Program are now closed.", String(closed.quote));

  const schedule = readPage(SCHEDULE_ONLY);
  check("Taylor Fry's 'open in February each year' is a schedule, not open", schedule.state === "unknown", JSON.stringify(schedule));

  check(
    "a navigation bar is not a sentence about applications",
    readPage(`<nav><a>Applications</a> <a>Apply now</a> <a>Open roles</a> <a>Our office is closed on public holidays</a></nav>`).state === "unknown",
    JSON.stringify(readPage(`<nav><a>Applications</a> <a>Apply now</a> <a>Open roles</a> <a>Our office is closed on public holidays</a></nav>`)),
  );
  check("'Applications to the 2027 program have closed' reads closed", readPage("<p>Applications to the 2027 program have closed.</p>").state === "closed");
  check("'are open to final-year students' is who, not when", readPage("<p>Our applications are open to final-year students.</p>").state === "unknown");
  check("'Applications open now!' as a banner reads open", readPage("<div>Applications open now!</div>").state === "open");

  const register = readPage(REGISTER);
  check("register your interest reads closed", register.state === "closed" && register.quote?.startsWith("Register your interest") === true, JSON.stringify(register));

  check("a page that says nothing about applications is unknown", readPage(UNKNOWN_PAGE).state === "unknown" && readPage(UNKNOWN_PAGE).quote === null);

  const years = readPage(YEARS);
  check("2028 open beats 2027 closed by the year each names", years.state === "open" && years.conflicting.length === 1, JSON.stringify(years));

  const mixed = readPage(MIXED);
  check("open and closed with no year to settle it is unknown, both quoted", mixed.state === "unknown" && mixed.quote !== null && mixed.conflicting.length === 1, JSON.stringify(mixed));

  const grad = readPage(APPLY_GRAD);
  check("Apply now beside graduate reads open when nothing else decided", grad.state === "open", JSON.stringify(grad));
}

// ---------------------------------------------------------------------------
console.log("\nWho may apply is quoted, never decided\n");

{
  const open = readPage(OPEN_PAGE);
  const quotes = open.eligibility.map((e) => e.quote);
  check("the graduation window is quoted word for word", quotes.includes("You should be graduating within the next 12 to 18 months."), JSON.stringify(quotes));
  check("and filed as about graduation", open.eligibility.some((e) => e.quote.includes("12 to 18 months") && e.about.includes("graduation")));
  check("the citizenship sentence is quoted", open.eligibility.some((e) => e.about.includes("citizenship") && e.quote.startsWith("You must be an Australian citizen")));
  check("the degree sentence is quoted", open.eligibility.some((e) => e.about.includes("degree") && e.quote.includes("actuarial studies")));
  const asd = readPage(ASD);
  check("ASD's five-year window is read as about graduation", asd.eligibility.some((e) => e.about.includes("graduation") && e.quote.includes("within five years")), JSON.stringify(asd.eligibility));
  check("and a credit average as about the degree", asd.eligibility.some((e) => e.about.includes("degree") && e.quote.includes("credit average")));
  check("a page with no such sentence has none", readPage(UNKNOWN_PAGE).eligibility.length === 0);
}

{
  check("'11 March 2026' is read", dateIn("Applications close 11 March 2026.")?.date === "2026-03-11");
  check("'March 11, 2026' is read", dateIn("closing March 11, 2026")?.date === "2026-03-11");
  check("'11/03/2026' is read day first", dateIn("closes 11/03/2026")?.date === "2026-03-11");
  check("a day and month with no year gives no date but is a date", dateIn("Applications close 11 March.")?.date === null);
  check("no date is null", dateIn("Applications close soon.") === null);
}

// ---------------------------------------------------------------------------
console.log("\nThe run: once a day, and a failure is not a change\n");

interface FakeWeb {
  deps: FetchDeps;
  requested: string[];
  pages: Map<string, { status: number; body: string; location?: string }>;
  address: string;
}

function fakeWeb(): FakeWeb {
  const web: FakeWeb = {
    requested: [],
    pages: new Map(),
    address: "93.184.216.34",
    deps: {
      lookup: async () => [{ address: web.address }],
      fetch: (async (input: string | URL | Request) => {
        const url = String(input);
        web.requested.push(url);
        const page = web.pages.get(url);
        if (page === undefined) return new Response("not found", { status: 404 });
        const headers = page.location === undefined ? undefined : { location: page.location };
        return new Response(page.body, { status: page.status, headers });
      }) as typeof fetch,
    },
  };
  return web;
}

const URL_A = "https://grads.example.com/program";
const PROGRAMMES: ProgrammeEntry[] = [{ employer: "Example Insurance", programme: "Actuarial graduate program", url: URL_A }];
const noPause = async (): Promise<void> => {};
const empty: WatchRecord = { updated_at: null, programmes: [] };
const DAY1 = new Date("2027-02-01T00:00:00Z"); // 11am in Sydney
const DAY1_LATER = new Date("2027-02-01T06:00:00Z");
const DAY2 = new Date("2027-02-02T00:00:00Z");
const DAY3 = new Date("2027-02-03T00:00:00Z");
const DAY4 = new Date("2027-02-04T00:00:00Z");

{
  const web = fakeWeb();
  web.pages.set("https://grads.example.com/robots.txt", { status: 404, body: "" });
  web.pages.set(URL_A, { status: 200, body: CLOSED_PAGE });

  const first = await watchProgrammes(PROGRAMMES, empty, DAY1, { fetchDeps: web.deps, pause: noPause });
  const a1 = first.record.programmes[0];
  check("a first read records the state", a1?.state === "closed" && a1.checked_at === DAY1.toISOString());
  check("and counts as a change, so it has a changed_at and one history line", a1?.changed_at === DAY1.toISOString() && a1.history.length === 1);
  check("robots.txt was read before the page", web.requested[0] === "https://grads.example.com/robots.txt" && web.requested[1] === URL_A, JSON.stringify(web.requested));

  const before = web.requested.length;
  const again = await watchProgrammes(PROGRAMMES, first.record, DAY1_LATER, { fetchDeps: web.deps, pause: noPause });
  check("a second run the same Sydney day fetches nothing", web.requested.length === before, JSON.stringify(web.requested.slice(before)));
  check("and keeps the reading", again.record.programmes[0]?.state === "closed" && again.counts.waited === 1);

  web.pages.set(URL_A, { status: 200, body: OPEN_PAGE });
  const second = await watchProgrammes(PROGRAMMES, again.record, DAY2, { fetchDeps: web.deps, pause: noPause });
  const a2 = second.record.programmes[0];
  check("the next day the page opened, and the record says so", a2?.state === "open" && a2.changed_at === DAY2.toISOString() && second.counts.opened === 1);
  check("with the opening sentence quoted", a2?.quote === "Applications for our 2028 Graduate Program are now open.");
  check("the history has both states, oldest first", a2?.history.map((h) => h.state).join(",") === "closed,open");

  web.pages.set(URL_A, { status: 503, body: "busy" });
  const third = await watchProgrammes(PROGRAMMES, second.record, DAY3, { fetchDeps: web.deps, pause: noPause });
  const a3 = third.record.programmes[0];
  check("a page that will not load records the reason", a3?.problem === "HTTP 503", String(a3?.problem));
  check("and keeps the state and sentence of the last good read, not closed", a3?.state === "open" && a3.quote === a2?.quote);
  check("and moves neither changed_at nor checked_at", a3?.changed_at === DAY2.toISOString() && a3.checked_at === DAY2.toISOString());
  check("but records the attempt", a3?.attempted_at === DAY3.toISOString() && third.counts.failed === 1);

  web.pages.set(URL_A, { status: 200, body: OPEN_PAGE });
  const fourth = await watchProgrammes(PROGRAMMES, third.record, DAY4, { fetchDeps: web.deps, pause: noPause });
  const a4 = fourth.record.programmes[0];
  check("recovering to the same state is not a new change", a4?.changed_at === DAY2.toISOString() && a4.problem === null && fourth.counts.changed === 0);

  const dropped = await watchProgrammes([], fourth.record, DAY4, { fetchDeps: web.deps, pause: noPause });
  check("a programme taken off the list is no longer in the record", dropped.record.programmes.length === 0);
}

{
  const web = fakeWeb();
  web.pages.set("https://grads.example.com/robots.txt", { status: 200, body: "User-agent: *\nDisallow: /program\n" });
  web.pages.set(URL_A, { status: 200, body: OPEN_PAGE });
  const run = await watchProgrammes(PROGRAMMES, empty, DAY1, { fetchDeps: web.deps, pause: noPause });
  const r = run.record.programmes[0];
  check("a robots.txt refusal is recorded as that reason", r?.problem?.startsWith("robots.txt disallows") === true, String(r?.problem));
  check("the page itself was never requested", !web.requested.includes(URL_A), JSON.stringify(web.requested));
  check("and the state is unknown because nothing was read, with no checked_at", r?.state === "unknown" && r.checked_at === null && r.changed_at === null);
}

{
  const web = fakeWeb();
  web.address = "10.0.0.5";
  web.pages.set(URL_A, { status: 200, body: OPEN_PAGE });
  const run = await watchProgrammes(PROGRAMMES, empty, DAY1, { fetchDeps: web.deps, pause: noPause });
  const r = run.record.programmes[0];
  check("a host that resolves to a private address is recorded as that", /private address/.test(r?.problem ?? ""), String(r?.problem));
  check("and nothing on it was requested", web.requested.length === 0, JSON.stringify(web.requested));
}

{
  const web = fakeWeb();
  const LANDED = "https://careers.example.org/graduates";
  web.pages.set("https://grads.example.com/robots.txt", { status: 404, body: "" });
  web.pages.set(URL_A, { status: 301, body: "", location: LANDED });
  web.pages.set("https://careers.example.org/robots.txt", { status: 200, body: "User-agent: *\nDisallow: /graduates\n" });
  web.pages.set(LANDED, { status: 200, body: OPEN_PAGE });
  const run = await watchProgrammes(PROGRAMMES, empty, DAY1, { fetchDeps: web.deps, pause: noPause });
  check("a redirect to a page its own robots.txt refuses is not read", /redirected to a page robots\.txt disallows/.test(run.record.programmes[0]?.problem ?? ""), String(run.record.programmes[0]?.problem));
}

{
  const web = fakeWeb();
  const pauses: number[] = [];
  web.pages.set("https://grads.example.com/robots.txt", { status: 404, body: "" });
  web.pages.set(URL_A, { status: 200, body: OPEN_PAGE });
  web.pages.set("https://grads.example.com/other", { status: 200, body: CLOSED_PAGE });
  const two: ProgrammeEntry[] = [...PROGRAMMES, { employer: "Other", programme: "Graduate", url: "https://grads.example.com/other" }];
  await watchProgrammes(two, empty, DAY1, { fetchDeps: web.deps, pause: async (ms) => { pauses.push(ms); } });
  check("it waits between programmes, and not before the first", pauses.length === 1 && (pauses[0] ?? 0) > 0, JSON.stringify(pauses));
}

// ---------------------------------------------------------------------------
console.log("\nThe record on disk\n");

{
  const dir = await mkdtemp(join(tmpdir(), "seeker-programme-record-"));
  const file = join(dir, "programme-watch.json");
  const none = await readWatchRecord(file);
  check("an absent record is empty", none.programmes.length === 0 && none.updated_at === null);
  await writeFile(file, "{ half a record", "utf8");
  check("a record that will not parse stops the run rather than reading as empty", await rejectsWith(readWatchRecord(file), /will not parse/));
  await writeFile(file, JSON.stringify({ programmes: [{ url: "https://a.example/" }] }), "utf8");
  check("a record with a broken entry is refused too", await rejectsWith(readWatchRecord(file), /no url, employer or programme|no valid state/));
}

{
  // The command end to end, over a scratch root, with the record corrupt: it
  // must exit non-zero and leave the file exactly as it was, before any fetch.
  const here = dirname(fileURLToPath(import.meta.url));
  const PIPELINE = join(here, "..");
  const root = await mkdtemp(join(tmpdir(), "seeker-programme-cli-"));
  await mkdir(join(root, "profiles", "t"), { recursive: true });
  await mkdir(join(root, "sync", "t"), { recursive: true });
  await writeFile(join(root, "profiles", "t", "search.json"), JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");

  const absent = spawnSync(process.execPath, ["--import", "tsx", join("src", "programme-watch.ts"), "--profile", "t"], {
    cwd: PIPELINE,
    env: { ...process.env, SEEKER_ROOT: root },
    encoding: "utf8",
  });
  check("with no programmes.json the step says skipped:, in one line, and exits 0", absent.status === 0 && /^skipped: no profiles\/t\/programmes\.json/m.test(absent.stdout), `exit ${String(absent.status)}: ${absent.stdout}${absent.stderr}`.slice(0, 300));

  await writeFile(join(root, "profiles", "t", "programmes.json"), JSON.stringify({ programmes: [{ employer: "A", programme: "B", url: "https://a.example/" }] }), "utf8");
  const record = join(root, "sync", "t", "programme-watch.json");
  await writeFile(record, "{ corrupt", "utf8");
  const corrupt = spawnSync(process.execPath, ["--import", "tsx", join("src", "programme-watch.ts"), "--profile", "t"], {
    cwd: PIPELINE,
    env: { ...process.env, SEEKER_ROOT: root },
    encoding: "utf8",
  });
  check("an unreadable record stops the run with a non-zero exit", corrupt.status !== 0 && /will not parse/.test(corrupt.stderr), `exit ${String(corrupt.status)}: ${corrupt.stderr}`.slice(0, 300));
  check("and the record is left exactly as it was", (await readFile(record, "utf8")) === "{ corrupt");
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
