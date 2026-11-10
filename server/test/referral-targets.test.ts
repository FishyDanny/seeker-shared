// The referral target list: employers with in-field roles where somebody in the
// operator's own export works.
//
// What matters most, in order: no address or link to a person can reach the
// response, a match is the exact employer key and nothing looser, an absent
// export and a broken one are told apart, and nothing but the route reads this
// module (so the evening email, the MCP tools and the models never see it).
// Every refusal is paired with the ordinary case succeeding, so a join that
// matched nothing could not pass (docs/checks.md).

import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = await mkdtemp(join(tmpdir(), "seeker-referral-targets-"));
process.env.SEEKER_ROOT = ROOT;
for (const slug of ["tester", "broken", "shapeless", "absent"]) {
  await mkdir(join(ROOT, "profiles", slug), { recursive: true });
  await writeFile(join(ROOT, "profiles", slug, "USER.md"), "# USER.md\n", "utf8");
  await mkdir(join(ROOT, "sync", slug, "jobs"), { recursive: true });
}

const { profileDirs } = await import("../src/profiles.js");
const { listReferralTargets, NetworkUnreadable, referralTargets } = await import("../src/referral-targets.js");
type ReferralJob = import("../src/referral-targets.js").ReferralJob;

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

function job(over: Partial<ReferralJob> & { id: string }): ReferralJob {
  return {
    job_title: "Graduate Software Engineer",
    company: "Canva",
    status: "New Match",
    date_found: "2026-11-01",
    scraped_at: "2026-11-01T00:00:00Z",
    ...over,
  };
}

// Stored rows as a hand-edited file might hold them: an address and a URL on
// each, which must never come out the other side.
const people = [
  { first_name: "Ada", last_name: "Lovelace", url: "https://www.linkedin.com/in/ada", company: "Canva", position: "Software Engineer", connected_on: "12 Mar 2024", email: "ada@example.com" },
  { first_name: "Grace", last_name: "Hopper", url: "https://www.linkedin.com/in/grace", company: "Atlassian Pty Ltd", position: "Engineer, Platform", connected_on: "01 Jan 2023", email: "grace@example.com" },
  { first_name: "Rec", last_name: "Ruiter", url: "https://www.linkedin.com/in/rec", company: "Talent Acquisition Group", position: "Recruiter", connected_on: "03 Mar 2021", email: "rec@example.com" },
  { first_name: "Ann", last_name: "Actuary", url: "https://www.linkedin.com/in/ann", company: "Suncorp", position: "Actuary", connected_on: "03 Mar 2021", email: "ann@example.com" },
  { first_name: "Shop", last_name: "Keeper", url: "https://www.linkedin.com/in/shop", company: "Bunnings", position: "Manager", connected_on: "03 Mar 2021", email: "shop@example.com" },
];

console.log("\nThe join\n");
{
  const jobs: ReferralJob[] = [
    job({ id: "canva-1", job_title: "Graduate Software Engineer", company: "Canva", scraped_at: "2026-11-05T00:00:00Z" }),
    job({ id: "canva-2", job_title: "Junior Data Analyst", company: "Canva Pty Ltd", scraped_at: "2026-11-07T00:00:00Z" }),
    job({ id: "atl-1", job_title: "Software Engineer", company: "Atlassian", scraped_at: "2026-10-20T00:00:00Z" }),
    // A similar name is a different employer.
    job({ id: "canvas-1", job_title: "Software Engineer", company: "Canvas Group", scraped_at: "2026-11-08T00:00:00Z" }),
    // Generic-only names match nothing.
    job({ id: "tag-1", job_title: "Data Analyst", company: "Talent Acquisition Group" }),
    // In his fields but the ad closed, or he has moved on, or it is reserved.
    job({ id: "sun-closed", job_title: "Graduate Actuarial Analyst", company: "Suncorp", ad_closed: { checked_at: "2026-11-02", reason: 'page says "no longer advertised"' } }),
    job({ id: "sun-applied", job_title: "Insurance Analyst", company: "Suncorp", status: "Applied" }),
    // The same role under another id he has not moved: still a copy of a role he moved on.
    job({ id: "sun-copy", job_title: "Insurance Analyst", company: "Suncorp Ltd" }),
    job({ id: "sun-reserved", job_title: "Data Analyst", company: "Suncorp", restricted: { rule: "identity:x", evidence: "reserved" } }),
    // Outside his four fields.
    job({ id: "bunnings-1", job_title: "Retail Team Member", company: "Bunnings" }),
  ];
  const out = referralTargets(people, jobs);
  const names = out.targets.map((t) => t.employer);

  check("an exact employer matches", names.includes("Canva Pty Ltd") || names.includes("Canva"), JSON.stringify(names));
  check("a legal suffix does not stop a match", out.targets.some((t) => t.freshest.id === "atl-1"));
  check("a similar name does not match", !out.targets.some((t) => t.freshest.id === "canvas-1"));
  check("a name made only of generic words matches nothing", !out.targets.some((t) => t.freshest.id === "tag-1"));
  check("a closed, moved, copied or reserved role puts no employer on", !names.some((n) => /suncorp/i.test(n)), JSON.stringify(names));
  check("a role outside his four fields puts no employer on", !names.some((n) => /bunnings/i.test(n)));
  check("only the two matched employers are listed", out.targets.length === 2, String(out.targets.length));

  const canva = out.targets.find((t) => /canva/i.test(t.employer));
  check("roles are counted per employer", canva?.roles === 2, String(canva?.roles));
  check("the freshest role is the one named", canva?.freshest.id === "canva-2" && canva.freshest.first_seen === "2026-11-07T00:00:00Z", JSON.stringify(canva?.freshest));
  check("the person is named with their position", canva?.people[0]?.name === "Ada Lovelace" && canva.people[0].position === "Software Engineer");
  check("freshest employer first", out.targets[0]?.freshest.id === "canva-2" && out.targets[1]?.freshest.id === "atl-1");

  // Canva, Atlassian and Canvas Group count; generic, closed and out-of-field do not.
  check("in-field employers are counted", out.in_field_employers === 3, String(out.in_field_employers));
  check("the ones nobody lists are counted, not dropped silently", out.without_connection === 1, String(out.without_connection));

  const wire = JSON.stringify(out);
  check("no address anywhere in the output", !wire.includes("@"), wire);
  check("no email field anywhere in the output", !/"email/i.test(wire));
  check("no link to a person anywhere in the output", !wire.includes("linkedin.com") && !/"url"/.test(wire));
  check("no connected-on date either", !/connected_on/.test(wire));
  check("each person carries a name and a position and nothing else", out.targets.every((t) => t.people.every((p) => Object.keys(p).sort().join(",") === "name,position")));

  // Each exclusion on its own, beside the live role that does list Suncorp, so
  // none of them passes by Suncorp never matching at all.
  const live = job({ id: "sun-live", job_title: "Graduate Actuarial Analyst", company: "Suncorp" });
  check("a live in-field Suncorp role lists Suncorp", referralTargets(people, [live]).targets[0]?.people[0]?.name === "Ann Actuary");
  const alone = (variant: ReferralJob[], label: string): void => {
    const got = referralTargets(people, variant);
    check(`${label} lists nobody`, got.targets.length === 0, JSON.stringify(got.targets));
  };
  alone([{ ...live, ad_closed: { checked_at: "2026-11-02", reason: "closed" } }], "a closed in-field role");
  alone([{ ...live, status: "Applied" }], "an Applied role");
  alone([{ ...live, status: "Interviewing" }], "an Interviewing role");
  alone([{ ...live, restricted: { rule: "identity:x", evidence: "reserved" } }], "a reserved role");
  alone([{ ...live, id: "sun-a", status: "Rejected" }, { ...live, id: "sun-b", company: "Suncorp Ltd" }], "a copy of a role he moved on, under another id");
  alone([{ ...live, job_title: "Customer Service Officer" }], "a client-family role");
  alone([{ ...live, job_title: "Warehouse Storeperson" }], "an operations role");

  const empty = referralTargets([], jobs);
  check("an export of nobody lists nobody, and says how many employers it could not place", empty.targets.length === 0 && empty.without_connection === 3);
}

console.log("\nAbsent, broken and readable exports\n");
{
  const absent = profileDirs("absent");
  if (absent === null) throw new Error("fixture slug did not resolve");
  const view = await listReferralTargets(absent);
  check("no network.json is 'not uploaded'", view.state === "not_uploaded", JSON.stringify(view));

  const broken = profileDirs("broken");
  if (broken === null) throw new Error("fixture slug did not resolve");
  await writeFile(join(broken.syncRoot, "network.json"), "{ not json", "utf8");
  let err: unknown = null;
  try {
    await listReferralTargets(broken);
  } catch (e) {
    err = e;
  }
  check("a network.json that will not parse throws, and is not 'not uploaded'", err instanceof NetworkUnreadable, String(err));

  const shapeless = profileDirs("shapeless");
  if (shapeless === null) throw new Error("fixture slug did not resolve");
  await writeFile(join(shapeless.syncRoot, "network.json"), JSON.stringify({ imported_at: "2026-11-01T00:00:00Z" }), "utf8");
  err = null;
  try {
    await listReferralTargets(shapeless);
  } catch (e) {
    err = e;
  }
  check("one that parses but holds no connections list is unreadable, not a network of nobody", err instanceof NetworkUnreadable, String(err));

  const tester = profileDirs("tester");
  if (tester === null) throw new Error("fixture slug did not resolve");
  await writeFile(
    join(tester.syncRoot, "network.json"),
    JSON.stringify({ imported_at: "2026-11-01T00:00:00Z", source: "linkedin-export", connections: people }),
    "utf8",
  );
  await writeFile(
    join(tester.jobsDir, "canva-1.json"),
    JSON.stringify({
      id: "canva-1",
      job_title: "Graduate Software Engineer",
      company: "Canva",
      url: "https://jobs.example/canva/1",
      date_found: "2026-11-05",
      fitness_score: 70,
      gap_analysis: "",
      talking_points: [],
      resume_path: "",
      source_of_truth_blocks: [],
      scored_by: "api-key:gpt-4.1",
    }),
    "utf8",
  );
  const ready = await listReferralTargets(tester);
  check(
    "a readable export joins the board on disk",
    ready.state === "ready" && ready.targets.length === 1 && ready.targets[0]?.freshest.id === "canva-1",
    JSON.stringify(ready),
  );
  check("and still carries no address from the file", !JSON.stringify(ready).includes("@"));
}

console.log("\nThe route, and who may read the module\n");
{
  const index = readFileSync(join(HERE, "..", "src", "index.ts"), "utf8");
  const at = index.indexOf('app.get("/api/referral-targets"');
  const body = at === -1 ? "" : index.slice(at, index.indexOf("\n});", at));
  check("the route exists", at !== -1);
  check("it resolves directories through resolveDirs first", /^[^]*?\{\s*const dirs = await resolveDirs\(req, res\);\s*if \(!dirs\) return;/.test(body), body.slice(0, 200));
  check("it is read-only", !/app\.(post|put|patch|delete)\("\/api\/referral-targets/.test(index));

  // Nothing but the route reads it: not buildTodo (the evening email), not an
  // MCP tool, not anything that talks to a model.
  const readers: string[] = [];
  const scan = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") scan(path);
      } else if (/\.(ts|mjs|js)$/.test(entry.name) && !path.endsWith("referral-targets.ts")) {
        if (/referral-targets(\.js)?["']/.test(readFileSync(path, "utf8"))) readers.push(path);
      }
    }
  };
  scan(join(HERE, "..", "src"));
  scan(join(HERE, "..", "..", "mcp"));
  scan(join(HERE, "..", "..", "pipeline", "src"));
  check(
    "only index.ts imports referral-targets",
    readers.length === 1 && readers[0]?.endsWith(join("src", "index.ts")) === true,
    JSON.stringify(readers),
  );
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
