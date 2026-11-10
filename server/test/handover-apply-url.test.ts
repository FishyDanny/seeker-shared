// A hand-over links to the form or address the source names, and to nothing
// a scraped string could turn into script.
//
// UNSW Connect's listing page puts its own Apply button behind the portal's
// sign-in, so the raw ad carries `apply_url`: the employer's link, or `mailto:`
// for an email application. That value is scraped and becomes an `href`, so
// the server accepts only http(s) and one plausible email address.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-handover-apply-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });

const ROLES: Record<string, string | undefined> = {
  portal: "https://lifeattiktok.com/search/7550000000000000000",
  emailed: "mailto:careers@example.com.au",
  script: "javascript:alert(1)",
  dataurl: "data:text/html,<script>alert(1)</script>",
  twoaddresses: "mailto:a@example.com,b@example.com",
  plain: undefined,
};
for (const [id, applyUrl] of Object.entries(ROLES)) {
  const page = `https://unswconnect.unsw.edu.au/campaign/${id}`;
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: "Graduate Program",
      company: `Company ${id}`,
      url: page,
      date_found: "2026-10-12",
      fitness_score: 80,
      gap_analysis: "",
      talking_points: [],
      resume_path: `resumes/${id}.pdf`,
      status: "New Match",
      source_of_truth_blocks: [],
      scored_by: "api-key:gpt-4.1",
      scraped_at: "2026-10-12T00:00:00.000Z",
    }),
  );
  await writeFile(
    join(SYNC, "raw", `${id}.json`),
    JSON.stringify({
      id,
      source: "unsw-connect",
      job_title: "Graduate Program",
      company: `Company ${id}`,
      url: page,
      body: "x".repeat(900),
      body_hash: "00000000",
      scraped_at: "2026-10-12T00:00:00.000Z",
      ...(applyUrl === undefined ? {} : { apply_url: applyUrl }),
    }),
  );
}

// A role the ad confines to current students, stamped by the pipeline: never
// offered, and counted rather than dropped silently.
await writeFile(
  join(SYNC, "jobs", "studentsonly.json"),
  JSON.stringify({
    id: "studentsonly",
    job_title: "Vacationer Program",
    company: "Company studentsonly",
    url: "https://unswconnect.unsw.edu.au/campaign/studentsonly",
    date_found: "2026-10-12",
    fitness_score: 85,
    gap_analysis: "",
    talking_points: [],
    resume_path: "resumes/studentsonly.pdf",
    status: "New Match",
    source_of_truth_blocks: [],
    scored_by: "api-key:gpt-4.1",
    scraped_at: "2026-10-12T00:00:00.000Z",
    restricted: {
      rule: "student-only:penultimate-year",
      evidence: "Be currently in the penultimate year of your degree (graduating in 2027).",
    },
  }),
);

const { profileDirs } = await import("../src/profiles.js");
const { listHandovers, safeApplyUrl } = await import("../src/handovers.js");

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
const view = await listHandovers(dirs);
const item = (id: string) => view.items.find((i) => i.id === id);

check("every open role is still offered", view.items.length === Object.keys(ROLES).length, String(view.items.length));
check("a student-only role is not offered", item("studentsonly") === undefined);
check("and is counted as not open to you", view.left_out.not_open_to_you === 1, JSON.stringify(view.left_out));
check("a named form is the link", item("portal")?.apply_url === ROLES.portal, item("portal")?.apply_url);
check("and is described by its host", item("portal")?.where === "lifeattiktok.com", item("portal")?.where);
check("an email application links to the address", item("emailed")?.apply_url === "mailto:careers@example.com.au");
check("and says it is by email", item("emailed")?.where === "by email");
for (const id of ["script", "dataurl", "twoaddresses", "plain"]) {
  check(
    `${id}: an unsafe or absent target falls back to the listing page`,
    item(id)?.apply_url === `https://unswconnect.unsw.edu.au/campaign/${id}`,
    item(id)?.apply_url,
  );
}
check("safeApplyUrl refuses a relative path", safeApplyUrl("/careers") === "");
check("and a non-string", safeApplyUrl(42) === "");
check("and keeps an https link", safeApplyUrl("https://example.com/apply?id=1") === "https://example.com/apply?id=1");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
