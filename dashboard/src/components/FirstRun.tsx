// The first thing somebody sees after their account exists.
//
// A person who signs up lands on a board with nothing on it, a rail with four
// entries, and no idea which of them is the one that matters. Every screen is
// reachable and none of them says "start here". That is not a missing feature,
// it is a missing sentence, and it is the difference between "this is hard to
// set up" and "there were three things to do".
//
// ## What it is, and what it deliberately is not
//
// It is a summary of the settings that are already in force, with the two that
// somebody might actually want to change offered on the spot, and a link to the
// one screen they should open next.
//
// It is **not a wizard that fills anything in**. Everything outside the Operator
// Profile bullets in USER.md is somebody's own account of their own career, and
// CLAUDE.md is explicit that a wizard writing it would be composing claims about
// a person's history. So this shows state and changes settings; the file itself
// is theirs to write, on Setup, where every step says what the gap does to a
// document.
//
// ## Why it is dismissed by a written flag rather than by being computed
//
// The rest of Setup is computed and deliberately cannot be ticked off, because a
// step that is still producing thin documents must not be dismissible. This is
// the opposite kind of thing: it is a greeting, it makes no claim about whether
// anything is done, and a greeting that reappears every morning is an
// irritation. So it records that it has been seen, once, per account.

import { useState } from "react";
import { hrefFor } from "../router";
import type { SessionUser } from "../api";

export interface FirstRunProps {
  user: SessionUser;
  profile: string | null;
  /** Whether this host can read a mailbox at all, so the offer is not a dead control. */
  mailboxAvailable: boolean;
  /** Whether they agreed to mailbox reading at signup. */
  mailboxConsented: boolean;
  /**
   * Citable entries already in their record, or null while unknown.
   *
   * The greeting used to state flatly that the record was a blank form. That is
   * true of the person this screen was written for and false of everybody else
   * who has not dismissed it yet -- it was shown to an account with 127 entries
   * in its profile, asserting the opposite of what its own board was showing.
   * Null means not known yet, and neither claim is made.
   */
  blocksAvailable: number | null;
  onClose: () => void;
}

function Row({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail: string;
}): JSX.Element {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-slate-100 py-3 last:border-0">
      <div className="min-w-0">
        <div className="text-sm font-medium text-slate-800">{label}</div>
        <div className="mt-0.5 text-xs leading-relaxed text-slate-500">{detail}</div>
      </div>
      <div className="shrink-0 text-sm font-medium text-slate-600">{value}</div>
    </div>
  );
}

export default function FirstRun({
  user,
  profile,
  mailboxAvailable,
  mailboxConsented,
  blocksAvailable,
  onClose,
}: FirstRunProps): JSX.Element {
  const [step, setStep] = useState(0);

  const steps = [
    {
      title: `Welcome, ${user.display_name.split(" ")[0] ?? user.display_name}`,
      body: (
        <>
          <p className="text-sm leading-relaxed text-slate-700">
            Seeker searches job boards every night, scores what it finds against your own record of
            your experience, and drafts the resume and cover letter for the ones worth applying
            for.
          </p>
          <p className="mt-3 text-sm leading-relaxed text-slate-700">
            It can only say things your record already contains. It cannot invent a job, round a
            number up, or put coursework under a heading that reads as employment — which is what
            makes what it writes safe to send, and why the first job is writing that record down.
          </p>
          {blocksAvailable === 0 && (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Right now your record is a blank form. Until you fill it in, the board will find jobs
              and have nothing true to say about you for any of them.
            </p>
          )}
          {blocksAvailable !== null && blocksAvailable > 0 && (
            <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              Your record already has {blocksAvailable}{" "}
              {blocksAvailable === 1 ? "entry" : "entries"} in it, so the board has something true
              to say about you. Everything below is still worth a look.
            </p>
          )}
        </>
      ),
    },
    {
      title: "What is switched on",
      body: (
        <>
          <p className="text-sm leading-relaxed text-slate-700">
            These are the settings you already have. Nothing here needs changing today — it is
            here so that none of it is a surprise later.
          </p>
          <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3">
            <Row
              label="Applying for you"
              value="Off"
              detail="Nothing is ever sent without you. Turning it on takes a typed confirmation, and every setting in it can only stop an application, never cause one."
            />
            <Row
              label="Reading your application mail"
              value={
                !mailboxAvailable ? "Not available here" : mailboxConsented ? "You agreed" : "Off"
              }
              detail={
                !mailboxAvailable
                  ? "This install has no mailbox connection set up, so nothing can be read."
                  : mailboxConsented
                    ? "Only messages about applications you sent. You can withdraw this at any time in Profile."
                    : "You did not agree at signup, so no mailbox of yours is read. You can turn it on in Profile."
              }
            />
            <Row
              label="Who can see your record"
              value="You"
              detail="Only your account. An administrator can open your dashboard read-only for an hour to help, which shows you a banner the whole time and is written to the log."
            />
            <Row
              label="Your documents"
              value="Yours"
              detail="Nothing is sold or shared. You can download everything Seeker holds about you as one file, whenever you like, without asking."
            />
          </div>
          <p className="mt-3 text-xs text-slate-500">
            All of it is on the Profile and Settings pages, and the{" "}
            <a href={hrefFor({ name: "privacy" })} className="text-brand-700 hover:underline">
              privacy notice
            </a>{" "}
            says the same things at length.
          </p>
        </>
      ),
    },
    {
      title: "Three things, in order",
      body: (
        <>
          <ol className="space-y-3 text-sm leading-relaxed text-slate-700">
            <li className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-semibold text-brand-700">
                1
              </span>
              <span>
                <strong className="font-semibold">Write down what you have done.</strong> Setup
                walks through it a piece at a time and says what each gap does to a document. It
                is the long one, and everything else depends on it.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-semibold text-brand-700">
                2
              </span>
              <span>
                <strong className="font-semibold">Say what you are looking for.</strong> Job
                titles and a city, on Profile. If you have two disciplines, you can search for
                both and the board will say which one found each role.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-semibold text-brand-700">
                3
              </span>
              <span>
                <strong className="font-semibold">Connect an AI.</strong> Scoring a job and
                writing a letter need one. You can point your own Claude at Seeker, or add an API
                key — both are on the AI page.
              </span>
            </li>
          </ol>
          <p className="mt-4 text-xs text-slate-500">
            The number beside Setup in the sidebar counts what is still outstanding. When it is
            gone, you are done.
          </p>
        </>
      ),
    },
  ];

  const current = steps[step];
  const last = step === steps.length - 1;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="border-b border-slate-100 px-6 py-4">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900">{current?.title}</h2>
          <div className="mt-2 flex gap-1.5">
            {steps.map((s, i) => (
              <span
                key={s.title}
                className={`h-1 flex-1 rounded-full ${i <= step ? "bg-brand-500" : "bg-slate-200"}`}
              />
            ))}
          </div>
        </div>

        <div className="px-6 py-5">{current?.body}</div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-6 py-4">
          {/* Always available, on every step. A greeting somebody cannot leave
              is a wall, and the whole complaint this exists to answer was that
              the product got in the way. */}
          <button
            type="button"
            onClick={onClose}
            className="text-sm font-medium text-slate-500 hover:text-slate-600"
          >
            Skip
          </button>
          <div className="flex gap-2">
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep(step - 1)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Back
              </button>
            )}
            {last ? (
              <a
                href={hrefFor({ name: "setup", profile: profile ?? undefined })}
                onClick={onClose}
                className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
              >
                Start with Setup
              </a>
            ) : (
              <button
                type="button"
                onClick={() => setStep(step + 1)}
                className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
              >
                Next
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
