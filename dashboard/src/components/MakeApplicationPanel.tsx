// "Make my application": the role page's one button for a finished application.
//
// Pressing it has the server research the employer, write the resume and the
// letter, read the form's questions, make the PDFs and put everything in one
// folder (`make-application.ts`). The run takes minutes, so this panel starts
// it, asks after it every few seconds while it goes, and stops asking when it
// has finished, as the letter writer beside the documents does.
//
// ## What it will not do
//
// - **It sends nothing.** Seeker prepares and the person sends. The files are
//   download links, the apply link opens the employer's own form in a new tab,
//   and "I sent it" is the person's record that they did it.
// - **It names the step the server reports and claims nothing else about the run.**
//   One sentence says what the run last printed; a run that has printed none is
//   "Starting". There is no list of steps with ticks and no "step N of 7": the
//   script skips `score` for a role that is already scored and `letter` for one
//   whose letter the person edited, so a tick or a place in a list would be a
//   claim the run never made. No percentage, no estimate.
// - **It never shows a raw error.** The wording of every refusal and failure is
//   `application-state.ts`; the status and code go to nobody's screen.
// - **It draws no link for an address that is not one.** A pasted ad with no
//   link has an empty apply address and a `pasted:<hash>` page address.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ApplicationRequestError,
  applicationFileUrl,
  fetchApplicationState,
  makeApplication,
  markHandoverSent,
} from "../api";
import {
  budgetLine,
  buttonFor,
  employerNoteLine,
  extraBlockerMessage,
  messageTone,
  orderedPackFiles,
  startProblem,
  stateMessage,
  webOrMailLink,
} from "../application-state";
import type { ApplicationState, DashboardJob, JobStatus } from "../types";
import { Button, Icon, Notice, Section, Spinner, buttonClass, problemText } from "../ui";
import { confirmDialog } from "../ui/dialog";
import { toast } from "../ui/toast";

/** How often a run going is asked after. It takes a few minutes. */
const POLL_MS = 4000;

/** This many answers in a row missed and the panel says it has lost touch. */
const LOST_TOUCH_AFTER = 3;

export interface MakeApplicationPanelProps {
  profile: string;
  jobId: string;
  /** The role's employer, for "Researching RecordPoint…". Null for a role not scored yet. */
  employer: string | null;
  /** The role's status. "I sent it" is offered only while it is still New Match. Null when there is no role page yet. */
  status: JobStatus | null;
  /** Each state read, or null when it could not be read. The letter panel steps aside by this. */
  onState?: (state: ApplicationState | null) => void;
  /** A run that was going has ended. The page reloads the role so its documents and task list are current. */
  onFinished?: (ok: boolean) => void;
  /** A run going has got past scoring: the role now has an evaluation. For a page that was waiting for one. */
  onScored?: () => void;
  /** The role as it is after "I sent it". */
  onSent?: (job: DashboardJob) => void;
  /** The server has no such role or ad. The panel draws nothing; the page says what it needs to. */
  onMissing?: () => void;
}

export default function MakeApplicationPanel({
  profile,
  jobId,
  employer,
  status,
  onState,
  onFinished,
  onScored,
  onSent,
  onMissing,
}: MakeApplicationPanelProps): JSX.Element | null {
  const [state, setState] = useState<ApplicationState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [missing, setMissing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [lostTouch, setLostTouch] = useState(false);

  // Held in refs so a parent re-render does not restart the polling timer.
  const callbacks = useRef({ onState, onFinished, onScored, onSent, onMissing });
  callbacks.current = { onState, onFinished, onScored, onSent, onMissing };
  const wasRunning = useRef(false);
  const scoredReported = useRef(false);
  const haveState = useRef(false);
  const missed = useRef(0);
  // Which role the answers in flight are for: an answer for a role no longer shown is dropped. It is
  // emptied when the panel goes, so a poll or a record in flight at that moment calls nobody.
  const roleKey = useRef("");

  const accept = useCallback((next: ApplicationState): void => {
    haveState.current = true;
    missed.current = 0;
    setLostTouch(false);
    setLoadFailed(false);
    setState(next);
    callbacks.current.onState?.(next);
    if (next.running) {
      // The score step comes first for a role with no model score; the role has an evaluation once the next prints.
      if (next.step !== null && next.step !== "score" && !scoredReported.current) {
        scoredReported.current = true;
        callbacks.current.onScored?.();
      }
    } else {
      if (wasRunning.current) callbacks.current.onFinished?.(next.ok === true);
      scoredReported.current = false;
    }
    wasRunning.current = next.running;
  }, []);

  /** Reads the state again. Resolves to it, or null when it could not be read (the panel keeps what it has). */
  const refresh = useCallback(async (): Promise<ApplicationState | null> => {
    const mine = roleKey.current;
    try {
      const next = await fetchApplicationState(profile, jobId);
      if (roleKey.current !== mine) return null;
      accept(next);
      return next;
    } catch (err) {
      if (roleKey.current !== mine) return null;
      if (err instanceof ApplicationRequestError && err.status === 404) {
        setMissing(true);
        callbacks.current.onMissing?.();
        return null;
      }
      // With a state already on the page a missed answer costs nothing but a count; with none, the page says so.
      if (!haveState.current) {
        setLoadFailed(true);
        callbacks.current.onState?.(null);
      } else {
        missed.current += 1;
        if (missed.current >= LOST_TOUCH_AFTER) setLostTouch(true);
      }
      return null;
    }
  }, [profile, jobId, accept]);

  useEffect(() => {
    roleKey.current = `${profile}\n${jobId}`;
    wasRunning.current = false;
    scoredReported.current = false;
    haveState.current = false;
    missed.current = 0;
    setState(null);
    setMissing(false);
    setLoadFailed(false);
    setLostTouch(false);
    setProblem(null);
    void refresh();
    return () => {
      roleKey.current = "";
    };
  }, [profile, jobId, refresh]);

  const running = state?.running === true;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, refresh]);

  const start = async (again: boolean): Promise<void> => {
    // The role this press is for, taken before anything is awaited: a dialog or a request that outlives the
    // panel's time on this role must not start, or report on, somebody else's.
    const mine = roleKey.current;
    if (again) {
      const go = await confirmDialog({
        title: "Make this application again?",
        body: (
          <p>
            The application already made for this role is replaced with a new one. It uses the AI again and counts
            against today&rsquo;s limit.
          </p>
        ),
        confirmLabel: "Make it again",
        cancelLabel: "Keep what I have",
      });
      if (!go || roleKey.current !== mine) return;
    }
    setStarting(true);
    setProblem(null);
    try {
      const started = await makeApplication(profile, jobId, again);
      if (roleKey.current === mine) accept(started);
    } catch (err) {
      if (roleKey.current !== mine) return;
      if (err instanceof ApplicationRequestError && err.code !== "unreadable_response") {
        // The server's answer is the truth: read the state again so the panel agrees with it.
        const next = await refresh();
        const shown =
          next !== null &&
          (err.status === 422
            ? next.blocker !== null
            : err.code === "already_running"
              ? next.running
              : err.code === "pack_exists"
                ? next.pack !== null || next.pack_problem !== null
                : false);
        // A refusal the refreshed panel already says in its own opening sentence is not said twice.
        if (!shown) setProblem(startProblem(err));
      } else {
        // The answer was lost, or was not one: the run may have started all the same. The server says
        // which, and the person is told nothing until it has.
        const next = await refresh();
        if (next?.running !== true && roleKey.current === mine) {
          setProblem(err instanceof ApplicationRequestError ? startProblem(err) : problemText(err instanceof Error ? err.message : "request_failed", "That"));
        }
      }
    } finally {
      setStarting(false);
    }
  };

  const markSent = async (): Promise<void> => {
    const mine = roleKey.current;
    const go = await confirmDialog({
      title: "Record that you sent this application?",
      body: (
        <p>
          This records the role as Applied and adds it to your submission ledger, so Seeker will never send another
          application for it. Press it only once you have sent the application yourself.
        </p>
      ),
      confirmLabel: "I sent it",
      cancelLabel: "Not yet",
    });
    if (!go || roleKey.current !== mine) return;
    setSending(true);
    setProblem(null);
    try {
      const updated = await markHandoverSent(profile, jobId);
      toast("Recorded as applied.", "success");
      // It is recorded either way. Only a panel that is still on this role reports it to the page.
      if (roleKey.current !== mine) return;
      callbacks.current.onSent?.(updated);
      await refresh();
    } catch {
      if (roleKey.current !== mine) return;
      setProblem("That could not be recorded here, and nothing was changed. Try again in a minute, or set the status above yourself once you have sent it.");
    } finally {
      setSending(false);
    }
  };

  if (missing) return null;

  const hint = "Researches the employer, writes the resume and letter, and puts everything in one folder for you to send.";
  const why = (
    <>
      <p>
        It uses the AI to read what the employer says about itself, then writes the resume and the cover letter from
        your own record only, and checks them like every other document: every number against your profile, nothing
        reserved, nothing that reads as generated.
      </p>
      <p>
        Seeker never sends it. You check the files, send the application yourself, and press I sent it so it is
        recorded and never sent twice.
      </p>
      <p>Each run counts against today&rsquo;s limit for research and writing; the line below shows how much is left.</p>
    </>
  );

  let body: ReactNode;
  if (state === null) {
    body = (
      <p className="text-sm text-slate-700" role="status">
        {loadFailed
          ? "Seeker could not say whether an application can be made for this role. Reload the page to try again."
          : "Checking whether an application can be made…"}
      </p>
    );
  } else {
    body = renderState({
      state,
      employer,
      status,
      starting,
      sending,
      problem,
      lostTouch,
      onMake: (again) => void start(again),
      onSent: () => void markSent(),
      profile,
      jobId,
    });
  }

  return (
    <Section id="application" className="scroll-mt-6" title="Make my application" hint={hint} why={why}>
      {body}
    </Section>
  );
}

interface RenderInput {
  state: ApplicationState;
  employer: string | null;
  status: JobStatus | null;
  starting: boolean;
  sending: boolean;
  problem: string | null;
  lostTouch: boolean;
  onMake: (again: boolean) => void;
  onSent: () => void;
  profile: string;
  jobId: string;
}

/**
 * The panel's body. One tree for every state, with the live region first and
 * always present: a region that is added to the page with its text already in
 * it is not reliably announced, so the opening sentence changes inside one that
 * was already there. A run that stopped is the exception, an alert beside it,
 * because an alert is announced when it appears.
 */
function renderState(input: RenderInput): ReactNode {
  const { state } = input;
  const running = state.running;
  const message = stateMessage(state, input.employer);
  const tone = messageTone(state);
  const button = buttonFor(state);
  const extra = extraBlockerMessage(state);
  const pack = state.pack;
  const applyHref = pack === null ? null : webOrMailLink(pack.apply_url);
  const canRecordSent = pack !== null && input.status === "New Match" && state.blocker?.code !== "already_sent";
  const files = pack === null ? [] : orderedPackFiles(pack.files);
  return (
    <div className="space-y-4">
      <div role="status" aria-live="polite">
        {running ? (
          <div className="flex items-start gap-2 text-sm text-slate-900">
            <Spinner className="mt-0.5 flex-none text-brand-700" />
            <p className="font-semibold">{message}</p>
          </div>
        ) : tone === null ? (
          <p className="text-sm text-slate-700">{message}</p>
        ) : tone === "danger" ? null : (
          <Notice tone={tone}>{message}</Notice>
        )}
      </div>
      {!running && tone === "danger" && <Notice tone="danger">{message}</Notice>}

      {running && (
        <>
          <p className="text-sm text-slate-600">This takes a few minutes. You can leave this page; the application carries on.</p>
          {input.lostTouch && (
            <p className="text-sm text-slate-700">Seeker has lost touch with the server and is trying again. The run carries on without this page.</p>
          )}
        </>
      )}

      {!running && input.problem !== null && (
        <p role="alert" className="text-sm font-medium text-red-700">
          {input.problem}
        </p>
      )}

      {!running && (button !== null || applyHref !== null || canRecordSent) && (
        <div className="flex flex-wrap items-center gap-2">
          {button !== null && (
            <Button
              variant={pack === null ? "primary" : "secondary"}
              busy={input.starting}
              disabled={button.disabled || input.sending}
              onClick={() => input.onMake(button.label === "Make it again")}
            >
              <Icon name="doc" size={15} />
              {button.label}
            </Button>
          )}
          {applyHref !== null && (
            <a href={applyHref} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary")}>
              {applyHref.toLowerCase().startsWith("mailto:") ? "Write the email" : "Open the application form"}
              <Icon name="external" size={14} />
            </a>
          )}
          {canRecordSent && (
            <Button variant="primary" busy={input.sending} disabled={input.starting} onClick={input.onSent}>
              <Icon name="check" size={15} />I sent it
            </Button>
          )}
        </div>
      )}

      {!running && extra !== null && <p className="text-sm text-slate-700">{extra}</p>}

      {!running && pack !== null && (
        <div>
          <h3 className="text-base font-semibold text-slate-950">Your files</h3>
          <p className="mt-0.5 text-sm text-slate-600">Download them, check them, and attach them to the application yourself.</p>
          <ul className="mt-2 divide-y divide-slate-200 rounded border border-slate-200">
            {files.map((file) => (
              <li key={file.name} className="flex items-center justify-between gap-3 px-3 py-2">
                <a
                  href={applicationFileUrl(input.profile, input.jobId, file.name)}
                  download={file.name}
                  title={file.name}
                  className="inline-flex min-w-0 items-center gap-2 text-sm font-medium text-brand-700 underline"
                >
                  <Icon name="download" size={14} />
                  <span className="truncate">{file.label}</span>
                </a>
                <span className="flex-none text-xs tabular-nums text-slate-600">{file.size}</span>
              </li>
            ))}
          </ul>
          {applyHref === null && <p className="mt-2 text-sm text-slate-700">The ad gave no link to apply through.</p>}
          <p className="mt-2 text-xs text-slate-600">
            Made {madeOn(pack.made_at)}, written by {pack.made_by}.
            {pack.research_digest === null ? " It was made without research on the employer." : ""}
          </p>
        </div>
      )}

      {!running && state.same_employer.length > 0 && (
        <div>
          <h3 className="text-base font-semibold text-slate-950">Other applications to this employer</h3>
          <p className="mt-0.5 text-sm text-slate-600">In the last fortnight. A note only: it does not stop you.</p>
          <ul className="mt-2 space-y-1 text-sm text-slate-800">
            {state.same_employer.map((note) => (
              <li key={`${note.when}|${note.what}`}>{employerNoteLine(note)}</li>
            ))}
          </ul>
        </div>
      )}

      <Spending state={state} />
    </div>
  );
}

function Spending({ state }: { state: ApplicationState }): JSX.Element {
  const note = state.budget?.prices_note ?? null;
  return (
    <div>
      <p className="text-xs text-slate-600">{budgetLine(state.budget)}</p>
      {note !== null && <p className="mt-1 text-xs text-slate-600">{note}</p>}
    </div>
  );
}

function madeOn(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "on a day that could not be read";
  return `on ${new Date(at).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" })}`;
}
