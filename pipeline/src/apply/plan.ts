// Assemble the answer bank and a role's published form into a fill plan.
//
// A plan is the artefact the operator reviews and authorises. It is a pipeline
// artefact and may be regenerated at any time, exactly like a contacts report or
// a generated cover letter: the operator's authorisation lives in a separate
// dashboard-owned file and is keyed to the plan's hash, so regenerating never
// destroys their decision and a plan that changed cannot inherit a decision made
// about different content.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { deriveAnswerBank, isOperatorAnswerKey } from "./answers.js";
import { locateForm, readGreenhouseForm, readLeverForm } from "./fields.js";
import { locateSeekJob } from "./fields.js";
import { readSeekForm } from "./seek-form.js";
import { matchField } from "./match.js";
import type { BrowserContext } from "playwright";
import type {
  ApplyAnswer,
  ApplyAnswerBank,
  ApplyAnswerKey,
  ApplyPlan,
  PlannedField,
  WrittenMotivation,
} from "./types.js";

/**
 * Merge the operator's typed answers over the derived ones.
 *
 * The merge is deliberately one-directional and narrow: an operator answer may
 * only land on a key whose field spec marks it operator-suppliable. A typed
 * value can never overwrite something read from USER.md, because that would make
 * the dashboard a second Source of Truth for work rights or availability and the
 * one edited last would silently win. `isOperatorAnswerKey` is the whole gate,
 * and it is enforced here as well as at the endpoint so a hand-edited answers
 * file cannot get past it either.
 */
export function mergeOperatorAnswers(
  bank: ApplyAnswerBank,
  operator: Record<string, { value: string; updated_at?: string }>,
): ApplyAnswerBank {
  const answers = bank.answers.map((answer): ApplyAnswer => {
    if (!isOperatorAnswerKey(answer.key)) return answer;
    const supplied = operator[answer.key];
    if (!supplied || supplied.value.trim() === "") return answer;
    return {
      ...answer,
      state: "answered",
      value: supplied.value.trim(),
      source: "operator",
      updated_at: supplied.updated_at,
    };
  });
  return { ...bank, answers };
}

/** Read the dashboard-owned answers file. Never written from the pipeline. */
export async function readOperatorAnswers(
  file: string,
): Promise<Record<string, { value: string; updated_at?: string }>> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, { value: string; updated_at?: string }> = {};
    for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isOperatorAnswerKey(key)) continue;
      if (!raw || typeof raw !== "object") continue;
      const record = raw as Record<string, unknown>;
      if (typeof record.value !== "string") continue;
      out[key] = {
        value: record.value,
        updated_at: typeof record.updated_at === "string" ? record.updated_at : undefined,
      };
    }
    return out;
  } catch {
    // Nothing typed in yet is the normal state on a fresh profile.
    return {};
  }
}

/**
 * Hash of everything the operator would have read before authorising.
 *
 * Covers the questions, the values, and which fields were unresolved. It
 * deliberately does not cover the timestamp, so regenerating an unchanged plan
 * leaves an authorisation valid — a plan that is byte-identical apart from when
 * it was built is the same plan, and invalidating on that would train the
 * operator to re-authorise without reading.
 */
export function hashPlan(fields: PlannedField[], formUrl: string): string {
  const canonical = JSON.stringify({
    form_url: formUrl,
    fields: fields.map((f) => ({
      q: f.question,
      id: f.field_id ?? "",
      t: f.input_type,
      r: f.required,
      v: f.value ?? "",
      b: f.blocked_by ?? "",
      // The choices on offer, not only the one chosen.
      //
      // Without this, a form whose option list changed underneath a stored
      // answer hashed the same and the authorisation stayed valid. The value is
      // a label, and a label that is no longer on the list is a field the driver
      // cannot set -- so the operator's decision would have been carried across
      // to a question whose available answers had changed since they read it.
      // That is precisely what "a plan that changed cannot inherit a decision
      // made about different content" is about.
      //
      // Sorted, because the order options come back in is not part of what
      // somebody agreed to, and an employer's form reshuffling a dropdown should
      // not invalidate an authorisation.
      o: (f.options ?? []).slice().sort().join("|"),
    })),
  });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

export interface BuildPlanInput {
  slug: string;
  jobId: string;
  /** The ad's URL, from which the form is located. */
  url: string;
  sotPath: string;
  /** sync/<slug>/apply-answers.json — dashboard-owned, read-only here. */
  answersFile: string;
  /**
   * A signed-in SEEK browser context, when one is available.
   *
   * Required for any SEEK role and useless for anything else. Passed in rather
   * than opened here so one context serves a whole batch: launching a browser
   * per role would dominate the runtime and hammer the board.
   */
  seekContext?: BrowserContext;
  /**
   * The Greenhouse board slug, where the caller already knows it.
   *
   * Only used for URLs that carry the job id in a `gh_jid` parameter on the
   * employer's own domain, where the slug is not in the URL to be read. Passed
   * in from the employers.json entry the role came from rather than guessed, so
   * an unknown employer produces no plan instead of a plan against some other
   * company's board.
   */
  greenhouseSlug?: string;
  /** The ad's `salary_range`, which a salary question may answer from. See match.ts. */
  advertisedSalary?: string;
  /** The ad's `location`; a work-rights question on a role abroad is held. See match.ts. */
  adLocation?: string;
  /**
   * A "why do you want this role" answer landed through
   * land/form-answers.ts. Applied only when the form read is SEEK Quick Apply
   * (`seek-dom`): on any other board that question stays with the person
   * whatever is handed in here. Only the autopilot hands one in, and only
   * under a consent that covers it (Danny, 18 October 2026: "only for quick
   * apply stuff").
   */
  writtenMotivation?: WrittenMotivation;
}

/**
 * Match every field of a form read from `source` against the bank.
 *
 * The one place the source decides what a field may be answered from: a
 * written motivation answer reaches the matcher for a `seek-dom` read and for
 * nothing else.
 */
export function resolveFields(
  fields: PlannedField[],
  bank: ApplyAnswerBank,
  source: ApplyPlan["source"],
  input: Pick<BuildPlanInput, "advertisedSalary" | "writtenMotivation" | "adLocation">,
): PlannedField[] {
  const lookup = new Map<ApplyAnswerKey, ApplyAnswer>();
  for (const answer of bank.answers) lookup.set(answer.key, answer);
  const writtenMotivation = source === "seek-dom" ? input.writtenMotivation : undefined;
  return fields.map((field) =>
    matchField(field, lookup, bank.domains, {
      advertisedSalary: input.advertisedSalary,
      ...(input.adLocation === undefined ? {} : { roleLocation: input.adLocation }),
      ...(writtenMotivation === undefined ? {} : { writtenMotivation }),
    }),
  );
}

export interface BuildPlanResult {
  plan: ApplyPlan | null;
  bank: ApplyAnswerBank;
  /** Why there is no plan, in the operator's terms. Always set when plan is null. */
  note?: string;
  /**
   * Voluntary self-identification questions left to the operator, or null when
   * the board did not publish that part of its payload. See GreenhouseForm.
   */
  demographic_questions: number | null;
  /**
   * Set when a SEEK read found no form for a reason that is a fact about the
   * ad rather than about this read: `closed` when SEEK says the ad is no longer
   * advertised, `elsewhere` when the apply flow left SEEK for the employer's own
   * site. Absent for a read that simply failed, which may be the session and
   * must not be remembered as the ad (16 October 2026).
   */
  no_form?: "closed" | "elsewhere";
}

/**
 * Whether a SEEK read with no document chooser was a fact about the ad.
 *
 * Measured over the autopilot's runs of 12 to 16 October 2026: of 162 such
 * reads, 106 had landed on the employer's own page ("APPLY FOR THIS JOB",
 * ActionHRM, a careers site), 34 were SEEK's own external-apply hand-off and 16
 * said the ad was no longer advertised. 85 of the 103 roles were read again in
 * a later run, Karbon's 26 times, each read behind a 90-300 second pause.
 */
export function noFormKind(steps: Array<{ url: string; heading: string }>, stoppedBecause: string): "closed" | "elsewhere" | undefined {
  if (steps.some((s) => /no longer advertised|expired/i.test(s.heading))) return "closed";
  // A sign-in page is the session, not the ad, wherever it is hosted.
  const offSeek = steps.some((s) => {
    try {
      const url = new URL(s.url);
      return !/(^|\.)seek\.com(\.au)?$/i.test(url.hostname) && !/login|oauth|signin|sign-in|auth|sso/i.test(s.url);
    } catch {
      return false;
    }
  });
  if (offSeek || /external-apply hand-off/i.test(stoppedBecause)) return "elsewhere";
  return undefined;
}

/**
 * Build the plan for one role.
 *
 * Returns a null plan rather than throwing when the form is not readable, and
 * says which of the two reasons applies. "This board does not publish its form"
 * and "this board publishes it but the request failed" look the same to an
 * operator staring at an empty panel, and only the second is worth retrying.
 */
export async function buildPlan(input: BuildPlanInput): Promise<BuildPlanResult> {
  const derived = await deriveAnswerBank(input.slug, input.sotPath);
  const bank = mergeOperatorAnswers(derived, await readOperatorAnswers(input.answersFile));

  let fields: PlannedField[];
  let demographic_questions: number | null = null;
  let source: ApplyPlan["source"];

  const location = locateForm(input.url, input.greenhouseSlug);
  const seekJobId = locateSeekJob(input.url);

  if (location) {
    // `ats-api` for Greenhouse, whose form is published as JSON, and
    // `ats-page` for Lever, whose form is server-rendered HTML read as text.
    // Recorded apart because they are different strengths of contract: a
    // renamed attribute costs Lever a field, and the plan then blocks on it
    // rather than submitting something half-filled.
    source = location.provider === "lever" ? "ats-page" : "ats-api";
    try {
      const form =
        location.provider === "lever"
          ? await readLeverForm(location)
          : await readGreenhouseForm(location);
      fields = form.fields;
      demographic_questions = form.demographic_questions;
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        plan: null,
        bank,
        demographic_questions: null,
        note:
          `${location.provider === "lever" ? "Lever" : "Greenhouse"} published a form for this ` +
          `role but it could not be read (${detail}). Worth retrying.`,
      };
    }
  } else if (seekJobId && input.seekContext) {
    // SEEK publishes nothing, so its questions are read out of the signed-in
    // apply wizard. The read is bounded and cannot submit — see seek-form.ts.
    source = "seek-dom";
    try {
      const form = await readSeekForm(input.seekContext, seekJobId);
      if (form.steps.length === 0) {
        return { plan: null, bank, demographic_questions: null, note: form.stoppedBecause };
      }
      // The wizard re-renders the same screen when Continue is refused, so the
      // same question can appear on two consecutive reads. Deduped on field id,
      // keeping the first, because a plan listing a question twice would ask the
      // operator to resolve it twice and hash differently on every rebuild.
      const seen = new Set<string>();
      fields = [];
      for (const field of form.fields) {
        const key = field.field_id ?? field.question;
        if (seen.has(key)) continue;
        seen.add(key);
        fields.push(field);
      }

      // A SEEK read that found no answerable control at all is a failed read, not
      // a form with nothing to fill in.
      //
      // Every real Quick Apply screen carries at least the document chooser. Zero
      // fields means the apply URL did not serve the wizard — and the case that
      // found this was an ad that had closed: SEEK redirects
      // `/job/<id>/apply` to `/job/<id>`, which renders "This job is no longer
      // advertised" and has no form on it.
      //
      // Returning a plan there is worse than returning nothing, because an empty
      // plan satisfies every completeness check vacuously. `assertAnswerable`
      // passes — there is no field without a value, since there is no field —
      // and an unattended run reads that as a form that filled perfectly. It
      // would then drive to the apply page having planned nothing, and SEEK
      // carries screening answers over from the previous application, so
      // "nothing to fill in" is not the same as "nothing filled in".
      // The test is the document chooser, which is what the paragraph above
      // actually argues and what the first version of this did not check.
      //
      // It counted **answerable** controls, meaning non-attachment ones, so the
      // very chooser it names as proof that the wizard was served was excluded
      // from the count. The consequence is not theoretical: a great many SEEK ads
      // ask no screening questions at all, and every one of them was refused as a
      // failed read. On 17 August 2026 five of six eligible candidates were
      // rejected this way, and the run reported "no answerable control" on
      // wizards that had been read perfectly.
      //
      // A closed or external ad still refuses, because it serves no chooser —
      // and by this point `dropClosedAds` has already confirmed a Quick Apply
      // control on the ad, so reaching here with no chooser means the read
      // genuinely failed.
      const documentControls = fields.filter((f) => f.input_type === "attachment");
      const answerable = fields.filter(
        (f) => f.input_type !== "attachment" && f.input_type !== "hidden",
      );
      if (documentControls.length === 0) {
        const kind = noFormKind(form.steps, form.stoppedBecause);
        const closed = kind === "closed";
        return {
          plan: null,
          bank,
          demographic_questions: null,
          ...(kind === undefined ? {} : { no_form: kind }),
          note: closed
            ? "SEEK says this ad is no longer advertised, so there is no form to read."
            : `The SEEK apply flow served no document chooser across ${form.steps.length} ` +
              `screen(s) (${form.stoppedBecause}). Treating that as a failed read rather than ` +
              "as a form with nothing on it.",
        };
      }
      if (answerable.length === 0) {
        // Legitimate and common: documents only, no screening questions. Said out
        // loud because "planned nothing" and "there was nothing to plan" look
        // identical in a log, and only one of them is fine.
        console.log(
          `[plan] ${seekJobId}: the wizard asks no screening questions; documents only.`,
        );
      }
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        plan: null,
        bank,
        demographic_questions: null,
        note: `The SEEK apply flow could not be read (${detail}). The session may have expired — re-run --seek-login.`,
      };
    }
  } else if (seekJobId) {
    return {
      plan: null,
      bank,
      demographic_questions: null,
      note:
        "This is a SEEK role and SEEK publishes no application form, so reading it " +
        "needs a signed-in browser. Run `npm run apply -- --seek-login` once, then retry.",
    };
  } else {
    return {
      plan: null,
      bank,
      demographic_questions: null,
      note:
        "No readable application form. Of the boards this pipeline reads, only " +
        "Greenhouse publishes its form as data, and only SEEK Quick Apply can be " +
        "read from a signed-in session; everything else is filled in the browser.",
    };
  }

  const matched = resolveFields(fields, bank, source, input);
  // An attachment carries no value and is not a gap: the driver supplies the
  // rendered resume and letter the pipeline already produced.
  // Hidden fields are excluded alongside attachments. Greenhouse's location
  // widget geocodes `latitude` and `longitude` from whatever is typed into the
  // location box; they are required, they are not questions, and listing them as
  // gaps would put two permanently unanswerable rows on every Stripe plan.
  const unresolved = matched.filter(
    (f) => f.input_type !== "attachment" && f.input_type !== "hidden" && f.value === undefined,
  );

  const plan: ApplyPlan = {
    job_id: input.jobId,
    slug: input.slug,
    form_url: input.url,
    source,
    fields: matched,
    unresolved,
    generated_at: new Date().toISOString(),
  };
  return { plan, bank, demographic_questions };
}
