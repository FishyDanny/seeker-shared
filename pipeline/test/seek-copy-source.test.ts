/**
 * A role whose duplicate-group primary came from Jora is sent through its SEEK
 * copy.
 *
 * On 26 September 2026 the Humello "Backend Developer" ad was scraped from Jora
 * first and from SEEK second, so dedupe made the Jora copy the primary. The
 * work list scores only primaries, and the autopilot drops any candidate whose
 * raw URL is not a SEEK job page as `unreadable`. So the role was scored, and
 * then could never be sent, and the log read like a role nobody could read.
 * The workaround was landing the same evaluation again under the SEEK id,
 * which puts one role on the board twice.
 *
 * Now the gather step looks in queue.json for a copy of the same role whose
 * raw URL is a SEEK job page, and uses that copy's URL and board id for the
 * send. The evaluation, resume and letter stay under the primary's id, and the
 * candidate records which raw ad supplied the URL.
 */

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCandidates } from "../src/apply/autopilot.js";
import { checkDuplicate, makeEntry, type Ledger } from "../src/apply/ledger.js";
import type { Profile } from "../src/profile.js";
import type { DuplicateGroup, JobOpportunity, RawAd } from "../src/types.js";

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

const JORA_ID = "humello-backend-developer-ccacce77";
const SEEK_ID = "humello-backend-developer-c15f11a8";
const SEEK_JOB_ID = "94877637";
const SEEK_URL = `https://www.seek.com.au/job/${SEEK_JOB_ID}`;
const JORA_URL = "https://au.jora.com/job/Backend-Developer-ccacce77";
const NOW = new Date("2026-09-27T00:00:00.000Z");

function rawAd(id: string, url: string, source: "seek" | "jora" | "pasted"): RawAd {
  return {
    id,
    source,
    job_title: "Backend Developer",
    company: "Humello",
    url,
    body: "Humello is hiring a backend developer to build APIs in TypeScript.",
    body_hash: "abc",
    scraped_at: "2026-09-26T01:00:00.000Z",
  };
}

const evaluation = {
  job_title: "Backend Developer",
  company: "Humello",
  fitness_score: 82,
  scored_by: "skill",
  source_of_truth_blocks: ["block:work-a"],
} as unknown as JobOpportunity;

interface Fixture {
  root: string;
  profile: Profile;
}

async function fixture(ads: RawAd[], duplicates: DuplicateGroup[] | undefined): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "seeker-seek-copy-"));
  const jobsDir = join(root, "jobs");
  const rawDir = join(root, "raw");
  await mkdir(jobsDir, { recursive: true });
  await mkdir(rawDir, { recursive: true });
  await writeFile(join(jobsDir, `${JORA_ID}.json`), JSON.stringify(evaluation), "utf8");
  for (const ad of ads) {
    await writeFile(join(rawDir, `${ad.id}.json`), JSON.stringify(ad), "utf8");
  }
  const queueFile = join(root, "queue.json");
  await writeFile(
    queueFile,
    JSON.stringify({
      generated_at: "2026-09-26T02:00:00.000Z",
      filter: "title rules",
      pass: ads.map((a) => a.id),
      reject: [],
      errors: [],
      verdicts: [],
      ...(duplicates === undefined ? {} : { duplicates }),
    }),
    "utf8",
  );
  const profile = { slug: "danny", jobsDir, rawDir, queueFile } as unknown as Profile;
  return { root, profile };
}

// 1. A Jora primary with a SEEK copy is sendable through the copy.
{
  const { root, profile } = await fixture(
    [rawAd(JORA_ID, JORA_URL, "jora"), rawAd(SEEK_ID, SEEK_URL, "seek")],
    [{ primary: JORA_ID, copies: [SEEK_ID] }],
  );
  const gathered = await readCandidates(profile, 70, ["skill"]);
  const candidate = gathered.candidates[0];
  check("a Jora primary with a SEEK copy becomes a candidate", gathered.candidates.length === 1, `got ${gathered.candidates.length}`);
  check("it is not counted as unreadable", gathered.dropped.unreadable === 0, `unreadable=${gathered.dropped.unreadable}`);
  check("the candidate keeps the primary's id, so evaluation, resume and letter stay where they are", candidate?.id === JORA_ID, candidate?.id);
  check("the send goes to the SEEK copy's URL", candidate?.url === SEEK_URL, candidate?.url);
  check("the SEEK job id comes from the copy", candidate?.boardJobId === SEEK_JOB_ID, candidate?.boardJobId);
  check("the board is seek", candidate?.board === "seek", candidate?.board);
  check("the candidate records which raw ad supplied the URL", candidate?.urlFrom === SEEK_ID, candidate?.urlFrom);
  check("the resume file is the primary's", candidate?.resumeFile === `${JORA_ID}.pdf`, candidate?.resumeFile);

  // 3. The ledger guard still refuses a second send.
  //
  // The hand-landed workaround on 26 September sent the role under the SEEK id,
  // so a real ledger holds exactly this row: a different job_id from the
  // candidate's, the same posting and the same employer and title.
  if (candidate) {
    const key = {
      company: candidate.company,
      title: candidate.title,
      board: candidate.board,
      board_job_id: candidate.boardJobId,
    };
    const samePosting: Ledger = {
      version: 1,
      entries: [
        makeEntry({
          company: "Humello",
          title: "Backend Developer",
          board: "seek",
          job_id: SEEK_ID,
          board_job_id: SEEK_JOB_ID,
          authorised_by: "operator",
          submitted_at: "2026-09-26T03:00:00.000Z",
        }),
      ],
    };
    const exact = checkDuplicate(samePosting, key, 30, NOW);
    check("the ledger guard still stops a second send of the same posting", exact.duplicate, exact.reason);

    const sameRole: Ledger = {
      version: 1,
      entries: [
        makeEntry({
          company: "Humello Pty Ltd",
          title: "Backend Developer",
          board: "jora",
          job_id: "some-other-id",
          authorised_by: "policy",
          submitted_at: "2026-09-20T03:00:00.000Z",
        }),
      ],
    };
    const byRole = checkDuplicate(sameRole, key, 30, NOW);
    check("and a row keyed only on employer and role, from another board, still blocks it", byRole.duplicate, byRole.reason);
  }
  await rm(root, { recursive: true, force: true });
}

// 2. A Jora primary with no SEEK copy is still dropped as unreadable.
{
  const { root, profile } = await fixture([rawAd(JORA_ID, JORA_URL, "jora")], []);
  const gathered = await readCandidates(profile, 70, ["skill"]);
  check("a Jora primary with no copy at all is not a candidate", gathered.candidates.length === 0, `got ${gathered.candidates.length}`);
  check("and is counted as unreadable", gathered.dropped.unreadable === 1, `unreadable=${gathered.dropped.unreadable}`);
  await rm(root, { recursive: true, force: true });
}

{
  const OTHER_JORA = "humello-backend-developer-11111111";
  const { root, profile } = await fixture(
    [rawAd(JORA_ID, JORA_URL, "jora"), rawAd(OTHER_JORA, "https://au.jora.com/job/Backend-Developer-11111111", "jora")],
    [{ primary: JORA_ID, copies: [OTHER_JORA] }],
  );
  const gathered = await readCandidates(profile, 70, ["skill"]);
  check("a Jora primary whose only copy is also not a SEEK page is not a candidate", gathered.candidates.length === 0, `got ${gathered.candidates.length}`);
  check("and is counted as unreadable", gathered.dropped.unreadable === 1, `unreadable=${gathered.dropped.unreadable}`);
  await rm(root, { recursive: true, force: true });
}

{
  const { root, profile } = await fixture([rawAd(JORA_ID, JORA_URL, "jora")], undefined);
  const gathered = await readCandidates(profile, 70, ["skill"]);
  check(
    "a queue that dedupe has not annotated changes nothing: still unreadable",
    gathered.candidates.length === 0 && gathered.dropped.unreadable === 1,
  );
  await rm(root, { recursive: true, force: true });
}

// 4. The evaluation is on a COPY and the SEEK listing is the group's primary.
//
// Since 4 October 2026 the work list does not score a fresh primary whose role
// already holds a score under another listing, so a role scored under Jora
// stays scored under Jora when its SEEK listing later becomes the primary.
// The lookup went primary -> copies only, and that role would have been
// dropped as unreadable: scored, never sent, and nothing saying why.
{
  const { root, profile } = await fixture(
    [rawAd(JORA_ID, JORA_URL, "jora"), rawAd(SEEK_ID, SEEK_URL, "seek")],
    [{ primary: SEEK_ID, copies: [JORA_ID] }],
  );
  const gathered = await readCandidates(profile, 70, ["skill"]);
  const candidate = gathered.candidates[0];
  check("a scored Jora copy whose SEEK listing is the primary becomes a candidate", gathered.candidates.length === 1, `got ${gathered.candidates.length}`);
  check("it keeps its own id, evaluation and resume", candidate?.id === JORA_ID && candidate?.resumeFile === `${JORA_ID}.pdf`, candidate?.id);
  check("and is sent through the primary's SEEK URL", candidate?.url === SEEK_URL && candidate?.boardJobId === SEEK_JOB_ID, candidate?.url);
  check("which it records", candidate?.urlFrom === SEEK_ID, candidate?.urlFrom);
  await rm(root, { recursive: true, force: true });
}

// 5. A SEEK link he pasted is never the listing a role is sent through
// (final review C6 = D1, 22 October 2026). He pasted it to check and send
// himself; a Jora role grouped with it by dedupe was a candidate sending
// through the pasted URL, which the pasted gate (read off the candidate's own
// ad) never saw.
{
  const PASTED_ID = "humello-backend-developer-pasted01";
  const { root, profile } = await fixture(
    [rawAd(JORA_ID, JORA_URL, "jora"), rawAd(PASTED_ID, SEEK_URL, "pasted")],
    [{ primary: JORA_ID, copies: [PASTED_ID] }],
  );
  const gathered = await readCandidates(profile, 70, ["skill"]);
  check("a Jora role whose only SEEK listing he pasted is not a candidate", gathered.candidates.length === 0, JSON.stringify(gathered.candidates.map((c) => c.urlFrom)));
  check("and is counted as unreadable, as one with no SEEK listing is", gathered.dropped.unreadable === 1, `unreadable=${gathered.dropped.unreadable}`);
  await rm(root, { recursive: true, force: true });
}
{
  const PASTED_ID = "humello-backend-developer-pasted01";
  const { root, profile } = await fixture(
    [rawAd(JORA_ID, JORA_URL, "jora"), rawAd(PASTED_ID, "https://www.seek.com.au/job/94877699", "pasted"), rawAd(SEEK_ID, SEEK_URL, "seek")],
    [{ primary: JORA_ID, copies: [PASTED_ID, SEEK_ID] }],
  );
  const gathered = await readCandidates(profile, 70, ["skill"]);
  const candidate = gathered.candidates[0];
  check(
    "with a scraped SEEK listing beside the pasted one, it is sent through the scraped one",
    candidate?.urlFrom === SEEK_ID && candidate?.url === SEEK_URL,
    JSON.stringify(candidate === undefined ? null : { urlFrom: candidate.urlFrom, url: candidate.url }),
  );
  await rm(root, { recursive: true, force: true });
}

// A candidate whose duplicate group holds a listing he pasted records it, so
// the pasted gate can stop the role (final review C-N2, 22 October 2026),
// whichever listing the evaluation sits on.
{
  const PASTED_ID = "humello-backend-developer-pasted01";
  const { root, profile } = await fixture(
    [rawAd(JORA_ID, JORA_URL, "jora"), rawAd(PASTED_ID, "https://www.seek.com.au/job/94877699", "pasted"), rawAd(SEEK_ID, SEEK_URL, "seek")],
    [{ primary: JORA_ID, copies: [PASTED_ID, SEEK_ID] }],
  );
  const gathered = await readCandidates(profile, 70, ["skill"]);
  check("a candidate whose group holds a pasted listing names it", gathered.candidates[0]?.pastedCopy === PASTED_ID, String(gathered.candidates[0]?.pastedCopy));
  await rm(root, { recursive: true, force: true });
}
{
  const { root, profile } = await fixture(
    [rawAd(JORA_ID, JORA_URL, "jora"), rawAd(SEEK_ID, SEEK_URL, "seek")],
    [{ primary: JORA_ID, copies: [SEEK_ID] }],
  );
  const gathered = await readCandidates(profile, 70, ["skill"]);
  check("a candidate whose group holds none names none", gathered.candidates[0] !== undefined && gathered.candidates[0].pastedCopy === undefined, String(gathered.candidates[0]?.pastedCopy));
  await rm(root, { recursive: true, force: true });
}

// A SEEK primary is untouched by any of this.
{
  const { root, profile } = await fixture([rawAd(JORA_ID, SEEK_URL, "seek")], []);
  const gathered = await readCandidates(profile, 70, ["skill"]);
  const candidate = gathered.candidates[0];
  check(
    "a primary that is itself a SEEK page is sent from its own URL",
    candidate?.url === SEEK_URL && candidate?.boardJobId === SEEK_JOB_ID,
  );
  check("and records no other ad as the URL's source", candidate?.urlFrom === undefined, String(candidate?.urlFrom));
  await rm(root, { recursive: true, force: true });
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
