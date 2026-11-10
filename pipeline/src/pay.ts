// Read an ad's stated pay as an hourly figure, for the pre-filter's pay floor.
//
// Danny, 28 September 2026: "Only requirement is more than $30 aud an hour or
// equivalent and must be in Sydney." The floor rejects an ad only when its own
// stated pay tops out at or below it. An ad that states nothing, or states it in
// a way this cannot read with confidence, is unknown rather than low, and an
// unknown stays in the queue: a missed role costs more than a scored one.

import type { RawAd } from "./types.js";

/** A standard Australian full-time week, for turning a salary into an hourly rate. */
const HOURS_PER_YEAR = 38 * 52;
const HOURS_PER_DAY = 7.6;

const HOURLY = /\b(per hour|an hour|hourly|p\.?\/?\s?h(r|our)?\b\.?|ph\b)|\/\s*h(ou)?r\b|\d\s*p\.?h\b/i;
const DAILY = /\b(per day|a day|daily|p\.?\/?\s?d\b\.?|pd\b)|\/\s*day\b|\d\s*p\.?d\b/i;
const MONTHLY = /\b(per month|a month|monthly|p\.?\/?\s?m\b\.?|pcm)\b|\/\s*(mth|month)\b/i;
// Anything but Australian dollars is left unread rather than converted: the floor
// is in AUD, and "23 USD per hour" is not $23.
const FOREIGN = /\b(usd|us\$|eur|gbp|nzd|sgd|hkd|inr|cad)\b|€|£/i;
const ANNUAL = /\b(per annum|a year|per year|annual(ly)?|p\.?\s?a\.?|salary|package)\b|\/\s*(yr|year)\b/i;

/**
 * Whether the stated pay is by the hour or the day, in Australian dollars.
 *
 * The period test only: it reads no figure, so "$35" with no period is false
 * and a foreign currency is false, as `maxHourlyPay` leaves both unread. Used
 * to hold hourly and casual-rate ads outside the fields the policy sends.
 */
export function paidByTheHour(salary: string | undefined): boolean {
  if (salary === undefined || salary.trim() === "") return false;
  if (FOREIGN.test(salary)) return false;
  return HOURLY.test(salary) || DAILY.test(salary);
}

/** The fields of a raw ad that say how a role is paid and on what terms. */
export type PayBasisAd = Pick<RawAd, "job_title" | "salary_range" | "employment_type">;

const CASUAL = /\bcasual\b/i;

/**
 * Why an ad reads as hourly or casual work, or null when it does not.
 *
 * Danny, 18 October 2026: a casual or hourly role is not the career role the
 * policy's fields describe, whichever search found it. Pay is read from the
 * salary line; casual from the title and the structured employment type only.
 * SEEK raw ads carry no `employment_type`, and reading the body for the word
 * would be a guess, so a casual SEEK ad whose title does not say so is not
 * caught here, and that is the safe direction: this only ever holds a role.
 */
export function hourlyOrCasual(ad: PayBasisAd): string | null {
  const salary = ad.salary_range?.trim() ?? "";
  if (paidByTheHour(salary)) return `pays by the hour: ${salary.length > 80 ? `${salary.slice(0, 77)}...` : salary}`;
  if (CASUAL.test(ad.job_title)) return "casual: the title says so";
  if (ad.employment_type !== undefined && CASUAL.test(ad.employment_type)) return "casual: employment type";
  return null;
}

/**
 * Whether the policy's chosen fields leave room for an ad's pay basis.
 *
 * True when no families are chosen, when the role's family is one of them, or
 * when the ad is neither hourly nor casual. Stop-only: it never admits a role
 * that `inChosenFields` has not, so a policy that lists no families sends
 * exactly what it did before.
 */
export function payBasisAllowed(family: string | null, onlyFamilies: readonly string[], ad: PayBasisAd): boolean {
  if (onlyFamilies.length === 0) return true;
  if (family !== null && onlyFamilies.includes(family)) return true;
  return hourlyOrCasual(ad) === null;
}

interface Amount {
  value: number;
  /** "k" written after the figure, e.g. "$80k". */
  thousands: boolean;
}

/** Every money figure in the text, skipping percentages (a super rate is not pay). */
function amounts(text: string): Amount[] {
  const out: Amount[] = [];
  const pattern = /\$?\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k\b)?\s*(%)?/gi;
  for (const m of text.matchAll(pattern)) {
    if (m[3] === "%") continue;
    const value = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(value) || value <= 0) continue;
    out.push({ value, thousands: m[2] !== undefined });
  }
  return out;
}

export interface AnnualPay {
  low: number;
  high: number;
  /** The figures as the ad wrote them, e.g. "$70,000 – $75,000". */
  figure: string;
}

/**
 * The annual salary an ad plainly states, or null.
 *
 * Read for the salary question: Danny asked on 16 October 2026 that an ad
 * advertising less than his recorded expectation be answered at the ad's own
 * figure. Fourteen SEEK rejections named the salary answer, and an expectation
 * above an ad's stated range tells the employer the role is not wanted at the
 * pay it offers.
 *
 * Plainly means Australian dollars, no hourly, daily or monthly period, one
 * figure or a two-figure range of salary size, and a top the ad states.
 * Commission and on-target earnings, an open top ("$70k+", "from $65,000"),
 * a third figure and a figure too small to be a salary all read as null, and
 * null leaves the recorded answer in place.
 */
export function annualPayRange(salary: string | undefined): AnnualPay | null {
  if (salary === undefined || salary.trim() === "") return null;
  if (FOREIGN.test(salary) || HOURLY.test(salary) || DAILY.test(salary) || MONTHLY.test(salary)) return null;
  if (/\b(commissions?|comms?|ote|on[- ]target|earnings|earning potential|uncapped)\b/i.test(salary)) return null;
  if (/\b(or more|and above|upwards)\b/i.test(salary)) return null;

  const figures: { value: number; start: number; end: number }[] = [];
  // A "+" against the figure ("$70k+", "$80,000+ per annum") leaves the top
  // open; "+ super" and "+ 12% super" add to a stated figure.
  const pattern =
    /(\$?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(\s*k\b)?(\s*%)?(\+(?!\s*(?:super|bonus|benefits|package|car|allowance|penalt|overtime|nfp|salary|\d|\$)))?/gi;
  for (const m of salary.matchAll(pattern)) {
    if (m[4] !== undefined) continue; // a super rate is not pay
    if (m[5] !== undefined) return null;
    // "Grade D, Step 1" and "HEW level 1" are not money.
    if (m[1] === "" && m[3] === undefined && Number(m[2].replace(/,/g, "")) < 1000) continue;
    const raw = Number(m[2].replace(/,/g, ""));
    // "$133348.0k" is the full figure with a stray k, as SEEK's feed writes some.
    const value = m[3] !== undefined && raw < 1000 ? raw * 1000 : raw;
    const start = m.index ?? 0;
    figures.push({ value, start, end: start + m[1].length + m[2].length + (m[3] ?? "").length });
  }
  if (figures.length === 0 || figures.length > 2) return null;
  if (figures.some((f) => f.value < 10_000 || f.value > 1_000_000)) return null;
  // "From $74,692" names a floor; "from $76,102 – $81,685" is still a range.
  if (figures.length === 1 && /\b(from|starting|min(imum)?|at least)\b/i.test(salary)) return null;
  // Two figures are a range only when a dash or "to" joins them: "$65,000 +
  // bonus up to $26k" is a salary and a bonus, not $26k to $65k.
  if (figures.length === 2 && !/^\s*(?:-|–|—|to)\s*(?:aud\s*|a?\$\s*)?$/i.test(salary.slice(figures[0].end, figures[1].start))) return null;
  // A figure added to something ("+$15K Car", "+ 26,832 prosecutor allowance")
  // is an extra, not the salary.
  if (/\+\s*(?:aud\s*)?$/i.test(salary.slice(0, figures[0].start))) return null;

  const low = Math.min(...figures.map((f) => f.value));
  const high = Math.max(...figures.map((f) => f.value));
  const figure = salary.slice(figures[0].start, figures[figures.length - 1].end).trim();
  return { low, high, figure };
}

/**
 * The highest hourly rate the stated pay reaches, or null when it cannot be read.
 *
 * The highest, because "more than $30 an hour" is met by a range that reaches
 * above it: "$28 - $32 per hour" is a role that can pay $32.
 */
export function maxHourlyPay(salary: string | undefined): number | null {
  if (salary === undefined || salary.trim() === "") return null;
  if (FOREIGN.test(salary)) return null;
  const found = amounts(salary);
  if (found.length === 0) return null;

  const hourly = HOURLY.test(salary);
  const daily = DAILY.test(salary);
  const annual = ANNUAL.test(salary);
  const monthly = MONTHLY.test(salary);

  const rates: number[] = [];
  for (const a of found) {
    const whole = a.thousands ? a.value * 1000 : a.value;
    if (monthly && !hourly && !daily && !annual && whole >= 1000) {
      rates.push((whole * 12) / HOURS_PER_YEAR);
    } else if (whole >= 10_000) {
      // Only a salary is this large, whatever words surround it.
      rates.push(whole / HOURS_PER_YEAR);
    } else if (hourly && !daily && !annual && whole >= 10 && whole <= 500) {
      rates.push(whole);
    } else if (daily && !hourly && !annual && whole >= 100 && whole < 10_000) {
      rates.push(whole / HOURS_PER_DAY);
    }
    // Anything else (a bare "$35", a year, a count) is not read as pay.
  }
  return rates.length > 0 ? Math.max(...rates) : null;
}
