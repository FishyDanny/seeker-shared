// The follow-up message for one role, always on the page.
//
// ## Why this is its own section rather than part of Contacts
//
// It used to live inside ContactsPanel behind `known.length > 0`, so the button
// that reveals it only appeared once an address had been found. Most ads publish
// no contact at all, which meant that for most roles the draft existed on the
// server, was complete, cited its blocks — and was unreachable. The reminder
// panel would say "send a follow-up email" with nothing on the page to send.
//
// A follow-up is about the role, not about an address. Who it goes to is a
// refinement, and one you can make after reading it: the text is identical
// whether it is addressed to a named person or pasted into a LinkedIn message.
// So it renders first and asks nothing.
//
// ## It is quoted, not written
//
// Every sentence about the operator's experience is an evaluation talking point
// reproduced word for word. Nothing here rephrases one and nothing may be added
// that does — see CLAUDE.md on outreach. The scaffolding sentences (greeting,
// the offer to talk, the sign-off) say nothing about their experience. That is
// the whole reason a follow-up can be assembled by code when a cover letter
// cannot, and it is why the citation line under the body is not decoration.
//
// Read-only, like the cover-letter draft. It opens in the operator's own mail
// client where they edit and send; an editor here would imply Seeker sends it.

import { useCallback, useEffect, useState } from "react";
import type { ContactsView, OutreachDraft } from "../types";
import { fetchContacts, fetchOutreachDraft } from "../api";
import { problemText } from "../ui";
import { Why } from "../ui";

interface OutreachPanelProps {
  profile: string;
  jobId: string;
}

const buttonClass =
  "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50";

/** Addresses worth offering as a recipient: not rejected, and not a bare guess. */
function addressable(view: ContactsView | null): ContactsView["contacts"] {
  return (view?.contacts ?? []).filter(
    (c) => c.decision?.state !== "rejected" && c.established,
  );
}

export default function OutreachPanel({ profile, jobId }: OutreachPanelProps) {
  const [draft, setDraft] = useState<OutreachDraft | null>(null);
  const [contacts, setContacts] = useState<ContactsView | null>(null);
  const [recipient, setRecipient] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(
    async (contactId: string): Promise<void> => {
      setLoading(true);
      try {
        setDraft(await fetchOutreachDraft(profile, jobId, contactId || undefined));
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "draft_failed");
      } finally {
        setLoading(false);
      }
    },
    [profile, jobId],
  );

  useEffect(() => {
    // A draft belongs to the role that was open when it was built.
    setDraft(null);
    setRecipient("");
    setCopied(false);
    void load("");
    // The contact list only populates the recipient picker, so a failure here
    // must not take the draft down with it — the text is the point.
    fetchContacts(profile, jobId)
      .then(setContacts)
      .catch(() => setContacts(null));
  }, [profile, jobId, load]);

  const options = addressable(contacts);

  const copy = (): void => {
    if (!draft) return;
    void navigator.clipboard
      .writeText(`Subject: ${draft.subject}\n\n${draft.paragraphs.join("\n\n")}`)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  };

  if (loading && draft === null) {
    return <p className="text-sm text-slate-500">Building the draft…</p>;
  }

  if (error && draft === null) {
    return (
      <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-900">
        {problemText(error, "Building the follow-up")}
      </div>
    );
  }

  if (!draft) return null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs font-semibold text-slate-700">
          Addressed to
        </label>
        {options.length > 0 ? (
          <select
            value={recipient}
            onChange={(e) => {
              setRecipient(e.target.value);
              setCopied(false);
              void load(e.target.value);
            }}
            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
          >
            <option value="">Nobody in particular</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name ? `${c.name} — ${c.email}` : c.email}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-slate-700">{draft.to ?? "Nobody yet"}</span>
        )}
      </div>

      {draft.warnings.map((warning) => (
        <p
          key={warning}
          className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800"
        >
          {warning}
        </p>
      ))}

      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <p className="text-sm font-medium text-slate-800">{draft.subject}</p>
        <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-700">
          {draft.paragraphs.join("\n\n")}
        </pre>
      </div>

      <div>
        <p className="text-xs text-slate-600">
          Blocks cited: <span className="font-mono">{draft.source_of_truth_blocks.join(", ") || "none"}</span>
        </p>
        <Why className="mt-1" label="Where these sentences come from">
          <p>
            Every sentence about your experience is a talking point reproduced word for word from the evaluation, so
            each one is backed by a block above. The rest is greeting and sign-off, and claims nothing. Read it before
            it goes.
          </p>
        </Why>
      </div>

      <div className="flex flex-wrap gap-2">
        {draft.mailto && (
          <a href={draft.mailto} className={buttonClass}>
            Open in mail client
          </a>
        )}
        <button type="button" onClick={copy} className={buttonClass}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}
