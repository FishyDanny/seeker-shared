// What Glassdoor's job alerts said about this role's employer, under the
// employer's name on the role page.
//
// Quoted, never restated: the rating and the pay are shown exactly as the alert
// printed them, beside the name the alert used and the alert's date, so it
// reads as Glassdoor's words on that day rather than as Seeker's judgement.
// Nothing else on the page, and nothing Seeker writes or scores, uses either;
// server/src/employer-ratings.ts records why.
//
// Nothing is drawn when nothing matched or no alert has been read, because the
// absence of a Glassdoor rating says nothing about a role. A record the server
// could not read is said, so it is not mistaken for that absence.

import { useEffect, useState } from "react";
import { fetchEmployerRating } from "../api";
import type { EmployerRating as EmployerRatingView } from "../types";
import { Why } from "../ui";

/** "2026-10-19" as "19 October 2026", read as a calendar day rather than a UTC instant. */
function formatDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
}

export default function EmployerRating({ profile, jobId }: { profile: string; jobId: string }) {
  const [view, setView] = useState<EmployerRatingView | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setView(null);
    setFailed(false);
    fetchEmployerRating(profile, jobId)
      .then((v) => {
        if (live) setView(v);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [profile, jobId]);

  if (failed) {
    return <p className="mt-1 text-sm text-slate-600">Glassdoor ratings could not be read just now.</p>;
  }
  if (view === null || view.state !== "found") return null;

  return (
    <div className="mt-1 text-sm text-slate-700">
      {view.rating && (
        <p>
          <span className="font-semibold text-slate-900">{view.rating.text}</span> on Glassdoor
          <span className="text-slate-600">
            {" "}
            &middot; &ldquo;{view.rating.company}&rdquo; in a Glassdoor job alert, {formatDay(view.rating.date)}
          </span>
        </p>
      )}
      {view.pay && (
        <p className="mt-0.5">
          <span className="font-semibold text-slate-900">{view.pay.text}</span>
          <span className="text-slate-600">
            {" "}
            &middot; pay listed for &ldquo;{view.pay.title}&rdquo; in a Glassdoor job alert, {formatDay(view.pay.date)}
          </span>
        </p>
      )}
      <Why className="mt-1" label="Where this comes from">
        <p>
          Read from the Glassdoor job alerts in your own mailbox, never from Glassdoor&rsquo;s website, and shown
          exactly as the alert printed it. A rating is matched to this role only when the employer&rsquo;s name is the
          same; pay only when the alert listed a role with this title.
        </p>
        <p>
          &ldquo;Glassdoor est.&rdquo; is Glassdoor&rsquo;s guess, not what the employer advertised. Seeker does not
          score this role, write a document or answer a form from either figure.
        </p>
      </Why>
    </div>
  );
}
