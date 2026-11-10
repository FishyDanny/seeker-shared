// The fit score, drawn on a fixed five-step weight ramp.
//
// Replaces a progress ring. The ring spent most of its pixels on an arc whose
// length nobody reads, and the number inside it was 12px. Here the number is
// the mark, and its fill steps through five fixed weights, so a column of
// scores ranks itself before any one is read: the heaviest block is the best
// fit, whatever the number says.
//
// The bands are fixed rather than relative to the page, because a ramp that
// re-scaled to the visible rows would make a 64 look strong on a weak day.
// 60 is a band edge because it is the tailoring threshold.
//
// An estimate (a keyword score, not a judgement) is drawn hollow and dashed
// at every band: CLAUDE.md's rule that two numbers on one scale from two
// instruments are not the same measurement, made visible in the mark itself.

interface ScoreMarkProps {
  score: number;
  /** Scored by the deterministic scorer, or by nothing recorded. */
  estimate?: boolean;
  size?: "sm" | "lg";
}

function band(score: number): 0 | 1 | 2 | 3 | 4 {
  if (score >= 80) return 4;
  if (score >= 70) return 3;
  if (score >= 60) return 2;
  if (score >= 40) return 1;
  return 0;
}

const FILL: Record<0 | 1 | 2 | 3 | 4, string> = {
  4: "bg-slate-900 text-white",
  3: "bg-brand-700 text-white",
  2: "bg-brand-100 text-brand-900 ring-1 ring-inset ring-brand-300",
  1: "bg-slate-100 text-slate-800",
  0: "bg-white text-slate-600 ring-1 ring-inset ring-slate-300",
};

export default function ScoreMark({ score, estimate = false, size = "sm" }: ScoreMarkProps): JSX.Element {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const style = estimate ? "bg-white text-slate-700 outline-dashed outline-1 -outline-offset-1 outline-slate-400" : FILL[band(clamped)];
  const dims = size === "lg" ? "h-12 w-16 text-2xl" : "h-7 w-10 text-sm";
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded font-semibold tabular-nums tracking-tight ${dims} ${style}`}
      title={estimate ? `Estimated ${clamped} from keyword coverage, not a judgement` : `Fit ${clamped} out of 100`}
    >
      <span aria-hidden="true">{clamped}</span>
      <span className="sr-only">{estimate ? `Estimated fit ${clamped} out of 100` : `Fit ${clamped} out of 100`}</span>
    </span>
  );
}

/**
 * Whether a role's score is an estimate rather than a model's judgement.
 * Mirrors `isEstimate` in pipeline/src/scoring/instrument.ts: a keyword score,
 * or a score with no producer recorded.
 */
export function isEstimate(scoredBy: string | undefined): boolean {
  if (scoredBy === undefined || scoredBy.trim() === "") return true;
  return scoredBy.startsWith("deterministic");
}
