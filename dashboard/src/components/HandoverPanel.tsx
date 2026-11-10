// The applications this person has to send themselves.
//
// Seeker sends SEEK Quick Apply roles on its own. Everything else it finds ends
// in an employer's form with a "prove you are a person" check, and CLAUDE.md
// records that nothing may get past one. So those roles are scored and given a resume
// and then go nowhere unless somebody finishes them. This panel is where they
// get finished: the form, the documents and the answers in one place.
//
// It never sends anything. "Open the form" opens it in the person's own
// browser; "Fill it in for me" asks the desktop app to open it with the answers
// in, and that never presses send either. "I sent it" is the person's own
// record, through the same status change the board's dropdown makes, and it is
// what takes a role off this list. It also writes a submission-ledger entry
// marked as the person's own, because that is what the autopilot checks before
// it sends: without it, a role sent here could go again as a SEEK copy.

import { useCallback, useEffect, useState } from "react";
import {
  coverLetterUrl,
  fetchApplyAnswers,
  fetchCoverLetter,
  fetchHandovers,
  fetchNetworkMatches,
  markHandoverSent,
  resumeUrl,
} from "../api";
import { webOrMailLink } from "../application-state";
import { desktopBridge } from "../desktop-bridge";
import { hrefFor } from "../router";
import type { ApplyAnswer, HandoverItem, HandoverView, NetworkMatch } from "../types";
import { Badge, Button, Card, Section } from "../ui";
import { toast } from "../ui/toast";
import DeadlineBadge, { daysUntil } from "./DeadlineBadge";

export interface HandoverPanelProps {
  profile: string;
  /**
   * Show only the first this many still open, as the To do page does, with a
   * link to the whole list on the launchpad. The server orders the list.
   */
  limit?: number;
}

/** What each family is called on the page. The server sends the id. */
const FAMILY_LABEL: Record<NonNullable<HandoverItem["family"]>, string> = {
  insurance: "Insurance & actuarial",
  finance: "Finance",
  data: "Data",
  software: "Software",
  operations: "Operations",
};

/** How many rows show before "Show all". Enough for an evening. */
const FIRST_ROWS = 10;

function leftOutSentence(view: HandoverView): string {
  const parts: string[] = [];
  const l = view.left_out;
  if (l.status_moved > 0) parts.push(`${String(l.status_moved)} you have already moved on`);
  if (l.same_role_moved > 0) parts.push(`${String(l.same_role_moved)} copies of roles you have moved on`);
  if (l.already_in_ledger > 0) parts.push(`${String(l.already_in_ledger)} already sent`);
  if (l.closed > 0) parts.push(`${String(l.closed)} closed`);
  if (l.seek_quick_apply > 0) parts.push(`${String(l.seek_quick_apply)} Seeker can send on SEEK`);
  if (l.seek_unknown > 0) parts.push(`${String(l.seek_unknown)} on SEEK not yet checked`);
  if ((l.not_open_to_you ?? 0) > 0) parts.push(`${String(l.not_open_to_you)} not open to you`);
  return parts.length === 0 ? "" : `Not listed: ${parts.join(", ")}.`;
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied", "success");
  } catch {
    toast("Could not copy. Select the text and copy it by hand.", "error");
  }
}

function AnswerSheet({ answers }: { answers: ApplyAnswer[] }): JSX.Element {
  const usable = answers.filter((a) => a.state === "answered" && (a.value ?? "").trim() !== "");
  if (usable.length === 0) {
    return (
      <p className="text-sm text-slate-600">
        Nothing recorded yet. Your details on Settings, and the answers on each role&apos;s Apply tab, appear here.
      </p>
    );
  }
  return (
    <dl className="divide-y divide-slate-100">
      {usable.map((a) => (
        <div key={a.key} className="flex items-start justify-between gap-3 py-2">
          <div className="min-w-0">
            <dt className="text-xs font-medium text-slate-500">{a.label}</dt>
            <dd className="break-words text-sm text-slate-900">{a.value}</dd>
            {a.caution !== undefined && a.caution !== "" && (
              <p className="mt-1 text-xs text-amber-800">{a.caution}</p>
            )}
          </div>
          <Button variant="secondary" size="sm" onClick={() => void copy(a.value ?? "")}>
            Copy
          </Button>
        </div>
      ))}
    </dl>
  );
}

/**
 * The letter as text, with the person's own edits applied.
 *
 * Most letters on a host without pdflatex are never rendered, and an
 * application sent without the letter Seeker wrote for it is a worse one. The
 * text is the letter; the PDF is only a rendering of it.
 */
async function copyLetter(profile: string, id: string): Promise<void> {
  try {
    const view = await fetchCoverLetter(profile, id);
    const l = view.current;
    const parts = [l.greeting, ...l.paragraphs, l.sign_off, l.sender.name].filter(
      (p) => typeof p === "string" && p.trim() !== "",
    );
    await copy(parts.join("\n\n"));
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), "error");
  }
}

interface RowProps {
  item: HandoverItem;
  profile: string;
  known: NetworkMatch | undefined;
  canFill: boolean;
  busy: boolean;
  onFill: (item: HandoverItem) => void;
  onSent: (item: HandoverItem) => void;
}

function HandoverRow({ item, profile, known, canFill, busy, onFill, onSent }: RowProps): JSX.Element {
  const formHref = webOrMailLink(item.apply_url);
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">{item.title}</p>
          <p className="text-xs text-slate-500">
            {item.company} · {item.where}
            {item.family ? ` · ${FAMILY_LABEL[item.family]}` : ""}
            {item.kind === "prefill" && item.answered !== null
              ? ` · ${String(item.answered)} answered, ${String(item.outstanding ?? 0)} left for you`
              : ""}
            {item.kind === "live-fill" ? " · filled in from your answers when the form opens" : ""}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <DeadlineBadge deadline={item.closes_on ?? undefined} />
          <Badge tone="info" title={item.scored_by}>
            {String(item.score)}
          </Badge>
        </div>
      </div>
      {known !== undefined && (
        <p className="mt-1 text-xs text-emerald-800">
          You know {known.people.map((p) => p.name).join(", ")} there. Ask for a referral before you send it.
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {/* A pasted ad with no link has an empty address: no anchor, rather than a link to this page. */}
        {formHref !== null && (
          <a href={formHref} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-brand-700 underline">
            {formHref.toLowerCase().startsWith("mailto:") ? "Write the email" : "Open the form"}
          </a>
        )}
        {(item.kind === "prefill" || item.kind === "live-fill") && canFill && (
          <Button variant="secondary" size="sm" busy={busy} onClick={() => onFill(item)}>
            Fill it in for me
          </Button>
        )}
        {item.resume_ready && (
          <a href={resumeUrl(profile, item.resume_path)} target="_blank" rel="noopener noreferrer" className="text-sm text-brand-700 underline">
            Resume
          </a>
        )}
        {item.cover_letter_ready && (
          <a href={coverLetterUrl(profile, item.id)} target="_blank" rel="noopener noreferrer" className="text-sm text-brand-700 underline">
            Cover letter
          </a>
        )}
        {item.letter_written && (
          <Button variant="ghost" size="sm" onClick={() => void copyLetter(profile, item.id)}>
            Copy letter text
          </Button>
        )}
        <Button variant="secondary" size="sm" busy={busy} onClick={() => onSent(item)}>
          I sent it
        </Button>
      </div>
    </li>
  );
}

export default function HandoverPanel({ profile, limit }: HandoverPanelProps): JSX.Element | null {
  const [view, setView] = useState<HandoverView | null>(null);
  const [answers, setAnswers] = useState<ApplyAnswer[]>([]);
  const [known, setKnown] = useState<Map<string, NetworkMatch>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [showAnswers, setShowAnswers] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const bridge = desktopBridge();
  const canFill = bridge !== null && typeof bridge.fillForm === "function";

  const load = useCallback(async () => {
    try {
      const [handovers, bank] = await Promise.all([fetchHandovers(profile), fetchApplyAnswers(profile)]);
      setView(handovers);
      setAnswers(bank.answers);
      setProblem(null);
      // Who they know there, if they imported their connections. A failure here
      // costs the hint, never the list.
      try {
        const matches = await fetchNetworkMatches(profile);
        setKnown(new Map(matches.map((m) => [m.job_id, m])));
      } catch {
        setKnown(new Map());
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  const markSent = async (item: HandoverItem): Promise<void> => {
    setBusy(item.id);
    try {
      // The ledger entry and the status, in that order, on the server.
      await markHandoverSent(profile, item.id);
      setView((v) => (v === null ? v : { ...v, items: v.items.filter((i) => i.id !== item.id) }));
      toast(`Recorded as applied: ${item.title}`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const fill = async (item: HandoverItem): Promise<void> => {
    if (bridge?.fillForm === undefined) return;
    setBusy(item.id);
    try {
      const result = await bridge.fillForm(item.id);
      if (result.ok) {
        toast(
          `Opened and filled ${String(result.filled ?? 0)} answer${result.filled === 1 ? "" : "s"}` +
            ((result.outstanding ?? 0) > 0 ? `; ${String(result.outstanding)} left for you` : "") +
            ". Check it, then send it yourself.",
          "success",
        );
      } else {
        toast(result.detail ?? "The form could not be opened.", "error");
      }
    } finally {
      setBusy(null);
    }
  };

  if (problem !== null) {
    return (
      <Card>
        <h2 className="text-sm font-semibold text-slate-900">Send these yourself</h2>
        <p className="mt-1 text-sm text-red-800">The list could not be read: {problem}</p>
      </Card>
    );
  }
  if (view === null) return null;

  const row = (item: HandoverItem): JSX.Element => (
    <HandoverRow
      key={item.id}
      item={item}
      profile={profile}
      known={known.get(item.id)}
      canFill={canFill}
      busy={busy === item.id}
      onFill={(i) => void fill(i)}
      onSent={(i) => void markSent(i)}
    />
  );

  if (limit !== undefined) {
    // The To do page's few: the first still open, in the server's order.
    const open = view.items.filter((i) => !i.closes_on || (daysUntil(i.closes_on) ?? 0) >= 0);
    return (
      <Section
        title={`Send these yourself${open.length > 0 ? ` (${String(open.length)})` : ""}`}
        hint="The first to send, in your policy's field order, early-career and newest first. Seeker cannot send these; you can."
        actions={
          <a href={hrefFor({ name: "launchpad", profile })} className="text-sm font-medium text-brand-700 underline">
            All of them, with your answers
          </a>
        }
      >
        {open.length === 0 ? (
          <p className="text-sm text-slate-500">Nothing waiting. New roles appear here after each night&apos;s run.</p>
        ) : (
          <ul className="divide-y divide-slate-100">{open.slice(0, limit).map(row)}</ul>
        )}
      </Section>
    );
  }

  const rows = showAll ? view.items : view.items.slice(0, FIRST_ROWS);
  const leftOut = leftOutSentence(view);

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-900">Send these yourself</h2>
        <Badge tone={view.items.length > 0 ? "accent" : "neutral"}>{String(view.items.length)} ready</Badge>
      </div>
      <p className="mt-1 text-sm text-slate-600">
        These scored {String(view.threshold)} or more and have your documents, but the employer&apos;s form checks
        that a person is sending it, so Seeker stops here. Open the form, attach the resume and letter, copy the
        answers, and press send. Then mark it sent so it leaves this list.
      </p>
      {leftOut !== "" && <p className="mt-1 text-xs text-slate-500">{leftOut}</p>}

      {view.items.length === 0 ? (
        <p className="mt-3 text-sm text-slate-600">Nothing waiting. New roles appear here after each night&apos;s run.</p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100">{rows.map(row)}</ul>
      )}

      {view.items.length > FIRST_ROWS && (
        <button type="button" className="mt-2 text-sm font-medium text-brand-700 underline" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show all ${String(view.items.length)}`}
        </button>
      )}

      {view.items.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <button type="button" className="text-sm font-medium text-brand-700 underline" onClick={() => setShowAnswers((v) => !v)}>
            {showAnswers ? "Hide your answers" : "Your answers, to copy into forms"}
          </button>
          {showAnswers && (
            <div className="mt-2">
              <AnswerSheet answers={answers} />
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
