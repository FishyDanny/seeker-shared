// A review approves the words that were read, not the role.
//
// Added 7 October 2026: Danny asked that every application be checked before
// it is sent. With the policy's requireReview on, the autopilot sends a role
// only when its current resume text and letter match a recorded review.

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentDigest, readReviews, reviewMatches } from "../src/apply/document-review.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-review-"));
await mkdir(join(root, "resumes"), { recursive: true });
await mkdir(join(root, "cover-letters"), { recursive: true });
const id = "partech-inc-software-engineer-20e21878";
await writeFile(join(root, "resumes", `${id}.txt`), "Sam Example\nSoftware Engineer\n\nEXPERIENCE\n- Built harbourline.example.\n");
await writeFile(join(root, "cover-letters", `${id}.json`), JSON.stringify({ paragraphs: ["One.", "Two."] }));

check("no reviews file reads as none recorded", Object.keys(await readReviews(root)).length === 0);

const digest = await documentDigest(root, id);
check("a role with a resume has a digest", digest !== null && digest.length === 16, String(digest));
const reviews = { [id]: { digest: digest ?? "", reviewed_at: "2026-10-07T00:00:00.000Z", note: "Leads with Harbourline Tax." } };
check("the reviewed documents match their review", reviewMatches(reviews, id, await documentDigest(root, id)));

await writeFile(join(root, "cover-letters", `${id}.json`), JSON.stringify({ paragraphs: ["One.", "Two, rewritten."] }));
check("a rewritten letter is no longer covered", !reviewMatches(reviews, id, await documentDigest(root, id)));

await writeFile(join(root, "cover-letters", `${id}.json`), JSON.stringify({ paragraphs: ["One.", "Two."] }));
await writeFile(join(root, "cover-letter-edits.json"), JSON.stringify({ [id]: { paragraphs: ["One.", "Two, as Sam edited it."] } }));
check("an operator's edit changes what is sent, so the review no longer covers it", !reviewMatches(reviews, id, await documentDigest(root, id)));

await writeFile(join(root, "cover-letter-edits.json"), "{}");
await writeFile(join(root, "resumes", `${id}.txt`), "Sam Example\nSoftware Engineer\n\nEXPERIENCE\n- Built harbourline.example for property clients.\n");
check("a rewritten resume is no longer covered", !reviewMatches(reviews, id, await documentDigest(root, id)));

check("a role nobody reviewed is not covered", !reviewMatches(reviews, "other-role-1", await documentDigest(root, "other-role-1")));
check("a role with no resume has no digest and no cover", (await documentDigest(root, "missing-1")) === null);

await writeFile(join(root, "document-reviews.json"), "{ not json");
let threw = false;
try {
  await readReviews(root);
} catch {
  threw = true;
}
check("a reviews file that will not parse stops, rather than reading as none", threw);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
