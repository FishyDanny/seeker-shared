// One work list for every scorer, and it reads liveness.
//
// liveness.json was written every night and nothing read it: its own header
// claimed "the scoring step reads this file", and score.ts, ai-score.ts and the
// skill each built their own list from queue.json alone. On 22 September 2026
// a batch of ten evaluations, resumes and letters was written for ads of
// which six were already closed. They landed on the board at 63-78 marked
// New Match and looked exactly like live matches.
//
// The rules, each with its presence half:
//   - an id liveness marked dead is excluded; a live one is included;
//   - an ABSENT liveness file excludes nothing and says so -- it must never
//     exclude everything, which would look like a quiet night;
//   - a duplicate copy is excluded, its primary included;
//   - an already-scored id is excluded unless rescore is asked for;
//   - a live repost whose group's scored copy is dead goes to the FRONT.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-work-list-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(ROOT, "config"), { recursive: true });

const { buildWorkList } = await import("../src/work-list.js");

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

await writeFile(
  join(SYNC, "queue.json"),
  JSON.stringify({
    pass: ["live-a", "dead-b", "scored-c", "copy-d", "repost-live-f", "old-scored-e"],
    reject: [],
    duplicates: [
      { primary: "live-a", copies: ["copy-d"] },
      // The scored copy is dead; the unscored copy is the live repost.
      { primary: "old-scored-e", copies: ["repost-live-f"] },
    ],
  }),
);
await writeFile(join(SYNC, "jobs", "scored-c.json"), "{}");
await writeFile(join(SYNC, "jobs", "old-scored-e.json"), "{}");

const notes: string[] = [];
{
  // No liveness file yet.
  const list = await buildWorkList(SYNC, { note: (m) => notes.push(m) });
  check("without liveness, nothing is excluded for being closed", list.includes("dead-b"));
  check("and it says liveness was absent", notes.some((n) => /liveness/i.test(n)), notes.join(" | "));
  check("a duplicate copy is excluded", !list.includes("copy-d"));
  check("its primary is included", list.includes("live-a"));
  check("an already-scored id is excluded", !list.includes("scored-c"));
  check("unless rescore is asked for", (await buildWorkList(SYNC, { rescore: true })).includes("scored-c"));
}

await writeFile(
  join(SYNC, "liveness.json"),
  JSON.stringify({
    generated_at: "2026-09-24T10:00:00Z",
    verdicts: [
      { id: "live-a", live: true },
      { id: "dead-b", live: false, reason: 'page says "no longer advertised"' },
      { id: "old-scored-e", live: false, reason: "expired" },
      { id: "repost-live-f", live: true },
    ],
  }),
);
{
  const list = await buildWorkList(SYNC, {});
  check("with liveness, a dead id is excluded", !list.includes("dead-b"), list.join(","));
  check("and a live one is included", list.includes("live-a"));
  check("a live repost of a dead scored copy is included even though it is a copy", list.includes("repost-live-f"), list.join(","));
  check("and goes to the front of the list", list[0] === "repost-live-f", list.join(","));
  check("a limit caps the list", (await buildWorkList(SYNC, { limit: 1 })).length === 1);
  check("explicit ids bypass the queue", JSON.stringify(await buildWorkList(SYNC, { ids: ["dead-b"] })) === '["dead-b"]');
}

// --- estimates are unscored to a model, within the ad-age window -----------
//
// A night with no model route writes deterministic estimates, and "a file
// exists" then hid those ids from every model scorer for good. 1,029 roles at
// 70+ aged past the policy window that way. A model scorer passes
// revisitEstimates; the deterministic one never does.
await mkdir(join(SYNC, "raw"), { recursive: true });
const NOW = new Date("2026-09-25T00:00:00Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();
await writeFile(
  join(SYNC, "queue.json"),
  JSON.stringify({
    pass: ["est-old", "est-fresh", "model-scored", "unscored-older", "unscored-newest", "est-quick", "est-no-raw"],
    reject: [],
    duplicates: [],
  }),
);
await writeFile(join(SYNC, "jobs", "est-old.json"), JSON.stringify({ scored_by: "deterministic-lexical" }));
await writeFile(join(SYNC, "jobs", "est-fresh.json"), JSON.stringify({ scored_by: "deterministic-semantic" }));
await writeFile(join(SYNC, "jobs", "est-quick.json"), JSON.stringify({}));
await writeFile(join(SYNC, "jobs", "est-no-raw.json"), JSON.stringify({ scored_by: "deterministic-lexical" }));
await writeFile(join(SYNC, "jobs", "model-scored.json"), JSON.stringify({ scored_by: "api-key" }));
await writeFile(join(SYNC, "raw", "est-old.json"), JSON.stringify({ scraped_at: daysAgo(30) }));
await writeFile(join(SYNC, "raw", "est-fresh.json"), JSON.stringify({ scraped_at: daysAgo(1) }));
await writeFile(join(SYNC, "raw", "est-quick.json"), JSON.stringify({ scraped_at: daysAgo(10) }));
await writeFile(join(SYNC, "raw", "unscored-older.json"), JSON.stringify({ scraped_at: daysAgo(5) }));
await writeFile(join(SYNC, "raw", "unscored-newest.json"), JSON.stringify({ scraped_at: daysAgo(0) }));
await writeFile(join(SYNC, "raw", "model-scored.json"), JSON.stringify({ scraped_at: daysAgo(0) }));
await writeFile(
  join(SYNC, "applyability.json"),
  JSON.stringify({ verdicts: [{ id: "est-quick", quick_apply: true }, { id: "unscored-older", quick_apply: false }] }),
);
await writeFile(join(SYNC, "liveness.json"), JSON.stringify({ verdicts: [] }));
{
  const plain = await buildWorkList(SYNC, { note: () => undefined });
  check("without revisitEstimates an estimate still counts as scored", !plain.includes("est-fresh") && !plain.includes("est-old"), plain.join(","));
  check("and the queue order is kept", JSON.stringify(plain) === JSON.stringify(["unscored-older", "unscored-newest"]), plain.join(","));

  const said: string[] = [];
  const list = await buildWorkList(SYNC, { note: (m) => said.push(m), revisitEstimates: { maxAgeDays: 21, now: NOW } });
  check("a fresh estimate is queued for a real score", list.includes("est-fresh"), list.join(","));
  check("an estimate older than the window is left alone", !list.includes("est-old"), list.join(","));
  check("an estimate with no raw ad is left alone", !list.includes("est-no-raw"), list.join(","));
  check("a model score is never revisited", !list.includes("model-scored"), list.join(","));
  check("quick-apply comes first", list[0] === "est-quick", list.join(","));
  check(
    "then newest first",
    JSON.stringify(list) === JSON.stringify(["est-quick", "unscored-newest", "est-fresh", "unscored-older"]),
    list.join(","),
  );
  // Four too old, not two: scored-c and old-scored-e from the first block are
  // estimates too (no scored_by) with no raw ad, and since the estimates are
  // walked whether or not the queue lists them, they are counted.
  check("the denominator is said: how many estimates were queued and how many were too old", said.some((m) => /2 estimate\(s\) queued/.test(m) && /4 older than 21 days/.test(m)), said.join(" | "));
  check("a limit takes the front of the ordered list", JSON.stringify(await buildWorkList(SYNC, { note: () => undefined, limit: 1, revisitEstimates: { maxAgeDays: 21, now: NOW } })) === '["est-quick"]');
}

// --- the queue the pre-filter actually writes holds no estimate at all --------
//
// prefilter.ts skips every id that has a jobs/ file, so `pass` never contains
// an estimate, and a revisit that only walks `pass` revisits nothing. Measured
// on the Pi on 26 September 2026: 175 deterministic estimates among the last
// three days' ads, and `--revisit-estimates 21` printed "0 estimate(s) queued".
// The cases above put estimates in `pass` by hand and passed while the live
// behaviour was nothing -- docs/checks.md names that shape.
await writeFile(
  join(SYNC, "queue.json"),
  JSON.stringify({
    pass: ["unscored-newest"],
    reject: [],
    duplicates: [{ primary: "est-fresh", copies: ["est-copy"] }],
  }),
);
await writeFile(join(SYNC, "jobs", "est-copy.json"), JSON.stringify({ scored_by: "deterministic-lexical" }));
await writeFile(join(SYNC, "raw", "est-copy.json"), JSON.stringify({ scraped_at: daysAgo(1) }));
await writeFile(join(SYNC, "jobs", "est-dead.json"), JSON.stringify({ scored_by: "deterministic-lexical" }));
await writeFile(join(SYNC, "raw", "est-dead.json"), JSON.stringify({ scraped_at: daysAgo(1) }));
await writeFile(join(SYNC, "liveness.json"), JSON.stringify({ verdicts: [{ id: "est-dead", live: false }] }));
{
  const said: string[] = [];
  const list = await buildWorkList(SYNC, { note: (m) => said.push(m), revisitEstimates: { maxAgeDays: 21, now: NOW } });
  check("an estimate the queue does not list is still queued for a real score", list.includes("est-fresh"), list.join(","));
  check("and the unscored queue entry is still there", list.includes("unscored-newest"), list.join(","));
  check("an estimate outside the window is still left alone", !list.includes("est-old"), list.join(","));
  check("an estimate liveness marked closed is not revisited", !list.includes("est-dead"), list.join(","));
  check("a duplicate copy is not revisited beside its primary", !list.includes("est-copy"), list.join(","));
  check("a model score is still never revisited", !list.includes("model-scored"), list.join(","));
  check("quick-apply still comes first", list[0] === "est-quick", list.join(","));
  check("the count says how many were queued", said.some((m) => /2 estimate\(s\) queued/.test(m)), said.join(" | "));
  const plain = await buildWorkList(SYNC, { note: () => undefined });
  check("without revisitEstimates the queue alone is the list", JSON.stringify(plain) === '["unscored-newest"]', plain.join(","));
}

// --- an estimate the operator has acted on is theirs, and is not revisited ---
//
// Reviewed on 26 September 2026. Re-scoring rewrites the evaluation and, below
// the threshold, removes the resume; both are forbidden where the operator has
// advanced the status (Persistence rules) or attached a resume variant (the
// only resume an estimate ever has). status-overrides.json and job-meta.json
// are the operator's own files; they are read here and never written.
await writeFile(join(SYNC, "jobs", "est-applied.json"), JSON.stringify({ scored_by: "deterministic-lexical" }));
await writeFile(join(SYNC, "raw", "est-applied.json"), JSON.stringify({ scraped_at: daysAgo(1) }));
await writeFile(join(SYNC, "jobs", "est-variant.json"), JSON.stringify({ scored_by: "deterministic-lexical" }));
await writeFile(join(SYNC, "raw", "est-variant.json"), JSON.stringify({ scraped_at: daysAgo(1) }));
await writeFile(join(SYNC, "status-overrides.json"), JSON.stringify({ "est-applied": { status: "Applied", updated_at: NOW.toISOString() } }));
await writeFile(join(SYNC, "job-meta.json"), JSON.stringify({ "est-variant": { resume_variant: "general" } }));
{
  const said: string[] = [];
  const list = await buildWorkList(SYNC, { note: (m) => said.push(m), revisitEstimates: { maxAgeDays: 21, now: NOW } });
  check("an estimate whose status the operator advanced is not revisited", !list.includes("est-applied"), list.join(","));
  check("an estimate with a resume variant attached is not revisited", !list.includes("est-variant"), list.join(","));
  check("an untouched estimate still is", list.includes("est-fresh"), list.join(","));
  check("and the count says how many were the operator's", said.some((m) => /2 left alone because the operator/.test(m)), said.join(" | "));
}

// --- a role a person pasted joins the list, whatever the pre-filter said ---
//
// Ruling D2 (22 October 2026). On a host whose scoring is left to the Claude
// Code session, the session scores what this list hands it, and the list was
// the pre-filter's: a pasted "Business Analyst, Pricing" the title rules
// rejected was never handed to any sitting, and its page said it was waiting
// for one for ever. A person chose a pasted role, so it joins the list: when
// the pre-filter has seen it (prefilter.ts passes a pasted ad, marked), when it
// was pasted after the pre-filter ran, and as an estimate whatever its age.
{
  const P = join(ROOT, "sync", "paster");
  await mkdir(join(P, "jobs"), { recursive: true });
  await mkdir(join(P, "raw"), { recursive: true });
  const raw = (id: string, source: string, scraped: string): Promise<void> =>
    writeFile(join(P, "raw", `${id}.json`), JSON.stringify({ id, source, job_title: "Business Analyst, Pricing", company: "Acme", scraped_at: scraped }));
  await raw("scraped-pass", "seek", daysAgo(1));
  await raw("scraped-reject", "seek", daysAgo(1));
  await raw("pasted-seen", "pasted", daysAgo(2));
  await raw("pasted-after", "pasted", daysAgo(0));
  await raw("scraped-after", "seek", daysAgo(0));
  await raw("pasted-old-estimate", "pasted", daysAgo(90));
  await raw("pasted-scored", "pasted", daysAgo(1));
  await raw("pasted-copy", "pasted", daysAgo(1));
  await writeFile(join(P, "jobs", "pasted-old-estimate.json"), JSON.stringify({ scored_by: "deterministic-lexical" }));
  await writeFile(join(P, "jobs", "pasted-scored.json"), JSON.stringify({ scored_by: "skill" }));
  await writeFile(
    join(P, "queue.json"),
    JSON.stringify({
      pass: ["scraped-pass", "pasted-seen", "pasted-copy"],
      reject: ["scraped-reject"],
      verdicts: [
        { id: "scraped-pass", in_scope: true, disqualifier: "none", reason: "", track: "software" },
        { id: "scraped-reject", in_scope: false, disqualifier: "wrong_discipline", reason: "x", track: null },
        { id: "pasted-seen", in_scope: true, disqualifier: "none", reason: "pasted", track: null, pasted: true },
        { id: "pasted-copy", in_scope: true, disqualifier: "none", reason: "pasted", track: null, pasted: true },
      ],
      duplicates: [{ primary: "scraped-pass", copies: ["pasted-copy"] }],
    }),
  );
  const said: string[] = [];
  const model = await buildWorkList(P, { note: (m) => said.push(m), revisitEstimates: { maxAgeDays: 21, now: NOW } });
  check("a paste the pre-filter has seen is on the list", model.includes("pasted-seen"), model.join(","));
  check("so is one pasted after the pre-filter ran", model.includes("pasted-after"), model.join(","));
  check("but not an ad scraped after it: the pre-filter judges those", !model.includes("scraped-after"), model.join(","));
  check("a pasted estimate is revisited however old it is", model.includes("pasted-old-estimate"), model.join(","));
  check("a pasted role a model scored is not scored again", !model.includes("pasted-scored"), model.join(","));
  check("a pasted role is listed though dedupe made it a copy", model.includes("pasted-copy"), model.join(","));
  check("and the pastes come first: a person chose them", model.slice(0, 4).every((id) => id.startsWith("pasted-")), model.join(","));
  check("the list still holds what the pre-filter passed", model.includes("scraped-pass") && !model.includes("scraped-reject"), model.join(","));
  check("and says how many pastes it added", said.some((m) => /pasted/.test(m)), said.join(" | "));
  // Re-review N3 (22 October 2026): an estimated paste stayed on only the
  // --model-scorer list, and the skill's own Step 2 runs work-list without it,
  // so the role the page said "is scored at the session's next sitting" never
  // reached a sitting. A paste whose only score is an estimate is on every
  // list until a model scores it.
  const plain = await buildWorkList(P, { note: () => undefined });
  check("the plain list has the unscored pastes", plain.includes("pasted-seen") && plain.includes("pasted-after"), plain.join(","));
  check("and the paste whose only score is an estimate, whatever its age", plain.includes("pasted-old-estimate"), plain.join(","));
  check("but not one a model scored", !plain.includes("pasted-scored"), plain.join(","));
  check("and the pastes come first there too", plain.slice(0, 4).every((id) => id.startsWith("pasted-")), plain.join(","));
  await writeFile(join(P, "status-overrides.json"), JSON.stringify({ "pasted-old-estimate": { status: "Applied", updated_at: NOW.toISOString() } }));
  const touched = await buildWorkList(P, { note: () => undefined });
  check("an estimated paste the operator has acted on is theirs, on the plain list as well", !touched.includes("pasted-old-estimate"), touched.join(","));

  // Between two pre-filter runs the desktop app can push hundreds of new ads,
  // and each unread one would be a read on every call. Past 500 the rest wait
  // for the next pre-filter, which passes a paste by its source, and the list
  // says so.
  const B = join(ROOT, "sync", "busy");
  await mkdir(join(B, "raw"), { recursive: true });
  await mkdir(join(B, "jobs"), { recursive: true });
  await writeFile(join(B, "queue.json"), JSON.stringify({ pass: [], reject: [], verdicts: [] }));
  for (let i = 0; i < 503; i++) await writeFile(join(B, "raw", `pushed-${String(i).padStart(3, "0")}.json`), JSON.stringify({ source: "seek" }));
  const busy: string[] = [];
  await buildWorkList(B, { note: (m) => busy.push(m) });
  check("past 500 unread ads the rest are left for the next pre-filter, and the list says how many", busy.some((m) => /^\[work-list\] 3 ad\(s\) the pre-filter has not seen were not read/.test(m)), busy.join(" | "));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
