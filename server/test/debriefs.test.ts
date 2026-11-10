// His debriefs: what the server accepts, how the file is read and written, and
// that one profile's are never another's.
//
// Added 9 November 2026. `debriefs.json` is operator-owned. A body is refused
// whole when malformed, an unknown key never reaches the file, a file that will
// not read is an error on read and on write (never served or written over as
// empty), and each profile's file is its own. The route wiring is read as text,
// because index.ts listens on import; the cross-profile 404 over HTTP is in
// reads.smoke.mjs.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-debriefs-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
for (const slug of ["mine", "theirs"]) {
  await mkdir(join(ROOT, "profiles", slug), { recursive: true });
  await mkdir(join(ROOT, "sync", slug), { recursive: true });
}

const { profileDirs } = await import("../src/profiles.js");
const { coerceDebriefs, DebriefsUnreadable, readRoleDebriefs, writeRoleDebriefs } = await import("../src/debriefs.js");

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

// --- what a body may carry --------------------------------------------------
const good = coerceDebriefs([
  { kind: "interview", date: "2026-11-02", asked: "  Why us?  ", went_well: "The capstone.", change: "", extra: "dropped" },
  { kind: "assessment", date: "2026-10-20", format: "SHL numerical", result: "Passed" },
]);
check("a debrief with text fields is accepted", good !== null && good.length === 2);
check("text is trimmed and an empty field left out", good?.[0]?.asked === "Why us?" && !("change" in (good?.[0] ?? {})));
check("an unknown key never reaches the file", !("extra" in (good?.[0] ?? {})));
check("an unknown kind is refused whole", coerceDebriefs([{ kind: "phone", date: "2026-11-02" }]) === null);
check("a date that is not a date is refused", coerceDebriefs([{ kind: "interview", date: "last week" }]) === null);
check("a field that is not text is refused", coerceDebriefs([{ kind: "interview", date: "2026-11-02", asked: 3 }]) === null);
check("a body that is not a list is refused", coerceDebriefs({ kind: "interview" }) === null);
check("an empty list is accepted, and clears the role", coerceDebriefs([])?.length === 0);

// --- the file ---------------------------------------------------------------
const mine = profileDirs("mine");
const theirs = profileDirs("theirs");
if (!mine || !theirs) throw new Error("fixture slugs did not resolve");
check("a role with nothing recorded reads as empty", (await readRoleDebriefs(mine, "acme-1")).entries.length === 0);
const saved = await writeRoleDebriefs(mine, "acme-1", good ?? [], { company: "Acme", job_title: "Analyst" });
check("entries are kept in date order", saved.entries[0]?.kind === "assessment" && saved.entries[1]?.kind === "interview");
check("the employer copied from the evaluation is kept beside them", saved.company === "Acme" && saved.job_title === "Analyst");
check("it reads back", (await readRoleDebriefs(mine, "acme-1")).entries[1]?.went_well === "The capstone.");
check("another profile's file is its own", (await readRoleDebriefs(theirs, "acme-1")).entries.length === 0);
await writeRoleDebriefs(mine, "other-2", [{ id: "d1", kind: "interview", date: "2026-11-03" }]);
check("writing one role leaves another alone", (await readRoleDebriefs(mine, "acme-1")).entries.length === 2);
await writeRoleDebriefs(mine, "other-2", []);
const onDisk = JSON.parse(await readFile(join(mine.syncRoot, "debriefs.json"), "utf8")) as Record<string, unknown>;
check("a role emptied is removed, not left as an empty record", !("other-2" in onDisk) && "acme-1" in onDisk);

await writeFile(join(theirs.syncRoot, "debriefs.json"), "{ not json", "utf8");
let readRefused = false;
try {
  await readRoleDebriefs(theirs, "acme-1");
} catch (err) {
  readRefused = err instanceof DebriefsUnreadable;
}
check("a file that will not read is an error, never empty", readRefused);
let writeRefused = false;
try {
  await writeRoleDebriefs(theirs, "acme-1", good ?? []);
} catch (err) {
  writeRefused = err instanceof DebriefsUnreadable;
}
check("and is not written over", writeRefused && (await readFile(join(theirs.syncRoot, "debriefs.json"), "utf8")) === "{ not json");
await writeFile(join(theirs.syncRoot, "debriefs.json"), "[]", "utf8");
let arrayRefused = false;
try {
  await readRoleDebriefs(theirs, "acme-1");
} catch (err) {
  arrayRefused = err instanceof DebriefsUnreadable;
}
check("a file that parses to something other than a record is unreadable too", arrayRefused);

// --- the routes -------------------------------------------------------------
const index = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts"), "utf8");
for (const method of ["get", "put"]) {
  const at = index.indexOf(`app.${method}("/api/jobs/:id/debriefs"`);
  const route = index.slice(at, index.indexOf("\n});", at));
  check(`${method.toUpperCase()} /debriefs exists`, at !== -1);
  check(
    `${method.toUpperCase()} /debriefs resolves the profile through resolveDirs, then checks the id`,
    /^app\.(?:get|put)\("\/api\/jobs\/:id\/debriefs", async \(req: AuthedRequest, res\) => \{\s*const dirs = await resolveDirs\(req, res\);\s*if \(!dirs\) return;\s*if \(!isSafeJobId\(req\.params\.id\)\)/.test(route),
  );
  check(`${method.toUpperCase()} /debriefs answers an unreadable file as an error`, route.includes("debriefs_unreadable") && route.includes("status(500)"));
}
check("index.ts never names the file itself", !index.includes("debriefs.json"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
