// Notes to recruiters and the one follow-up, on the To do page (9 November
// 2026, W18). See server/src/outreach-drafts.ts.
//
// Seeker drafts and Danny sends. Nothing on this panel sends anything: "Open
// in mail" opens his own mail client with the subject and body filled in, the
// LinkedIn version is text he copies and pastes himself, and a phone number is
// a number. "I sent it" records that he did, in his own record of approaches,
// and "They asked me not to write again" stops every later draft to that
// address. Neither touches the ledger, a status or the employer cooldown.
//
// Every draft goes only to someone the ad itself put forward (or, for a
// follow-up, an address that wrote to him), never to a constructed address and
// never to someone because they are in his imported connections.

import { useCallback, useEffect, useState } from "react";
import { discoverContacts, fetchOutreach, markOutreachOptOut, markOutreachSent } from "../api";
import type { DueFollowup, OutreachSentVia, OutreachView, RecruiterNote } from "../types";
import { Badge, Button, Section } from "../ui";
import { confirmDialog } from "../ui/dialog";
import { toast } from "../ui/toast";

async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`, "success");
  } catch {
    toast("Could not copy. Select the text and copy it by hand.", "error");
  }
}

function dayLabel(day: string): string {
  const t = Date.parse(`${day}T12:00:00Z`);
  if (Number.isNaN(t)) return day;
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "long", timeZone: "Australia/Sydney" });
}

/** The ad's own sentence, so he can see who it named and why. */
function Quote({ text }: { text: string }): JSX.Element | null {
  if (text.trim() === "") return null;
  return <blockquote className="mt-2 border-l-2 border-slate-200 pl-3 text-xs text-slate-600">{text}</blockquote>;
}

interface NoteRowProps {
  note: RecruiterNote;
  busy: boolean;
  onSent: (note: RecruiterNote, via: OutreachSentVia) => void;
  onOptOut: (jobId: string, address: string, who: string) => void;
}

function NoteRow({ note, busy, onSent, onOptOut }: NoteRowProps): JSX.Element {
  const who = note.recipient_name ?? (note.generic ? "the shared mailbox" : "the address in the ad");
  const body = note.draft === null ? null : note.draft.paragraphs.join("\n\n");
  const optOutKey = note.opt_out_keys[0];
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">{note.job_title}</p>
          <p className="text-xs text-slate-500">
            {note.company} · applied {dayLabel(note.sent_on)}
            {note.recruiter_posted ? " · an agency's ad" : ""}
          </p>
        </div>
        {note.in_field && <Badge tone="info">In your fields</Badge>}
      </div>

      <p className="mt-2 text-sm text-slate-700">
        {note.to !== null ? (
          <>
            To {who}
            {note.recipient_title !== null ? `, ${note.recipient_title}` : ""}: <span className="font-medium">{note.to}</span>, printed in the ad.
          </>
        ) : note.phone !== null ? (
          <>The ad printed a number{note.recipient_name !== null ? ` for ${note.recipient_name}` : ""} and no address.</>
        ) : (
          <>
            The ad names {note.recipient_name} at {note.company} and prints no address. Find them on LinkedIn yourself if you want to
            write.
          </>
        )}
      </p>
      {note.phone !== null && (
        <p className="mt-1 text-sm text-slate-700">
          <a href={`tel:${note.phone.number.replace(/[^\d+]/g, "")}`} className="font-medium text-brand-700 underline">
            {note.phone.number}
          </a>
          {note.recruiter_posted ? " · agency consultants are usually reached by phone, so a call may suit better." : ""}
        </p>
      )}
      <Quote text={note.quote} />

      {body !== null && (
        <div className="mt-2 whitespace-pre-line rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">{body}</div>
      )}
      {note.linkedin !== null && (
        <div className="mt-2">
          <p className="text-xs font-medium text-slate-500">For LinkedIn ({String(note.linkedin.length)} characters, paste it yourself)</p>
          <p className="mt-1 rounded-md border border-slate-200 bg-slate-50 p-2 text-sm text-slate-800">{note.linkedin}</p>
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {note.mailto !== null && (
          <a href={note.mailto} className="text-sm font-medium text-brand-700 underline">
            Open in mail
          </a>
        )}
        {body !== null && (
          <Button variant="ghost" size="sm" onClick={() => void copy(body, "Note")}>
            Copy note
          </Button>
        )}
        {note.linkedin !== null && (
          <Button variant="ghost" size="sm" onClick={() => void copy(note.linkedin ?? "", "LinkedIn note")}>
            Copy LinkedIn note
          </Button>
        )}
        <Button variant="secondary" size="sm" busy={busy} onClick={() => onSent(note, note.reach)}>
          {note.reach === "phone" ? "I called" : note.reach === "linkedin" ? "I sent it on LinkedIn" : "I sent it"}
        </Button>
        {note.reach === "email" && note.phone !== null && (
          <Button variant="ghost" size="sm" busy={busy} onClick={() => onSent(note, "phone")}>
            I called instead
          </Button>
        )}
        {note.reach !== "linkedin" && note.linkedin !== null && (
          <Button variant="ghost" size="sm" busy={busy} onClick={() => onSent(note, "linkedin")}>
            I sent it on LinkedIn
          </Button>
        )}
        {optOutKey !== undefined && (
          <Button variant="ghost" size="sm" busy={busy} onClick={() => onOptOut(note.job_id, optOutKey, who)}>
            They asked me not to write again
          </Button>
        )}
      </div>
    </li>
  );
}

interface FollowupRowProps {
  item: DueFollowup;
  busy: boolean;
  onSent: (item: DueFollowup) => void;
  onOptOut: (jobId: string, address: string, who: string) => void;
}

function FollowupRow({ item, busy, onSent, onOptOut }: FollowupRowProps): JSX.Element {
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">{item.title}</p>
          <p className="text-xs text-slate-500">
            {item.company} · applied {dayLabel(item.first_sent)} · offered until {dayLabel(item.until)}
          </p>
        </div>
        {item.in_field && <Badge tone="info">In your fields</Badge>}
      </div>
      <p className="mt-2 text-sm text-slate-700">
        To <span className="font-medium">{item.to}</span>, {item.address_source === "ad" ? "printed in the ad" : "who wrote to you from it"}.
      </p>
      <div className="mt-2 whitespace-pre-line rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">{item.body}</div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <a href={item.mailto} className="text-sm font-medium text-brand-700 underline">
          Open in mail
        </a>
        <Button variant="ghost" size="sm" onClick={() => void copy(item.body, "Follow-up")}>
          Copy follow-up
        </Button>
        <Button variant="secondary" size="sm" busy={busy} onClick={() => onSent(item)}>
          I sent it
        </Button>
        <Button variant="ghost" size="sm" busy={busy} onClick={() => onOptOut(item.job_id, item.to, item.to)}>
          They asked me not to write again
        </Button>
      </div>
    </li>
  );
}

export default function OutreachDrafts({ profile }: { profile: string }): JSX.Element | null {
  const [view, setView] = useState<OutreachView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await fetchOutreach(profile));
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (key: string, run: () => Promise<OutreachView>, done: string): Promise<void> => {
    setBusy(key);
    try {
      setView(await run());
      toast(done, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const noteSent = (note: RecruiterNote, via: OutreachSentVia): void =>
    void act(note.job_id, () => markOutreachSent(profile, "recruiter-note", note.job_id, via), `Recorded: note for ${note.job_title}`);
  const followupSent = (item: DueFollowup): void =>
    void act(item.key, () => markOutreachSent(profile, "follow-up", item.job_id), `Recorded: follow-up for ${item.title}`);
  const optOut = (jobId: string, address: string, who: string): void => {
    void (async () => {
      const ok = await confirmDialog({
        title: "Record that they asked you to stop?",
        body: `Nothing more will be drafted to ${who}, for this role or any other.`,
        confirmLabel: "Record it",
      });
      if (ok) await act(jobId, () => markOutreachOptOut(profile, jobId, address), "Recorded. No more drafts to them.");
    })();
  };
  const readAd = (jobId: string): void =>
    void act(
      jobId,
      async () => {
        await discoverContacts(profile, jobId);
        return fetchOutreach(profile);
      },
      "Read the ad for contacts",
    );

  if (problem !== null) {
    return (
      <Section title="Notes to recruiters and follow-ups">
        <p className="text-sm text-red-800">The drafts could not be read: {problem}</p>
      </Section>
    );
  }
  if (view === null) return null;

  const count = view.notes.length + view.followups.length;
  return (
    <Section
      title={`Notes to recruiters and follow-ups${count > 0 ? ` (${String(count)})` : ""}`}
      hint="Drafts only. Seeker sends nothing: you read each one, change what does not sound like you, and send it yourself."
      why={
        <p className="text-sm text-slate-600">
          A note goes only to an address, number or person the ad itself printed, on the day you applied and the next. One
          follow-up is offered 7 to 14 days after the send, only to an address the employer printed or wrote to you from, and
          never once a reply, a rejection or a request to stop is on record. Nothing is drafted to an address built from a
          naming pattern, or to anyone because they are among your LinkedIn connections.
        </p>
      }
    >
      {view.unsigned && (
        <p className="mb-2 text-sm text-amber-800">Your Operator Profile has no Name line, so these drafts are unsigned.</p>
      )}

      <h3 className="text-sm font-semibold text-slate-900">Note to the recruiter</h3>
      {view.notes.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500">
          {view.counts.sent_recently === 0
            ? "Nothing sent in the last two days."
            : "None today: the ads sent in the last two days printed nobody to write to, or you have already written."}
        </p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {view.notes.map((note) => (
            <NoteRow key={note.job_id} note={note} busy={busy === note.job_id} onSent={noteSent} onOptOut={optOut} />
          ))}
        </ul>
      )}
      {view.unread.length > 0 && (
        <div className="mt-2">
          <p className="text-xs text-slate-500">Sent recently, and the ad has not been read for contacts yet:</p>
          <ul className="mt-1 space-y-1">
            {view.unread.map((r) => (
              <li key={r.job_id} className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                {r.job_title}, {r.company}
                <Button variant="ghost" size="sm" busy={busy === r.job_id} onClick={() => readAd(r.job_id)}>
                  Read the ad
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <h3 className="mt-4 text-sm font-semibold text-slate-900">One follow-up</h3>
      {view.followups_state === "never" ? (
        <p className="mt-1 text-sm text-slate-500">
          Not listed yet. The follow-up list is written each night after the mailbox is read, so a reply is never mistaken for
          silence.
        </p>
      ) : view.followups_state === "unreadable" ? (
        <p className="mt-1 text-sm text-red-800">The follow-up list on disk will not read, so none is offered until it is rebuilt.</p>
      ) : view.followups.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500">None due.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {view.followups.map((item) => (
            <FollowupRow key={item.key} item={item} busy={busy === item.key} onSent={followupSent} onOptOut={optOut} />
          ))}
        </ul>
      )}
    </Section>
  );
}
