// Pipeline step 2 — deterministic relevance pre-filter, writes sync/<slug>/queue.json.
//
// Rules, not a model. This step used to call a local Ollama model to classify each
// ad's discipline, and that was never worth what it cost: the model rejected roles
// on employer industry no matter how the prompt was worded, so a title allowlist
// was added to override it, and the last run rejected 0 of 122 ads because Ollama
// was not running at all and every call failed open. A regex the operator can read
// and tune beats a model whose only reliable contribution was being overridden.
//
// The judgement layer is the scoring step, which is Claude reading the whole ad
// against the Source of Truth. This step exists purely to stop that pass spending
// itself on architecture and childcare listings the board hands back.
//
// Fails open. An ad this cannot read is queued rather than dropped: a wasted
// evaluation costs a little, a silently discarded role the operator would have
// wanted costs her the application. Every rejection is recorded in `verdicts` with
// its reason, so a filter that is culling too hard is visible rather than silent.

import { readFile, readdir, writeFile, mkdir, access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadProfile, tracksOf, type SearchConfig, type TrackConfig } from "./profile.js";
import type { Queue, RawAd } from "./types.js";
import { maxHourlyPay } from "./pay.js";
import { SENIOR_TITLE } from "./scoring/resume.js";
import { detectRestriction, graduationStatus, isStudentOnly } from "./restricted.js";

/** Named so a verdict reads the same way it did under the old classifier. */
// `not_open_to_you`: the ad confines the role to current students and USER.md
// records a graduation that has passed (restricted.ts). Rejected here so the role
// is never scored or written for; identity restrictions are not, and still reach
// the board with their badge, as they always have.
const DISQUALIFIERS = ["none", "wrong_discipline", "wrong_seniority", "below_pay_floor", "not_open_to_you"] as const;

type Disqualifier = (typeof DISQUALIFIERS)[number];

/**
 * Titles that sit above every profile this pipeline serves.
 *
 * Guardrail 6 forbids targeting a role more senior than the Source of Truth
 * supports, so an executive title is not a low score to record — it is an ad the
 * operator should not be applying for at all. `\bdirector\b` catches Art and
 * Creative Director too, which is deliberate: those are department-lead roles in
 * industry whatever they mean inside a student society.
 */
const EXECUTIVE =
  /\b(head\s+of|chief\b|c[eoft]o\b|cmo\b|vice\s+president|vp\b|general\s+manager|director)\b/i;

/**
 * The title allowlist lives in each profile's search.json rather than here,
 * because the disciplines do not overlap: a marketing allowlist would veto nothing
 * in a software search. It states, as one regex, both the function words that put
 * an ad in scope and the neighbouring fields that must never be.
 *
 * Compiled once per run rather than once per ad. It was `new RegExp(...)` inside
 * `classify`, which is a recompile for every advertisement; with several tracks
 * that becomes tracks x ads and there is no reason for any of it.
 */
function compile(tracks: TrackConfig[]): Array<{ track: TrackConfig; pattern: RegExp }> {
  return tracks.map((track) => ({ track, pattern: new RegExp(track.titleAllowlist, "i") }));
}

interface Verdict {
  in_scope: boolean;
  disqualifier: Disqualifier;
  reason: string;
  /**
   * Which track claimed it, or null for a rejection.
   *
   * Recorded because the board shows it and because a track that claims nothing
   * for a fortnight is a keyword list that needs widening -- and without this,
   * that is indistinguishable from a field with no vacancies in it.
   */
  track: string | null;
}

/**
 * In scope for ANY track puts it in scope.
 *
 * Any rather than all, which is the whole point: an actuarial role is not a
 * failure of the software track, and requiring every track to agree would mean
 * adding a second discipline empties the board rather than widening it.
 *
 * The first match wins the label, so **declaration order is a decision**.
 *
 * Ties where both answers are true cost nothing -- "data analyst" genuinely
 * belongs to an analytics track and a finance one, and scoring the overlap would
 * be a judgement this step deliberately does not make.
 *
 * Ties where one answer is WRONG are not the same thing, and they come from
 * generic words. A software allowlist carries `graduate`, `intern` and `trainee`
 * because that is how graduate software roles are found, so it matches "Graduate
 * Actuary" -- and declared first, it would badge an actuarial graduate role as
 * software. **Declare the more specific track first**: the one whose words name
 * only its own discipline, with no seniority words in it. Everything the
 * specific list does not claim falls through to the general one, which is the
 * behaviour wanted in both directions.
 */
function classify(
  compiled: Array<{ track: TrackConfig; pattern: RegExp }>,
  ad: RawAd,
  minHourlyPay?: number,
  rejectSenior?: boolean,
): Verdict {
  const title = ad.job_title ?? "";

  if (rejectSenior === true && SENIOR_TITLE.test(title)) {
    return {
      in_scope: false,
      disqualifier: "wrong_seniority",
      reason: `title "${title}" names a senior or lead level, which this profile skips`,
      track: null,
    };
  }

  // The operator's pay floor. Only a stated figure that tops out at or below it
  // rejects; an ad that states no pay, or states it unreadably, stays in. See pay.ts.
  if (minHourlyPay !== undefined) {
    const pay = maxHourlyPay(ad.salary_range);
    if (pay !== null && pay <= minHourlyPay) {
      return {
        in_scope: false,
        disqualifier: "below_pay_floor",
        reason: `stated pay "${ad.salary_range ?? ""}" reaches about ${pay.toFixed(2)} an hour, not more than the ${minHourlyPay} floor`,
        track: null,
      };
    }
  }

  if (EXECUTIVE.test(title)) {
    return {
      in_scope: false,
      disqualifier: "wrong_seniority",
      reason: `title "${title}" names an executive or department-lead role`,
      track: null,
    };
  }

  const hit = compiled.find((c) => c.pattern.test(title));
  if (hit === undefined) {
    const names = compiled.map((c) => c.track.label).join(" or ");
    return {
      in_scope: false,
      disqualifier: "wrong_discipline",
      reason: `title "${title}" does not name a function in ${names}`,
      track: null,
    };
  }

  return { in_scope: true, disqualifier: "none", reason: "", track: hit.track.id };
}

async function alreadyEvaluated(jobsDir: string, id: string): Promise<boolean> {
  try {
    await access(join(jobsDir, `${id}.json`));
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  await mkdir(dirname(profile.queueFile), { recursive: true });

  let files: string[];
  try {
    files = (await readdir(profile.rawDir)).filter((f) => f.endsWith(".json"));
  } catch {
    files = [];
  }

  const person = graduationStatus(await readFile(profile.sotPath, "utf8").catch(() => ""));
  let notOpen = 0;
  const tracks = tracksOf(profile.search as SearchConfig);
  const compiled = compile(tracks);
  console.log(
    `prefilter [${profile.slug}]: ${tracks.length} track(s) — ` +
      tracks.map((t) => `${t.id} (${t.label})`).join(", "),
  );

  const queue: Queue = {
    generated_at: new Date().toISOString(),
    filter: "title rules",
    pass: [],
    reject: [],
    errors: [],
    verdicts: [],
  };

  for (const file of files) {
    const id = file.slice(0, -5);
    if (await alreadyEvaluated(profile.jobsDir, id)) continue;

    let ad: RawAd;
    try {
      ad = JSON.parse(await readFile(join(profile.rawDir, file), "utf8")) as RawAd;
    } catch (err: unknown) {
      queue.errors.push(`${id}: unreadable (${String(err)})`);
      queue.pass.push(id);
      queue.verdicts.push({
        id,
        in_scope: true,
        disqualifier: "none",
        reason: "raw ad unreadable, failing open",
        // No track, because nothing read the title. Null rather than the first
        // track's id: an ad attributed to a track nothing checked it against is
        // a wrong label, and a missing one is visibly missing.
        track: null,
      });
      continue;
    }

    // A role a person pasted is one they chose: passed whatever its title, and
    // marked, so the work list puts it first for the scorer (ruling D2, 22
    // October 2026; work-list.ts). Before, a pasted title these rules rejected
    // reached no scorer, and on a host whose session scores, its page waited
    // for a sitting that would never see it.
    if (ad.source === "pasted") {
      queue.verdicts.push({
        id,
        in_scope: true,
        disqualifier: "none",
        reason: "pasted in by a person: the title rules do not judge a role somebody chose",
        track: null,
        pasted: true,
      });
      queue.pass.push(id);
      console.log(`pass   ${id} (pasted)`);
      continue;
    }

    let verdict = classify(compiled, ad, profile.search.prefilter.minHourlyPay, profile.search.prefilter.rejectSeniorTitles);
    if (verdict.in_scope) {
      const restriction = detectRestriction(ad.body ?? "", person);
      if (restriction !== null && isStudentOnly(restriction)) {
        notOpen += 1;
        verdict = {
          in_scope: false,
          disqualifier: "not_open_to_you",
          reason: `for current students, and ${person.line || "USER.md"} says the degree is finished: "${restriction.evidence}"`,
          track: null,
        };
      }
    }
    queue.verdicts.push({
      id,
      in_scope: verdict.in_scope,
      disqualifier: verdict.disqualifier,
      reason: verdict.reason,
      track: verdict.track,
    });
    if (verdict.in_scope) {
      queue.pass.push(id);
      console.log(`pass   ${id}`);
    } else {
      queue.reject.push(id);
      console.log(`reject ${id} [${verdict.disqualifier}] — ${verdict.reason}`);
    }
  }

  await writeFile(profile.queueFile, JSON.stringify(queue, null, 2), "utf8");
  console.log(
    `prefilter [${profile.slug}]: ${queue.pass.length} queued, ` +
      `${queue.reject.length} rejected, ${queue.errors.length} errors`,
  );
  // Counted out loud, including the zero, and said when it checked nothing.
  console.log(
    person.graduated === true
      ? `  ${notOpen} rejected as for current students only (compared against: ${person.line})`
      : "  student-only check skipped: USER.md records no graduation that has passed",
  );

  // Per track, including the zeroes, and the zeroes are the point.
  //
  // A track that claimed nothing is either a keyword list that needs widening or
  // a board that was never asked for those roles, and both look exactly like a
  // quiet fortnight in that field. docs/checks.md: print the denominator.
  for (const track of tracks) {
    const claimed = queue.verdicts.filter((v) => v.track === track.id).length;
    console.log(
      `  ${track.id}: ${claimed} in scope` +
        (claimed === 0
          ? "  <- nothing at all. Widen the keywords, or check this track is asking a board for anything."
          : ""),
    );
  }
}

main().catch((err: unknown) => {
  console.error("prefilter failed:", err);
  process.exit(1);
});
