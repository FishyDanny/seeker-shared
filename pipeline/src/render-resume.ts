// Pipeline step 4 — turn each sync/resumes/<id>.txt into a named PDF.
//
// Purely mechanical. The model writes the resume prose; this only lays it out.
// Keeping rendering out of the model's hands means the ATS-safety constraints
// (single column, Helvetica, no graphics) are structural rather than a prompt
// instruction that can be forgotten.
//
// The PDF is named for the person who reads it — `Sam-Example-Net-Developer-Allied-
// Credit.pdf`, not `allied-credit-pty-ltd-net-developer-e8c0db06.pdf`. It is
// uploaded verbatim and sits in the recruiter's document list, so the filename is
// part of the application rather than an internal detail. See resume-filename.ts.
//
// The ad id stays the key for everything else: the body is still `<id>.txt` and
// the evaluation is still `<id>.json`. The name that was written is recorded on
// the evaluation's `resume_path`, so nothing downstream reconstructs it — a
// second implementation would be a second answer to "which file goes to this
// employer", and the driver attaches by name.

import { readdir, readFile, writeFile, mkdir, unlink, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resumeFileName, uniqueResumeFileName } from "./resume-filename.js";
import { deriveAnswerBank } from "./apply/answers.js";
import type { JobOpportunity } from "./types.js";
import { dirname, join } from "node:path";
import { sendableIds } from "./work-list.js";
import { documentDigest, readReviews, reviewMatches } from "./apply/document-review.js";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { buildResumePdf, DEFAULT_TEMPLATE, TEMPLATES } from "./pdf.js";

async function main(): Promise<void> {
  const profile = await loadProfile();
  await mkdir(profile.resumesDir, { recursive: true });

  // RESUME_TEMPLATE picks the layout. Unknown names are rejected rather than
  // silently falling back, so a typo cannot quietly ship the wrong template
  // across a whole batch.
  const template = process.env.RESUME_TEMPLATE ?? DEFAULT_TEMPLATE;
  if (!(template in TEMPLATES)) {
    console.error(
      `render: unknown template "${template}". Available: ${Object.keys(TEMPLATES).join(", ")}`,
    );
    process.exit(1);
  }

  // Remaining positional arg, if any, is a single job id to re-render.
  const only = stripProfileArgs().find((a) => !a.startsWith("--"));
  const staleOnly = process.argv.includes("--stale");
  let sources: string[];

  if (only !== undefined) {
    sources = [`${only.replace(/\.(txt|pdf)$/, "")}.txt`];
  } else {
    sources = (await readdir(profile.resumesDir)).filter((f) => f.endsWith(".txt"));
  }
  // --sendable: only roles the autopilot could send today. A section refresh
  // touches every unsent body on disk (3,528 on 1 October 2026), and rendering
  // all of them before an apply round costs hours on the Pi for roles that are
  // closed or hand off to an employer's own site.
  //
  // --reviewed: roles whose current documents carry a review, which with the
  // policy's requireReview are the only ones the autopilot sends. Added 12
  // October 2026: sendableIds holds roles with a Quick Apply verdict, and the
  // autopilot also sends SEEK roles whose applyability was never checked, so
  // six approved roles had their resumes rewritten by the reviewer, were left
  // out of `--stale --sendable`, and reached SEEK's last step with no PDF to
  // attach. Given both flags, a role in either set is rendered.
  const wantSendable = process.argv.includes("--sendable");
  const wantReviewed = process.argv.includes("--reviewed");
  if (wantSendable || wantReviewed) {
    const syncRoot = dirname(profile.jobsDir);
    const keep = new Set<string>();
    if (wantSendable) for (const id of await sendableIds(syncRoot)) keep.add(id);
    if (wantReviewed) {
      const reviews = await readReviews(syncRoot);
      for (const id of Object.keys(reviews)) {
        if (reviewMatches(reviews, id, await documentDigest(syncRoot, id))) keep.add(id);
      }
    }
    sources = sources.filter((s) => keep.has(s.slice(0, -4)));
  }

  if (sources.length === 0) {
    console.log("render: no resume bodies found");
    return;
  }

  // The candidate's name comes from USER.md, once, for the whole run.
  const bank = await deriveAnswerBank(profile.slug, profile.sotPath);
  const fullName = bank.answers.find((a) => a.key === "full_name")?.value ?? "";

  // Which id owns which PDF on disk.
  //
  // A collision guard is needed because two roles at the same company with the
  // same title would otherwise share a file, and the driver attaches by name —
  // the second application would upload the first one's resume.
  //
  // But a name must not collide with ITSELF. The first version compared against
  // every PDF in the directory, so re-rendering a role found its own previous
  // output already "taken" and appended a hash: one role came out as
  // `...-Sunton-Tech-ee416689.pdf` on its second render for no reason. Ownership
  // is read from each evaluation's `resume_path`, so a role can always reclaim
  // the name it already had.
  const ownerOf = new Map<string, string>();
  for (const file of (await readdir(profile.jobsDir).catch(() => [])).filter((f) =>
    f.endsWith(".json"),
  )) {
    try {
      const evaluation = JSON.parse(
        await readFile(join(profile.jobsDir, file), "utf8"),
      ) as JobOpportunity;
      if (evaluation.resume_path) {
        ownerOf.set(evaluation.resume_path.toLowerCase(), file.slice(0, -5));
      }
    } catch {
      // An unreadable evaluation just contributes no ownership claim.
    }
  }

  let rendered = 0;
  for (const source of sources) {
    const id = source.slice(0, -4);
    let text: string;
    try {
      text = await readFile(join(profile.resumesDir, source), "utf8");
    } catch {
      console.warn(`render: missing ${source}`);
      continue;
    }

    if (text.trim() === "") {
      console.warn(`render: ${source} is empty, skipping`);
      continue;
    }

    // Name the PDF for the person reading it, not for the pipeline. The body
    // stays `<id>.txt` and the evaluation stays `<id>.json`; only this artefact
    // leaves the machine, so only this one gets a human name.
    let evaluation: JobOpportunity | null = null;
    try {
      evaluation = JSON.parse(
        await readFile(join(profile.jobsDir, `${id}.json`), "utf8"),
      ) as JobOpportunity;
    } catch {
      // No evaluation is normal for a hand-written body; fall back to the id.
    }

    // --stale: only a body whose PDF is missing or older than it. The autopilot
    // will not upload a PDF older than its text (it would carry whatever the text
    // said before it was rewritten), so this is exactly the set it would skip,
    // and it costs seconds rather than a re-render of every resume on disk.
    if (staleOnly) {
      const pdfName = evaluation?.resume_path ?? `${id}.pdf`;
      try {
        const [body, pdf] = await Promise.all([
          stat(join(profile.resumesDir, source)),
          stat(join(profile.resumesDir, pdfName)),
        ]);
        if (pdf.mtimeMs >= body.mtimeMs) continue;
      } catch {
        // No PDF at the recorded name: render one.
      }
    }

    const preferred =
      evaluation && fullName !== ""
        ? resumeFileName({
            fullName,
            jobTitle: evaluation.job_title ?? "",
            company: evaluation.company ?? "",
          })
        : "";
    // Names claimed by a DIFFERENT role. This id's own current and previous
    // names are excluded, so re-rendering is idempotent.
    const claimedByOthers = new Set(
      [...ownerOf.entries()].filter(([, owner]) => owner !== id).map(([name]) => name),
    );
    const fileName = uniqueResumeFileName(preferred, id, claimedByOthers);
    ownerOf.set(fileName.toLowerCase(), id);

    const lines = text.replace(/\r\n/g, "\n").split("\n");
    await writeFile(join(profile.resumesDir, fileName), buildResumePdf(lines, { template }));

    // Record the name on the evaluation. Everything downstream — the dashboard
    // link, the driver's upload — reads `resume_path` rather than rebuilding the
    // name, so there is exactly one answer to "which file goes to this employer".
    if (evaluation && evaluation.resume_path !== fileName) {
      const previous = evaluation.resume_path;
      evaluation.resume_path = fileName;
      await writeFile(
        join(profile.jobsDir, `${id}.json`),
        `${JSON.stringify(evaluation, null, 2)}\n`,
        "utf8",
      );
      // Remove the superseded PDF, but only when the name actually changed.
      // Leaving both would put two resumes for one role in the directory, and
      // the driver picks by name.
      if (previous && previous !== fileName && existsSync(join(profile.resumesDir, previous))) {
        await unlink(join(profile.resumesDir, previous)).catch(() => undefined);
        ownerOf.delete(previous.toLowerCase());
      }
    }

    rendered += 1;
    console.log(`rendered ${fileName}`);
  }

  console.log(`render [${profile.slug}]: ${rendered} resume(s) written using "${template}"`);
}

main().catch((err: unknown) => {
  console.error("render failed:", err);
  process.exit(1);
});
