// Speculative letters on the To do page (W18 part 3, workflow J11; 9 November
// 2026). See server/src/speculative.ts and pipeline/src/speculative-targets.ts.
//
// Seeker drafts and Danny sends. Nothing on this panel sends anything: "Open
// in mail" opens his own mail client with the subject and body filled in, and
// "Copy letter" puts the text on his clipboard. "I sent it" records that he
// did, in his own record of approaches, and counts against the employer's
// cooldown like an application. "Not this one" takes the employer off for 90
// days. Each letter is built from his record's own lines and one sentence the
// employer published, and goes only to an address the employer published on
// its own site; the page shows where each came from so he can check it.

import { useCallback, useEffect, useState } from "react";
import { fetchSpeculative, markSpeculative } from "../api";
import type { SpeculativeCard, SpeculativeSent, SpeculativeView } from "../types";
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
  const t = Date.parse(`${day.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(t)) return day;
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "long", timeZone: "Australia/Sydney" });
}

/** A page of the employer's, shown as its address so he can see whose it is. */
function PageLink({ href }: { href: string }): JSX.Element {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="break-all text-brand-700 underline">
      {href.replace(/^https?:\/\//, "")}
    </a>
  );
}

interface CardProps {
  card: SpeculativeCard;
  busy: boolean;
  onSent: (card: SpeculativeCard) => void;
  onSkip: (card: SpeculativeCard) => void;
}

function LetterCard({ card, busy, onSent, onSkip }: CardProps): JSX.Element {
  const body = card.paragraphs.join("\n\n");
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">{card.employer}</p>
          <p className="text-xs text-slate-500">
            {card.in_field_roles > 0
              ? `${String(card.in_field_roles)} role${card.in_field_roles === 1 ? "" : "s"} in your fields seen in the last 90 days, none open to apply for now`
              : "Named in your own lists"}
          </p>
        </div>
        {card.hiring ? <Badge tone="info">Hiring mailbox</Badge> : <Badge>General mailbox</Badge>}
      </div>

      <p className="mt-2 text-sm text-slate-700">
        To <span className="font-medium">{card.to}</span>, linked from <PageLink href={card.address_page} /> on {dayLabel(card.found_on)}.
      </p>
      {card.quote_page !== null && (
        <p className="mt-1 text-sm text-slate-700">
          The quoted sentence is from <PageLink href={card.quote_page} />. Check it still says so before you send.
        </p>
      )}

      <div className="mt-2 whitespace-pre-line rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">{body}</div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <a href={card.mailto} className="text-sm font-medium text-brand-700 underline">
          Open in mail
        </a>
        <Button variant="ghost" size="sm" onClick={() => void copy(body, "Letter")}>
          Copy letter
        </Button>
        <Button variant="secondary" size="sm" busy={busy} onClick={() => onSent(card)}>
          I sent it
        </Button>
        <Button variant="ghost" size="sm" busy={busy} onClick={() => onSkip(card)}>
          Not this one
        </Button>
      </div>
    </li>
  );
}

function SentRow({ item, busy, onOptOut }: { item: SpeculativeSent; busy: boolean; onOptOut: (item: SpeculativeSent) => void }): JSX.Element {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm text-slate-700">
      <span>
        {item.employer}, {item.to}, sent {dayLabel(item.sent_on)}
      </span>
      {item.opted_out ? (
        <Badge>Asked you to stop</Badge>
      ) : (
        <Button variant="ghost" size="sm" busy={busy} onClick={() => onOptOut(item)}>
          They asked me not to write again
        </Button>
      )}
    </li>
  );
}

export default function SpeculativeLetters({ profile }: { profile: string }): JSX.Element | null {
  const [view, setView] = useState<SpeculativeView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await fetchSpeculative(profile));
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (key: string, run: () => Promise<SpeculativeView>, done: string): Promise<void> => {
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

  const sent = (card: SpeculativeCard): void =>
    void act(card.employer_key, () => markSpeculative(profile, "sent", card.employer_key), `Recorded: letter to ${card.employer}`);
  const skip = (card: SpeculativeCard): void =>
    void act(card.employer_key, () => markSpeculative(profile, "skip", card.employer_key), `${card.employer} is off the list for 90 days`);
  const optOut = (item: SpeculativeSent): void => {
    void (async () => {
      const ok = await confirmDialog({
        title: "Record that they asked you to stop?",
        body: `Nothing more will be drafted to ${item.to}, or to anyone else at ${item.employer}.`,
        confirmLabel: "Record it",
      });
      if (ok) await act(item.employer_key, () => markSpeculative(profile, "opt-out", item.employer_key), "Recorded. No more drafts to them.");
    })();
  };

  if (problem !== null) {
    return (
      <Section title="Speculative letters">
        <p className="text-sm text-red-800">The speculative letters could not be read: {problem}</p>
      </Section>
    );
  }
  if (view === null) return null;

  const left = Math.max(0, view.per_week - view.sent_this_week);
  return (
    <Section
      title={`Speculative letters${view.targets.length > 0 ? ` (${String(view.targets.length)})` : ""}`}
      hint="Up to five a week, to employers in your fields not advertising a role you can apply for. Drafts only: you read each one, change what does not sound like you, and send it yourself."
      why={
        <p className="text-sm text-slate-600">
          Each letter asks for a short conversation about graduate or junior openings, not for a job. It is built from your
          record's own summary and paid roles, word for word, and one sentence the employer published on its own site, and goes
          only to a careers or general mailbox linked from that site. Nothing is sent to an address in a job ad, a guessed
          address or a person. A letter you send counts against the employer like an application, and the employer is not
          offered again for 90 days.
        </p>
      }
    >
      {view.state === "never" ? (
        <p className="text-sm text-slate-500">Not listed yet. The list is found once a week in the morning run.</p>
      ) : view.targets.length === 0 ? (
        <p className="text-sm text-slate-500">
          {left === 0
            ? `You have sent ${String(view.per_week)} this week. More next Monday.`
            : `None this week. ${String(view.counts.ready)} employer${view.counts.ready === 1 ? " has" : "s have"} a letter ready: ${String(view.counts.advertising)} advertising a role you can apply for, ${String(view.counts.approached)} written to recently, ${String(view.counts.skipped)} passed over, ${String(view.counts.opted_out)} asked you to stop, ${String(view.counts.cooldown)} inside the employer cooldown.`}
        </p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {view.targets.map((card) => (
            <LetterCard key={card.employer_key} card={card} busy={busy === card.employer_key} onSent={sent} onSkip={skip} />
          ))}
        </ul>
      )}
      {view.sent_this_week > 0 && <p className="mt-2 text-xs text-slate-500">{`${String(view.sent_this_week)} sent this week, ${String(left)} left.`}</p>}

      {view.sent.length > 0 && (
        <>
          <h3 className="mt-4 text-sm font-semibold text-slate-900">Sent in the last 90 days</h3>
          <ul className="divide-y divide-slate-100">
            {view.sent.map((item) => (
              <SentRow key={`${item.employer_key}-${item.sent_on}`} item={item} busy={busy === item.employer_key} onOptOut={optOut} />
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}
