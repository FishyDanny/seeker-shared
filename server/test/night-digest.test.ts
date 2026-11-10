// The operator gets a "last night" message every night, whatever happened.
//
// The digest used to cover email signals only and ran as an ExecStartPost, so
// it went out only when every profile's run succeeded -- the night somebody
// most needed a message was the night none was sent. This asserts that a
// night digest is planned for every administrator with an address, covers
// every profile on the host including one with no run at all, names the
// binding reason nothing was sent, and moves no signal high-water mark.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-night-digest-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
for (const slug of ["ran", "never"]) {
  await mkdir(join(ROOT, "profiles", slug), { recursive: true });
  await writeFile(join(ROOT, "profiles", slug, "USER.md"), `# USER.md\n\n## Operator Profile\n\n- Name: ${slug}\n`);
  await writeFile(join(ROOT, "profiles", slug, "search.json"), JSON.stringify({ name: slug, label: slug, prefilter: { discipline: "t", titleAllowlist: "t" } }));
  await mkdir(join(ROOT, "sync", slug, "jobs"), { recursive: true });
  await mkdir(join(ROOT, "sync", slug, "resumes"), { recursive: true });
}
// One role on each profile's hand-over list: an employer's own form, scored by a model.
for (const [slug, title] of [["ran", "2027 Graduate Program – Actuarial"], ["never", "Someone Else's Graduate Role"]]) {
  await writeFile(
    join(ROOT, "sync", slug, "jobs", "role.json"),
    JSON.stringify({
      id: "role",
      job_title: title,
      company: "KPMG",
      url: "https://unswconnect.unsw.edu.au/campaign/role",
      date_found: "2026-09-24",
      scraped_at: "2026-09-24T00:00:00.000Z",
      fitness_score: 100,
      gap_analysis: "",
      talking_points: [],
      resume_path: "role.pdf",
      status: "New Match",
      source_of_truth_blocks: [],
      scored_by: "api-key:gpt-4.1",
    }),
  );
}
await writeFile(
  join(ROOT, "sync", "run-status.json"),
  JSON.stringify({
    version: 1,
    runs: {
      "pi/ran": {
        slug: "ran",
        host: "pi",
        started_at: "2026-09-24T10:00:00Z",
        finished_at: "2026-09-24T11:00:00Z",
        status: 2,
        counts: { scraped: 30, queued: 9, scored: 4, sent: null },
        aborted: "no SEEK session on this machine",
        steps: [],
      },
    },
  }),
);

const { planNightDigests } = await import("../src/digest.js");
import type { StoredUser } from "../src/auth.js";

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

function user(over: Partial<StoredUser>): StoredUser {
  return {
    id: "usr_x",
    username: "x",
    display_name: "X",
    profiles: [],
    admin: false,
    password: { algo: "scrypt", salt: "", hash: "", n: 1, r: 1, p: 1, keylen: 1 },
    must_change_password: false,
    password_changed_at: "2026-01-01T00:00:00Z",
    tokens: [],
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  } as StoredUser;
}

const admin = user({ id: "usr_admin", username: "admin", admin: true, email: "admin@example.com", profiles: ["ran"] });
const adminNoAddress = user({ id: "usr_quiet", username: "quiet", admin: true });
const member = user({ id: "usr_member", username: "member", admin: false, email: "member@example.com" });

const digests = await planNightDigests([admin, adminNoAddress, member], "https://seeker.example/");
check("one digest per administrator with an address", digests.length === 1, `${digests.length}`);
const d = digests[0];
check("it goes to the administrator", d?.to === "admin@example.com");
check("it is a night digest", d?.kind === "night");
check("it moves no high-water mark", d?.newest === "");
check("it covers the profile that ran", /ran:/.test(d?.body ?? ""));
check("and names why nothing was sent", /Nothing sent: no SEEK session/.test(d?.body ?? ""), d?.body ?? "");
check("it covers the profile with no run, as no run", /never: no run recorded/.test(d?.body ?? ""), d?.body ?? "");
check("the subject carries the totals", /0 sent/.test(d?.subject ?? "") && /no run/.test(d?.subject ?? ""), d?.subject ?? "");
check(
  "it names the roles to send yourself on the administrator's own profile",
  /ran, to send yourself first:\n\s+KPMG — 2027 Graduate Program – Actuarial \(100, insurance & actuarial\)/.test(d?.body ?? ""),
  d?.body ?? "",
);
check("and nobody else's, admin or not", !/Someone Else's Graduate Role/.test(d?.body ?? ""));
check("the dashboard is still the one link, and last", (d?.body ?? "").trimEnd().endsWith("https://seeker.example/"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
