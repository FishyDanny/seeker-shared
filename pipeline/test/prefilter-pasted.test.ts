// The pre-filter passes a role a person pasted, whatever its title.
//
// Ruling D2 (22 October 2026): the pre-filter's title rules decide what reaches
// the scorers, and the session scores only what its work list holds. A role a
// person pasted is one they chose, so it is passed and its verdict marked
// `pasted`, which the work list reads to put it first (work-list.ts). The same
// title from a board is judged as before.

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const PIPELINE = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = await mkdtemp(join(tmpdir(), "seeker-prefilter-pasted-"));
const sync = join(root, "sync", "t");
await mkdir(join(root, "profiles", "t"), { recursive: true });
await mkdir(join(sync, "raw"), { recursive: true });
await mkdir(join(sync, "jobs"), { recursive: true });
await writeFile(join(root, "profiles", "t", "USER.md"), "# USER.md\n\n## Operator Profile\n\n- Name: Test Person\n", "utf8");
await writeFile(
  join(root, "profiles", "t", "search.json"),
  JSON.stringify({ name: "t", label: "t", prefilter: { discipline: "software", titleAllowlist: "engineer|developer" } }),
  "utf8",
);
const ad = (id: string, source: string, title: string): Promise<void> =>
  writeFile(
    join(sync, "raw", `${id}.json`),
    JSON.stringify({ id, source, job_title: title, company: "Acme", url: `https://example.com/${id}`, body: "A role at Acme.", body_hash: id, scraped_at: new Date().toISOString() }),
    "utf8",
  );
await ad("board-analyst", "seek", "Business Analyst, Pricing");
await ad("pasted-analyst", "pasted", "Business Analyst, Pricing");
await ad("board-engineer", "seek", "Graduate Software Engineer");

const run = spawnSync(process.execPath, ["--import", "tsx", join("src", "prefilter.ts"), "--profile", "t"], {
  cwd: PIPELINE,
  env: { ...process.env, SEEKER_ROOT: root },
  encoding: "utf8",
});
check("the pre-filter ran", run.status === 0, `${run.stdout}\n${run.stderr}`);
const queue = JSON.parse(await readFile(join(sync, "queue.json"), "utf8")) as {
  pass: string[];
  reject: string[];
  verdicts: Array<{ id: string; in_scope: boolean; pasted?: boolean; reason: string }>;
};
check("a board's ad its title rules reject is rejected, as before", queue.reject.includes("board-analyst") && !queue.pass.includes("board-analyst"), JSON.stringify(queue));
check("the same title pasted by a person is passed", queue.pass.includes("pasted-analyst") && !queue.reject.includes("pasted-analyst"), JSON.stringify(queue));
const verdict = queue.verdicts.find((v) => v.id === "pasted-analyst");
check("and its verdict is marked pasted, with the reason", verdict?.pasted === true && verdict.in_scope && /pasted/.test(verdict.reason), JSON.stringify(verdict));
check("a board's ad its rules pass is passed and not marked", queue.pass.includes("board-engineer") && queue.verdicts.find((v) => v.id === "board-engineer")?.pasted === undefined);

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
