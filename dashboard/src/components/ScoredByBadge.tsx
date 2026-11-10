// Which instrument produced a score.
//
// CLAUDE.md: "A 68 from the skill is a judgement about whether the experience
// meets the ad; a 68 from `score.ts` is a calibrated guess from keyword coverage
// and title seniority. They share a scale and are not the same measurement."
//
// The field has been on the record since the deterministic scorer landed, and
// until now it stopped at the server — nothing rendered it, so the two numbers
// were indistinguishable on screen. That matters most to somebody who did not
// build this: a friend looking at a board of scores has no way to know that the
// 91 at the top was calculated from keyword overlap, and 64 deterministic 70+
// ads re-scored with the skill left 11 of them above 70.
//
// Deliberately quiet. This is a footnote on a number, not a warning about it —
// a red badge on two thirds of the board would be read once and then never
// again. The tooltip carries the whole explanation, because the badge itself
// can only carry a word.

interface ScoredByBadgeProps {
  /** The evaluation's `scored_by`. Absent means it predates the field. */
  scoredBy?: string;
  /** `full` prints the sentence; `chip` prints two letters for a table cell. */
  variant?: "chip" | "full";
}

/** The levels the Claude CLI's `--effort` takes, as pipeline/src/config.ts lists them. */
const CLI_EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

interface Instrument {
  short: string;
  label: string;
  title: string;
  className: string;
}

/**
 * Which instrument, in words a person can act on.
 *
 * Absent is "not recorded", and reads as an estimate, because that is how the
 * pipeline treats it (`isEstimate` in pipeline/src/scoring/instrument.ts): a
 * score with no producer earns no tailored resume and no letter. This badge
 * used to call absent "Judged", and called every `api-key:` and
 * `local-router:` score -- most of the board -- unrecognised.
 *
 * Exported for its test (test/scored-by-badge.test.ts).
 */
export function describeScorer(scoredBy: string | undefined): Instrument {
  if (scoredBy === undefined || scoredBy.trim() === "") {
    return {
      short: "?",
      label: "Not recorded",
      title:
        "No scorer was recorded for this role, so it is treated as an estimate: it earns no tailored resume or letter until a model scores it.",
      className: "bg-slate-100 text-slate-700",
    };
  }
  if (scoredBy === "skill") {
    return {
      short: "AI",
      label: "Judged by Claude",
      title: "Scored by Claude reading the ad against your profile. A judgement about whether your experience meets what they asked for.",
      className: "bg-slate-100 text-slate-700",
    };
  }
  // Danny's Claude subscription, through the CLI (23 October 2026): Claude
  // reading the ad, as the skill is, on a model the record names, and at the
  // effort it names after an `@` where one was set (`claude-haiku-5-5@medium`).
  // Only the CLI's five levels are an effort: a model id may carry an `@` of
  // its own, and that stays part of the name.
  if (scoredBy.startsWith("claude-cli:")) {
    const named = scoredBy.slice(scoredBy.indexOf(":") + 1);
    const at = named.lastIndexOf("@");
    const effort = at > 0 ? named.slice(at + 1) : "";
    const model = CLI_EFFORTS.includes(effort) ? `${named.slice(0, at)}, at ${effort} effort` : named;
    return {
      short: "AI",
      label: "Judged by Claude",
      title: `Scored by Claude (${model}) through the Claude CLI, reading the ad against your profile. A judgement about whether your experience meets what they asked for.`,
      className: "bg-slate-100 text-slate-700",
    };
  }
  if (scoredBy.startsWith("api-key:") || scoredBy.startsWith("local-router:")) {
    const model = scoredBy.slice(scoredBy.indexOf(":") + 1);
    const route = scoredBy.startsWith("api-key:") ? "through the API key" : "by the model this install runs itself";
    return {
      short: "AI",
      label: "Judged",
      title: `Scored ${route} (${model}), reading the ad against your profile. A judgement, made by a different instrument from Claude's.`,
      className: "bg-slate-100 text-slate-700",
    };
  }

  if (scoredBy.startsWith("deterministic")) {
    const semantic = scoredBy.includes("semantic");
    return {
      short: "KW",
      label: "Estimated",
      title:
        `Scored by pipeline/src/score.ts (${scoredBy}) with no model reading the ad: ` +
        (semantic
          ? "keyword coverage and title seniority, with a local embedding model for near-matches. "
          : "keyword coverage and title seniority. ") +
        "It cannot see a condition of entry, a language requirement, or who the technical " +
        "vocabulary in an ad describes, so a high score here means the words line up rather " +
        "than that the role fits.",
      className: "bg-white text-slate-800 outline-dashed outline-1 -outline-offset-1 outline-slate-400",
    };
  }

  return {
    short: "?",
    label: scoredBy,
    title: `Scored by "${scoredBy}", which this dashboard does not recognise.`,
    className: "bg-slate-100 text-slate-700",
  };
}

export default function ScoredByBadge({ scoredBy, variant = "chip" }: ScoredByBadgeProps) {
  const instrument = describeScorer(scoredBy);

  if (variant === "full") {
    return (
      <span title={instrument.title} className={`inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-xs font-semibold ${instrument.className}`}>
        {instrument.label}
        <span className="font-normal">{scoredBy ?? "no scorer recorded"}</span>
      </span>
    );
  }

  return (
    <span title={instrument.title} className={`inline-block rounded-sm px-1 text-xs font-semibold leading-4 ${instrument.className}`}>
      {instrument.short}
      <span className="sr-only"> {instrument.title}</span>
    </span>
  );
}
