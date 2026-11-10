// Pipeline step 3, without a language model.
//
// This is the deterministic counterpart to the `seek-intelligence` skill. It
// reads the same queue, writes the same two artefacts, and is checked by the
// same validator — it is a different implementation of step 3, not a different
// step. The skill remains available and remains better; this exists so the
// pipeline can run end to end on a machine with no model at all, or with a
// 45 MB embedding model that only ever ranks and never writes.
//
//   npm run score -- --profile danny                 lexical, no model at all
//   npm run score -- --profile danny --semantic      + a small embedding model
//   npm run score -- --profile danny --dry-run       print, write nothing
//   npm run score -- --profile danny --benchmark     measure against the skill
//   npm run score -- --profile danny --rescore       re-score already-scored ads
//   npm run score -- --profile danny <id> [<id>...]  score named ads, queue or not
//
// The benchmark is part of the tool rather than a one-off script on purpose. The
// accuracy claims in the header of `scoring/evaluate.ts` are only worth
// something if the operator can reproduce them, and they will drift as USER.md
// grows — a scorer whose calibration silently rots is worse than one that says
// it is uncalibrated.

import { mkdir, readFile, readdir, writeFile, access } from "node:fs/promises";
import { join, dirname } from "node:path";
import { CONFIG } from "./config.js";
import { loadEnv } from "./env.js";
import { buildWorkList } from "./work-list.js";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { createSemanticIndex, type SemanticIndex } from "./scoring/embed.js";
import { evaluateAd, matchRequirements, type Evaluation } from "./scoring/evaluate.js";
import { extractRequirements } from "./scoring/requirements.js";
import { loadProfileIndex, writableBlocks, type ProfileIndex } from "./scoring/profile-index.js";
import { buildResume, type ResumeResult } from "./scoring/resume.js";
import { detectRestriction, graduationStatus, type GraduationStatus } from "./restricted.js";
import { digestBlock, hashesForCitations, type BlockHashes } from "./sot-digest.js";
import type { JobOpportunity, Queue, RawAd } from "./types.js";

interface Options {
  dryRun: boolean;
  semantic: boolean;
  benchmark: boolean;
  rescore: boolean;
  ai: boolean;
  /** Passed through to the model-backed scorer this step delegates to. */
  limit: number;
  mode: "prose" | "slots" | null;
  /** Ad ids named on the command line. Bypasses the queue entirely. */
  ids: string[];
}

/**
 * Flags that take a value, so the value is not mistaken for an ad id.
 *
 * `--profile` was the only one, and the filter below tested for it by name. Then
 * this step began delegating to `ai-score.ts`, which has `--limit` and `--mode`
 * — and `npm run score -- --profile x --limit 4` put "4" in `ids`, so the run
 * looked for an ad called "4", found none, and reported "no raw ad on disk". A
 * flag one half of a delegation understands and the other half turns into a
 * filename is the kind of thing nobody debugs twice.
 */
const VALUED_FLAGS = new Set(["--profile", "--limit", "--mode"]);

function readOptions(args: string[]): Options {
  const numberAfter = (name: string): number => {
    const i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? Number(args[i + 1]) || 0 : 0;
  };
  const after = (name: string): string | null => {
    const i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? (args[i + 1] ?? null) : null;
  };
  const mode = after("--mode");
  return {
    dryRun: args.includes("--dry-run"),
    semantic: args.includes("--semantic"),
    benchmark: args.includes("--benchmark"),
    rescore: args.includes("--rescore"),
    ai: args.includes("--ai"),
    limit: numberAfter("--limit"),
    mode: mode === "prose" || mode === "slots" ? mode : null,
    ids: args.filter((a, i) => {
      if (a.startsWith("-")) return false;
      // A bare word after a valued flag is that flag's value, not an ad id.
      return i === 0 || !VALUED_FLAGS.has(args[i - 1] ?? "");
    }),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readAd(profile: Profile, id: string): Promise<RawAd | null> {
  try {
    return JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as RawAd;
  } catch {
    return null;
  }
}

/**
 * The work list, applying the same two exclusions the skill applies.
 *
 * A duplicate copy is skipped because it is the same role as its primary, which
 * is already in the list — scoring both puts one role on the operator's board
 * twice, under two ids, with two resumes to choose between.
 */
const WRITE_TAILORED_ESTIMATES = false as boolean;

async function workList(profile: Profile, options: Options): Promise<string[]> {
  // One list for every scorer, and it reads liveness. See work-list.ts.
  return buildWorkList(dirname(profile.jobsDir), { ids: options.ids, rescore: options.rescore });
}

/**
 * Build the semantic index once for the whole run.
 *
 * The block side is identical for every ad, so embedding it per ad would be the
 * same work repeated. The requirement side is gathered up front by running the
 * (cheap, pure) extractor over every ad before any scoring happens.
 */
async function prepareSemantic(
  ads: RawAd[],
  index: ProfileIndex,
): Promise<{ semantic: SemanticIndex | null; reason: string }> {
  const phrases = new Set<string>();
  for (const ad of ads) {
    // Every requirement, not only the cue-extracted ones: a lexicon term the
    // profile's tags happen not to list gets a semantic second look too.
    for (const requirement of extractRequirements(ad.body, index.extraLexicon)) {
      phrases.add(requirement.term);
    }
  }
  const blocks = writableBlocks(index)
    .map((b) => ({
      id: b.id,
      text: [b.role, b.tags.join(", "), b.stack.join(", "), b.metrics.join(" ")].join(". "),
    }));

  const { index: semantic, reason } = await createSemanticIndex([...phrases], blocks);
  return { semantic, reason };
}

function toJobOpportunity(
  ad: RawAd,
  evaluation: Evaluation,
  resumeBlocks: string[],
  tier: string,
  digests: BlockHashes,
  person: GraduationStatus,
): JobOpportunity {
  // The resume's blocks join the audit trail: guardrail 3 wants every block the
  // output drew on recorded, and a block rendered into the resume was drawn on
  // whether or not it backed a talking point.
  const blocks = new Set<string>([...evaluation.source_of_truth_blocks, ...resumeBlocks]);

  return {
    id: ad.id,
    job_title: ad.job_title,
    company: ad.company,
    location: ad.location,
    salary_range: ad.salary_range,
    url: ad.url,
    date_found: ad.scraped_at,
    scraped_at: ad.scraped_at,
    evaluated_at: new Date().toISOString(),
    fitness_score: evaluation.fitness_score,
    gap_analysis: evaluation.gap_analysis,
    talking_points: evaluation.talking_points,
    resume_path: `${ad.id}.pdf`,
    status: "New Match",
    source_of_truth_blocks: [...blocks],
    ad_keywords_matched: evaluation.ad_keywords_matched,
    ad_keywords_missing: evaluation.ad_keywords_missing,
    score_breakdown: evaluation.score_breakdown,
    // Not in the schema's required set, and deliberately recorded: an operator
    // comparing a 68 written by the skill with a 68 written by this scorer is
    // comparing two different instruments, and nothing else on the record would
    // tell them which produced it.
    scored_by: tier,
    // What each cited block said at this moment, so an edit to USER.md that
    // supersedes a title or an end date can be found later instead of being
    // remembered. See sot-digest.ts.
    sot_block_hashes: hashesForCitations([...blocks], digests),
    // Deterministic either way, so both scoring paths record it identically.
    // A restriction is a fact about a sentence in the ad, not a judgement about
    // the candidate, which is why it belongs on this path as much as the other.
    restricted: detectRestriction(ad.body ?? "", person) ?? undefined,
  };
}

/** Measure this scorer against the evaluations the skill already wrote. */
async function benchmark(profile: Profile, index: ProfileIndex, semantic: SemanticIndex | null): Promise<void> {
  let files: string[];
  try {
    files = (await readdir(profile.jobsDir)).filter((f) => f.endsWith(".json"));
  } catch {
    console.log(`benchmark [${profile.slug}]: no evaluations to compare against`);
    return;
  }

  const rows: Array<{ id: string; mine: number; theirs: number }> = [];
  let skipped = 0;
  for (const file of files) {
    const existing = JSON.parse(await readFile(join(profile.jobsDir, file), "utf8")) as JobOpportunity;
    // Only compare against evaluations a model wrote. Comparing this scorer
    // against its own past output would report perfect agreement and mean
    // nothing.
    if (typeof existing.scored_by === "string" && existing.scored_by !== "skill") {
      skipped += 1;
      continue;
    }
    const ad = await readAd(profile, file.slice(0, -5));
    if (ad === null) {
      skipped += 1;
      continue;
    }
    const evaluation = evaluateAd(ad, index, semantic);
    rows.push({ id: ad.id, mine: evaluation.fitness_score, theirs: existing.fitness_score });
  }

  if (rows.length === 0) {
    console.log(`benchmark [${profile.slug}]: nothing to compare (${skipped} skipped)`);
    return;
  }

  const t = CONFIG.tailorThreshold;
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const missed: string[] = [];
  for (const row of rows) {
    const predicted = row.mine >= t;
    const actual = row.theirs >= t;
    if (predicted && actual) tp += 1;
    else if (predicted && !actual) fp += 1;
    else if (!predicted && actual) {
      fn += 1;
      missed.push(`${row.id} (skill ${row.theirs}, here ${row.mine})`);
    } else tn += 1;
  }

  const mae = rows.reduce((sum, r) => sum + Math.abs(r.mine - r.theirs), 0) / rows.length;
  const recall = tp + fn === 0 ? null : (100 * tp) / (tp + fn);
  const precision = tp + fp === 0 ? null : (100 * tp) / (tp + fp);

  console.log(`\nbenchmark [${profile.slug}]: ${rows.length} ads scored both ways (${skipped} skipped)`);
  console.log(`  mean absolute score difference: ${mae.toFixed(1)} points`);
  console.log(`  at the tailoring threshold (${t}):`);
  console.log(`    agreed shortlist      ${tp}`);
  console.log(`    extra shortlisted     ${fp}   (a resume built for a role the skill passed over)`);
  console.log(`    MISSED shortlist      ${fn}   (the expensive error)`);
  console.log(`    agreed rejection      ${tn}`);
  console.log(
    `  recall ${recall === null ? "n/a" : `${recall.toFixed(0)}%`}, ` +
      `precision ${precision === null ? "n/a" : `${precision.toFixed(0)}%`}`,
  );
  for (const miss of missed.slice(0, 10)) console.log(`    missed: ${miss}`);
  if (missed.length > 10) console.log(`    ...and ${missed.length - 10} more`);
}

import { runAiScoring } from "./ai-score.js";
import { judgementRoute } from "./judgement-route.js";
import { claudeCliRoute, modelRoute } from "./model-route.js";
import { withModelRunLock } from "./model-run.js";

async function main(): Promise<void> {
  // The key as it stands on disk. A key saved on the settings page after the
  // server started is in `.env` and not in the environment the server hands
  // down, so a scoring run started from the dashboard would not see it. The
  // real environment still wins (env.ts), so the Pi's compose-supplied key is
  // untouched.
  loadEnv();
  const args = stripProfileArgs();
  const options = readOptions(args);
  const profile = await loadProfile();

  // Delegate to a model when this host has one, and say so.
  //
  // One step called "score" for every caller -- the nightly, the dashboard
  // button, the desktop app -- with the instrument depending on what the host
  // can reach rather than on the caller knowing to ask for a different script.
  // That is what makes an API key and the built-in router worth having: neither
  // scored anything before, and neither could without every existing call site
  // learning a new name.
  //
  // Three ways it does NOT happen, and each is deliberate:
  //
  //  - `--deterministic` forces this scorer. There has to be a way to get the
  //    calibrated number back for a comparison, and `--benchmark` needs it.
  //  - `judgementBy: "claude-code"` (which `modelAccess: "claude-code"`
  //    implies) means a person's own Claude supplies
  //    judgement through the skill. Spending a provider call underneath that
  //    would produce two scores for one ad from two instruments, which is the
  //    silent mixing CLAUDE.md forbids.
  //  - No route at all. Then this scorer runs, as it always has.
  //
  // The second has an exception since 22 October 2026: with
  // `judgementFallbackMinutes` set and no sitting for that long, the key scores
  // the roles the policy could send (judgement-route.ts), and this scorer then
  // writes estimates for the rest, as it does when the session is on duty.
  //
  // `scored_by` records which one answered on every evaluation, so the
  // delegation never costs the ability to tell them apart afterwards.
  //
  // Danny's Claude subscription is a route too, since 23 October 2026, for a
  // profile `claudeCli.score` covers: with no key and no router this step
  // still delegates, and `runAiScoring` asks the CLI first. A session on duty
  // still means no delegation, CLI or not.
  const forced = args.includes("--deterministic");
  const judgement = await judgementRoute(dirname(profile.jobsDir));
  const onCli = claudeCliRoute(profile.slug, "score") !== null;
  if (judgement.route === "fallback") console.log(`[score] ${onCli ? "Claude answers through the CLI" : "the key answers"}: ${judgement.reason}`);
  const routed = judgement.route !== "session" && (onCli || modelRoute("gpt-4o-mini") !== null);
  if (!forced && (options.ai || routed)) {
    try {
      await runAiScoring(profile, options);
      if (judgement.route !== "fallback") return;
    } catch (err: unknown) {
      // Falling back rather than failing, because a scored board beats an empty
      // one and the two instruments are distinguishable on the record. Said at
      // error level with the cause, because a night that silently dropped to the
      // weaker instrument is a night whose numbers mean something different from
      // what the dashboard implies.
      console.error(
        `[score] the model route failed, so this run is falling back to deterministic scoring. ` +
          `Every evaluation it writes will say so in scored_by. Cause: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  const index = await loadProfileIndex(profile.sotPath);
  const person = graduationStatus(await readFile(profile.sotPath, "utf8"));

  const available = index.blocks.filter((b) => b.available);
  if (available.length === 0) {
    // Said to a person, not to whoever wrote this.
    //
    // This is the last step of the search, so somebody who pressed a button has
    // already waited several minutes to read it. It used to name a file path
    // inside a container and describe the refusal in the vocabulary of the
    // guardrail -- true, and useless to the one person who can act on it.
    //
    // The refusal itself is right and stays: scoring an ad against experience
    // that is not yet recorded would produce a number backed by nothing.
    const total = index.blocks.length;
    throw new Error(
      total === 0
        ? "There is nothing in your profile yet, so there is nothing to match jobs against. " +
          "Add what you have done on the Profile page — uploading your resume is the quickest " +
          "way — and then search again. The jobs found are kept, so nothing is lost."
        : `All ${String(total)} entries in your profile still have details left to fill in, so ` +
          "none of them can be used yet. Open the Profile page and finish the ones marked as " +
          "needing something, then search again. The jobs found are kept, so nothing is lost.",
    );
  }

  const ids = options.benchmark ? [] : await workList(profile, options);
  const ads: RawAd[] = [];
  for (const id of ids) {
    const ad = await readAd(profile, id);
    if (ad === null) {
      console.warn(`  ${id}: no raw ad on disk, skipped`);
      continue;
    }
    ads.push(ad);
  }

  let semantic: SemanticIndex | null = null;
  let tier = "deterministic-lexical";
  if (options.semantic) {
    const benchAds = options.benchmark
      ? await (async (): Promise<RawAd[]> => {
          const out: RawAd[] = [];
          for (const f of (await readdir(profile.jobsDir).catch(() => [])).filter((n) => n.endsWith(".json"))) {
            const ad = await readAd(profile, f.slice(0, -5));
            if (ad !== null) out.push(ad);
          }
          return out;
        })()
      : ads;
    const prepared = await prepareSemantic(benchAds, index);
    semantic = prepared.semantic;
    tier = semantic === null ? "deterministic-lexical" : "deterministic-semantic";
    console.log(`  ${prepared.reason}`);
  }

  if (options.benchmark) {
    await benchmark(profile, index, semantic);
    return;
  }

  if (ads.length === 0) {
    // Two different situations, and this reported the reassuring one for both.
    //
    // "Every queued ad already has an evaluation" is true when the queue had
    // something in it. When the queue is empty it is the vacuous reading of the
    // same sentence -- every one of no ads has been scored -- and it was printed
    // to somebody whose first search had found nothing at all. That is the exact
    // confusion this pipeline exists to prevent: nothing found and nothing left
    // to do look identical, and only one of them needs acting on.
    let queued = 0;
    try {
      const q = JSON.parse(await readFile(profile.queueFile, "utf8")) as Queue;
      queued = q.pass.length;
    } catch {
      queued = 0;
    }
    if (queued === 0) {
      console.log(
        `score [${profile.slug}]: 0 queued, 0 scored — nothing reached this step. ` +
          `No job ads got through the earlier steps, so there was nothing to score. ` +
          `That is a search that found nothing, not a search that is up to date.`,
      );
    } else {
      console.log(
        `score [${profile.slug}]: ${queued} queued, 0 scored — all of them already have ` +
          `an evaluation. That is a normal outcome (use --rescore to redo them).`,
      );
    }
    return;
  }

  // The index already holds every block's text, so the digests come free — no
  // second read of USER.md, and by construction they describe exactly the blocks
  // this run scored against.
  const digests: BlockHashes = {};
  for (const block of index.blocks) digests[block.id] = digestBlock(block.text);

  // Which track claimed each id, so a deterministically-scored role carries
  // the same badge as a skill-scored one.
  //
  // Without this the board would label a role or not depending on WHICH
  // implementation scored it, which is a difference the reader has no way to
  // interpret -- and `scored_by` already exists to make that distinction
  // where it is real. It is not real here: the track is the pre-filter's
  // answer and neither scorer has an opinion about it.
  const trackOf = new Map<string, string>();
  try {
    const q = JSON.parse(await readFile(profile.queueFile, "utf8")) as Queue;
    for (const v of q.verdicts ?? []) {
      if (typeof v.id === "string" && typeof v.track === "string" && v.track !== "") {
        trackOf.set(v.id, v.track);
      }
    }
  } catch {
    // No queue, so no labels. Ordinary when scoring ids named by hand.
  }

  if (!options.dryRun) {
    await mkdir(profile.jobsDir, { recursive: true });
    await mkdir(profile.resumesDir, { recursive: true });
  }

  const notes = new Set<string>();
  let written = 0;
  let shortlisted = 0;
  let resumesWritten = 0;
  let refusal: string | null = null;
  let refusalRemedy: string[] = [];
  const shortfalls: string[] = [];

  for (const ad of ads) {
    const evaluation = evaluateAd(ad, index, semantic);
    const clears = evaluation.fitness_score >= CONFIG.tailorThreshold;
    if (clears) shortlisted += 1;
    if (evaluation.shortfall !== null) shortfalls.push(`${ad.id}: ${evaluation.shortfall}`);

    // An estimate earns no tailored resume. The block below built one for
    // every keyword-shortlisted role -- 1,241 of them, 3-4 pages each -- and
    // is kept only for the benchmark; see scoring/instrument.ts.
    let resume: ResumeResult | null = null;
    if (clears && WRITE_TAILORED_ESTIMATES) {
      const matches = matchRequirements(
        extractRequirements(ad.body, index.extraLexicon),
        index,
        semantic,
      );
      const built = buildResume(ad.job_title, index, matches, ad.company ?? "", ad.body ?? "");
      if (built.body === null) {
        refusal = built.reason;
        refusalRemedy = built.remedy;
      } else {
        resume = built;
        for (const note of built.notes) notes.add(note);
      }
    }

    const job = toJobOpportunity(ad, evaluation, resume?.blockIds ?? [], tier, digests, person);

    if (options.dryRun) {
      console.log(
        `${clears ? "SHORTLIST" : "         "} ${String(job.fitness_score).padStart(3)}  ${ad.id}`,
      );
      console.log(
        `            ${evaluation.score_breakdown.matched_count}/${evaluation.score_breakdown.requirement_count} requirements` +
          `${resume === null ? "" : `, resume ${resume.body.split("\n").length} lines`}`,
      );
    } else {
      await writeFile(
        join(profile.jobsDir, `${ad.id}.json`),
        `${JSON.stringify({ ...job, track: trackOf.get(ad.id) }, null, 2)}\n`,
        "utf8",
      );
      if (resume !== null) {
        await writeFile(join(profile.resumesDir, `${ad.id}.txt`), resume.body, "utf8");
        resumesWritten += 1;
      }
      console.log(`scored ${ad.id} — ${job.fitness_score}${clears ? " (shortlisted)" : ""}`);
    }
    written += 1;
  }

  console.log(
    `\n${options.dryRun ? "DRY RUN " : ""}score [${profile.slug}] ${tier}: ` +
      `${written} evaluated, ${shortlisted} at or above ${CONFIG.tailorThreshold}, ` +
      `${options.dryRun ? 0 : resumesWritten} resume bodies written`,
  );

  // A refusal is reported once with its fix rather than per ad. See resume.ts.
  if (refusal !== null) {
    console.warn(`\nNo resume bodies were built: ${refusal}\n`);
    for (const line of refusalRemedy) console.warn(line);
    console.warn(
      `\nThe evaluations are still complete and still useful — the score, the gaps ` +
        `and the talking points are what the operator reads to decide whether a role ` +
        `is worth pursuing at all.`,
    );
  }

  for (const note of notes) console.log(`note: ${note}`);
  if (shortfalls.length > 0) {
    console.log(
      `note: ${shortfalls.length} evaluation(s) could not fill three ad-specific ` +
        `talking points and fell back to the profile's strongest blocks`,
    );
    for (const line of shortfalls.slice(0, 5)) console.log(`  ${line}`);
  }
}

// Under the profile's model-run lock, whether or not a model answers: two
// scorers over one work list write the same evaluations, and the delegation
// above spends the key. See model-run.ts.
withModelRunLock("score", main).catch((err: unknown) => {
  console.error("score failed:", err);
  process.exit(1);
});
