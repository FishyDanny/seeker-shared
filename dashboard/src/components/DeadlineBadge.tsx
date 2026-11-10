import { Badge, type Tone } from "../ui";

/**
 * Whole days from today until a closing date, as calendar days in local time.
 * Negative once past.
 *
 * Not a timestamp subtraction: the date is a local calendar date the operator
 * typed, so parsing it as UTC and differencing against now reports 5 days left
 * on a date that is 3 days away. Rounding absorbs the 23- and 25-hour days
 * either side of a daylight-saving change.
 */
export function daysUntil(isoDate: string): number | null {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [year, month, day] = parts;
  const closes = new Date(year, month - 1, day);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((closes.getTime() - today.getTime()) / 86400000);
}

/** "17 Oct", from a local calendar date. */
export function shortDate(isoDate: string): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return isoDate;
  return new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

// Colour tracks urgency, but the tag always states the actual date as well.
// A bare "3 days left" is only as trustworthy as the date behind it, and that
// date was typed in by hand: showing it makes a typo visible instead of
// letting a wrong colour quietly stand in for a wrong deadline.
export default function DeadlineBadge({ deadline }: { deadline?: string }) {
  if (!deadline) return null;
  const left = daysUntil(deadline);
  if (left === null) return null;

  const tone: Tone = left < 0 ? "neutral" : left <= 2 ? "danger" : left <= 5 ? "warning" : "neutral";
  const date = shortDate(deadline);
  const label =
    left < 0
      ? `Closed ${date}`
      : left === 0
        ? "Closes today"
        : left === 1
          ? "Closes tomorrow"
          : `${date}, ${left} days`;

  return (
    <Badge tone={tone} title={`Applications close ${deadline}`}>
      {label}
    </Badge>
  );
}
