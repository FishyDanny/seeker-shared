// The hand-send queue (W13, 9 November 2026): at most five roles to send
// yourself this week, each in one of the first four fields, early career, and
// first seen in the last seven days. server/src/hand-send-queue.ts builds it.
//
// It sends nothing and writes no status. Each row links to the role's own page,
// where "Make my application" and "I sent it" already live, and to the
// employer's form. "Not sending" takes the role, and the same role under any
// other id, off this queue and nowhere else: it stays on the hand-over list,
// and an application pack already made for it still holds its employer.

import { useCallback, useEffect, useState } from "react";
import { fetchHandSendQueue, skipHandSendRole } from "../api";
import { webOrMailLink } from "../application-state";
import { hrefFor } from "../router";
import type { HandSendItem, HandSendQueueView } from "../types";
import { Badge, Button, Section } from "../ui";
import { confirmDialog } from "../ui/dialog";
import { toast } from "../ui/toast";
import DeadlineBadge from "./DeadlineBadge";

export interface HandSendQueueProps {
  profile: string;
}

/** Why the queue holds no more than it does, from the server's counts. Empty when nothing was left out. */
export function queueLeftOutSentence(view: HandSendQueueView): string {
  const parts: string[] = [];
  const l = view.left_out;
  const say = (n: number, words: string): void => {
    if (n > 0) parts.push(`${String(n)} ${words}`);
  };
  say(l.not_in_field, "outside your four fields");
  say(l.not_early_career, "not early career");
  say(l.older_than_window, `first seen more than ${String(view.days)} days ago`);
  say(l.closing_passed, "past their closing date");
  say(l.skipped, "marked not sending");
  say(l.over_limit, "waiting behind these");
  const h = view.handovers_left_out;
  say(h.already_in_ledger, "already sent");
  say(h.closed, "closed");
  say(h.not_open_to_you ?? 0, "not open to you");
  return parts.length === 0 ? "" : `Of ${String(view.considered)} roles to send yourself: ${parts.join(", ")}.`;
}

function firstSeen(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

interface RowProps {
  item: HandSendItem;
  profile: string;
  busy: boolean;
  onSkip: (item: HandSendItem) => void;
}

function QueueRow({ item, profile, busy, onSkip }: RowProps): JSX.Element {
  const formHref = webOrMailLink(item.apply_url);
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">{item.title}</p>
          <p className="text-xs text-slate-500">
            {item.company} · first seen {firstSeen(item.first_seen)} · {item.where}
          </p>
          <p className="mt-0.5 text-xs text-slate-600">{item.why}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <DeadlineBadge deadline={item.closes_on ?? undefined} />
          {item.pack_ready ? (
            <Badge tone="accent">Pack ready</Badge>
          ) : item.documents_fresh ? (
            <Badge tone="accent">Documents ready</Badge>
          ) : (
            <Badge tone="warning" title={item.documents_why ?? undefined}>
              Documents not ready
            </Badge>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <a href={hrefFor({ name: "job", id: item.id, profile })} className="text-sm font-medium text-brand-700 underline">
          Open the role
        </a>
        {formHref !== null && (
          <a href={formHref} target="_blank" rel="noopener noreferrer" className="text-sm text-brand-700 underline">
            {formHref.toLowerCase().startsWith("mailto:") ? "Write the email" : "The employer's form"}
          </a>
        )}
        <Button variant="ghost" size="sm" busy={busy} onClick={() => onSkip(item)}>
          Not sending
        </Button>
      </div>
    </li>
  );
}

export default function HandSendQueue({ profile }: HandSendQueueProps): JSX.Element | null {
  const [view, setView] = useState<HandSendQueueView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await fetchHandSendQueue(profile));
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  const skip = async (item: HandSendItem): Promise<void> => {
    const sure = await confirmDialog({
      title: `Not sending ${item.title} at ${item.company}?`,
      body: "It leaves this queue, with any other listing of the same role. It stays on the list of roles to send yourself, and nothing about it is changed.",
      confirmLabel: "Not sending",
    });
    if (!sure) return;
    setBusy(item.id);
    try {
      setView(await skipHandSendRole(profile, item.id));
      toast(`Taken off the queue: ${item.title}`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const title = `Send these this week${view !== null && view.items.length > 0 ? ` (${String(view.items.length)})` : ""}`;
  const hint = "At most five: in your four fields, early career, found in the last week, rechecked as open each apply cycle. Freshest first.";

  if (problem !== null) {
    return (
      <Section title={title} hint={hint}>
        <p className="text-sm text-red-800">The queue could not be read: {problem}</p>
      </Section>
    );
  }
  if (view === null) return null;
  const leftOut = queueLeftOutSentence(view);

  return (
    <Section title={title} hint={hint}>
      {view.items.length === 0 ? (
        <p className="text-sm text-slate-600">Nothing in the queue this week.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {view.items.map((item) => (
            <QueueRow key={item.id} item={item} profile={profile} busy={busy === item.id} onSkip={(i) => void skip(i)} />
          ))}
        </ul>
      )}
      {leftOut !== "" && <p className="mt-2 text-xs text-slate-500">{leftOut}</p>}
    </Section>
  );
}
