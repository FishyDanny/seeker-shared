// "Waiting for your answer": the form questions holding prepared applications
// back, and the answer box that settles a fact the record lacks. See
// server/src/awaiting-answers.ts and
// docs/superpowers/specs/2026-10-30-waiting-for-your-answer-design.md.
//
// ## What Approve does, and does not do
//
// It sends what was typed to `POST /api/todo/answers`, which writes one line
// into USER.md's Operator Profile, and only for an item the server offers at
// that moment. Nothing here composes an answer: a fact item has no draft,
// because a fact about him that he did not state would be an invented one, and
// a motivation item shows a draft only where one is on file (none is yet: the
// drafts writer is deferred). Not approving records nothing; the item stays
// until a line is written. The next cycle reads every held form again.
//
// Declarations, consents and other questions only he can answer are listed
// for the form itself and never given a box.

import { useState } from "react";
import { answerAwaitingQuestion } from "../api";
import { useHref } from "../profile-context";
import type { AwaitingItem, AwaitingView, TodoView } from "../types";
import { Badge, Button, Card, Input, Notice, Section, Textarea, Why } from "../ui";
import { toast } from "../ui/toast";

export interface AwaitingAnswersProps {
  profile: string;
  /** Absent from a server older than 9 November 2026. */
  awaiting: AwaitingView | undefined;
  /** Called with the list as the server returns it after an answer. */
  onView: (next: TodoView) => void;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

/** "2 roles: Acme Insurance, Northwind", or what it means when none is recorded. */
function holds(item: AwaitingItem): string {
  if (item.count === 0) return "No held role is recorded against it yet.";
  const names = item.employers.slice(0, 4).join(", ");
  const more = item.employers.length > 4 ? `, and ${item.employers.length - 4} more` : "";
  return `Holding ${item.count} application${item.count === 1 ? "" : "s"}${names === "" ? "" : `: ${names}${more}`}.`;
}

function Roles({ item }: { item: AwaitingItem }): JSX.Element | null {
  const linkTo = useHref();
  if (item.roles.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-col gap-0.5 text-sm text-slate-600">
      {item.roles.slice(0, 5).map((r) => (
        <li key={r.job_id}>
          <a href={linkTo({ name: "job", id: r.job_id })} className="hover:underline">
            {r.company} — {r.title}
          </a>{" "}
          <span className="text-slate-500">(form read {shortDate(r.refused_at)})</span>
        </li>
      ))}
      {item.roles.length > 5 && <li className="text-slate-500">and {item.roles.length - 5} more</li>}
    </ul>
  );
}

function AnswerCard({ item, profile, onView }: { item: AwaitingItem; profile: string; onView: (next: TodoView) => void }): JSX.Element {
  const [value, setValue] = useState(item.draft ?? "");
  const [busy, setBusy] = useState(false);
  const motivation = item.kind === "motivation";
  const ready = value.trim() !== "";

  const approve = async (): Promise<void> => {
    if (!ready) return;
    setBusy(true);
    try {
      const { written, todo } = await answerAwaitingQuestion(profile, item.question_key, value);
      toast(
        written.answered === false
          ? `Added to USER.md, but the answer bank does not read it yet: ${written.line}`
          : `Added to USER.md: ${written.line}`,
        written.answered === false ? "error" : "success",
      );
      onView(todo);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card as="article">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="font-medium text-slate-900">
          {motivation ? `Why you want ${item.family ?? ""} roles` : <>&ldquo;{item.question}&rdquo;</>}
        </p>
        <Badge tone={motivation ? "accent" : "info"}>{motivation ? "Your reason" : "A fact to record"}</Badge>
      </div>
      <p className="mt-1 text-sm text-slate-600">{holds(item)}</p>
      <Roles item={item} />
      {item.offered ? (
        <form
          className="mt-3 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void approve();
          }}
        >
          <label className="flex flex-col gap-1 text-sm text-slate-700">
            {motivation
              ? `In your own words, why you want ${item.family ?? "these"} roles. Written to USER.md as "${item.label ?? ""}".`
              : `Your answer. Written to USER.md as "${item.label ?? ""}", with today's date and this question.`}
            {motivation ? (
              <Textarea rows={3} value={value} onChange={(e) => setValue(e.target.value)} disabled={busy} maxLength={600} />
            ) : (
              <Input value={value} onChange={(e) => setValue(e.target.value)} disabled={busy} maxLength={300} />
            )}
          </label>
          {motivation && item.draft == null && (
            <p className="text-sm text-slate-500">
              No draft is on file. Claude can draft one from the letters you sent; nothing is written until you approve it here.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" busy={busy} disabled={!ready || busy}>
              Approve
            </Button>
          </div>
        </form>
      ) : (
        <p className="mt-3 text-sm text-slate-600">{item.not_offered_reason ?? "This cannot be answered from here now."}</p>
      )}
    </Card>
  );
}

function QuestionList({ items }: { items: AwaitingItem[] }): JSX.Element {
  return (
    <ul className="flex flex-col gap-2 text-sm text-slate-700">
      {items.map((item) => (
        <li key={item.question_key}>
          &ldquo;{item.question}&rdquo; <span className="text-slate-500">{holds(item)}</span>
          {item.kind === "withheld" && <span className="text-slate-500"> Type it on a held role&rsquo;s application panel.</span>}
          {item.kind === "no_option" && (
            <span className="text-slate-500">
              {" "}
              Your recorded answer matches none of its choices{item.options !== undefined && item.options.length > 0 ? ` (${item.options.join(", ")})` : ""}.
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export default function AwaitingAnswers({ profile, awaiting, onView }: AwaitingAnswersProps): JSX.Element | null {
  if (awaiting === undefined || awaiting.state === "never") return null;
  const waiting = awaiting.answer.length + awaiting.on_the_form.length + awaiting.elsewhere.length + awaiting.no_rule.length;
  if (awaiting.state === "read" && waiting === 0 && awaiting.unreadable_runs === 0) return null;

  return (
    <Section
      title={`Waiting for your answer${awaiting.answer.length > 0 ? ` (${awaiting.answer.length})` : ""}`}
      hint={`Questions on forms the autopilot read in the last ${awaiting.window_days} days and could not answer from your record.`}
      why={
        <>
          <p>
            Each held application keeps its documents. An answer you approve here is written into your USER.md, and the
            next cycle reads every held form again. Nothing is answered without your click, and nothing here is drafted
            for a fact.
          </p>
          <p>Questions only you can answer, such as declarations and consents, are never given a box: answer them on the form.</p>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {awaiting.state === "unreadable" && (
          <Notice tone="warning">The record of which questions are holding applications back could not be read. This is not an empty list.</Notice>
        )}
        {awaiting.unreadable_runs > 0 && (
          <Notice tone="warning">
            {awaiting.unreadable_runs} run record{awaiting.unreadable_runs === 1 ? "" : "s"} would not read, so this list may be short.
          </Notice>
        )}
        {awaiting.bank === "unavailable" && (
          <Notice tone="warning">The answer bank could not be read on this host, so no fact can be answered from here right now.</Notice>
        )}
        {awaiting.answer.map((item) => (
          <AnswerCard key={item.question_key} item={item} profile={profile} onView={onView} />
        ))}
        {awaiting.on_the_form.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Only you can answer these, on the form itself</h3>
            <div className="mt-1">
              <QuestionList items={awaiting.on_the_form} />
            </div>
          </div>
        )}
        {awaiting.elsewhere.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Answered somewhere other than here</h3>
            <div className="mt-1">
              <QuestionList items={awaiting.elsewhere} />
            </div>
          </div>
        )}
        {awaiting.no_rule.length > 0 && (
          <Why label={`Seeker has no rule for ${awaiting.no_rule.length} question${awaiting.no_rule.length === 1 ? "" : "s"} yet`}>
            <p>These go to whoever maintains the matching rules. Nothing is needed from you.</p>
            <QuestionList items={awaiting.no_rule} />
          </Why>
        )}
      </div>
    </Section>
  );
}
