// The graduate programmes this person watches, on To do.
//
// A programme opens once a year for a few weeks, so the day one opens is the
// thing to see: those that turned open in the last week come first, with the
// page's own sentence, the closing date it states and what it says about who
// may apply. The rest follow with their state and when the page was last read.
//
// Everything here is quoted from the programme's page by step 1k
// (pipeline/src/programme-watch.ts). Nothing here decides whether the person
// may apply; the page's sentence is shown and the person reads the page. A
// page that could not be read says why, beside what it said last time.
//
// Nothing is shown for a profile that lists no programmes and has no record,
// because most profiles watch none and an empty panel every day is a panel
// nobody sees.

import { useEffect, useState } from "react";
import { fetchProgrammes } from "../api";
import type { ProgrammeView, ProgrammeWatchView } from "../types";
import { Badge, Card, Section, Skeleton, type Tone } from "../ui";
import DeadlineBadge from "./DeadlineBadge";

const STATE_LABEL: Record<ProgrammeView["state"], { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "accent" },
  closed: { label: "Closed", tone: "neutral" },
  unknown: { label: "Unclear", tone: "neutral" },
};

const TOPIC_LABEL: Record<"graduation" | "degree" | "citizenship", string> = {
  graduation: "When you graduated",
  degree: "Degree",
  citizenship: "Citizenship and work rights",
};

/** "3 Feb", from an ISO timestamp, in local time. */
function dayOf(iso: string | null): string {
  if (iso === null) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

function Quote({ children }: { children: string }): JSX.Element {
  return <q className="text-sm text-slate-700">{children}</q>;
}

function Programme({ item }: { item: ProgrammeView }): JSX.Element {
  const state = STATE_LABEL[item.state];
  return (
    <li className="border-b border-slate-100 py-3 last:border-0">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-semibold text-slate-950">{item.employer}</span>
        {item.link !== null ? (
          <a href={item.link} target="_blank" rel="noopener noreferrer" className="text-brand-700 hover:text-brand-800 hover:underline">
            {item.programme}
          </a>
        ) : (
          <span className="text-slate-800">{item.programme}</span>
        )}
        {item.opened_recently ? (
          <Badge tone="warning">Opened {dayOf(item.changed_at)}</Badge>
        ) : (
          <Badge tone={state.tone}>{state.label}</Badge>
        )}
        {item.closes !== null && item.closes.date !== null && <DeadlineBadge deadline={item.closes.date} />}
        <span className="text-xs text-slate-500">
          {item.checked_at === null ? "Not read yet" : `Read ${dayOf(item.checked_at)}`}
        </span>
      </div>

      {item.quote !== null && (
        <p className="mt-1">
          <Quote>{item.quote}</Quote>
        </p>
      )}
      {item.conflicting.length > 0 && (
        <p className="mt-1 text-sm text-slate-600">
          The page also says: <Quote>{item.conflicting.join(" ")}</Quote>
        </p>
      )}
      {item.closes !== null && (
        <p className="mt-1 text-sm text-slate-600">
          Closing: <Quote>{item.closes.quote}</Quote>
        </p>
      )}
      {item.eligibility.length > 0 && (item.opened_recently || item.state === "open") && (
        <div className="mt-2">
          <p className="text-xs font-semibold text-slate-600">Who may apply, as the page puts it. Check it on the page.</p>
          <ul className="mt-1 flex flex-col gap-1">
            {item.eligibility.map((e) => (
              <li key={e.quote} className="text-sm">
                <span className="text-xs text-slate-500">{e.about.map((a) => TOPIC_LABEL[a]).join(", ")}: </span>
                <Quote>{e.quote}</Quote>
              </li>
            ))}
          </ul>
        </div>
      )}
      {item.problem !== null && (
        <p className="mt-1 text-sm text-amber-800">
          {`The page could not be read${item.attempted_at === null ? "" : ` on ${dayOf(item.attempted_at)}`} (${item.problem}).`}
          {item.checked_at !== null ? " What is shown is from the last read that worked." : ""}
        </p>
      )}
      {item.note !== null && <p className="mt-1 text-xs text-slate-500">{item.note}</p>}
    </li>
  );
}

export default function ProgrammeWatch({ profile }: { profile: string }): JSX.Element | null {
  const [view, setView] = useState<ProgrammeWatchView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setView(null);
    setProblem(null);
    fetchProgrammes(profile)
      .then((v) => {
        if (live) setView(v);
      })
      .catch((e: unknown) => {
        if (live) setProblem(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [profile]);

  if (problem !== null) {
    return (
      <Card>
        <p className="text-sm text-red-800">The watched graduate programmes could not be read: {problem}</p>
        <p className="mt-1 text-xs text-slate-500">This is not an empty list. Whether a programme has opened is not known until it loads.</p>
      </Card>
    );
  }
  if (view === null) return <Skeleton className="h-24" />;
  if (!view.listed && view.record === "never") return null;

  const recent = view.programmes.filter((p) => p.opened_recently);
  const rest = view.programmes.filter((p) => !p.opened_recently);
  const title = `Graduate programmes${recent.length > 0 ? ` (${String(recent.length)} opened this week)` : ""}`;

  return (
    <Section
      title={title}
      hint="Each programme page you listed, read once a day. Open or closed only when the page says so in words."
      why={
        <>
          Listed in <code className="text-xs">profiles/{profile}/programmes.json</code>, which only you write. Seeker quotes what
          each page says about who may apply and never decides it for you: read the sentence on the page before applying.
          {view.updated_at !== null && <> Last run {dayOf(view.updated_at)}.</>}
        </>
      }
    >
      {view.record === "never" ? (
        <p className="text-sm text-slate-600">Listed, not read yet. The morning run reads each page once a day.</p>
      ) : view.programmes.length === 0 ? (
        <p className="text-sm text-slate-600">The list names no programmes.</p>
      ) : (
        <>
          {recent.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Opened in the last 7 days</h3>
              <ul className="mt-1">
                {recent.map((p) => (
                  <Programme key={p.link ?? `${p.employer}:${p.programme}`} item={p} />
                ))}
              </ul>
            </div>
          )}
          {rest.length > 0 && (
            <div className={recent.length > 0 ? "mt-4" : ""}>
              {recent.length > 0 && <h3 className="text-sm font-semibold text-slate-900">The rest</h3>}
              <ul className="mt-1">
                {rest.map((p) => (
                  <Programme key={p.link ?? `${p.employer}:${p.programme}`} item={p} />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
