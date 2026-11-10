// A button that does the thing, instead of a line of text telling somebody to
// open a terminal and type it.
//
// The server has been able to run these steps since 21 August 2026 and nothing
// in the dashboard called it. Meanwhile four screens printed commands --
// "Run: cd pipeline && npm run scrape", "run npm run email-scan" -- to people
// who, by design, were handed an account on somebody else's machine and have no
// checkout, no terminal and no reason to have either. For them those lines are
// not instructions; they are a locked door with the key described on it.
//
// Only the steps in the server's own RUNNABLE table can be started this way, and
// nothing that applies to a job is in it or may be added: an application needs a
// standing policy, an authorisation recorded against a specific plan, and that
// plan's hash, and a button would have none of the three.
//
// ## Why it polls rather than waiting
//
// The POST answers 202 and the work continues on the server -- a board sweep
// takes minutes. So this reads the run state back until the step stops running,
// and then shows what the step actually printed rather than a tick.
//
// That last part is deliberate. Every script in this pipeline prints its counts
// including the zeroes, because "0 written" and "the board changed its markup"
// are the same exit code and different situations. A green tick would throw away
// exactly the information somebody needs when a run finds nothing.

import { useEffect, useState } from "react";
import { fetchRunState, runPipelineSequence, runPipelineStep, type StepRun } from "../api";

export interface RunStepButtonProps {
  profile: string;
  /** A step id from the server's runnable table, e.g. "scrape_seek". */
  step: string;
  /**
   * Whether `step` names a SEQUENCE rather than a single step.
   *
   * Both are tracked and reported identically, so everything below is shared;
   * only which endpoint starts it differs.
   */
  sequence?: boolean;
  /** What the button says when idle. */
  label: string;
  /** Shown under the button before anything has run. */
  hint?: string;
  /** Called once the step finishes, so the screen around it can reload. */
  onFinished?: () => void;
}

export default function RunStepButton({
  profile,
  step,
  label,
  hint,
  sequence = false,
  onFinished,
}: RunStepButtonProps): JSX.Element {
  const [run, setRun] = useState<StepRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Undefined until asked. A failed read must not draw a button that cannot
  // work, and must not hide one that can.
  const [available, setAvailable] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void fetchRunState(profile)
      .then((state) => {
        if (!live) return;
        setAvailable(
          (sequence ? state.sequences : state.steps).some((s) => s.id === step),
        );
        setRun(state.runs.find((r) => r.step === step) ?? null);
      })
      .catch(() => {
        if (live) setAvailable(false);
      });
    return () => {
      live = false;
    };
  }, [profile, step, sequence]);

  // Poll only while something is in flight. A screen that polls forever is a
  // screen that keeps a laptop awake for nothing.
  useEffect(() => {
    if (run === null || !run.running) return;
    const timer = window.setInterval(() => {
      void fetchRunState(profile)
        .then((state) => {
          const now = state.runs.find((r) => r.step === step) ?? null;
          setRun(now);
          if (now !== null && !now.running) {
            window.clearInterval(timer);
            onFinished?.();
          }
        })
        .catch(() => {
          // A failed poll is not a failed run. The next tick tries again.
        });
    }, 4000);
    return () => {
      window.clearInterval(timer);
    };
  }, [run, profile, step, onFinished]);

  if (available === false) return <></>;

  const running = run?.running === true;

  return (
    <div>
      <button
        type="button"
        disabled={busy || running || available === undefined}
        onClick={() => {
          setBusy(true);
          setProblem(null);
          (sequence ? runPipelineSequence(profile, step) : runPipelineStep(profile, step))
            .then(() => fetchRunState(profile))
            .then((state) => setRun(state.runs.find((r) => r.step === step) ?? null))
            .catch((err: unknown) =>
              setProblem(err instanceof Error ? err.message : "could not start it"),
            )
            .finally(() => setBusy(false));
        }}
        className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
      >
        {running ? "Working…" : label}
      </button>

      {running && (
        <p className="mt-2 text-xs text-slate-500">
          This runs on the server and can take a few minutes. You can leave this page.
        </p>
      )}

      {!running && run !== null && (
        <div className="mt-2">
          <p className={`text-xs ${run.ok ? "text-emerald-700" : "text-rose-700"}`}>
            {run.ok ? "Finished." : "It did not finish cleanly."}{" "}
            {/* The counts, not a tick. See the header. */}
            {lastMeaningfulLine(run.output)}
          </p>
          {run.output.trim() !== "" && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-slate-500 hover:text-slate-600">
                Show the full report
              </summary>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs text-slate-600">
                {run.output}
              </pre>
            </details>
          )}
        </div>
      )}

      {run === null && !running && hint !== undefined && (
        <p className="mt-2 text-xs text-slate-500">{hint}</p>
      )}
      {problem !== null && <p className="mt-2 text-xs text-rose-700">{problem}</p>}
    </div>
  );
}

/**
 * The last line that says something, out of what a step printed.
 *
 * These scripts end with their summary, but they also end with whatever the
 * runtime printed after it -- warnings, blank lines. Scanning back for the last
 * non-empty line that is not a warning gets the summary rather than the noise,
 * for the same reason `lastJsonLine` on the server scans backwards instead of
 * taking `.pop()`.
 */
function lastMeaningfulLine(output: string): string {
  const lines = output.trimEnd().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? "").trim();
    if (line === "") continue;
    if (/^\(node:|Warning:|DeprecationWarning|ExperimentalWarning/.test(line)) continue;
    return line.length > 200 ? `${line.slice(0, 200)}…` : line;
  }
  return "";
}
