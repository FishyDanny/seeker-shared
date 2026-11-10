// A job id is joined into a path under one profile's sync directory. Until 24
// September 2026 two readers joined it unchecked, and Express decodes `%2F`
// inside a route parameter, so `..%2F..%2F<victim>%2Fcover-letters%2F<id>`
// returned another account's letter -- reproduced on a scratch install, with
// the victim's phone number in the body.
//
// Two layers, and both are asserted here because each covers what the other
// cannot:
//
//   - `jobIdParam` is an `app.param("id")` handler, so every route that ever
//     carries `:id` is refused before its handler runs. A route added later is
//     safe without remembering anything.
//   - The readers refuse an unsafe id themselves, because a reader is also
//     called from code that is not a route.
//
// Each refusal is paired with the ordinary id succeeding, in the same block:
// a guard that refuses everything passes the hostile case vacuously.

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-job-id-"));
process.env.SEEKER_ROOT = ROOT;
for (const slug of ["victim", "attacker"]) {
  await mkdir(join(ROOT, "profiles", slug), { recursive: true });
  await mkdir(join(ROOT, "sync", slug, "cover-letters"), { recursive: true });
  await mkdir(join(ROOT, "sync", slug, "contacts"), { recursive: true });
}
await mkdir(join(ROOT, "config"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { getCoverLetter } = await import("../src/cover-letters.js");
const { readReport } = await import("../src/contacts.js");
const { jobIdParam } = await import("../src/job-id-guard.js");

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

const victim = profileDirs("victim");
const attacker = profileDirs("attacker");
if (!victim || !attacker) throw new Error("fixture slugs did not resolve");

const LETTER = {
  id: "acme-engineer-1234abcd",
  job_id: "acme-engineer-1234abcd",
  sender: { name: "Victim Person", contact: "0400 000 000" },
  addressed_to: "Hiring Manager",
  greeting: "Dear Hiring Manager,",
  paragraphs: ["One paragraph."],
  sign_off: "Kind regards,",
  source_of_truth_blocks: ["block:work-acme"],
  written_at: "2026-09-01T00:00:00Z",
};
await writeFile(join(victim.coverLettersDir, "acme-engineer-1234abcd.json"), JSON.stringify(LETTER));
await writeFile(
  join(victim.contactsDir, "acme-engineer-1234abcd.json"),
  JSON.stringify({ job_id: "acme-engineer-1234abcd", company: "Acme", candidates: [], domains: [], attempted: [], generated_at: "2026-09-01T00:00:00Z", provider: "none" }),
);

const TRAVERSAL = "../../victim/cover-letters/acme-engineer-1234abcd";
const TRAVERSAL_CONTACTS = "../../victim/contacts/acme-engineer-1234abcd";

// --------------------------------------------------------------------------
// The readers
// --------------------------------------------------------------------------
{
  const own = await getCoverLetter(victim, "acme-engineer-1234abcd");
  check("the owning profile reads its own letter", own !== null && own.current.sender.name === "Victim Person");
  const stolen = await getCoverLetter(attacker, TRAVERSAL);
  check("a traversal id reads no letter from another profile", stolen === null, stolen ? "returned a record" : "");
}
{
  const own = await readReport(victim, "acme-engineer-1234abcd");
  check("the owning profile reads its own contact report", own !== null && own.company === "Acme");
  const stolen = await readReport(attacker, TRAVERSAL_CONTACTS);
  check("a traversal id reads no contact report from another profile", stolen === null);
}

// --------------------------------------------------------------------------
// The route parameter guard
// --------------------------------------------------------------------------
{
  const app = express();
  app.param("id", jobIdParam);
  app.get("/api/jobs/:id/thing", (req, res) => {
    res.json({ id: req.params.id });
  });
  const server = app.listen(0);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const base = `http://127.0.0.1:${address.port}`;

  const ok = await fetch(`${base}/api/jobs/acme-engineer-1234abcd/thing`);
  check("an ordinary id reaches the handler", ok.status === 200);

  const encoded = await fetch(`${base}/api/jobs/..%2F..%2Fvictim%2Fcover-letters%2Fx/thing`);
  check("an encoded traversal id is refused before the handler", encoded.status === 400, `status ${encoded.status}`);
  const body = (await encoded.json()) as { error?: string };
  check("the refusal names the reason", body.error === "invalid_job_id");

  const dots = await fetch(`${base}/api/jobs/..%2F..%2Fvictim/thing`);
  check("a bare dot-dot id is refused", dots.status === 400);

  // `:id` is also an account id under /api/admin/users and a token id under
  // /api/auth/tokens, and account ids carry underscores (`usr_smoke_a`). The
  // job-id rule must not reach those routes; they have their own.
  app.get("/api/admin/users/:id", (req, res) => {
    res.json({ id: req.params.id });
  });
  const account = await fetch(`${base}/api/admin/users/usr_smoke_a`);
  check("an account id with an underscore is not judged as a job id", account.status === 200, `status ${account.status}`);

  server.close();
}

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
// Not process.exit: on Windows, exiting while the listener is still closing
// trips a libuv assertion after the results are printed, which reads as a
// crash. Let the event loop drain instead.
process.exitCode = failed === 0 ? 0 : 1;
