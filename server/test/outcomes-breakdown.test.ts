// The three breakdowns added to the outcomes view on 1 October 2026: interviews
// counted apart from replies, the letter's shape, and how soon after the ad was
// found the application went out.
//
// The rule the view already keeps is the one checked hardest here: a cell under
// the minimum size prints counts and no rate, for interviews exactly as for
// replies. A 100% interview rate over one application is the kind of figure
// somebody acts on.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-outcomes-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "cover-letters"), { recursive: true });
await mkdir(join(SYNC, "resumes"), { recursive: true });

async function job(id: string, scrapedAt: string): Promise<void> {
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify({ id, fitness_score: 75, scored_by: "api-key:gpt-4.1", url: "https://jobs.lever.co/x/y", scraped_at: scrapedAt }),
  );
}

// Fresh, interviewed then rejected, with a direct-match letter.
await job("fresh", "2026-09-01T09:00:00.000Z");
await writeFile(join(SYNC, "cover-letters", "fresh.json"), JSON.stringify({ shape: "direct-match" }));
// Applied a fortnight after it was found, rejected, with an early-career letter.
await job("stale", "2026-09-01T09:00:00.000Z");
await writeFile(join(SYNC, "cover-letters", "stale.json"), JSON.stringify({ shape: "early-career" }));
// Applied two days later, no reply, no letter.
await job("quiet", "2026-09-01T09:00:00.000Z");

await writeFile(
  join(SYNC, "status-overrides.json"),
  JSON.stringify({
    fresh: {
      status: "Rejected",
      history: [
        { status: "Applied", at: "2026-09-01T18:00:00.000Z" },
        { status: "Interviewing", at: "2026-09-08T00:00:00.000Z" },
        { status: "Rejected", at: "2026-09-20T00:00:00.000Z" },
      ],
    },
    stale: {
      status: "Rejected",
      history: [
        { status: "Applied", at: "2026-09-15T00:00:00.000Z" },
        { status: "Rejected", at: "2026-09-18T00:00:00.000Z" },
      ],
    },
    quiet: { status: "Applied", history: [{ status: "Applied", at: "2026-09-03T12:00:00.000Z" }] },
  }),
);

const { profileDirs } = await import("../src/profiles.js");
const { getOutcomes } = await import("../src/outcomes.js");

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
const view = await getOutcomes(dirs);

const fresh = view.by_freshness;
const label = (cells: typeof fresh, l: string) => cells.find((c) => c.label === l);
check("same day counts the application sent that evening", label(fresh, "same day")?.applications === 1);
check("two days later lands in 1-2 days", label(fresh, "1-2 days")?.applications === 1);
check("a fortnight later lands in 8 days or more", label(fresh, "8 days or more")?.applications === 1);
check("not recorded is its own bucket, empty here", label(fresh, "not recorded")?.applications === 0);

check(
  "an interview that ended in rejection still counts as an interview",
  label(fresh, "same day")?.interviews === 1,
  JSON.stringify(label(fresh, "same day")),
);
check("a rejection is a reply and not an interview", label(fresh, "8 days or more")?.replies === 1 && label(fresh, "8 days or more")?.interviews === 0);

const shapes = view.by_shape.map((c) => c.label).sort().join(",");
check("letters are broken out by their recorded shape", shapes === "direct-match,early-career", shapes);
check("an application with no letter is not in the shape breakdown", view.by_shape.every((c) => c.label !== "no letter"));

check(
  "every cell under the minimum prints no rate, for interviews too",
  [...view.by_freshness, ...view.by_shape].every((c) => c.rate === null && c.interview_rate === null),
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
