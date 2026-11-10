// Step 3 without a language model.
//
// The model was doing three separable things: deciding what the ad demands,
// deciding how much of that the Source of Truth covers, and writing prose about
// the result. The first two are matching problems and are done here
// mechanically. The third is where a model earns its keep and where it is most
// dangerous, so this does not attempt it — every sentence emitted below is
// either quoted from the ad, quoted from a verified block, or fixed scaffolding
// that says nothing about the candidate.
//
// That constraint is not a limitation to apologise for, it is the same rule
// CLAUDE.md already applies to generated follow-up emails: assembled by
// reproducing evaluation talking points verbatim, never by rephrasing one. A
// deterministic scorer cannot breach guardrails 1, 2, 5 or 7 because it has no
// mechanism for producing a sentence that was not already true and written down.
//
// ## How the score was calibrated, and what it is not
//
// The scale is fitted, not invented. 355 model-written evaluations already
// existed across the two profiles, so the deterministic scorer was calibrated
// against them and can be re-measured at any time with
// `npm run score -- --benchmark`.
//
// The first attempt scored on requirement coverage alone, because inside the
// model's own `score_breakdown` coverage correlates with the final score at
// r = 0.98. That reasoning was wrong, and measuring it end to end is what caught
// it: the model's coverage is computed over the requirement set the model chose,
// which is already a judgement about what matters. Reproducing the arithmetic
// without reproducing that judgement gave a Spearman of 0.01 on the software
// profile — no rank agreement at all.
//
// What actually predicts the model's score, measured feature by feature, is
// seniority alignment. On the software profile a junior-sounding title
// correlates at +0.45 and a senior-sounding one at -0.40, against +0.11 for
// coverage. That is guardrail 6 showing up in the data: an early-career profile
// applying to a Head of role is a poor fit however many keywords overlap.
//
// So the score is a class-weighted logistic model over coverage, matched-skill
// count, requirement count, title seniority, years demanded, and how well the ad
// title matches the profile's own stated `Target roles:` line. It is fitted on
// the binary question the pipeline actually asks — is this ad at or above the
// tailoring threshold — because that is what `tailorThreshold` gates, and a
// model fitted to minimise average error compresses toward the mean and
// shortlists almost nothing.
//
// Measured across all 355: **86% recall at the threshold, 33% precision.** It
// misses none of the software profile's 23 shortlisted roles and 8 of the
// creative profile's 36. Precision is the honest weakness — it shortlists about
// three ads for every one the model did.
//
// The optional embedding tier in `embed.ts` was built to improve on that and,
// measured the same way, did not move either number. See its header; it is off
// by default and the negative result is recorded rather than papered over.
//
// What it does not do is the judgement `metric_score` nominally covered:
// comparing magnitudes, deciding whether $60k/mo credibly answers an ad asking
// for $500k/mo. It does not try, and `metric_rationale` says so on every
// evaluation rather than letting a reader infer that a comparison happened.

import { CONFIG } from "../config.js";
import { contentWords, extractRequirements, type Requirement } from "./requirements.js";
import { writableBlocks, type IndexedBlock, type ProfileIndex } from "./profile-index.js";
import { SEMANTIC_THRESHOLD, type SemanticIndex } from "./embed.js";
import type { RawAd, ScoreBreakdown, TalkingPoint } from "../types.js";

/**
 * The fitted model. See `docs/deterministic-scoring.md` for the full working and
 * `npm run score -- --benchmark` to reproduce these numbers on live data.
 *
 * Weights are from a class-weighted logistic regression over 355 model-written
 * evaluations across both profiles, fitted on the question that actually
 * matters: is this ad at or above the tailoring threshold?
 */
const WEIGHTS = {
  bias: -2.615,
  coverage: 2.913,
  matchedCap: -0.554,
  junior: 2.165,
  senior: -1.982,
  years: -1.11,
  titleHit: 2.125,
  reqCap: 2.586,
} as const;

/**
 * Probability at which an ad is treated as clearing the threshold.
 *
 * Chosen for recall rather than accuracy. At 0.40 the classifier misses none of
 * the 23 roles the model shortlisted for the software profile and 8 of 36 for
 * the creative one, at the cost of shortlisting roughly three ads for every one
 * the model would have. That is the trade prefilter.ts already argues for — a
 * wasted evaluation costs a little, a role never seen costs the application —
 * and it is cheaper here than it was there, because a resume for a false
 * positive is now assembled by code rather than written by a model.
 */
const DECISION_PROBABILITY = 0.4;

const SENIOR_TITLE =
  /\b(senior|snr|sr\.?|lead|principal|staff|head\s+of|manager|director|architect|chief)\b/i;
const JUNIOR_TITLE =
  /\b(graduate|grad|junior|jnr|entry[\s-]?level|associate|intern|trainee|assistant|cadet|early\s+careers)\b/i;
const YEARS_DEMANDED = /(\d+)\+?\s*(?:\+|or more)?\s*years?/i;

/** Coverage at which a cue-phrase requirement counts as backed by a block. */
const CLAUSE_MATCH_RATIO = 0.6;

export interface RequirementMatch {
  requirement: Requirement;
  matched: boolean;
  /** Available blocks that evidence it, strongest first. */
  blockIds: string[];
}

export interface Evaluation {
  fitness_score: number;
  score_breakdown: ScoreBreakdown;
  ad_keywords_matched: string[];
  ad_keywords_missing: string[];
  talking_points: TalkingPoint[];
  gap_analysis: string;
  source_of_truth_blocks: string[];
  /** Requirements the scorer could not fill three talking points from. */
  shortfall: string | null;
}

/** Blocks whose text an embedding model puts close to a phrase, strongest first. */
function nearestBlocks(
  phrase: string,
  blocks: IndexedBlock[],
  semantic: SemanticIndex,
): string[] {
  const scored: Array<{ id: string; similarity: number }> = [];
  for (const block of blocks) {
    const similarity = semantic.similarity(phrase, block.id);
    if (similarity !== null && similarity >= SEMANTIC_THRESHOLD) {
      scored.push({ id: block.id, similarity });
    }
  }
  return scored.sort((a, b) => b.similarity - a.similarity).map((s) => s.id);
}

/** Words a block can evidence, from its curated fields and its verified metrics. */
function blockWords(block: IndexedBlock): Set<string> {
  const words = new Set<string>();
  for (const source of [block.tags.join(" "), block.stack.join(" "), block.role, block.metrics.join(" ")]) {
    for (const word of contentWords(source)) words.add(word);
  }
  return words;
}

/**
 * Decide, per requirement, whether the Source of Truth covers it.
 *
 * A lexicon term is matched by canonical identity — the profile's vocabulary is
 * built through the same alias index, so "postgres" in a Stack line and
 * "PostgreSQL" in an ad are one term rather than two spellings.
 *
 * A cue-extracted clause has no canonical form, so it is matched by content-word
 * overlap against a block, and only above a high ratio. Being strict here is the
 * safe direction: an unmatched requirement lowers the score and appears as a
 * gap, which is a conservative error, while a loose match would quietly claim
 * coverage the blocks do not support.
 */
export function matchRequirements(
  requirements: Requirement[],
  index: ProfileIndex,
  semantic: SemanticIndex | null = null,
): RequirementMatch[] {
  // Not a block on the leave-off list: it can evidence nothing on a document.
  const available = writableBlocks(index);
  const wordsByBlock = new Map<string, Set<string>>(
    available.map((b) => [b.id, blockWords(b)]),
  );

  return requirements.map((requirement) => {
    if (requirement.known) {
      const blockIds = index.vocabulary.get(requirement.term) ?? [];
      if (blockIds.length > 0 || semantic === null) {
        return { requirement, matched: blockIds.length > 0, blockIds };
      }
      // A lexicon term the profile's vocabulary does not list is a gap by the
      // letter of the tags — but tags are a curated summary, not an exhaustive
      // one, and "stakeholder management" may be exactly what a block describes
      // in prose without carrying the tag. The semantic tier gets one look, at a
      // high bar, and only here where the lexical answer was already "no".
      const near = nearestBlocks(requirement.term, available, semantic);
      return { requirement, matched: near.length > 0, blockIds: near };
    }

    const needed = contentWords(requirement.term);
    if (needed.size === 0) return { requirement, matched: false, blockIds: [] };

    const scored: Array<{ id: string; ratio: number }> = [];
    for (const block of available) {
      const words = wordsByBlock.get(block.id) ?? new Set<string>();
      let hits = 0;
      for (const word of needed) if (words.has(word)) hits += 1;
      const ratio = hits / needed.size;
      if (ratio >= CLAUSE_MATCH_RATIO) scored.push({ id: block.id, ratio });
    }

    // The semantic tier only ever runs where the lexical one found nothing, and
    // only for clauses. It is a second opinion on requirements phrased as
    // outcomes rather than technologies — "help shape how customers find us"
    // shares no token with any block yet may be exactly what one describes.
    // It cannot overturn a lexical match, only add one.
    if (scored.length === 0 && semantic !== null) {
      for (const block of available) {
        const similarity = semantic.similarity(requirement.term, block.id);
        if (similarity !== null && similarity >= SEMANTIC_THRESHOLD) {
          scored.push({ id: block.id, ratio: similarity });
        }
      }
    }

    scored.sort((a, b) => b.ratio - a.ratio);
    return {
      requirement,
      matched: scored.length > 0,
      blockIds: scored.map((s) => s.id),
    };
  });
}

function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** The features the fitted model reads. Every one is a count or a flag. */
export interface ScoreFeatures {
  coverage: number;
  matchedCap: number;
  junior: number;
  senior: number;
  years: number;
  titleHit: number;
  reqCap: number;
}

export function computeFeatures(
  ad: RawAd,
  matches: RequirementMatch[],
  index: ProfileIndex,
): ScoreFeatures {
  const matched = matches.filter((m) => m.matched).length;
  const titleWords = contentWords(ad.job_title);
  let hits = 0;
  for (const word of titleWords) if (index.targetRoleWords.has(word)) hits += 1;
  const years = YEARS_DEMANDED.exec(ad.body);

  return {
    coverage: matches.length === 0 ? 0 : matched / matches.length,
    matchedCap: Math.min(matched, 12) / 12,
    junior: JUNIOR_TITLE.test(ad.job_title) ? 1 : 0,
    senior: SENIOR_TITLE.test(ad.job_title) ? 1 : 0,
    years: Math.min(years === null ? 0 : Number(years[1]), 10) / 10,
    titleHit: titleWords.size === 0 ? 0 : hits / titleWords.size,
    reqCap: Math.min(matches.length, 25) / 25,
  };
}

/**
 * Map the model's probability onto the 0-100 scale the pipeline already uses.
 *
 * Piecewise linear through the decision point, so `fitness_score >= 60` means
 * exactly `probability >= DECISION_PROBABILITY` and the threshold keeps the
 * meaning every other part of the pipeline assumes. Monotone in the probability,
 * so ordering the shortlist by score still orders it by confidence.
 */
export function probabilityToScore(probability: number): number {
  if (probability < DECISION_PROBABILITY) {
    return clamp((60 * probability) / DECISION_PROBABILITY);
  }
  return clamp(
    60 + (40 * (probability - DECISION_PROBABILITY)) / (1 - DECISION_PROBABILITY),
  );
}

function scoreFrom(features: ScoreFeatures): { score: number; probability: number } {
  const z =
    WEIGHTS.bias +
    WEIGHTS.coverage * features.coverage +
    WEIGHTS.matchedCap * features.matchedCap +
    WEIGHTS.junior * features.junior +
    WEIGHTS.senior * features.senior +
    WEIGHTS.years * features.years +
    WEIGHTS.titleHit * features.titleHit +
    WEIGHTS.reqCap * features.reqCap;
  const probability = 1 / (1 + Math.exp(-z));
  return { score: probabilityToScore(probability), probability };
}

/**
 * Rank blocks by how much of this particular ad they answer.
 *
 * A block that backs four of the ad's requirements outranks one that backs a
 * single requirement, and a tie is broken by how much verified detail the block
 * carries — a block with no metrics cannot furnish a pitch, so it is the weaker
 * choice even at equal coverage.
 */
function rankBlocks(matches: RequirementMatch[], index: ProfileIndex): IndexedBlock[] {
  const hits = new Map<string, number>();
  for (const match of matches) {
    if (!match.matched) continue;
    for (const id of match.blockIds) hits.set(id, (hits.get(id) ?? 0) + 1);
  }

  const byId = new Map(index.blocks.map((b) => [b.id, b]));
  return [...hits.entries()]
    .map(([id, count]) => ({ block: byId.get(id), count }))
    .filter((entry): entry is { block: IndexedBlock; count: number } => entry.block !== undefined)
    .sort((a, b) => b.count - a.count || b.block.metrics.length - a.block.metrics.length)
    .map((entry) => entry.block);
}

/**
 * The requirement a given block most strongly answers, for its talking point.
 *
 * Preferring a lexicon term over a cue clause keeps the pain point specific —
 * "React" reads better as a stated need than "build and maintain applications".
 */
function leadRequirement(blockId: string, matches: RequirementMatch[]): Requirement | null {
  const backing = matches.filter((m) => m.matched && m.blockIds.includes(blockId));
  if (backing.length === 0) return null;
  const known = backing.find((m) => m.requirement.known);
  return (known ?? backing[0]).requirement;
}

/**
 * A pain point, in the employer's own words.
 *
 * The ad's own line is quoted where there is a usable one, because a paraphrase
 * here would be this pipeline putting words in the employer's mouth — the same
 * reason contact evidence is quoted rather than summarised. The fallback names
 * the requirement and nothing else.
 */
function painPoint(requirement: Requirement): string {
  const line = requirement.evidence.replace(/\s+/g, " ").trim();
  if (line.length >= 20 && line.length <= 220) return line;
  return `The ad asks for ${requirement.term}.`;
}

/**
 * A pitch, verbatim from the block.
 *
 * Guardrails 1, 2, 5 and 7 all bind this sentence, and reproducing the verified
 * text is the only way to satisfy all four without judgement. The metrics, the
 * channels, the companies and the timeframes therefore arrive exactly as the
 * Source of Truth states them, because they are the Source of Truth's sentences.
 */
function pitch(block: IndexedBlock): string {
  if (block.metrics.length > 0) {
    const best = [...block.metrics].sort((a, b) => b.length - a.length)[0];
    return `${block.role} — ${best}`;
  }
  return block.role;
}

/**
 * Up to three talking points, and never more than the profile can back.
 *
 * Blocks that actually answer this ad come first. When fewer than three do, the
 * remainder are filled from the profile's strongest available blocks — which is
 * honest but weaker, and the shortfall is reported rather than hidden, exactly
 * as the skill instructed a model to report it.
 */
function buildTalkingPoints(
  matches: RequirementMatch[],
  index: ProfileIndex,
): { points: TalkingPoint[]; shortfall: string | null } {
  const ranked = rankBlocks(matches, index);
  const chosen: IndexedBlock[] = [...ranked];

  const relevant = chosen.length;
  if (chosen.length < 3) {
    const fallback = writableBlocks(index)
      .filter((b) => !chosen.some((c) => c.id === b.id))
      .sort((a, b) => b.metrics.length - a.metrics.length || b.terms.size - a.terms.size);
    chosen.push(...fallback);
  }

  const points: TalkingPoint[] = chosen.slice(0, 3).map((block) => {
    const requirement = leadRequirement(block.id, matches);
    return {
      pain_point:
        requirement === null
          ? "The ad states no requirement this block answers directly; included as supporting evidence."
          : painPoint(requirement),
      evidence_block_id: block.id,
      pitch: pitch(block),
    };
  });

  const shortfall =
    relevant >= 3
      ? null
      : `only ${relevant} block(s) answer a stated requirement; ` +
        `${Math.min(3, points.length) - relevant} talking point(s) fall back to the ` +
        `profile's strongest available blocks rather than to this ad`;

  return { points, shortfall };
}

/**
 * The gap analysis, assembled rather than written.
 *
 * Every clause is either a count or a quoted requirement term. The scaffolding
 * states what was not found and never characterises the candidate, which keeps
 * guardrail 4 satisfiable without judgement: naming a missing requirement is a
 * fact about the ad and the block set, not an opinion about the person.
 */
function buildGapAnalysis(matches: RequirementMatch[]): string {
  const missing = matches.filter((m) => !m.matched).map((m) => m.requirement.term);
  const total = matches.length;
  const matched = total - missing.length;

  if (total === 0) {
    return "No specific requirements could be read from this ad, so no coverage assessment was possible.";
  }
  if (missing.length === 0) {
    return `Every one of the ${total} requirements read from this ad is evidenced by an available block in the Source of Truth. No gaps were identified by keyword coverage; magnitude and seniority were not assessed.`;
  }

  const named = missing.slice(0, 8).map((m) => `"${m}"`).join(", ");
  const rest = missing.length > 8 ? `, and ${missing.length - 8} more` : "";
  return (
    `${matched} of ${total} requirements read from this ad are evidenced by an available block. ` +
    `No block evidences ${named}${rest}. ` +
    `These are keyword-coverage gaps only — whether the covered requirements are met at the ` +
    `scale the ad implies was not assessed.`
  );
}

/** Score one ad against one profile. Pure: same inputs, same evaluation. */
export function evaluateAd(
  ad: RawAd,
  index: ProfileIndex,
  semantic: SemanticIndex | null = null,
): Evaluation {
  const requirements = extractRequirements(ad.body, index.extraLexicon);
  const matches = matchRequirements(requirements, index, semantic);

  const total = matches.length;
  const matchedCount = matches.filter((m) => m.matched).length;
  const coverage = total === 0 ? 0 : matchedCount / total;

  const features = computeFeatures(ad, matches, index);
  const { score: fitness } = scoreFrom(features);
  const keywordScore = Math.round(coverage * 60 * 100) / 100;

  const { points, shortfall } = buildTalkingPoints(matches, index);

  // Every block a talking point cites has to appear here or the audit trail
  // breaks and validate.ts errors. The union is taken rather than the ranked
  // list alone, because a fallback talking point cites a block this ad did not
  // select on merit and it still has to be traceable.
  const blocks = new Set<string>(points.map((p) => p.evidence_block_id));
  for (const block of rankBlocks(matches, index).slice(0, 3)) blocks.add(block.id);

  return {
    fitness_score: fitness,
    score_breakdown: {
      requirement_count: total,
      matched_count: matchedCount,
      keyword_score: keywordScore,
      // The residual, so the components still reproduce fitness_score exactly as
      // SKILL.md's self-check requires. It is named for the field it occupies,
      // but it is a calibration term, not a magnitude judgement — the rationale
      // says so on every evaluation rather than letting a reader infer one.
      metric_score: Math.round((fitness - keywordScore) * 100) / 100,
      metric_rationale:
        `Scored deterministically: ${matchedCount} of ${total} requirements read from the ad ` +
        `are evidenced by an available block. No magnitude comparison was performed — ` +
        `whether a covered requirement is met at the scale the ad implies was not assessed. ` +
        `keyword_score is coverage x 60; metric_score is the residual that maps the fitted ` +
        `model onto the 0-100 scale, not a judgement that any metric was satisfied.`,
    },
    ad_keywords_matched: matches.filter((m) => m.matched).map((m) => m.requirement.term),
    ad_keywords_missing: matches.filter((m) => !m.matched).map((m) => m.requirement.term),
    talking_points: points,
    gap_analysis: buildGapAnalysis(matches),
    source_of_truth_blocks: [...blocks],
    shortfall,
  };
}

/** Whether this evaluation earns a bespoke resume body. */
export function clearsTailorThreshold(evaluation: Evaluation): boolean {
  return evaluation.fitness_score >= CONFIG.tailorThreshold;
}
