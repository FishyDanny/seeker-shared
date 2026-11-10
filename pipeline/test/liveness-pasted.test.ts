// An ad he pasted in is never opened by the closure checks.
//
// `liveness.ts` loads each queued ad's address in a browser, and
// `recheck-closed.ts` does the same for older scored roles. The address of a
// pasted ad was typed by a person, not found by a scraper, so neither step
// opens it and neither writes a verdict that could file the role away.
//
// Two layers. The seams (`withoutPasted`, `checkOne`, `chooseRechecks`) are
// checked directly, and then both commands are run for real against a scratch
// root and a local server that records what it was asked for: the pasted ad's
// address points at it, so a request would be a request to an address he typed.
// A scraped ad beside it is the control that the server would have been asked.
// Like seek-form-question.test.ts this launches Chromium and fails if it cannot:
// a check that quietly does not run is no check.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import type { RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const PIPELINE = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = await mkdtemp(join(tmpdir(), "seeker-liveness-pasted-"));
process.env.SEEKER_ROOT = root;

const { checkOne, withoutPasted } = await import("../src/liveness.js");

function ad(id: string, over: Partial<RawAd> = {}): RawAd {
  return {
    id,
    source: "employer",
    job_title: "Analyst",
    company: "Acme",
    url: `https://careers.example/jobs/${id}`,
    body: "",
    body_hash: id,
    scraped_at: "2026-09-01T00:00:00.000Z",
    ...over,
  };
}

console.log("withoutPasted");
{
  const ads = [ad("seek", { source: "seek" }), ad("pasted", { source: "pasted" }), ad("unsourced", { source: undefined }), ad("pasted-two", { source: "pasted" })];
  const { kept, pasted } = withoutPasted(ads);
  check("only the pasted ads are left out", kept.map((a) => a.id).join() === "seek,unsourced", kept.map((a) => a.id).join());
  check("and they are counted", pasted === 2, String(pasted));
  check("nothing is left out of a list with none", withoutPasted([ad("a"), ad("b")]).pasted === 0);
}

console.log("checkOne");
{
  const loaded: string[] = [];
  const page = {
    goto: async (url: string): Promise<{ status: () => number }> => {
      loaded.push(url);
      return { status: () => 200 };
    },
    evaluate: async (): Promise<string> => "A real job advertisement with plenty of readable text. ".repeat(10),
  } as unknown as Page;

  const control = await checkOne(page, ad("control", { url: "https://careers.example/jobs/control" }));
  check("a scraped ad is loaded (the control)", loaded.join() === "https://careers.example/jobs/control" && control.live && control.unchecked !== true, JSON.stringify(control));

  loaded.length = 0;
  for (const url of ["http://127.0.0.1:8082/api/health", "http://10.1.2.3/admin", "http://localhost/", "https://www.seek.com.au/job/1"]) {
    const verdict = await checkOne(page, ad("pasted", { source: "pasted", url }));
    check(`a pasted ad at ${url} is not loaded`, !loaded.includes(url), loaded.join());
    check("and is reported as unchecked, not closed", verdict.live === true && verdict.unchecked === true && verdict.http_status === 0, JSON.stringify(verdict));
  }
  check("the browser was never asked for any of them", loaded.length === 0, loaded.join());
}

// --- both commands, for real ---------------------------------------------------

console.log("the commands, against a local server");

const asked: string[] = [];
const server = createServer((req, res) => {
  asked.push(req.url ?? "");
  res.setHeader("content-type", "text/html");
  res.end(`<html><body><p>${"A real job advertisement with plenty of readable text. ".repeat(10)}</p></body></html>`);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
const adRequests = (): string[] => asked.filter((u) => u.startsWith("/ad/"));

const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
for (const d of ["raw", "jobs"]) await mkdir(join(syncDir, d), { recursive: true });
await mkdir(profileDir, { recursive: true });
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }),
  "utf8",
);

function run(script: string): Promise<{ status: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", join("src", script), "--profile", "t"], {
      cwd: PIPELINE,
      env: { ...process.env, SEEKER_ROOT: root, LIVENESS_DELAY_MS: "0" },
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      out += d.toString();
    });
    const timer = setTimeout(() => child.kill(), 180_000);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, out });
    });
  });
}

try {
  // liveness: the pre-filter queue holds a pasted ad and a scraped one.
  const queued = [ad("pasted-ad", { source: "pasted", url: `${base}/ad/pasted-ad` }), ad("scraped-ad", { url: `${base}/ad/scraped-ad` })];
  for (const a of queued) await writeFile(join(syncDir, "raw", `${a.id}.json`), JSON.stringify(a), "utf8");
  await writeFile(
    join(syncDir, "queue.json"),
    JSON.stringify({ generated_at: "", pass: queued.map((a) => a.id), reject: [], errors: [], verdicts: [], duplicates: [] }),
    "utf8",
  );
  const live = await run("liveness.ts");
  check("liveness exits 0", live.status === 0, `exit ${String(live.status)}: ${live.out.slice(-400)}`);
  check("it loaded the scraped ad (so a request would have been seen)", adRequests().join() === "/ad/scraped-ad", adRequests().join());
  const report = JSON.parse(await readFile(join(syncDir, "liveness.json"), "utf8")) as { verdicts: Array<{ id: string }> };
  check("it wrote a verdict for the scraped ad and none for the pasted one", report.verdicts.map((v) => v.id).join() === "scraped-ad", report.verdicts.map((v) => v.id).join());
  check("and said it left one alone", /1 pasted ad\(s\) left alone/.test(live.out), live.out.slice(-400));

  // recheck-closed: two older scored roles, untouched.
  asked.length = 0;
  const older = [
    ad("pasted-job", { source: "pasted", url: `${base}/ad/pasted-job`, scraped_at: "2026-08-01T00:00:00.000Z" }),
    ad("scraped-job", { url: `${base}/ad/scraped-job`, scraped_at: "2026-08-01T00:00:00.000Z" }),
  ];
  for (const a of older) {
    await writeFile(join(syncDir, "raw", `${a.id}.json`), JSON.stringify(a), "utf8");
    await writeFile(
      join(syncDir, "jobs", `${a.id}.json`),
      JSON.stringify({ id: a.id, job_title: a.job_title, company: a.company, url: a.url, fitness_score: 80, scraped_at: a.scraped_at, status: "New Match" }),
      "utf8",
    );
  }
  // Two pasted roles whose raw ad cannot be read: the job record keeps the
  // pasted link as its url but says nothing of where the ad came from, so the
  // raw ad is the only thing that does. One has no raw file; the other has a
  // file that will not parse. Neither may be opened.
  const noRaw = ad("pasted-noraw", { source: "pasted", url: `${base}/ad/pasted-noraw`, scraped_at: "2026-08-01T00:00:00.000Z" });
  const tornRaw = ad("pasted-torn", { source: "pasted", url: `${base}/ad/pasted-torn`, scraped_at: "2026-08-01T00:00:00.000Z" });
  for (const a of [noRaw, tornRaw]) {
    await writeFile(
      join(syncDir, "jobs", `${a.id}.json`),
      JSON.stringify({ id: a.id, job_title: a.job_title, company: a.company, url: a.url, fitness_score: 80, scraped_at: a.scraped_at, status: "New Match" }),
      "utf8",
    );
  }
  await writeFile(join(syncDir, "raw", `${tornRaw.id}.json`), "{ \"id\": \"pasted-torn\", \"source\": ", "utf8");
  const recheck = await run("recheck-closed.ts");
  check("recheck-closed exits 0", recheck.status === 0, `exit ${String(recheck.status)}: ${recheck.out.slice(-400)}`);
  check("it loaded the scraped role (so a request would have been seen)", adRequests().includes("/ad/scraped-job"), adRequests().join());
  check("and nothing else: not the pasted role", !adRequests().includes("/ad/pasted-job"), adRequests().join());
  check("not the pasted role with no raw ad on disk", !adRequests().includes("/ad/pasted-noraw"), adRequests().join());
  check("not the pasted role whose raw ad will not parse", !adRequests().includes("/ad/pasted-torn"), adRequests().join());
  check("so the server was asked for exactly one ad", adRequests().join() === "/ad/scraped-job", adRequests().join());
  const held = JSON.parse(await readFile(join(syncDir, "scored-liveness.json"), "utf8")) as { verdicts: Record<string, unknown> };
  check("it wrote a verdict for the scraped role and for none of the others", Object.keys(held.verdicts).join() === "scraped-job", Object.keys(held.verdicts).join());
  check("and said it left one pasted role alone", /1 pasted by you \(never checked\)/.test(recheck.out), recheck.out.slice(-500));
  check("and two with no readable ad on disk", /2 with no readable ad on disk \(never checked\)/.test(recheck.out), recheck.out.slice(-500));
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${String(failures)} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
