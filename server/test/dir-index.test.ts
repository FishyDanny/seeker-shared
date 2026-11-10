// The parsed-records index behind the board, and the duplicate collapse.
//
// The index replaced a cache that re-parsed every evaluation on every hit and
// read every raw ad on every request (14 October 2026: ten seconds for the
// board on the Pi). What it must keep from the old behaviour is checked here:
// a file added is seen at once, a file rewritten in place is seen by the next
// full check, and a directory that cannot be read is an error rather than an
// empty board.

import { mkdtemp, mkdir, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DirIndex } from "../src/dir-index.js";
import { StorageUnavailableError } from "../src/storage.js";
import { dedupeAds } from "../src/dedupe.js";
import type { ScrapedAd } from "../src/raw-types.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` - ${extra}` : ""}`);
  }
}

interface Rec {
  id: string;
  n: number;
}
const parse = (text: string): Rec | null => {
  const r = JSON.parse(text) as Partial<Rec>;
  return typeof r.id === "string" && typeof r.n === "number" ? { id: r.id, n: r.n } : null;
};

const root = await mkdtemp(join(tmpdir(), "seeker-dir-index-"));
const dir = join(root, "jobs");
await mkdir(dir);
const write = (id: string, n: number): Promise<void> => writeFile(join(dir, `${id}.json`), JSON.stringify({ id, n }));

// A long window, so anything seen below is seen because the directory moved
// or because the window was reopened, never because time ran out.
const index = new DirIndex<Rec>(dir, { subject: "test", parse, missingIsEmpty: false, freshMs: 60_000 });

await write("a", 1);
await write("b", 2);
let snap = await index.snapshot();
check("every file is read on the first look", snap.byId.size === 2 && snap.byId.get("a")?.n === 1);
const firstVersion = snap.version;

snap = await index.snapshot();
check("an unchanged directory keeps its version", snap.version === firstVersion);

await write("c", 3);
snap = await index.snapshot();
check("a file added is seen at once, inside the window", snap.byId.get("c")?.n === 3, JSON.stringify([...snap.byId.keys()]));
check("and moves the version", snap.version > firstVersion);

// Rewritten in place: same name, so the directory's mtime does not move. The
// file's own mtime is pushed forward so the test does not depend on the
// filesystem's timestamp resolution.
await write("a", 10);
const later = new Date(Date.now() + 5000);
await utimes(join(dir, "a.json"), later, later);
snap = await index.snapshot();
check("a rewrite in place waits for the full check", snap.byId.get("a")?.n === 1);
index.invalidate();
snap = await index.snapshot();
check("and the full check reads it again", snap.byId.get("a")?.n === 10, String(snap.byId.get("a")?.n));

await writeFile(join(dir, "broken.json"), "{ not json");
snap = await index.snapshot();
check("a file that will not parse is counted, not dropped silently", snap.skipped === 1 && !snap.byId.has("broken"));
check("and is still present, because a malformed evaluation is still one", snap.present.has("broken"));

await rm(join(dir, "b.json"));
snap = await index.snapshot();
check("a file removed is gone at once", !snap.byId.has("b") && !snap.present.has("b"));

const [x, y] = await Promise.all([
  (index.invalidate(), index.snapshot()),
  index.snapshot(),
]);
check("two requests at once share one check", x === y);

const missing = new DirIndex<Rec>(join(root, "nowhere"), { subject: "missing raw", parse, missingIsEmpty: true });
snap = await missing.snapshot();
check("a missing directory that may be missing is empty", snap.byId.size === 0 && snap.skipped === 0);

const required = new DirIndex<Rec>(join(root, "nowhere"), { subject: "missing jobs", parse, missingIsEmpty: false });
let threw: unknown = null;
try {
  await required.snapshot();
} catch (err) {
  threw = err;
}
check("a directory that must exist and does not is a storage error, never an empty board", threw instanceof StorageUnavailableError);

// A file where the directory should be: unreadable as a directory.
await writeFile(join(root, "afile"), "x");
const notDir = new DirIndex<Rec>(join(root, "afile"), { subject: "not a dir", parse, missingIsEmpty: true });
threw = null;
try {
  await notDir.snapshot();
} catch (err) {
  threw = err;
}
check("a path that is not a directory is a storage error even where missing means empty", threw instanceof StorageUnavailableError);

// ---- the duplicate collapse, which was quadratic --------------------------

function ad(id: string, at: string, verdict: ScrapedAd["verdict"] = "unfiltered"): ScrapedAd {
  return {
    id,
    job_title: "Analyst",
    company: "Acme",
    url: `https://example.test/${id}`,
    body: "",
    body_chars: 10,
    scraped_at: at,
    verdict,
    evaluated: false,
  };
}
const ads = [
  ad("p1", "2026-10-02T00:00:00Z"),
  ad("c1", "2026-10-01T00:00:00Z", "pass"),
  ad("c2", "2026-10-03T00:00:00Z"),
  ad("p2", "2026-10-04T00:00:00Z"),
  ad("solo", "2026-10-05T00:00:00Z"),
];
const { ads: rows, collapsed } = dedupeAds(ads, [
  { primary: "p1", copies: ["p1", "c1", "c2"] },
  { primary: "p2", copies: ["p2", "gone"] },
]);
check("copies fold into their primary", rows.length === 3 && collapsed === 2, `${rows.length} rows, ${collapsed} collapsed`);
const p1 = rows.find((r) => r.id === "p1");
check("the primary lists every sighting, oldest first", p1?.sightings?.map((s) => s.id).join(",") === "c1,p1,c2");
check("a pass on any copy is a pass", p1?.verdict === "pass");
check("a copy no longer on disk is ignored", rows.find((r) => r.id === "p2")?.duplicate_count === 0);
check("a role seen once still carries its one sighting", rows.find((r) => r.id === "solo")?.sightings?.length === 1);

const many: ScrapedAd[] = [];
const groups: Array<{ primary: string; copies: string[] }> = [];
for (let i = 0; i < 20_000; i += 1) many.push(ad(`ad-${i}`, "2026-10-01T00:00:00Z"));
for (let i = 0; i < 20_000; i += 4) groups.push({ primary: `ad-${i}`, copies: [`ad-${i + 1}`, `ad-${i + 2}`] });
const t0 = performance.now();
const big = dedupeAds(many, groups);
const ms = performance.now() - t0;
check("twenty thousand ads collapse in well under a second", ms < 1000 && big.collapsed === 10_000, `${ms.toFixed(0)}ms`);

await rm(root, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
