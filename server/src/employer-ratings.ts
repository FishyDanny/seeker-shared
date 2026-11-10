// What Glassdoor's job alerts said about a role's employer, for the role page.
//
// `sync/<slug>/employer-ratings.json` is written by pipeline/src/employer-ratings.ts
// (step 9e) from the Glassdoor alert emails in the person's own mailbox: the
// star rating each card printed beside the employer, and the pay it printed for
// the listing, each kept as printed with the alert's date and subject.
//
// This module is its only reader on the server, and the role page is the only
// thing that asks. It is never put on the board's rows, never in `/api/jobs`,
// never in the apply bundle and never in anything a scorer, writer or form
// reads; pipeline/test/employer-ratings.test.ts fails if another module starts
// to read the file. A rating is Glassdoor's figure about a third party and pay
// marked "(Glassdoor est.)" is Glassdoor's guess about a listing; neither is a
// fact about the person or the ad.
//
// Matching is exact, and an uncertain match is no match, because a wrong rating
// on a role's page reads as Glassdoor's verdict on that employer:
//
//   - The rating needs the role's employer and the card's to have the same
//     ledger key (`companyKey`), and a key made only of generic words matches
//     nothing (`usableKey`, shared with network.ts). "RecordPoint Software USA
//     LLC" does not meet "RecordPoint"; nothing here guesses that it should.
//   - Pay is about one listing, not the employer, so it also needs the same
//     `titleKey`. Another role's pay at the same employer is never shown.
//
// The newest alert wins. A file that exists and will not parse is an error the
// route reports, not "no rating": silence there would read as Glassdoor having
// nothing to say.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { titleKey } from "./ledger-keys.js";
import { usableKey } from "./network.js";
import type { ProfileDirs } from "./profiles.js";

type SalaryBasis = "glassdoor-estimate" | "employer-estimate";

/** One alert card, as step 9e records it. Fields are checked before use. */
export interface EmployerObservation {
  message: string;
  message_date: string | null;
  read_on: string;
  subject: string;
  company: string;
  title: string;
  location?: string;
  rating?: number;
  rating_text?: string;
  salary_text?: string;
  salary_basis?: SalaryBasis;
}

export interface EmployerRatingView {
  /**
   * `found`: something matched. `none`: alerts were read and none matched this
   * employer. `not-collected`: step 9e has never written a record here.
   */
  state: "found" | "none" | "not-collected";
  rating?: {
    /** "4.1 ★", as the alert printed it. */
    text: string;
    value: number;
    /** The employer as the alert named it. */
    company: string;
    /** The alert's date, YYYY-MM-DD in Sydney. */
    date: string;
    subject: string;
  };
  pay?: {
    /** "A$78K - A$100K (Glassdoor est.)", as printed, label included. */
    text: string;
    basis: SalaryBasis;
    /** The listing as the alert named it. */
    title: string;
    date: string;
    subject: string;
  };
}

const RATING_TEXT = /^\d(?:\.\d)? ★$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function isObservation(value: unknown): value is EmployerObservation {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  if (typeof o.company !== "string" || typeof o.title !== "string" || typeof o.subject !== "string") return false;
  if (typeof o.read_on !== "string" || !DAY.test(o.read_on)) return false;
  if (o.message_date !== null && (typeof o.message_date !== "string" || !DAY.test(o.message_date))) return false;
  if (o.rating !== undefined) {
    if (typeof o.rating !== "number" || o.rating < 1 || o.rating > 5) return false;
    if (typeof o.rating_text !== "string" || !RATING_TEXT.test(o.rating_text)) return false;
  }
  if (o.salary_text !== undefined) {
    if (typeof o.salary_text !== "string" || o.salary_text.length > 80) return false;
    if (o.salary_basis !== "glassdoor-estimate" && o.salary_basis !== "employer-estimate") return false;
  }
  return true;
}

const held = new Map<string, { key: string; observations: EmployerObservation[] }>();

/**
 * Every well-formed observation on file, or null when step 9e has written none.
 *
 * Only ENOENT is null. Anything else throws, and the route answers 500.
 */
export async function readEmployerRatings(dirs: ProfileDirs): Promise<EmployerObservation[] | null> {
  const file = join(dirs.syncRoot, "employer-ratings.json");
  let key: string;
  try {
    const info = await stat(file);
    key = `${info.size}:${info.mtimeMs}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const prior = held.get(dirs.syncRoot);
  if (prior !== undefined && prior.key === key) return prior.observations;

  const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
  const shape = parsed as { version?: unknown; observations?: unknown } | null;
  if (typeof shape !== "object" || shape === null || shape.version !== 1 || !Array.isArray(shape.observations)) {
    throw new Error(`${file} is not a version 1 employer ratings record`);
  }
  const observations = shape.observations.filter(isObservation);
  held.set(dirs.syncRoot, { key, observations });
  return observations;
}

function dayOf(o: EmployerObservation): string {
  return o.message_date ?? o.read_on;
}

/** The newest of several, by the alert's date; later in the file wins a tie. */
function newest(observations: EmployerObservation[]): EmployerObservation | undefined {
  let best: EmployerObservation | undefined;
  for (const o of observations) if (best === undefined || dayOf(o) >= dayOf(best)) best = o;
  return best;
}

/** What the role page may show for one role. */
export function employerRatingFor(
  observations: EmployerObservation[] | null,
  company: string,
  title: string,
): EmployerRatingView {
  if (observations === null) return { state: "not-collected" };
  const key = usableKey(company);
  if (key === null) return { state: "none" };

  const sameEmployer = observations.filter((o) => usableKey(o.company) === key);
  const view: EmployerRatingView = { state: "none" };

  const rated = newest(sameEmployer.filter((o) => o.rating !== undefined && o.rating_text !== undefined));
  if (rated?.rating !== undefined && rated.rating_text !== undefined) {
    view.rating = { text: rated.rating_text, value: rated.rating, company: rated.company, date: dayOf(rated), subject: rated.subject };
  }

  const role = titleKey(title);
  const paid =
    role === ""
      ? undefined
      : newest(sameEmployer.filter((o) => o.salary_text !== undefined && o.salary_basis !== undefined && titleKey(o.title) === role));
  if (paid?.salary_text !== undefined && paid.salary_basis !== undefined) {
    view.pay = { text: paid.salary_text, basis: paid.salary_basis, title: paid.title, date: dayOf(paid), subject: paid.subject };
  }

  if (view.rating !== undefined || view.pay !== undefined) view.state = "found";
  return view;
}
