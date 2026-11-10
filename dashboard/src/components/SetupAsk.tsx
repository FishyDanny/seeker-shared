// What setting up actually asks of somebody, in the order they can act on it.
//
// The Setup page is a computed guide: eight steps, each with why it matters and
// how to do it, and every word of that is worth having when something has gone
// wrong. It is the wrong thing to meet first. Somebody who has just made an
// account wants to know what to hand over, and reading two thousand words about
// guardrails before finding out is how a good explanation becomes a wall.
//
// So this sits above it and says two things:
//
//   - Give us these documents. (One control, several files, no ordering.)
//   - These details are still blank. (The list, and where to fill it in.)
//
// The guide is still there, underneath, unchanged. Nothing here replaces it —
// this is the summary somebody acts on and that is the reference they consult,
// and collapsing the second into the first would lose the reasoning that makes
// the whole thing trustworthy.

import type { ProfileHealth } from "../types";
import { hrefFor } from "../router";

interface SetupAskProps {
  profile: string;
  /** Null while it is still being read; the panel says so rather than guessing. */
  health: ProfileHealth | null;
}

/**
 * The documents worth having, and what each is for.
 *
 * Named rather than left as "your documents", because a list is a prompt: most
 * people would not think to hand over a transcript, and the ones who have an
 * award letter in a drawer do not think of it as evidence until it is asked for.
 */
const WANTED: Array<{ what: string; why: string }> = [
  { what: "Your resume", why: "the main source for everything written about you" },
  { what: "An academic transcript", why: "your subjects and results" },
  { what: "Reference letters", why: "who will vouch for you, and what they said" },
  { what: "Awards or certificates", why: "achievements worth an entry of their own" },
  { what: "Referral details", why: "anybody who can put your name forward" },
];

export default function SetupAsk({ profile, health }: SetupAskProps): JSX.Element {
  const missing = health?.readiness?.answers_unanswered ?? [];
  const answered = health?.readiness?.answers_answered ?? 0;
  const total = health?.readiness?.answers_total ?? 0;
  const blocks = health?.readiness?.blocks_available ?? 0;

  return (
    <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-base font-semibold text-slate-900">Please provide</h2>
      <p className="mt-1 text-sm leading-relaxed text-slate-600">
        Whatever you have. Everything Seeker writes comes out of your own record, so the more it
        has to read, the less you have to type. Nothing is sent anywhere from these files — they
        are read to help you fill in your record, and you approve every line before it is saved.
      </p>

      <ul className="mt-3 grid gap-1 sm:grid-cols-2">
        {WANTED.map((w) => (
          <li key={w.what} className="flex gap-2 text-sm text-slate-700">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-400" />
            <span>
              <strong className="font-medium">{w.what}</strong>
              <span className="text-slate-500"> — {w.why}</span>
            </span>
          </li>
        ))}
      </ul>

      <p className="mt-3 text-sm text-slate-600">
        Add them on the{" "}
        <a
          href={hrefFor({ name: "profile", profile })}
          className="font-medium text-brand-700 hover:underline"
        >
          Profile page
        </a>
        , all at once. Each one is sorted for you.
      </p>

      {/* What is still blank, at the bottom, which is where somebody looks after
          they have handed something over. Counted including the zero: "3 of 27"
          is a different situation from "27 of 27" and from not knowing yet. */}
      <div className="mt-5 border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-900">Still to fill in</h3>

        {health === null ? (
          // Not the same as nothing missing, and saying "all done" here would be
          // a claim made from an unread report.
          <p className="mt-1 text-sm text-slate-500">Checking your record…</p>
        ) : missing.length === 0 && blocks > 0 ? (
          <p className="mt-1 text-sm text-emerald-700">
            Nothing. Your details are complete and you have {blocks}{" "}
            {blocks === 1 ? "entry" : "entries"} that can be written from.
          </p>
        ) : (
          <>
            <p className="mt-1 text-sm text-slate-600">
              {answered} of {total} details filled in.{" "}
              {blocks === 0 && (
                <span className="text-amber-800">
                  No entries yet, so nothing can be scored or written until you add one.
                </span>
              )}
            </p>
            {missing.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {missing.map((label) => (
                  <li
                    key={label}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-600"
                  >
                    {label}
                  </li>
                ))}
              </ul>
            )}
            <a
              href={hrefFor({ name: "profile", profile })}
              className="mt-3 inline-block rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700"
            >
              Fill these in
            </a>
          </>
        )}
      </div>
    </div>
  );
}
