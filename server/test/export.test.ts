// The export is described to the person as everything Seeker holds about them.
//
// It skipped `profile/uploads/` -- the resumes and transcripts they handed over
// to be transcribed -- because `sizeOf` returns null for a directory, so the
// directory landed in the plan's "unreadable" list and was left out of the zip.
// The privacy notice said "everything" while a whole directory of their own
// documents stayed behind.
//
// Presence is asserted alongside absence: the zip contains the upload AND the
// plan reports nothing unreadable, because an export that read nothing would
// also report nothing unreadable.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-export-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester", "uploads"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester", "resume-variants"), { recursive: true });
await mkdir(join(ROOT, "sync", "tester", "jobs"), { recursive: true });
await writeFile(join(ROOT, "profiles", "tester", "USER.md"), "# USER.md\n\n## Operator Profile\n\n- Name: Tester\n");
await writeFile(join(ROOT, "profiles", "tester", "uploads", "my-resume.pdf"), "%PDF-1.4 not really");
await writeFile(join(ROOT, "sync", "tester", "jobs", "acme-1.json"), "{}");

const { profileDirs } = await import("../src/profiles.js");
const { planExport, buildExport } = await import("../src/export.js");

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

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

const plan = await planExport(dirs);
check("the plan counts the upload", plan.files >= 3, `${plan.files} files`);
check("and reports nothing unreadable", plan.unreadable.length === 0, plan.unreadable.join(", "));

const zip = await buildExport(dirs, plan, "2026-09-24T00:00:00Z");
const chunks: Buffer[] = [];
const skipped: string[] = [];
for await (const chunk of zip.stream((name) => skipped.push(name))) chunks.push(Buffer.from(chunk));
const bytes = Buffer.concat(chunks).toString("latin1");
check("the zip contains the upload", bytes.includes("profile/uploads/my-resume.pdf"));
check("and the record", bytes.includes("profile/USER.md"));
check("and nothing was skipped while streaming", skipped.length === 0, skipped.join(", "));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
