// The warning that Seeker does not know enough about somebody yet.
//
// Shown on every screen where somebody might press a button that spends the
// AI on them, for as long as it is true, and not dismissible: it is computed
// from the record (server/src/completeness.ts), and the only way to make it go
// away is to add to the record. A banner that could be closed while still
// true would be closed once and never read again, and the documents behind it
// would go on being thin.
//
// It asks for as much as somebody has, in any form they have it in -- a PDF,
// a Word file, a Google Drive link, or just typing -- because the cost of
// asking is one more upload and the cost of not asking is a resume with every
// sentence true and none of them the person. It is also honest about what
// happens next: documents are read into draft entries that the person checks,
// and only what they add is ever used. A banner that went quiet on upload
// would teach people the upload was the whole job.

import { useEffect, useState } from "react";
import { fetchCompleteness, type Completeness } from "../api";
import { hrefFor } from "../router";
import { Why } from "../ui";

export interface ProfileInfoBannerProps {
  profile: string;
  /** Hide the "go to your profile" link, on the page that link goes to. */
  onProfilePage?: boolean;
}

export default function ProfileInfoBanner({ profile, onProfilePage = false }: ProfileInfoBannerProps): JSX.Element | null {
  const [report, setReport] = useState<Completeness | null>(null);

  useEffect(() => {
    let live = true;
    setReport(null);
    fetchCompleteness(profile)
      .then((r) => {
        if (live) setReport(r);
      })
      .catch(() => {
        // No banner rather than a wrong one. A failed read says nothing about
        // the profile, and a warning drawn from nothing is a false alarm.
        if (live) setReport(null);
      });
    return () => {
      live = false;
    };
  }, [profile]);

  if (report === null || report.level === "good") return null;

  const empty = report.level === "empty";
  const tone = empty ? "border-red-200 bg-red-50 text-red-950" : "border-amber-200 bg-amber-50 text-amber-950";

  return (
    <div role="status" className={`rounded-lg border px-4 py-3 text-sm ${tone}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="font-semibold">{report.headline}</p>
          {report.missing.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {report.missing.slice(0, 5).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {!onProfilePage && (
            <a href={hrefFor({ name: "profile", profile })} className="font-semibold underline">
              Add information and documents
            </a>
          )}
          <span className="text-xs">
            {report.counts.entries_ready} entr{report.counts.entries_ready === 1 ? "y" : "ies"} ready,{" "}
            {report.counts.uploads} document{report.counts.uploads === 1 ? "" : "s"} uploaded
          </span>
        </div>
      </div>
      <Why label="What to add" className="mt-2">
        <p>
          The AI can only write about what is recorded in your profile, so give it as much as you can: your resume,
          transcripts, reference letters, awards, a LinkedIn profile saved as a PDF, project or portfolio write-ups.
          PDF, Word (.docx), a Google Drive or Google Docs link shared as <em>Anyone with the link can view</em>, or
          simply type it out.
        </p>
        <p>Each document is read into draft entries you check. Only what you add to your record is ever used, so a document on its own is not enough.</p>
      </Why>
    </div>
  );
}
