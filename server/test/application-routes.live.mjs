// "Make my application", driven over HTTP against a real server.
//
//   cd server && node --import tsx test/application-routes.live.mjs
//
// application-routes.test.ts holds the pieces the routes stand on, and reads
// the route wiring as text, because index.ts starts a server on import. What
// that cannot show is what a client sees: the status and header of each
// refusal, the order they are made in, the file that is served and the files
// that are not, and a run that starts, prints, ends and is read back. So this
// starts the real server on a scratch install and calls it.
//
// ## Nothing here reaches a model
//
// The scratch install sets `judgementBy: claude-code`, so the server says a role
// that needs a score waits for the session and starts no run for it, and a role
// with no advertisement on disk is refused by `make-application` before it asks
// anything of a provider. The server is given a key that is not one, so the
// routes believe the host can research; nothing ever sends it. A request that
// would start a real run is only made for the role whose advertisement is
// missing.
//
// Fixtures are the smoke suite's (test/fixtures.ts): two profiles, owned by two
// accounts. It refuses to run over a real install, and so does this.

import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 4397);
const BASE = `http://127.0.0.1:${String(PORT)}`;
const SCRATCH = await mkdtemp(join(tmpdir(), "seeker-application-live-"));
const SYNC = join(SCRATCH, "sync", "smoke_one");

let passed = 0;
let failed = 0;
function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

const env = {
  ...process.env,
  SEEKER_ROOT: SCRATCH,
  PORT: String(PORT),
  // Present, so the host looks able to research; never sent anywhere.
  OPENAI_API_KEY: "sk-live-test-this-is-not-a-real-key-0000000000",
  SEEKER_FALLBACK_AI_URL: "",
  SEEKER_SERVICE_TOKEN: "",
  TZ: "Australia/Sydney",
};
for (const name of ["SEEKER_OPEN_REGISTRATION", "SEEKER_RUN_ORIGIN"]) delete env[name];

await mkdir(join(SCRATCH, "config"), { recursive: true });
await writeFile(join(SCRATCH, "config", "seeker.json"), JSON.stringify({ tailorThreshold: 60, coverLetterThreshold: 60, judgementBy: "claude-code" }));

const fixtures = spawnSync(process.execPath, ["--import", "tsx", "test/fixtures.ts", "up"], { cwd: SERVER_DIR, env, encoding: "utf8" });
if (fixtures.status !== 0) {
  console.error(fixtures.stdout + fixtures.stderr);
  process.exit(1);
}

function evaluation(id, over = {}) {
  return {
    id,
    job_title: "Graduate Data Analyst",
    company: `Company ${id}`,
    url: `https://employer.example/${id}`,
    date_found: "2026-10-20",
    fitness_score: 80,
    gap_analysis: "",
    talking_points: [],
    resume_path: `${id}.pdf`,
    status: "New Match",
    source_of_truth_blocks: ["block:work-a"],
    scored_by: "api-key:gpt-4.1",
    scraped_at: "2026-10-20T00:00:00.000Z",
    ...over,
  };
}
async function role(id, { raw = true, ...over } = {}) {
  await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify(evaluation(id, over)));
  if (raw) await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, source: "employer", job_title: "Graduate Data Analyst", company: `Company ${id}`, url: `https://employer.example/${id}`, body: "x".repeat(300) }));
}
await role("acme");
await role("noad", { raw: false });
await role("lowscore", { fitness_score: 30 });
await role("reserved", { restricted: { rule: "identity:test", evidence: "This role is open to graduates of one programme only." } });
// Scoring is left to the session on this install, so a role with only an estimate waits for it.
await role("estimate", { scored_by: "deterministic-lexical" });
// The ledger already records this one.
await role("sentrole");
await writeFile(
  join(SYNC, "submission-ledger.json"),
  JSON.stringify({
    version: 1,
    entries: [
      {
        id: "e-sent",
        company_key: "company sentrole",
        title_key: "graduate data analyst",
        company: "Company sentrole",
        title: "Graduate Data Analyst",
        board: "seek",
        job_id: "sentrole",
        submitted_at: new Date().toISOString(),
        authorised_by: "operator",
      },
    ],
  }),
);
// A pack record that will not read.
await mkdir(join(SYNC, "applications", "brokenpack"), { recursive: true });
await writeFile(join(SYNC, "applications", "brokenpack", "pack.json"), "{ not json");

// acme has a pack: two listed files, and two files on disk that the record does not list.
const packDir = join(SYNC, "applications", "acme");
await mkdir(packDir, { recursive: true });
await writeFile(
  join(packDir, "pack.json"),
  JSON.stringify({
    id: "acme",
    company: "Company acme",
    role: "Graduate Data Analyst",
    made_at: new Date().toISOString(),
    made_by: "api-key:gpt-5.5",
    research_digest: null,
    apply_url: "https://employer.example/acme/apply",
    files: [
      { name: "JD.txt", kind: "jd", bytes: 12 },
      { name: "Application answers.md", kind: "answers", bytes: 9 },
    ],
  }),
);
await writeFile(join(packDir, "JD.txt"), "the ad text\n");
await writeFile(join(packDir, "Application answers.md"), "# answers\n");
await writeFile(join(packDir, "pending.json"), '{"mark":"not a document"}');
await writeFile(join(packDir, "unlisted.txt"), "not in the record");
await writeFile(join(SYNC, "jobs", "secret.json"), '{"private":"another file in this profile"}');

const { acquireModelRunLock } = await import("../src/model-run-lock.ts");

const server = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: SERVER_DIR, env, windowsHide: true });
let serverLog = "";
server.stdout.on("data", (c) => (serverLog += c.toString()));
server.stderr.on("data", (c) => (serverLog += c.toString()));

async function cleanup() {
  server.kill();
  await new Promise((r) => setTimeout(r, 300));
  await rm(SCRATCH, { recursive: true, force: true }).catch(() => undefined);
}
process.on("exit", () => server.kill());

try {
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
    if (i === 99) throw new Error(`the server did not start:\n${serverLog.slice(-1500)}`);
  }

  async function signIn(username, password) {
    const res = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    return (res.headers.get("set-cookie") ?? "").split(";")[0];
  }
  const cookieA = await signIn("smoke_a", "smoke-test-password-a");
  const cookieB = await signIn("smoke_b", "smoke-test-password-b");
  check("both accounts signed in", cookieA !== "" && cookieB !== "");

  async function call(method, path, { cookie = cookieA, body, headers = {} } = {}) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const raw = Buffer.from(await res.arrayBuffer());
    let json = null;
    try {
      json = JSON.parse(raw.toString("utf8"));
    } catch {
      // a file, not JSON
    }
    return { status: res.status, json, raw, headers: res.headers };
  }
  const P = "?profile=smoke_one";

  /** The state of a role once its run has ended, or null if it has not within thirty seconds. */
  async function waitFinished(id) {
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      const s = await call("GET", `/api/jobs/${id}/application${P}`);
      if (s.status === 200 && s.json?.running === false) return s.json;
    }
    return null;
  }

  console.log("\nWho may ask\n");
  {
    check("signed out, the state is refused", (await call("GET", `/api/jobs/acme/application${P}`, { cookie: "" })).status === 401);
    const routes = [
      ["GET", `/api/jobs/acme/application${P}`],
      ["POST", `/api/jobs/acme/application${P}`],
      ["GET", `/api/jobs/acme/application/files/JD.txt${P}`],
      ["GET", `/api/applications${P}`],
      ["POST", `/api/applications/from-ad${P}`],
    ];
    for (const [method, path] of routes) {
      const res = await call(method, path, { cookie: cookieB, body: method === "POST" ? { url: "https://employer.example/x" } : undefined });
      check(`another account's profile answers 404 on ${method} ${path.split("?")[0]}`, res.status === 404, String(res.status));
    }
    check("a job id that could leave the directory is refused before the handler", (await call("GET", `/api/jobs/..%2F..%2Fx/application${P}`)).status === 400);
  }

  console.log("\nThe button's state\n");
  {
    const state = await call("GET", `/api/jobs/acme/application${P}`);
    check("a role with a pack and a key reads as eligible, with its pack", state.status === 200 && state.json?.eligible === true && state.json.blocker === null && state.json.pack?.id === "acme", JSON.stringify(state.json)?.slice(0, 300));
    check("not running, no step, no reason", state.json?.running === false && state.json.step === null && state.json.reason === null && state.json.ok === null);
    check("the day's budget is given with what is left", state.json?.budget?.ceiling_usd === 5 && state.json.budget.spent_usd === 0 && state.json.budget.remaining_usd === 5, JSON.stringify(state.json?.budget));
    check("and the same-employer note is a list", Array.isArray(state.json?.same_employer));
    check("a role scoring under the threshold is blocked, with its score in the words", (await call("GET", `/api/jobs/lowscore/application${P}`)).json?.blocker?.code === "below_threshold");
    const waiting = await call("GET", `/api/jobs/estimate/application${P}`);
    check("a role with only an estimate waits for the session: eligible false, with the reason", waiting.json?.eligible === false && waiting.json.blocker?.code === "scoring_left_to_session" && /Claude Code session/.test(waiting.json.blocker.detail), JSON.stringify(waiting.json?.blocker));
    const sentState = await call("GET", `/api/jobs/sentrole/application${P}`);
    check("a role the ledger records is blocked as already sent, and its own send is in the note", sentState.json?.blocker?.code === "already_sent" && sentState.json.same_employer?.some((n) => /Graduate Data Analyst/.test(n.what)), JSON.stringify(sentState.json?.blocker));
    check("a reserved role is blocked with the ad's sentence", /one programme only/.test((await call("GET", `/api/jobs/reserved/application${P}`)).json?.blocker?.detail ?? ""));
    const missing = await call("GET", `/api/jobs/not-a-role/application${P}`);
    check("a role with no evaluation and no ad is 404", missing.status === 404 && missing.json?.error === "job_not_found");
  }

  console.log("\nThe files\n");
  {
    const jd = await call("GET", `/api/jobs/acme/application/files/JD.txt${P}`);
    check("a listed file is served as an attachment", jd.status === 200 && /^attachment/.test(jd.headers.get("content-disposition") ?? "") && jd.raw.toString("utf8") === "the ad text\n", `${String(jd.status)} ${jd.headers.get("content-disposition") ?? ""}`);
    check("and is neither cached nor sniffed", /no-store/.test(jd.headers.get("cache-control") ?? "") && jd.headers.get("x-content-type-options") === "nosniff");
    const answers = await call("GET", `/api/jobs/acme/application/files/${encodeURIComponent("Application answers.md")}${P}`);
    check("a name with spaces is served", answers.status === 200 && answers.raw.toString("utf8") === "# answers\n", String(answers.status));
    for (const [what, name] of [
      ["a traversal", "..%2Fjobs%2Fsecret.json"],
      ["a traversal in the other direction", "..%5Cjobs%5Csecret.json"],
      ["the pack's own record", "pack.json"],
      ["the mark of a run in progress, though it is on disk", "pending.json"],
      ["a file on disk the record does not list", "unlisted.txt"],
      ["a name that is only a listed one in another case", "jd.txt"],
    ]) {
      const res = await call("GET", `/api/jobs/acme/application/files/${name}${P}`);
      check(`${what} is 404`, res.status === 404 && res.json?.error === "no_such_file" && !res.raw.toString("utf8").includes("another file"), `${String(res.status)} ${res.raw.toString("utf8").slice(0, 80)}`);
    }
    const brokenFile = await call("GET", `/api/jobs/brokenpack/application/files/JD.txt${P}`);
    await new Promise((r) => setTimeout(r, 200));
    check("a pack that will not read is 404 on its files, and the log says which", brokenFile.status === 404 && /smoke_one\/brokenpack/.test(serverLog), `${String(brokenFile.status)} ${serverLog.slice(-300)}`);
    check("a role with no pack has no files", (await call("GET", `/api/jobs/lowscore/application/files/JD.txt${P}`)).status === 404);
    const list = await call("GET", `/api/applications${P}`);
    check("the list of packs has the one pack", list.status === 200 && list.json?.packs?.length === 1 && list.json.packs[0].id === "acme" && Array.isArray(list.json.unreadable), JSON.stringify(list.json)?.slice(0, 200));
  }

  console.log("\nStarting a run\n");
  {
    check("a blocked role is 422 with the blocker's code", (await call("POST", `/api/jobs/lowscore/application${P}`, { body: {} })).json?.error === "below_threshold");
    const exists = await call("POST", `/api/jobs/acme/application${P}`, { body: {} });
    const estimateStart = await call("POST", `/api/jobs/estimate/application${P}`, { body: {} });
    check("starting a role that waits for the session is 422, and nothing is run for it", estimateStart.status === 422 && estimateStart.json?.error === "scoring_left_to_session" && (await call("GET", `/api/jobs/estimate/application${P}`)).json?.running === false, JSON.stringify(estimateStart.json));
    const sentStart = await call("POST", `/api/jobs/sentrole/application${P}`, { body: {} });
    check("starting a role already sent is 422 already_sent", sentStart.status === 422 && sentStart.json?.error === "already_sent", JSON.stringify(sentStart.json));
    check("a request that carries anything but again is 400, not ignored", (await call("POST", `/api/jobs/acme/application${P}`, { body: { again: true, id: "other" } })).status === 400);
    check("a role with a pack is 409 pack_exists unless asked again", exists.status === 409 && exists.json?.error === "pack_exists", JSON.stringify(exists.json));

    // The model-run lock, held by another process: 503 with Retry-After, and nothing started.
    const lock = await acquireModelRunLock(SYNC, "ai-score --letters-only (the apply cycle)");
    try {
      const busy = await call("POST", `/api/jobs/noad/application${P}`, { body: {} });
      check("another process's lock is 503 with Retry-After, naming who holds it", busy.status === 503 && busy.headers.get("retry-after") !== null && /apply cycle/.test(busy.json?.detail ?? ""), `${String(busy.status)} ${JSON.stringify(busy.json)}`);
      const state = await call("GET", `/api/jobs/noad/application${P}`);
      check("and no run was recorded for it", state.json?.running === false && state.json.step === null);
      const paste = await call("POST", `/api/applications/from-ad${P}`, { body: { url: "https://employer.example/jobs/1" } });
      check("the paste route takes the same look before it ingests anything", paste.status === 503 && paste.headers.get("retry-after") !== null, String(paste.status));
    } finally {
      await lock.release();
    }

    // A real run, started and read back. No advertisement is on disk for this role, so the
    // script refuses before anything is asked of a model.
    const started = await call("POST", `/api/jobs/noad/application${P}`, { body: {} });
    check("a role the host can work on is 202, with its state", started.status === 202 && started.json?.running === true, `${String(started.status)} ${JSON.stringify(started.json)?.slice(0, 200)}`);
    const twice = await call("POST", `/api/jobs/noad/application${P}`, { body: {} });
    check("asking again while it goes is 409 already_running", twice.status === 409 && twice.json?.error === "already_running", `${String(twice.status)} ${JSON.stringify(twice.json)}`);
    const finished = await waitFinished("noad");
    check("the run ends, not ok, with the script's own reason", finished?.ok === false && /noad has no advertisement on disk/.test(finished.reason ?? ""), JSON.stringify(finished)?.slice(0, 300));
    check("and a finished time", typeof finished?.finished_at === "string");
    check("a run that made nothing leaves no pack and no mark", !JSON.stringify((await call("GET", `/api/applications${P}`)).json).includes("noad"));
  }

  console.log("\nAn ad from outside the board\n");
  {
    const send = (body, extra = {}) => call("POST", `/api/applications/from-ad${P}`, { body, ...extra });
    const rejected = [
      ["an unknown field", { text: "x", source: "employer" }, 400],
      ["a field that is not text", { text: 5 }, 400],
      ["neither a link nor text", { title: "Engineer", company: "Acme" }, 400],
      ["a body that is not an object", "[1]", 400],
      ["a title over 200 characters, for a link", { url: "https://employer.example/x", title: "t".repeat(201) }, 400],
    ];
    for (const [what, body, status] of rejected) {
      const res = await send(body);
      check(`${what} is ${String(status)}`, res.status === status, String(res.status));
    }
    const huge = await send({ text: "a".repeat(70 * 1024), title: "Engineer", company: "Acme" });
    check("a body over 64 KB is 413", huge.status === 413 && huge.json?.error === "too_large", String(huge.status));

    const short = await send({ title: "Engineer", company: "Acme", text: "too short" });
    check("a paste the ingest refuses is 422 with the ingest's own words", short.status === 422 && short.json?.error === "ad_not_taken" && /too short/.test(short.json?.detail ?? ""), JSON.stringify(short.json));
    const seek = await send({ url: "https://www.seek.com.au/job/12345678?a=1&b=2" });
    check("a SEEK link is refused, saying to paste the text", seek.status === 422 && /paste the ad text/.test(seek.json?.detail ?? ""), JSON.stringify(seek.json));
    const notWeb = await send({ url: "ftp://employer.example/job" });
    check("a link that is not http(s) is refused before any child is started", notWeb.status === 422 && /web address/.test(notWeb.json?.detail ?? ""), JSON.stringify(notWeb.json));

    // A paste that is taken: the role exists, and because scoring is left to the operator's Claude
    // Code session (config/seeker.json) it waits for a score instead of starting a run that would be refused.
    const ad =
      "We are looking for a Graduate Software Engineer to join the platform team. You will build and run services in TypeScript, " +
      "work with the data team on pipelines, review code, and take part in the on-call roster. Your degree is in computer science or similar. ";
    const taken = await send({ title: "Graduate Software Engineer", company: "Pasted Co", text: ad.repeat(2) });
    check("a paste that is taken answers with the new role's id and says no run was started", taken.status === 200 && typeof taken.json?.id === "string" && taken.json.started === false && taken.json.waiting === "scoring_left_to_session", `${String(taken.status)} ${JSON.stringify(taken.json)?.slice(0, 300)}`);
    if (typeof taken.json?.id === "string") {
      const id = taken.json.id;
      const state = await call("GET", `/api/jobs/${id}/application${P}`);
      check("the new role has a state before it has an evaluation: waiting, and nothing running", state.status === 200 && state.json?.running === false && state.json.eligible === false && state.json.blocker?.code === "scoring_left_to_session", JSON.stringify(state.json)?.slice(0, 300));
      const asked = await send({ title: "Graduate Software Engineer", company: "Pasted Co", text: ad.repeat(2) });
      check("pasting the same ad again is the same role, still waiting", asked.status === 200 && asked.json?.id === id && asked.json.started === false, `${String(asked.status)} ${JSON.stringify(asked.json)?.slice(0, 200)}`);
    }

    // One ad at a time for a profile: of two at once, one is taken and the other is told to wait.
    const both = await Promise.all([send({ title: "Engineer", company: "Acme", text: "too short" }), send({ title: "Engineer", company: "Acme", text: "too short" })]);
    const codes = both.map((r) => `${String(r.status)} ${String(r.json?.error)}`).sort();
    check("a second paste while one is being taken is 409 paste_in_progress", codes.join() === "409 paste_in_progress,422 ad_not_taken", codes.join());
    check("and once the first is done the profile can paste again", (await send({ title: "Engineer", company: "Acme", text: "too short" })).status === 422);

    // The rate limit: pastes the ingest refuses still cost a process each. Seven pastes have
    // taken a turn in this window (the short one, the SEEK link, the ftp link, the pasted ad,
    // the same ad again, one of the two at once, and the short one after), so of twelve the
    // loop has five, and its sixth is the first refused.
    let limited = null;
    let attempts = 0;
    while (limited === null && attempts < 20) {
      attempts += 1;
      const res = await send({ url: "https://www.seek.com.au/job/99999999" });
      if (res.status === 429) limited = res;
    }
    check("the profile's pastes are rate limited, with Retry-After", limited !== null && limited.headers.get("retry-after") !== null && limited.json?.error === "too_many_ads", `after ${String(attempts)}`);
    check("and it is the thirteenth paste in the window that is the first refused", attempts === 6, String(attempts));
  }
} catch (err) {
  failed += 1;
  console.log(`  FAIL  the script stopped: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await cleanup();
}

console.log(`\n${String(passed)} passed, ${String(failed)} failed`);
process.exit(failed === 0 ? 0 : 1);
