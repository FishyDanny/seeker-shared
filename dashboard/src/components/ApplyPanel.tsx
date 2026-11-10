// Fill an application form, and decide whether to hand it to a driver.
//
// The design problem here is the same one the contacts panel has, one step
// further on. There, a guessed address and a published one look identical on
// screen and are not the same claim. Here, a form field filled from a verified
// USER.md line and one filled from something typed into a box last month look
// identical, and only one of them has a date and a provenance behind it.
//
// So every value shows where it came from, the questions that could not be
// filled are grouped by WHY rather than listed as one pile of gaps, and the
// authorise button is disabled until each of those has a decision attached. The
// server refuses the authorisation anyway — this just makes the refusal visible
// before it happens rather than after.
//
// Two things this panel deliberately does not do:
//
// - It never offers to edit an answer that came from USER.md. That answer has a
//   date and a reason recorded beside it; a box here would have neither, and the
//   two copies would disagree the first time one was edited.
// - It has no password field. A driver that creates an account shows the
//   password once and the operator files it in their own password manager. What
//   is recorded is the host and the username, which is what answers "do I
//   already have a login here?" without Seeker holding credentials.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  addApplyAccount,
  authoriseApply,
  buildApplyPlan,
  deleteApplyAccount,
  fetchApplyView,
  revokeApplyAuthorisation,
  setApplyAnswer,
} from "../api";
import type {
  ApplyAnswer,
  ApplyView,
  FieldBlockReason,
  FieldDisposition,
  FieldResolution,
  PlannedField,
} from "../types";
import { problemText } from "../ui";
import { Why } from "../ui";

interface ApplyPanelProps {
  profile: string;
  jobId: string;
}

const buttonClass =
  "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium " +
  "text-slate-700 hover:bg-slate-50 disabled:opacity-40";

const primaryClass =
  "rounded-md border border-brand-600 bg-brand-600 px-3 py-1.5 text-sm font-medium " +
  "text-white hover:bg-brand-700 disabled:opacity-40";

const fieldClass =
  "rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm " +
  "focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:opacity-50";

/**
 * Why a question has no answer, in the operator's terms.
 *
 * Worded to say what to do about it. "No rule matched" is a fact about this
 * codebase; "nothing here covers this question" is a fact about their form, and
 * only the second tells them whether the gap is theirs to close.
 */
const BLOCK_LABEL: Record<FieldBlockReason, string> = {
  operator_only: "only you can answer this",
  no_matching_answer: "nothing on file covers this question",
  answer_unanswered: "your profile has not established this",
  answer_withheld: "you have not supplied this yet",
  no_matching_option: "your answer is not one of the choices",
};

const BLOCK_STYLE: Record<FieldBlockReason, string> = {
  operator_only: "border-violet-200 bg-violet-50 text-violet-700",
  no_matching_answer: "border-slate-200 bg-slate-50 text-slate-600",
  answer_unanswered: "border-amber-200 bg-amber-50 text-amber-800",
  answer_withheld: "border-sky-200 bg-sky-50 text-sky-700",
  no_matching_option: "border-amber-200 bg-amber-50 text-amber-800",
};

/**
 * The fix for each reason, said once at the top of its group.
 *
 * Three of these point outside the dashboard, and that is correct rather than
 * unhelpful: a fact your profile has not established is not something to type
 * into a box on a form page, because the next form that asks would ask again.
 */
const BLOCK_REMEDY: Record<FieldBlockReason, string> = {
  operator_only:
    "Legal declarations, consents, self-identification and motivation essays are never " +
    "filled from your profile. Answer them yourself, or defer them and finish in the browser.",
  no_matching_answer:
    "Company-specific questions mostly land here. Answer for this application only, or defer.",
  answer_unanswered:
    "Add it to your profile if it is a standing answer — it will then fill this in " +
    "every form that asks. Answer here only if it is specific to this application.",
  answer_withheld:
    "Fill it in under Standing answers below and it applies to every future form.",
  no_matching_option:
    "Your recorded answer is not one of the options this form offers. Pick one.",
};

function relative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString();
}

/** Fields a plan is expected to fill. Attachments and hidden fields are neither. */
function isAnswerable(field: PlannedField): boolean {
  return field.input_type !== "attachment" && field.input_type !== "hidden";
}

// ------------------------------------------------------------ standing answers

interface StandingAnswersProps {
  answers: ApplyAnswer[];
  profile: string;
  onSaved: () => void;
}

/**
 * The answers the operator supplies, and the ones USER.md supplies, side by side.
 *
 * Kept in one list rather than two so the asymmetry is visible: most of this is
 * read out of a dated, reviewed file, and a handful of rows are boxes. Splitting
 * them into separate sections would make the boxes look like the normal case.
 */
function StandingAnswers({ answers, profile, onSaved }: StandingAnswersProps): JSX.Element {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const editable = answers.filter((a) => a.source === "operator" || a.state === "withheld");
  const derived = answers.filter((a) => !editable.includes(a));

  const save = async (key: string): Promise<void> => {
    setSaving(key);
    setError(null);
    try {
      await setApplyAnswer(profile, key, drafts[key] ?? "");
      setDrafts((d) => {
        const next = { ...d };
        delete next[key];
        return next;
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not save");
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h4 className="text-sm font-semibold text-slate-700">Standing answers you supply</h4>
        <p className="mt-1 text-xs text-slate-500">
          These are the questions your profile deliberately does not carry. A salary figure in
          your profile would be treated as verified experience and could be
          quoted as a metric in a generated resume; nothing typed here reaches a resume.
        </p>
        {error && <p className="mt-2 text-sm font-medium text-red-700">{problemText(error, "Saving that answer")}</p>}
        <div className="mt-2 space-y-2">
          {editable.map((answer) => {
            const draft = drafts[answer.key] ?? answer.value ?? "";
            const dirty = draft !== (answer.value ?? "");
            return (
              <div key={answer.key} className="rounded-md border border-slate-200 p-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700" htmlFor={`ans-${answer.key}`}>
                    {answer.label}
                  </label>
                  {answer.state === "answered" && answer.updated_at && (
                    <span className="text-xs text-slate-500">
                      set {relative(answer.updated_at)}
                    </span>
                  )}
                </div>
                <div className="mt-1 flex gap-2">
                  <input
                    id={`ans-${answer.key}`}
                    className={`${fieldClass} flex-1`}
                    value={draft}
                    placeholder="not supplied"
                    onChange={(e) => setDrafts((d) => ({ ...d, [answer.key]: e.target.value }))}
                  />
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={!dirty || saving === answer.key}
                    onClick={() => void save(answer.key)}
                  >
                    {saving === answer.key ? "Saving" : "Save"}
                  </button>
                </div>
                {answer.reason && (
                  <p className="mt-1 text-xs text-slate-500">{answer.reason}</p>
                )}
                {!answer.reason && answer.hint && (
                  <p className="mt-1 text-xs text-slate-500">{answer.hint}</p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <h4 className="text-sm font-semibold text-slate-700">Read from your profile</h4>
        <p className="mt-1 text-xs text-slate-500">
          Not editable here. Each of these is a dated line in{" "}
          your profile; a second copy in the
          dashboard would be a second source of truth, and the one edited last would win without
          anything saying so.
        </p>
        <dl className="mt-2 space-y-1.5">
          {derived.map((answer) => (
            <div key={answer.key} className="rounded-md border border-slate-200 px-2 py-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-xs font-medium text-slate-600">{answer.label}</dt>
                <dd
                  className={`text-xs ${
                    answer.state === "answered" ? "text-slate-800" : "text-amber-700"
                  }`}
                >
                  {answer.state === "answered" ? answer.value : "not established"}
                </dd>
              </div>
              {answer.provenance && (
                <p className="mt-0.5 text-xs text-slate-500">{answer.provenance}</p>
              )}
              {answer.reason && answer.state !== "answered" && (
                <p className="mt-0.5 text-xs text-amber-700">{answer.reason}</p>
              )}
              {/*
                A caution is a note your profile attaches to the answer, and on a
                form it is the operative part: "If a form distinguishes professional
                or commercial experience, the answer there is under one year" decides
                which box a number goes in. Shown in full rather than truncated.
              */}
              {answer.caution && (
                <p className="mt-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-1 text-xs text-amber-800">
                  {answer.caution}
                </p>
              )}
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

// --------------------------------------------------------------------- panel

export default function ApplyPanel({ profile, jobId }: ApplyPanelProps): JSX.Element {
  const [view, setView] = useState<ApplyView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAnswers, setShowAnswers] = useState(false);

  /** Per-application decisions, keyed by field id. Never promoted to the bank. */
  const [decisions, setDecisions] = useState<Record<string, FieldResolution>>({});
  const [copiedAnswers, setCopiedAnswers] = useState(false);
  const [note, setNote] = useState("");

  const [account, setAccount] = useState({ host: "", username: "", passwordLocation: "", note: "" });

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setView(await fetchApplyView(profile, jobId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not load the apply panel");
    } finally {
      setLoading(false);
    }
  }, [profile, jobId]);

  useEffect(() => {
    setDecisions({});
    setNote("");
    void load();
  }, [load]);

  const unresolved = useMemo(
    () => (view?.plan ? view.plan.fields.filter((f) => isAnswerable(f) && f.value === undefined) : []),
    [view],
  );

  const filled = useMemo(
    () => (view?.plan ? view.plan.fields.filter((f) => isAnswerable(f) && f.value !== undefined) : []),
    [view],
  );

  const grouped = useMemo(() => {
    const map = new Map<FieldBlockReason, PlannedField[]>();
    for (const field of unresolved) {
      const reason = field.blocked_by ?? "no_matching_answer";
      map.set(reason, [...(map.get(reason) ?? []), field]);
    }
    return [...map.entries()];
  }, [unresolved]);

  const outstanding = unresolved.filter((f) => !decisions[f.field_id ?? ""]).length;

  const run = async (label: string, fn: () => Promise<ApplyView>): Promise<void> => {
    setBusy(label);
    setError(null);
    try {
      setView(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed`);
    } finally {
      setBusy(null);
    }
  };

  const decide = (field: PlannedField, disposition: FieldDisposition, value?: string): void => {
    const id = field.field_id ?? "";
    if (id === "") return;
    setDecisions((d) => ({ ...d, [id]: { field_id: id, disposition, value } }));
  };

  if (loading && !view) {
    return <p className="text-sm text-slate-500">Loading the application plan…</p>;
  }

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-slate-950">Application form</h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Reads the employer&rsquo;s form and fills what your profile already answers. Nothing is
            submitted without your authorisation.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className={buttonClass}
            onClick={() => setShowAnswers((v) => !v)}
          >
            {showAnswers ? "Hide answers" : "Standing answers"}
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={busy !== null}
            onClick={() => void run("plan", () => buildApplyPlan(profile, jobId))}
          >
            {busy === "plan" ? "Reading the form…" : view?.plan ? "Rebuild plan" : "Read the form"}
          </button>
        </div>
      </header>

      {error && (
        <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          {problemText(error, "Reading the application form")}
        </p>
      )}

      {showAnswers && view && (
        <div className="rounded-md border border-slate-200 bg-slate-50/60 p-3">
          <StandingAnswers
            answers={view.bank.answers}
            profile={profile}
            onSaved={() => void load()}
          />
          {view.bank.unmapped.length > 0 && (
            <p className="mt-3 text-xs text-slate-500">
              Not read as form answers: {view.bank.unmapped.join(", ")}. These are Operator Profile
              entries no field expects, which is normal for notes and headlines.
            </p>
          )}
        </div>
      )}

      {!view?.plan && (
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
          {view?.plan_note ??
            "No plan yet. Read the form to see what this employer asks and how much of it your profile already answers."}
          <Why className="mt-1" label="Why most forms cannot be read">
            <p>
              Only Greenhouse publishes its application form as data. A role on any other board has to be filled in
              the browser, and that is a fact about the board rather than a gap here.
            </p>
          </Why>
        </div>
      )}

      {view?.plan && (
        <>
          <div className="rounded-md border border-slate-200 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm text-slate-700">
                <span className="font-semibold">{filled.length}</span> of{" "}
                {filled.length + unresolved.length} questions filled from your profile
              </p>
              <span className="text-xs text-slate-500">
                read {relative(view.plan.generated_at)}
              </span>
            </div>

            {/*
              How a person actually finishes this.

              Employers who run their own board put a "prove you are human" check
              on the application, so nothing may submit one — CLAUDE.md records
              the measurements and why no submitter may be built. That makes the
              answers below the deliverable rather than an intermediate step, and
              a list somebody has to retype by hand is not a deliverable.

              The link opens the real form. Copy puts every answer on the
              clipboard in the order the form asks for them.
            */}
            {view.plan.source !== "seek-dom" && view.plan.form_url !== "" && (
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                <a
                  href={view.plan.form_url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700"
                >
                  Open the application form
                </a>
                <button
                  type="button"
                  onClick={() => {
                    const text = filled
                      .map((f) => `${f.question}: ${String(f.value ?? "")}`)
                      .join(String.fromCharCode(10));
                    // Swallowed: a browser that refuses the clipboard is not a
                    // reason to break the panel, and the answers are on screen.
                    void navigator.clipboard?.writeText(text).then(
                      () => setCopiedAnswers(true),
                      () => undefined,
                    );
                  }}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  {copiedAnswers ? "Copied" : "Copy every answer"}
                </button>
                <span className="text-xs text-slate-500">
                  This employer checks that a person is filling the form in, so you press send
                  yourself. Everything below is ready to paste.
                </span>
              </div>
            )}

            {/* Three columns, and the third is the point. A field filled from a
                dated line in your record and one filled from something typed
                into a box last month look identical as two strings, and only
                one of them has a provenance behind it. */}
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="py-1.5 pr-3 font-semibold">Field</th>
                    <th className="py-1.5 pr-3 font-semibold">Answer</th>
                    <th className="py-1.5 font-semibold">Where it came from</th>
                  </tr>
                </thead>
                <tbody>
                  {filled.map((field, i) => {
                    const bank = view.bank.answers.find((a) => a.key === field.answer_key);
                    return (
                      <tr
                        key={`${field.field_id ?? field.question}-${i}`}
                        className="border-b border-slate-100 align-top last:border-0"
                      >
                        <td className="py-1.5 pr-3 text-slate-600">
                          {field.question}
                          {field.required && <span className="ml-1 text-rose-500">*</span>}
                        </td>
                        <td className="py-1.5 pr-3 font-medium text-slate-800">{field.value}</td>
                        <td className="py-1.5">
                          {bank === undefined ? (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">
                              this plan
                            </span>
                          ) : bank.source === "source-of-truth" ? (
                            <span
                              className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-xs text-emerald-700 ring-1 ring-emerald-200"
                              title={bank.provenance}
                            >
                              USER.md
                            </span>
                          ) : (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">
                              you typed it
                              {bank.updated_at ? ` · ${relative(bank.updated_at)}` : ""}
                            </span>
                          )}
                          {bank?.caution && (
                            <span className="ml-1 text-xs text-amber-700">
                              caution: {bank.caution}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {grouped.map(([reason, fields]) => (
            <div key={reason} className="rounded-md border border-slate-200 p-3">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full border px-2 py-0.5 text-xs font-medium ${BLOCK_STYLE[reason]}`}
                >
                  {BLOCK_LABEL[reason]}
                </span>
                <span className="text-xs text-slate-500">
                  {fields.length} question{fields.length === 1 ? "" : "s"}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">{BLOCK_REMEDY[reason]}</p>

              <ul className="mt-2 space-y-2">
                {fields.map((field, i) => {
                  const id = field.field_id ?? "";
                  const decision = decisions[id];
                  return (
                    <li key={`${id}-${i}`} className="rounded border border-slate-200 p-2">
                      <p className="text-xs text-slate-700">
                        {field.question}
                        {field.required && <span className="ml-1 text-rose-500">*</span>}
                      </p>

                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        {field.options && field.options.length > 0 ? (
                          <select
                            className={`${fieldClass} flex-1`}
                            value={decision?.disposition === "supplied" ? decision.value ?? "" : ""}
                            onChange={(e) =>
                              e.target.value === ""
                                ? setDecisions((d) => {
                                    const next = { ...d };
                                    delete next[id];
                                    return next;
                                  })
                                : decide(field, "supplied", e.target.value)
                            }
                          >
                            <option value="">choose…</option>
                            {field.options.map((option) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            className={`${fieldClass} flex-1`}
                            placeholder="answer for this application only"
                            value={decision?.disposition === "supplied" ? decision.value ?? "" : ""}
                            onChange={(e) =>
                              e.target.value.trim() === ""
                                ? setDecisions((d) => {
                                    const next = { ...d };
                                    delete next[id];
                                    return next;
                                  })
                                : decide(field, "supplied", e.target.value)
                            }
                          />
                        )}

                        <button
                          type="button"
                          className={`${buttonClass} ${
                            decision?.disposition === "deferred" ? "ring-1 ring-brand-500" : ""
                          }`}
                          onClick={() => decide(field, "deferred")}
                        >
                          I&rsquo;ll fill this
                        </button>
                        {!field.required && (
                          <button
                            type="button"
                            className={`${buttonClass} ${
                              decision?.disposition === "skip" ? "ring-1 ring-brand-500" : ""
                            }`}
                            onClick={() => decide(field, "skip")}
                          >
                            Leave empty
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          {/* ---------------------------------------------------- authorisation */}

          <div className="rounded-md border border-slate-200 p-3">
            {view.authorisation && !view.authorisation_stale ? (
              <div className="space-y-2">
                <p className="text-sm text-emerald-700">
                  {view.authorisation.authorised_by === "policy"
                    ? "Authorised by the standing policy"
                    : "Authorised"}{" "}
                  {relative(view.authorisation.authorised_at)}
                  {view.authorisation.requires_handover
                    ? " — it will stop for you at the review screen, because you left at least one question to answer yourself."
                    : "."}
                </p>
                {/* Said plainly rather than left to the note. An automated
                    authorisation and a considered one look identical in a list,
                    and only one of them means somebody read the form. */}
                {view.authorisation.authorised_by === "policy" && (
                  <p className="text-xs text-amber-700">
                    Sent unattended under policy {view.authorisation.policy_hash ?? "(unrecorded)"}.
                    A policy only ever authorises a form that filled completely — it cannot
                    supply an answer or defer a question.
                  </p>
                )}
                {view.authorisation.note && (
                  <p className="text-xs text-slate-500">{view.authorisation.note}</p>
                )}
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy !== null}
                  onClick={() => void run("revoke", () => revokeApplyAuthorisation(profile, jobId))}
                >
                  Withdraw authorisation
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {view.authorisation && view.authorisation_stale && (
                  <p className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
                    The form or your answers have changed since you authorised this on{" "}
                    {relative(view.authorisation.authorised_at)}. That authorisation covered
                    different content, so it no longer applies. Review and authorise again.
                  </p>
                )}
                <label className="block text-xs font-medium text-slate-600" htmlFor="apply-note">
                  Note (optional)
                </label>
                <input
                  id="apply-note"
                  className={`${fieldClass} w-full`}
                  value={note}
                  placeholder="anything worth recording about this application"
                  onChange={(e) => setNote(e.target.value)}
                />
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    className={primaryClass}
                    disabled={busy !== null || outstanding > 0}
                    onClick={() =>
                      void run("authorise", () =>
                        authoriseApply(profile, jobId, Object.values(decisions), note, view.plan?.plan_hash ?? ""),
                      )
                    }
                  >
                    {busy === "authorise" ? "Recording…" : "Authorise this application"}
                  </button>
                  <span className="text-xs text-slate-500">
                    {outstanding > 0
                      ? `${outstanding} question${outstanding === 1 ? "" : "s"} still need a decision`
                      : "Every question is accounted for."}
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  Authorising records what was on screen. It does not submit anything on its own —
                  a driver reads the authorisation and stops if the form has changed since.
                </p>
              </div>
            )}
          </div>

          {/* --------------------------------------------------------- accounts */}

          <div className="rounded-md border border-slate-200 p-3">
            <h4 className="text-sm font-semibold text-slate-700">Accounts on this employer&rsquo;s system</h4>
            <p className="mt-1 text-xs text-slate-500">
              Some systems make you register before applying. Record the login here so you can find
              it again. <span className="font-medium">Seeker never stores the password</span> — put
              it in your password manager and note where it went.
            </p>

            {view.accounts.length > 0 && (
              <ul className="mt-2 space-y-1">
                {view.accounts.map((entry, index) => (
                  <li
                    key={`${entry.host}-${index}`}
                    className="flex items-baseline justify-between gap-3 border-b border-slate-100 py-1 text-xs last:border-0"
                  >
                    <span className="text-slate-700">
                      <span className="font-medium">{entry.username}</span> at {entry.host}
                      {entry.password_location && (
                        <span className="text-slate-500"> — password in {entry.password_location}</span>
                      )}
                    </span>
                    <button
                      type="button"
                      className="shrink-0 text-slate-500 hover:text-rose-600"
                      disabled={busy !== null}
                      onClick={() =>
                        void run("delete-account", () => deleteApplyAccount(profile, jobId, index))
                      }
                    >
                      remove
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <input
                className={fieldClass}
                placeholder="host, e.g. boards.greenhouse.io"
                value={account.host}
                onChange={(e) => setAccount((a) => ({ ...a, host: e.target.value }))}
              />
              <input
                className={fieldClass}
                placeholder="username or email"
                value={account.username}
                onChange={(e) => setAccount((a) => ({ ...a, username: e.target.value }))}
              />
              <input
                className={fieldClass}
                placeholder="where the password is filed, e.g. 1Password"
                value={account.passwordLocation}
                onChange={(e) => setAccount((a) => ({ ...a, passwordLocation: e.target.value }))}
              />
              <button
                type="button"
                className={buttonClass}
                disabled={
                  busy !== null || account.host.trim() === "" || account.username.trim() === ""
                }
                onClick={() =>
                  void run("add-account", async () => {
                    const next = await addApplyAccount(profile, jobId, account);
                    setAccount({ host: "", username: "", passwordLocation: "", note: "" });
                    return next;
                  })
                }
              >
                Record this login
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
