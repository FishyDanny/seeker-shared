// A resume somebody already wrote, and the two ways it can become their record.
//
// Shared by the Profile page and the AI page, because it belongs to both
// questions and copying it would be two panels that drift. The upload is the
// same either way; what differs is what can then read it.
//
//   - **With an API key on this installation**, the Draft button reads the
//     document and proposes blocks. It proposes. Nothing it produces reaches
//     USER.md until the person has read the exact text that will land and
//     pressed Add on that block, and the reasoning for why that separation is
//     not negotiable is in pipeline/src/draft-blocks.ts.
//   - **Without one**, the honest answer is to connect Claude and ask it. Said
//     as an alternative rather than as a missing feature, because it is the
//     better instrument anyway and costs nothing per run.
//
// The evidence lines are shown beside every draft rather than tucked behind a
// disclosure. That is the device email-scan.ts uses for the same reason: a
// mistranscription is invisible alone and obvious next to what it came from,
// and this panel is asking somebody to approve claims that will back every
// document they send an employer afterwards.

import { useEffect, useState } from "react";
import { confirmDialog } from "../ui/dialog";
import { Input, Textarea } from "../ui";
import {
  fetchUploads,
  type Triaged,
  uploadDocument,
  uploadLink,
  uploadNote,
  deleteUpload,
  draftSotBlocks,
  appendSotBlock,
  type UploadRecord,
  type DraftBlock,
} from "../api";

export interface ResumeUploadPanelProps {
  profile: string;
  /**
   * Whether this installation has an API key set.
   *
   * Presentation only -- the endpoint refuses either way, and reports having no
   * key as a reason rather than as a failure. Drawing a Draft button on an
   * install that cannot draft is the same defect as a Register link on one that
   * refuses signups.
   */
  canDraft: boolean;
}

/** A draft as the person is editing it, before anything is appended. */
interface EditableDraft extends DraftBlock {
  /** What will actually be sent. Starts as the model's text and is theirs after. */
  edited: string;
  added: boolean;
}

export default function ResumeUploadPanel({
  profile,
  canDraft,
}: ResumeUploadPanelProps): JSX.Element {
  const [uploads, setUploads] = useState<UploadRecord[] | null>(null);
  // What each document appears to be. Server-computed and shown beside the
  // file, so a pile of names becomes a list somebody can check.
  const [triage, setTriage] = useState<Triaged[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<EditableDraft[] | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // A Google link and a typed note: the two ways in for somebody whose
  // documents are not files on this computer.
  const [link, setLink] = useState("");
  const [noteTitle, setNoteTitle] = useState("");
  const [noteText, setNoteText] = useState("");

  function load(): Promise<void> {
    return fetchUploads(profile)
      .then((r) => {
        setUploads(r.uploads);
        setTriage(r.triage);
      })
      .catch((err: unknown) =>
        setProblem(err instanceof Error ? err.message : "could not read your uploads"),
      );
  }

  useEffect(() => {
    void load();
    // Drafts belong to the profile they were made for. Carrying them across a
    // profile switch would offer somebody else's career for appending to this
    // one, which is the cross-contamination CLAUDE.md opens by forbidding.
    setDrafts(null);
    setNote(null);
  }, [profile]);

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-900">Your documents: the more, the better</h3>
        <p className="mt-0.5 text-xs text-slate-500">
          Your resume, transcripts, reference letters, awards, a LinkedIn profile saved as a PDF,
          portfolio or project write-ups. Everything you add gives the AI more to work from, and
          saves retyping a career you have already written down.
        </p>

        {/* The limit, stated where somebody is about to lean on it. This is the
            one place facts may come from outside your profile, and only in one
            direction: into the record, never into a document. */}
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
          Nothing Seeker writes will quote this file. Everything in a resume or a letter has to
          come from your record, so a fact that is only in this upload has not been recorded yet —
          which is what the drafting below is for.
        </p>

        <div className="mt-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
            <input
              type="file"
              accept=".pdf,.docx,.txt,.md"
              // Several at once. Somebody setting up has a folder — a resume,
              // a transcript, two reference letters — and choosing them one at
              // a time is the same work done six times.
              multiple
              className="hidden"
              disabled={busy}
              onChange={(e) => {
                const chosen = Array.from(e.target.files ?? []);
                if (chosen.length === 0) return;
                setBusy(true);
                setProblem(null);
                void (async () => {
                  // One at a time, on purpose: the endpoint takes one document
                  // per request, and a Pi asked for six at once is a Pi doing
                  // six PDF extractions at once.
                  const failures: string[] = [];
                  for (const file of chosen) {
                    try {
                      await uploadDocument(profile, file);
                    } catch (err) {
                      // Named, and the rest still go. One file over the size
                      // limit must not silently discard the five behind it.
                      failures.push(
                        `${file.name}: ${err instanceof Error ? err.message : "could not upload"}`,
                      );
                    }
                  }
                  await load();
                  setProblem(
                    failures.length === 0
                      ? null
                      : `${String(chosen.length - failures.length)} of ${String(chosen.length)} ` +
                        `added. ${failures.join("; ")}`,
                  );
                  setBusy(false);
                  e.target.value = "";
                })();
              }}
            />
            {busy ? "Adding…" : "Choose your documents"}
          </label>
          <span className="ml-2 text-xs text-slate-500">
            PDF, Word (.docx), text or markdown, up to 8 MB each.
          </span>
        </div>

        {/* A Google link. Fetched once, now, and stored like a file; nothing
            keeps a connection to their Drive. server/src/intake.ts keeps the
            fetch to Google's own hosts. */}
        <form
          className="mt-4 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (link.trim() === "") return;
            setBusy(true);
            setProblem(null);
            uploadLink(profile, link.trim())
              .then(async (record) => {
                setLink("");
                setNote(`Added ${record.name} from Google Drive.`);
                await load();
              })
              .catch((err: unknown) => setProblem(err instanceof Error ? err.message : "could not read that link"))
              .finally(() => setBusy(false));
          }}
        >
          <label htmlFor="upload-link" className="text-xs font-medium text-slate-700">
            Or a Google Drive / Google Docs link
          </label>
          <Input
            id="upload-link"
            type="url"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="https://docs.google.com/document/d/…"
            disabled={busy}
            className="min-w-0 flex-1"
          />
          <button
            type="submit"
            disabled={busy || link.trim() === ""}
            className="rounded-md border border-slate-300 bg-white px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Add link
          </button>
          <span className="w-full text-xs text-slate-500">
            In Google Drive press Share and set General access to “Anyone with the link” as a
            Viewer first, or it cannot be read.
          </span>
        </form>

        {/* Typing it out. For whatever has no document: a role that never made
            it onto the resume, a project, what a job actually involved. */}
        <details className="mt-4 rounded-lg border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-slate-700">
            Or write it out: anything about your work, study or projects that is not in a document
          </summary>
          <form
            className="mt-2 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (noteText.trim() === "") return;
              setBusy(true);
              setProblem(null);
              uploadNote(profile, noteTitle, noteText)
                .then(async (record) => {
                  setNoteTitle("");
                  setNoteText("");
                  setNote(`Saved your note as ${record.name}. Draft entries from it like any other document.`);
                  await load();
                })
                .catch((err: unknown) => setProblem(err instanceof Error ? err.message : "could not save the note"))
                .finally(() => setBusy(false));
            }}
          >
            <Input
              type="text"
              value={noteTitle}
              onChange={(e) => setNoteTitle(e.target.value)}
              placeholder="What it is about, e.g. Cafe job 2023"
              aria-label="Note title"
              disabled={busy}
              className="w-full"
            />
            <Textarea
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              rows={6}
              placeholder="Where, when, your title, what you did, and any numbers you know for certain. Leave out anything you are unsure of rather than guessing."
              aria-label="Note text"
              disabled={busy}
              className="w-full"
            />
            <button
              type="submit"
              disabled={busy || noteText.trim() === ""}
              className="rounded-md border border-slate-300 bg-white px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Save note
            </button>
          </form>
        </details>

        {uploads !== null && uploads.length > 0 && (
          <ul className="mt-4 space-y-2">
            {uploads.map((u) => (
              <li key={u.name} className="rounded-lg border border-slate-200 px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-medium text-slate-800">
                    {u.name}
                    {/* What we think it is, and only where something was
                        actually read. A label with no evidence behind it is one
                        somebody has to take on trust, so a guess from the
                        filename is shown without the confident styling. */}
                    {(() => {
                      const t = triage.find((x) => x.name === u.name);
                      if (t === undefined || t.kind === "other") return null;
                      return (
                        <span
                          title={t.because === "" ? "Guessed from the filename" : t.because}
                          className={`ml-2 rounded-full px-2 py-0.5 text-xs font-medium ${
                            t.because === ""
                              ? "border border-slate-200 text-slate-500"
                              : "bg-brand-50 text-brand-800"
                          }`}
                        >
                          {t.kind.replace("-", " ")}
                          {t.because === "" ? "?" : ""}
                        </span>
                      );
                    })()}
                  </span>
                  <div className="flex shrink-0 items-center gap-3">
                    {/* Offered only where it can work, and only for a document
                        that actually has text in it. A Draft button on a scanned
                        PDF would fail for a reason the row above already
                        states. */}
                    {canDraft && u.unreadable === null && (
                      <button
                        type="button"
                        disabled={busy || drafting}
                        onClick={() => {
                          setDrafting(true);
                          setProblem(null);
                          setNote(null);
                          draftSotBlocks(profile, u.name)
                            .then((d) => {
                              setDrafts(
                                d.map((one) => ({ ...one, edited: one.markdown, added: false })),
                              );
                              if (d.length === 0) {
                                setNote(
                                  "Nothing could be drafted from that document. Read it over — " +
                                    "if it is mostly headings and dates there may be little to " +
                                    "transcribe yet.",
                                );
                              }
                            })
                            .catch((err: unknown) =>
                              setProblem(err instanceof Error ? err.message : "could not draft"),
                            )
                            .finally(() => setDrafting(false));
                        }}
                        className="text-xs font-medium text-brand-700 hover:text-brand-900 disabled:opacity-50"
                      >
                        {drafting ? "Reading…" : "Draft blocks from this"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        if (!(await confirmDialog({ title: `Remove ${u.name}?`, body: "Nothing written from it is affected; the file itself is deleted.", confirmLabel: "Remove file", destructive: true }))) return;
                        setBusy(true);
                        deleteUpload(profile, u.name)
                          .then(() => load())
                          .catch((err: unknown) =>
                            setProblem(err instanceof Error ? err.message : "could not remove"),
                          )
                          .finally(() => setBusy(false));
                      }}
                      className="text-xs font-medium text-slate-500 hover:text-rose-700"
                    >
                      Remove
                    </button>
                  </div>
                </div>
                {/* Absent text is said as a reason, never as an empty document.
                    "This host cannot read PDFs" and "this document says nothing"
                    are claims about different things with different next moves. */}
                {u.unreadable === null ? (
                  <p className="mt-0.5 text-xs text-emerald-700">
                    Readable — {u.text?.length.toLocaleString() ?? 0} characters of text.
                  </p>
                ) : (
                  <p className="mt-0.5 text-xs text-amber-800">Stored, but {u.unreadable}</p>
                )}
              </li>
            ))}
          </ul>
        )}
        {uploads !== null && uploads.length === 0 && (
          <p className="mt-3 text-sm text-slate-500">Nothing uploaded yet.</p>
        )}

        {!canDraft && uploads !== null && uploads.length > 0 && (
          <p className="mt-3 text-xs leading-relaxed text-slate-500">
            This installation has no API key, so nothing here can read the document for you.
            Connect Claude on the <strong>AI</strong> page and ask it to fill in your record from
            this file — your own subscription does the same job, and nothing is billed per run.
          </p>
        )}

        {problem !== null && <p className="mt-3 text-xs text-rose-700">{problem}</p>}
        {note !== null && <p className="mt-3 text-xs text-slate-600">{note}</p>}
      </section>

      {/* ------------------------------------------------------------ drafts */}
      {drafts !== null && drafts.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">
            Drafts — nothing is saved until you press Add
          </h3>
          <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
            These were transcribed from your document. Read each one against the lines it came
            from, change anything that is wrong, then add it. Where the document did not say
            something you will see <code>[PLACEHOLDER]</code> — leave it if you are not sure. A
            placeholder pauses an application; a guess is a false statement to an employer.
          </p>

          <ul className="mt-4 space-y-4">
            {drafts.map((d, i) => (
              <li key={`${d.id}-${String(i)}`} className="rounded-lg border border-slate-200 p-3">
                <div className="flex items-start justify-between gap-3">
                  <code className="text-xs font-semibold text-slate-800">{d.id}</code>
                  {d.added ? (
                    <span className="shrink-0 text-xs font-medium text-emerald-700">Added</span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        setProblem(null);
                        appendSotBlock(profile, d.edited)
                          .then((ids) => {
                            setDrafts((cur) =>
                              cur === null
                                ? cur
                                : cur.map((x, j) => (j === i ? { ...x, added: true } : x)),
                            );
                            setNote(`Added ${ids.join(", ")} to your record.`);
                          })
                          .catch((err: unknown) =>
                            setProblem(err instanceof Error ? err.message : "could not add it"),
                          )
                          .finally(() => setBusy(false));
                      }}
                      className="shrink-0 rounded-md bg-brand-600 px-3 py-1 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                    >
                      Add to my record
                    </button>
                  )}
                </div>

                {d.placeholders.length > 0 && (
                  <p className="mt-2 text-xs text-amber-800">
                    Still to settle: {d.placeholders.join(", ")}
                  </p>
                )}

                {/* Editable, and what is in this box is exactly what gets sent.
                    There is no transformation between here and the file. */}
                <textarea
                  value={d.edited}
                  disabled={d.added}
                  rows={Math.min(16, d.edited.split("\n").length + 1)}
                  onChange={(e) =>
                    setDrafts((cur) =>
                      cur === null
                        ? cur
                        : cur.map((x, j) => (j === i ? { ...x, edited: e.target.value } : x)),
                    )
                  }
                  className="mt-2 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs leading-relaxed disabled:bg-slate-50 disabled:text-slate-500"
                />

                {d.evidence.length > 0 ? (
                  <div className="mt-2">
                    <p className="text-xs font-medium text-slate-500">From your document:</p>
                    <ul className="mt-1 space-y-0.5">
                      {d.evidence.map((line, k) => (
                        <li
                          key={`${String(k)}-${line.slice(0, 24)}`}
                          className="border-l-2 border-slate-200 pl-2 text-xs italic text-slate-600"
                        >
                          {line}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  // Said out loud rather than left as an empty area. A draft with
                  // nothing behind it is the one to read hardest, and an absent
                  // quote list looks identical to a quote list that failed to
                  // render.
                  <p className="mt-2 text-xs text-amber-800">
                    No line of your document was quoted for this one. Check it especially
                    carefully before adding it.
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
