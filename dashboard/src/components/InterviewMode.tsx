import type { TalkingPoint } from "../types";

interface InterviewModeProps {
  talkingPoints: TalkingPoint[];
}

// Expandable interview-prep panel. Surfaces the three pain-point pitches plus
// the verified block each one cites, so she can rehearse with evidence in hand.
export default function InterviewMode({ talkingPoints }: InterviewModeProps) {
  if (!talkingPoints || talkingPoints.length === 0) {
    return (
      <div className="rounded border border-dashed border-slate-300 bg-slate-50 p-3 text-sm text-slate-600">
        No talking points generated for this role.
      </div>
    );
  }
  return (
    <ol className="divide-y divide-slate-200">
      {talkingPoints.map((tp, i) => (
        <li key={i} className="grid gap-x-6 gap-y-1 py-3 first:pt-0 last:pb-0 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <p className="text-sm font-semibold text-slate-950">{tp.pain_point}</p>
          <div className="min-w-0">
            <p className="text-sm leading-relaxed text-slate-800">{tp.pitch}</p>
            <p className="mt-1 text-xs text-slate-600">
              Evidence: <span className="font-mono">{tp.evidence_block_id}</span>
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}