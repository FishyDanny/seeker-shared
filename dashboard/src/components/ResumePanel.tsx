// Which resume is attached to a role, how to take it, and how to change it.
//
// Since the tailoring threshold landed, a role can be in three states and the UI
// has to tell them apart honestly:
//
//   tailored  a bespoke resume written for this specific ad
//   variant   a pre-written resume the operator attached
//   none      below the threshold, nothing written: the normal state for most
//
// Labelling a variant "Tailored resume" would be a claim the file cannot support,
// which is the same class of mistake the Source of Truth guardrails exist to
// prevent, one layer up.
//
// The download leads (14 October 2026): this sits at the top of a role's page,
// and taking the document is what somebody opens the page to do. Changing it is
// a disclosure under that.

import { useEffect, useState } from "react";
import { fetchVariants, resumeUrl, setResumeVariant } from "../api";
import type { JobDetail, ResumeSource, VariantSummary } from "../types";
import { Badge, Icon, buttonClass, fieldClass } from "../ui";

interface ResumePanelProps {
  profile: string;
  jobId: string;
  resumePath: string;
  resumeReady: boolean;
  resumeSource: ResumeSource;
  fitnessScore: number;
  /** Name of the attached variant, when there is one. */
  attachedVariant: string | undefined;
  tailorThreshold: number;
  /** What the downloaded file is called. */
  fileName?: string;
  onChanged: (detail: JobDetail) => void;
}

function describe(source: ResumeSource, score: number, threshold: number): string {
  if (source === "tailored") return "Written for this ad, from your profile.";
  if (source === "variant") return "A pre-written variant you attached. It was not written for this ad.";
  return `Scored ${score}, under the tailoring threshold of ${threshold}, so no resume was written for it. Attach a variant to apply.`;
}

export default function ResumePanel({
  profile,
  jobId,
  resumePath,
  resumeReady,
  resumeSource,
  fitnessScore,
  attachedVariant,
  tailorThreshold,
  fileName,
  onChanged,
}: ResumePanelProps) {
  const [variants, setVariants] = useState<VariantSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped on every attach so the PDF link cannot serve a cached previous resume.
  const [version, setVersion] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetchVariants(profile)
      .then((next) => {
        if (!cancelled) setVariants(next);
      })
      .catch(() => {
        // A profile with no variants directory is a normal state, not an error
        // worth showing: the picker simply has nothing to offer.
        if (!cancelled) setVariants([]);
      });
    return () => {
      cancelled = true;
    };
  }, [profile]);

  const change = async (variant: string | null): Promise<void> => {
    setBusy(true);
    try {
      onChanged(await setResumeVariant(profile, jobId, variant));
      setVersion(String(Date.now()));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "variant_change_failed");
    } finally {
      setBusy(false);
    }
  };

  const href = `${resumeUrl(profile, resumePath)}${version === "" ? "" : `&v=${version}`}`;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold text-slate-950">Resume</h3>
        {resumeSource === "tailored" ? (
          <Badge tone="accent">Tailored</Badge>
        ) : resumeSource === "variant" ? (
          <Badge tone="neutral">Variant{attachedVariant !== undefined ? `: ${attachedVariant}` : ""}</Badge>
        ) : (
          <Badge tone="neutral">Not written</Badge>
        )}
      </div>
      <p className="mt-1 text-sm text-slate-700">{describe(resumeSource, fitnessScore, tailorThreshold)}</p>

      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700">
          {error === "render_failed"
            ? "The variant was copied but its PDF could not be made, so it has not been attached. The server log has the detail."
            : "That change did not save. Try again; if it keeps failing, reload the page."}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {resumeReady ? (
          <>
            <a href={href} download={fileName ?? true} className={buttonClass("primary")}>
              <Icon name="download" />
              Download PDF
            </a>
            <a href={href} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
              Open
              <Icon name="external" size={14} />
            </a>
          </>
        ) : (
          <span className="rounded border border-dashed border-slate-300 px-3 py-2 text-sm text-slate-600">No resume attached</span>
        )}
      </div>

      <details className="group mt-4 border-t border-slate-200 pt-3">
        <summary className="inline-flex items-center gap-1 rounded-sm text-sm font-semibold text-brand-700 hover:text-brand-800">
          {resumeSource === "none" ? "Attach a variant" : "Change the resume"}
          <Icon name="chevronDown" size={14} className="transition-transform group-open:rotate-180" />
        </summary>
        <div className="mt-3 space-y-2">
          {variants.length === 0 ? (
            <p className="text-sm text-slate-600">
              No variants exist for this profile. Add one as a .txt under <code>profiles/&lt;slug&gt;/resume-variants/</code>.
            </p>
          ) : (
            <label className="block">
              <span className="block text-sm font-semibold text-slate-900">Pre-written variant</span>
              <select
                className={`${fieldClass} mt-1.5 sm:max-w-md`}
                value={attachedVariant ?? ""}
                disabled={busy}
                onChange={(e) => void change(e.target.value === "" ? null : e.target.value)}
              >
                <option value="">{resumeSource === "variant" ? "None (remove this resume)" : "None"}</option>
                {variants.map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.name}
                    {v.headline === "" ? "" : `: ${v.headline}`}
                  </option>
                ))}
              </select>
            </label>
          )}
          {resumeSource === "tailored" && variants.length > 0 && (
            <p className="text-sm text-amber-900">
              Attaching a variant replaces the tailored resume for this role, and nothing can bring it back without
              scoring again. The evaluation and talking points are untouched.
            </p>
          )}
          {resumeSource === "variant" && (
            <p className="text-sm text-slate-600">Choosing None removes this resume. The variant itself is untouched.</p>
          )}
        </div>
      </details>
    </div>
  );
}
