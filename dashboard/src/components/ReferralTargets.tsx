// Employers to ask somebody about, on the To do page (W14, workflow J4).
//
// An in-field role on the board at a company where a person in the operator's
// own LinkedIn export works, matched by the exact employer key. The page names
// the role that put the employer here and the people, by name and position.
//
// It composes nothing, and nothing may be added that does: no drafted message,
// no suggested wording, no copy button, and no mailto or LinkedIn link to a
// person. CLAUDE.md's network rule. The sentence under the heading describes
// what he does, in his own words; it is not text to send.

import { useEffect, useState } from "react";
import { fetchReferralTargets } from "../api";
import { useHref } from "../profile-context";
import type { ReferralTargetsView } from "../types";
import { Badge, Section, Skeleton } from "../ui";

export interface ReferralTargetsProps {
  profile: string;
}

/** How many employers show before "Show all". A week's three come from the top. */
const FIRST_ROWS = 8;

/** J4, step 3. Fixed, written once, and about what he does: never a message. */
const REFERRAL_HOW =
  "Three people a week, acquaintances before close friends, each written to in your own words, asking for advice about the team rather than for a job. Seeker writes to nobody.";

function seen(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "first seen on an unrecorded date";
  return `first seen ${new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}`;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

export default function ReferralTargets({ profile }: ReferralTargetsProps): JSX.Element {
  const linkTo = useHref();
  const [view, setView] = useState<ReferralTargetsView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let live = true;
    setView(null);
    setProblem(null);
    fetchReferralTargets(profile)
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

  const count = view?.state === "ready" && view.targets.length > 0 ? ` (${String(view.targets.length)})` : "";

  return (
    <Section title={`People you could ask${count}`} hint={view?.state === "ready" ? REFERRAL_HOW : undefined}>
      {problem !== null && (
        <p className="text-sm text-red-800">The list could not be built: {problem}. This is not an empty list.</p>
      )}
      {problem === null && view === null && <Skeleton className="h-16" />}
      {view?.state === "not_uploaded" && (
        <p className="text-sm text-slate-600">
          This list needs LinkedIn&rsquo;s Connections.csv.{" "}
          <a href={linkTo({ name: "launchpad" })} className="font-medium text-brand-600 hover:underline">
            Upload it on the launchpad
          </a>
          .
        </p>
      )}
      {view?.state === "ready" && view.targets.length === 0 && (
        <p className="text-sm text-slate-600">
          {view.in_field_employers === 0
            ? "No employer has a live in-field role on the board right now."
            : `${String(view.in_field_employers)} ${plural(view.in_field_employers, "employer has", "employers have")} live in-field roles, and nobody in your export lists ${plural(view.in_field_employers, "it", "any of them")}. Matches are exact employer names, so this stays empty rather than guessing.`}
        </p>
      )}
      {view?.state === "ready" && view.targets.length > 0 && (
        <>
          <ul className="divide-y divide-slate-100">
            {(showAll ? view.targets : view.targets.slice(0, FIRST_ROWS)).map((t) => (
              <li key={t.freshest.id} className="py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900">{t.employer}</p>
                  <Badge tone="neutral">
                    {String(t.roles)} {plural(t.roles, "role", "roles")}
                  </Badge>
                </div>
                <p className="mt-0.5 text-sm text-slate-600">
                  <a href={linkTo({ name: "job", id: t.freshest.id })} className="font-medium text-brand-600 hover:underline">
                    {t.freshest.title}
                  </a>
                  , {seen(t.freshest.first_seen)}
                </p>
                <ul className="mt-1 space-y-0.5">
                  {t.people.map((p) => (
                    <li key={`${p.name}|${p.position}`} className="text-sm text-slate-700">
                      <span className="font-medium text-slate-800">{p.name}</span>
                      {p.position !== "" ? `, ${p.position}` : ""}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          {view.targets.length > FIRST_ROWS && (
            <button
              type="button"
              className="mt-2 text-sm font-medium text-brand-600 underline"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? "Show fewer" : `Show all ${String(view.targets.length)}`}
            </button>
          )}
          {view.without_connection > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              {String(view.without_connection)} more {plural(view.without_connection, "employer has", "employers have")}{" "}
              live in-field roles and nobody in your export lists {plural(view.without_connection, "it", "them")}.
            </p>
          )}
        </>
      )}
    </Section>
  );
}
