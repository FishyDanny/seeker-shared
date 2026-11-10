// Cover letter editor.
//
// The generated letter is the pipeline's; the edits are the operator's, and they
// live in different files server-side. This panel makes that split visible rather
// than hiding it: edited fields are marked, the generated text is always
// recoverable, and "Revert to generated" is one click.
//
// The download leads (14 October 2026): this sits at the top of a role's page,
// so the editor is folded away until asked for.
//
// Nothing saves as you type. A letter is a document you draft and then commit,
// and an autosave that fires mid-sentence would fill the edits file with
// half-written paragraphs. Save is explicit, and the button says whether there is
// anything to save.

import { useEffect, useRef, useState } from "react";
import {
  fetchCoverLetter,
  fetchLetterWriteState,
  patchCoverLetter,
  renderCoverLetter,
  revertCoverLetter,
  writeCoverLetter,
  coverLetterUrl,
  type CoverLetterPatch,
} from "../api";
import type { CoverLetterRecord, CoverLetterView, LetterTemplate, LetterWriteState } from "../types";
import { Badge, Button, Icon, Notice, Spinner, Why, buttonClass, fieldClass } from "../ui";

interface CoverLetterPanelProps {
  profile: string;
  jobId: string;
  /** Letter layouts the server knows about. */
  templates: LetterTemplate[];
  /** What the downloaded file is called. */
  fileName?: string;
  /**
   * Whether this role can have an application made for it (the panel above).
   * True: the button that writes a bare letter steps aside for it. Null: not
   * known yet. Absent or false: the letter can only come from here.
   */
  packPossible?: boolean | null;
  /** Brings the "Make my application" panel into view. */
  onShowApplication?: () => void;
  /**
   * Changes when a run has just written into this role. A letter with nothing
   * typed over it is read again; one with unsaved changes is left as it is and
   * says a newer letter is ready, because the draft is the person's.
   */
  refreshToken?: number;
}

/** The fields the operator can type into, as they are held while editing. */
interface Draft {
  recipient: string;
  date: string;
  greeting: string;
  paragraphs: string[];
  sign_off: string;
  template: string;
}

function toDraft(record: CoverLetterRecord): Draft {
  return {
    recipient: record.recipient,
    date: record.date,
    greeting: record.greeting,
    paragraphs: [...record.paragraphs],
    sign_off: record.sign_off,
    template: record.template,
  };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.recipient === b.recipient &&
    a.date === b.date &&
    a.greeting === b.greeting &&
    a.sign_off === b.sign_off &&
    a.template === b.template &&
    a.paragraphs.length === b.paragraphs.length &&
    a.paragraphs.every((p, i) => p === b.paragraphs[i])
  );
}

/** Marks a field the operator has changed away from the generated text. */
function EditedTag() {
  return (
    <span title="Edited: differs from the generated letter" className="rounded-sm bg-amber-100 px-1 text-xs font-semibold text-amber-900">
      edited
    </span>
  );
}

function Field({
  label,
  value,
  onChange,
  disabled,
  changed,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  changed: boolean;
}) {
  return (
    <label className="block">
      <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
        {label}
        {changed && <EditedTag />}
      </span>
      <input type="text" className={`${fieldClass} mt-1`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** What went wrong, said to a person. The code goes to the console. */
function problem(code: string): string {
  if (code === "render_failed") return "The letter could not be made into a PDF. The server log has the LaTeX error.";
  if (code === "cover_letter_not_found") return "No cover letter has been written for this role.";
  console.warn(`[cover letter] ${code}`);
  return "That did not work. Try again; if it keeps failing, reload the page.";
}

/** How often a letter being written is asked after. It takes a minute or two. */
const WRITE_POLL_MS = 4000;

/**
 * Writing a role's letter from its page (14 October 2026).
 *
 * Until then a role with no letter said so and offered nothing: letters were
 * written only by the whole profile's run on a timer. The server decides
 * whether this role may have one (the same rule the letter checks enforce), so
 * a role below the threshold, an estimate or a reserved role says why rather
 * than offering a button that is then refused.
 *
 * Where the role can have an application made (21 October 2026) this does not
 * offer to write a letter at all. A letter written here has no research behind
 * it, and the autopilot sends only documents written from current research, so
 * it would sit unsent. "Make my application" writes the letter with its
 * research, and this points at it.
 */
function WriteLetter({
  profile,
  jobId,
  onWritten,
  packPossible,
  onShowApplication,
}: {
  profile: string;
  jobId: string;
  onWritten: () => void;
  packPossible: boolean | null | undefined;
  onShowApplication: (() => void) | undefined;
}): JSX.Element {
  const [state, setState] = useState<LetterWriteState | null>(null);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    // Not asked where the panel above is the way to a letter: nothing here would be offered.
    if (packPossible === true) return;
    let cancelled = false;
    fetchLetterWriteState(profile, jobId)
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch(() => {
        if (!cancelled) setFailure("Seeker could not say whether a letter can be written for this role. Reload the page to try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [profile, jobId, packPossible]);

  // Held in a ref so a parent re-render does not restart the polling timer.
  const written = useRef(onWritten);
  written.current = onWritten;

  // Asked after while it runs, and stopped once it has finished.
  const running = state?.running === true;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      void fetchLetterWriteState(profile, jobId)
        .then((next) => {
          setState(next);
          if (!next.running && next.written) written.current();
        })
        .catch(() => undefined);
    }, WRITE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, profile, jobId]);

  const start = async (): Promise<void> => {
    setStarting(true);
    setFailure(null);
    try {
      setState(await writeCoverLetter(profile, jobId));
    } catch (err) {
      setFailure(err instanceof Error ? err.message : "The letter could not be started. Try again in a minute.");
    } finally {
      setStarting(false);
    }
  };

  if (packPossible === true) {
    return (
      <div className="mt-1">
        <p className="text-sm text-slate-700">{"Make my application writes this role's letter with its research."}</p>
        {onShowApplication !== undefined && (
          <Button variant="secondary" className="mt-3" onClick={onShowApplication}>
            Go to Make my application
          </Button>
        )}
      </div>
    );
  }
  if (packPossible === null) {
    return <p className="mt-1 text-sm text-slate-700">Checking whether a letter can be written…</p>;
  }
  if (state === null) {
    return <p className="mt-1 text-sm text-slate-700">{failure ?? "Checking whether a letter can be written…"}</p>;
  }
  if (state.blocker !== null) {
    return <p className="mt-1 text-sm text-slate-700">{state.blocker.detail}</p>;
  }
  if (state.running) {
    return (
      <p className="mt-2 flex items-center gap-2 text-sm text-slate-800" role="status">
        <Spinner />
        Writing the letter. This takes a minute or two; you can leave this page and come back.
      </p>
    );
  }
  return (
    <div className="mt-1">
      <p className="text-sm text-slate-700">
        {state.reason !== null
          ? `The last attempt wrote nothing: ${state.reason}`
          : "No letter has been written for this role yet."}
      </p>
      {failure !== null && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700">
          {failure}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button busy={starting} onClick={() => void start()}>
          <Icon name="pencil" size={15} />
          {state.reason !== null ? "Try again" : "Write the cover letter"}
        </Button>
        <Why>
          It is written from the parts of your profile this role&rsquo;s score cited, and checked like every
          other letter: every number against your profile, nothing reserved, nothing that reads as generated.
          A letter that fails a check is not saved, and the reason shows here. Then it is made into a PDF.
        </Why>
      </div>
    </div>
  );
}

export default function CoverLetterPanel({ profile, jobId, templates, fileName, packPossible, onShowApplication, refreshToken }: CoverLetterPanelProps) {
  const [view, setView] = useState<CoverLetterView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  // Changes on every successful render, so the PDF link never serves a stale copy.
  const [renderedAt, setRenderedAt] = useState("");

  // Bumped when a letter has just been written, so the effect reads it.
  const [reloads, setReloads] = useState(0);
  // A run wrote a newer letter while the person had unsaved changes here: they are kept, and this says so.
  const [newerReady, setNewerReady] = useState(false);
  // Whether the draft differs from the saved letter, for the effect below, which must not read it stale.
  const dirtyNow = view !== null && draft !== null && !sameDraft(draft, toDraft(view.current));
  const dirtyRef = useRef(false);
  dirtyRef.current = dirtyNow;
  const seen = useRef({ key: `${profile}\n${jobId}`, token: refreshToken });

  useEffect(() => {
    const key = `${profile}\n${jobId}`;
    const was = seen.current;
    seen.current = { key, token: refreshToken };
    // Another role is read by the effect below; only a change of token on the same role means a run wrote here.
    if (was.key !== key || was.token === refreshToken) return;
    if (dirtyRef.current) setNewerReady(true);
    else setReloads((n) => n + 1);
  }, [profile, jobId, refreshToken]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNewerReady(false);
    fetchCoverLetter(profile, jobId)
      .then((next) => {
        if (cancelled) return;
        setView(next);
        setDraft(toDraft(next.current));
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setView(null);
        setError(err instanceof Error ? err.message : "fetch_failed");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [profile, jobId, reloads]);

  const apply = (next: CoverLetterView): void => {
    setView(next);
    setDraft(toDraft(next.current));
    setError(null);
    // What is on screen is what the server holds now, newer letter or not.
    setNewerReady(false);
  };

  const save = async (): Promise<void> => {
    if (!draft) return;
    setBusy(true);
    try {
      const patch: CoverLetterPatch = {
        recipient: draft.recipient,
        date: draft.date,
        greeting: draft.greeting,
        // Blank paragraphs are dropped here rather than at render, so what saves
        // is what the operator will see when they come back to it.
        paragraphs: draft.paragraphs.filter((p) => p.trim() !== ""),
        sign_off: draft.sign_off,
        template: draft.template,
      };
      apply(await patchCoverLetter(profile, jobId, patch));
    } catch (err) {
      setError(err instanceof Error ? err.message : "save_failed");
    } finally {
      setBusy(false);
    }
  };

  const revert = async (): Promise<void> => {
    setBusy(true);
    try {
      apply(await revertCoverLetter(profile, jobId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "revert_failed");
    } finally {
      setBusy(false);
    }
  };

  const render = async (): Promise<void> => {
    setBusy(true);
    try {
      apply(await renderCoverLetter(profile, jobId));
      setRenderedAt(String(Date.now()));
    } catch (err) {
      // pdflatex failures surface as render_failed; the server logs the detail.
      setError(err instanceof Error ? err.message : "render_failed");
    } finally {
      setBusy(false);
    }
  };

  const heading = <h3 className="text-base font-semibold text-slate-950">Cover letter</h3>;

  if (loading) {
    return (
      <div>
        {heading}
        <p className="mt-1 text-sm text-slate-600">Loading the letter…</p>
      </div>
    );
  }

  if (view === null || draft === null) {
    return (
      <div>
        <div className="flex flex-wrap items-center gap-2">
          {heading}
          <Badge tone="neutral">Not written</Badge>
        </div>
        {error === "cover_letter_not_found" ? (
          <WriteLetter
            profile={profile}
            jobId={jobId}
            onWritten={() => setReloads((n) => n + 1)}
            packPossible={packPossible}
            onShowApplication={onShowApplication}
          />
        ) : (
          <p className="mt-1 text-sm text-slate-700">{problem(error ?? "fetch_failed")}</p>
        )}
      </div>
    );
  }

  const generated = view.generated;
  const dirty = !sameDraft(draft, toDraft(view.current));
  const changed = (key: keyof Draft): boolean => {
    if (key === "paragraphs") return false;
    return draft[key] !== generated[key];
  };
  const pdfHref = coverLetterUrl(profile, jobId, renderedAt);

  const setParagraph = (index: number, value: string): void => {
    setDraft({ ...draft, paragraphs: draft.paragraphs.map((p, i) => (i === index ? value : p)) });
  };

  const removeParagraph = (index: number): void => {
    setDraft({ ...draft, paragraphs: draft.paragraphs.filter((_, i) => i !== index) });
  };

  const addParagraph = (): void => {
    setDraft({ ...draft, paragraphs: [...draft.paragraphs, ""] });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2">
        {heading}
        {view.edited ? <Badge tone="warning">Edited by you</Badge> : <Badge tone="accent">Written</Badge>}
        {!view.pdf_ready && <Badge tone="neutral">No PDF yet</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-700">
        {view.edited
          ? "Your edits win over the generated text when the PDF is made."
          : `Written from ${generated.source_of_truth_blocks.length} block${generated.source_of_truth_blocks.length === 1 ? "" : "s"} of your profile.`}
      </p>

      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700">
          {problem(error)}
        </p>
      )}

      {newerReady && (
        <div className="mt-3">
          <Notice
            tone="warning"
            action={
              <Button variant="secondary" size="sm" onClick={() => setReloads((n) => n + 1)}>
                Show the newer letter
              </Button>
            }
          >
            A newer letter has been written for this role. Your unsaved changes here are kept; showing the newer one discards them.
          </Notice>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {view.pdf_ready ? (
          <>
            <a href={pdfHref} download={fileName ?? true} className={buttonClass("primary")}>
              <Icon name="download" />
              Download PDF
            </a>
            <a href={pdfHref} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
              Open
              <Icon name="external" size={14} />
            </a>
          </>
        ) : (
          <Button busy={busy} onClick={() => void render()}>
            Make the PDF
          </Button>
        )}
        <Button variant="ghost" aria-expanded={editing} onClick={() => setEditing((v) => !v)}>
          <Icon name="pencil" size={15} />
          {editing ? "Close the editor" : "Edit the letter"}
        </Button>
      </div>

      {editing && (
        <div className="mt-4 space-y-4 border-t border-slate-200 pt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Addressed to" value={draft.recipient} onChange={(v) => setDraft({ ...draft, recipient: v })} disabled={busy} changed={changed("recipient")} />
            <Field label="Date" value={draft.date} onChange={(v) => setDraft({ ...draft, date: v })} disabled={busy} changed={changed("date")} />
            <Field label="Greeting" value={draft.greeting} onChange={(v) => setDraft({ ...draft, greeting: v })} disabled={busy} changed={changed("greeting")} />
            <Field label="Sign off" value={draft.sign_off} onChange={(v) => setDraft({ ...draft, sign_off: v })} disabled={busy} changed={changed("sign_off")} />
          </div>

          <div>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">Body</span>
              <span className="text-sm text-slate-600">
                {draft.paragraphs.length} paragraph{draft.paragraphs.length === 1 ? "" : "s"}
              </span>
            </div>
            <div className="mt-1 space-y-2">
              {draft.paragraphs.map((paragraph, i) => (
                // Index as key is correct here: paragraphs have no identity of
                // their own, and reordering is not offered.
                <div key={i} className="flex items-start gap-2">
                  <textarea
                    className={`${fieldClass} min-h-[5.5rem] resize-y leading-relaxed`}
                    value={paragraph}
                    disabled={busy}
                    aria-label={`Paragraph ${i + 1}`}
                    onChange={(e) => setParagraph(i, e.target.value)}
                  />
                  <button
                    type="button"
                    className="mt-1 rounded p-1.5 text-slate-600 hover:bg-slate-100 hover:text-red-700 disabled:opacity-40"
                    disabled={busy}
                    onClick={() => removeParagraph(i)}
                    aria-label={`Remove paragraph ${i + 1}`}
                    title="Remove this paragraph"
                  >
                    <Icon name="close" />
                  </button>
                </div>
              ))}
            </div>
            <Button variant="secondary" size="sm" className="mt-2" disabled={busy} onClick={addParagraph}>
              <Icon name="plus" size={14} />
              Add a paragraph
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
            <label className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              Layout
              <select className={`${fieldClass} w-auto py-1.5 font-normal`} value={draft.template} disabled={busy} onChange={(e) => setDraft({ ...draft, template: e.target.value })}>
                {templates.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <Button disabled={busy || !dirty} onClick={() => void save()}>
              {dirty ? "Save changes" : "Saved"}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => void render()} title="Makes the PDF from the saved text">
              Make the PDF
            </Button>
            {dirty && <span className="text-sm text-amber-900">Unsaved changes. The PDF is made from the saved text.</span>}
            {/* Set apart: it discards what the person typed. */}
            {view.edited && (
              <Button variant="danger" size="sm" className="ml-auto" disabled={busy} onClick={() => void revert()} title="Discards your edits and restores the generated text">
                Discard my edits
              </Button>
            )}
          </div>

          <p className="text-xs text-slate-600">
            Blocks cited: <span className="font-mono">{generated.source_of_truth_blocks.join(", ") || "none"}</span>
            {view.edited && ". Your edits are not checked against your profile."}
          </p>
        </div>
      )}
    </div>
  );
}
