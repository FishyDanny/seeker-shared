// The evening email: what needs the person today, what is in the diary
// tomorrow, and what employers wrote since the last one.
//
// Danny asked on 20 October 2026 for "an email of my todos every day at the end
// of day ... AI doesn't need to write the email, it just needs to be sure of
// what my todos" are, and for it to be one email with the replies digest rather
// than two. So this replaces the morning replies digest, and nothing in it is
// composed: every line is a record Seeker already holds, put in order.
//
// ## What it is built from, and nothing else
//
// - Today: the To do page's list (`buildTodo`), so the email and the page can
//   never disagree about what is waiting. Replies that ask for something with
//   the employer's own sentence, diary dates today or past and not marked as
//   done, closing dates today or passed, the five roles only the person can
//   send, the form questions holding applications back (awaiting-answers.ts,
//   from 9 November 2026), and the overdue follow-ups as one count rather
//   than sixty lines. Also the watched graduate programmes that turned open
//   since the last email (step 1k, `programmes.ts`), each with the page's own
//   sentences.
// - Tomorrow: diary dates and closing dates.
// - New replies since the last email, minus any already listed under today.
//
// ## The rules it keeps
//
// Everything `digest.ts` says about a digest holds here: no status change is
// reachable from it, its only link is the dashboard, and a quote is reproduced
// exactly as the mailbox recorded it.
//
// **It goes out every day, even when nothing is waiting**, and says so. A day
// with no email has to mean something broke, never that it was a quiet day.
// `last_evening` records the Sydney date it went out, so a rerun of the timer
// cannot send a second one the same day.

import type { StoredUser } from "./auth.js";
import { awaitingDigestLines } from "./awaiting-answers.js";
import { readNotifyPrefs, readSignals, type Digest, type StoredSignal } from "./digest.js";
import { handSendDigestLine } from "./hand-send-queue.js";
import { listHandovers, topHandovers, type HandoverItem } from "./handovers.js";
import { profileDirs } from "./profiles.js";
import { programmesOpenedForEmail } from "./programmes.js";
import { buildTodo, type TodoView } from "./todo.js";

export type EveningSkipReason = "not_opted_in" | "no_address" | "no_profiles" | "already_sent_today";

export interface EveningPlan {
  digests: Digest[];
  skipped: Array<{ username: string; reason: EveningSkipReason }>;
}

const ZONE = "Australia/Sydney";

/**
 * The newest replies listed in full; the rest are counted. The first preview
 * on the Pi listed 179, because a first email had no mark and reached back
 * through the whole 120-day scan window.
 */
const NEW_REPLY_LIMIT = 25;

/** How far back a first email looks, with no earlier email to count from. */
const FIRST_WINDOW_MS = 24 * 3_600_000;

/** The Sydney calendar date of a moment, as YYYY-MM-DD. */
export function sydneyDateKey(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

function dayName(at: Date, plusDays: number): string {
  const day = new Date(at.getTime() + plusDays * 86_400_000);
  return day.toLocaleDateString("en-AU", { timeZone: ZONE, weekday: "long", day: "numeric", month: "long" });
}

function shortDate(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleDateString("en-AU", { timeZone: ZONE, day: "numeric", month: "short" });
}

/**
 * A reply's time as a number. Replies carry Himalaya's "2026-10-20 09:12+00:00"
 * as well as ISO strings, and compared as text a space sorts before "T": the
 * first preview on the Pi listed no replies from the last day for that reason.
 */
function timeOf(value: string): number {
  const t = Date.parse(value.trim().replace(" ", "T"));
  return Number.isNaN(t) ? 0 : t;
}

/** "screening-call" reads as "screening call" in a sentence. */
function stageLabel(kind: string): string {
  return kind.replace(/-/g, " ");
}

function whenPast(days: number): string {
  if (days === 0) return "today";
  if (days === -1) return "yesterday";
  return `${-days} days ago`;
}

/** The kinds of reply that ask for something; the newest of them leads its role's line. */
const ASKING = new Set(["interview", "assessment", "offer"]);

interface Findings {
  today: string[];
  tomorrow: string[];
  /** Things that need the person today and tomorrow, for the subject line. */
  todayCount: number;
  tomorrowCount: number;
  /** Signals already shown under today, which the new-replies list leaves out. */
  shown: Set<string>;
}

function section(title: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : [`  ${title}`, ...lines];
}

function handoverLine(item: HandoverItem): string {
  const closes = item.closes_on === null ? "" : `, closes ${shortDate(`${item.closes_on}T00:00:00+11:00`)}`;
  return `    ${item.company} — ${item.title} (fit ${item.score}${closes})`;
}

async function findingsFor(slug: string, now: Date, lastEvening: string | undefined): Promise<Findings> {
  const found: Findings = { today: [], tomorrow: [], todayCount: 0, tomorrowCount: 0, shown: new Set() };
  const dirs = profileDirs(slug);
  if (dirs === null) {
    found.today.push(`  The record for ${slug} could not be found. This is not an empty day.`);
    return found;
  }
  let todo: TodoView;
  try {
    todo = await buildTodo(dirs, now);
  } catch (err) {
    found.today.push(
      `  The list for ${slug} could not be built (${err instanceof Error ? err.message : String(err)}). This is not an empty day.`,
    );
    return found;
  }

  const replies: string[] = [];
  if (todo.mailbox.state === "never") {
    replies.push("    This profile's mailbox has never been read, so replies cannot be listed.");
  } else if (todo.mailbox.state === "unreadable") {
    replies.push("    The record of what the mailbox said could not be read, so replies cannot be listed.");
  }
  for (const item of todo.replies) {
    const lead = item.signals.find((s) => ASKING.has(s.kind)) ?? item.signals[0];
    if (lead === undefined) continue;
    for (const s of item.signals) found.shown.add(s.id);
    replies.push(`    ${item.company} — ${item.job_title}`);
    replies.push(`      ${lead.kind}, ${shortDate(lead.received_at)}: "${lead.quote}"`);
    found.todayCount += 1;
  }

  // Mail the labeller read as an interview, a test or an offer and could not
  // check: no label, no star, and until 20 October 2026 no mention anywhere,
  // which is how one employer's shortlist went unseen. Listed as the
  // To do page lists it -- a pointer, without the unchecked quote, and not
  // counted, because the reading is unchecked.
  const unchecked = todo.labeller.unverified.map(
    (u) => `    ${shortDate(u.received_at)}: ${u.from} — "${u.subject}" (read as an ${u.read_as})`,
  );

  const diaryToday: string[] = [];
  const diaryTomorrow: string[] = [];
  for (const d of todo.diary) {
    const ready = d.prepare ? ` (have ready: ${d.prepare})` : "";
    if (d.days_away <= 0) {
      const marked = d.days_away < 0 ? ", not yet marked as done" : "";
      diaryToday.push(`    ${whenPast(d.days_away)}${marked}: ${stageLabel(d.kind)} — ${d.company}, ${d.job_title}${ready}`);
      found.todayCount += 1;
    } else if (d.days_away === 1) {
      diaryTomorrow.push(`    ${stageLabel(d.kind)} — ${d.company}, ${d.job_title}${ready}`);
      found.tomorrowCount += 1;
    }
  }

  const closingToday: string[] = [];
  const closingTomorrow: string[] = [];
  let followUps = 0;
  for (const r of todo.reminders.reminders) {
    if (r.action_id === "follow_up_email" && (r.bucket === "overdue" || r.bucket === "today")) followUps += 1;
    if (r.action_id !== "apply_before_deadline" || r.days_until === null) continue;
    if (r.days_until <= 0) {
      const passed = r.days_until < 0 ? ` (closed ${whenPast(r.days_until)})` : "";
      closingToday.push(`    ${r.company} — ${r.job_title}${passed}`);
      found.todayCount += 1;
    } else if (r.days_until === 1) {
      closingTomorrow.push(`    ${r.company} — ${r.job_title}`);
      found.tomorrowCount += 1;
    }
  }

  let toSend: string[];
  try {
    const top = topHandovers((await listHandovers(dirs, now)).items, 5, now);
    toSend = top.map(handoverLine);
  } catch (err) {
    // Said, never skipped: a missing section reads as nothing to send.
    toSend = [`    The roles to send yourself could not be read (${err instanceof Error ? err.message : String(err)}).`];
  }

  // A graduate programme opens for a few weeks a year (step 1k), so the day it
  // opens is listed the same evening, with the page's own sentences.
  const opened = await programmesOpenedForEmail(dirs, lastEvening, now);
  found.todayCount += opened.count;

  const queueLine = await handSendDigestLine(dirs, now);
  found.today.push(
    ...section("Graduate programmes that opened (read who may apply on the page)", opened.lines),
    ...section("Replies waiting on you", replies),
    ...section("Emails to open in Gmail (the labeller could not check what they ask)", unchecked),
    ...section("In the diary", diaryToday),
    ...section("Closing today", closingToday),
    ...section("Roles only you can send (the five that fit best)", toSend),
    ...(queueLine === null ? [] : [queueLine]),
    ...awaitingDigestLines(todo.awaiting),
  );
  if (followUps > 0) {
    found.today.push(
      `  ${followUps} role${followUps === 1 ? " is" : "s are"} past ${followUps === 1 ? "its" : "their"} follow-up date. They are on the dashboard.`,
    );
  }
  found.tomorrow.push(...section("In the diary", diaryTomorrow), ...section("Closing", closingTomorrow));
  return found;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** One evening email per opted-in account with an address, at most once a Sydney day. */
export async function planEveningDigests(users: StoredUser[], dashboardUrl: string, now: Date = new Date()): Promise<EveningPlan> {
  const plan: EveningPlan = { digests: [], skipped: [] };
  const todayKey = sydneyDateKey(now);

  for (const user of users) {
    const prefs = readNotifyPrefs(user);
    if (!prefs.signals) {
      plan.skipped.push({ username: user.username, reason: "not_opted_in" });
      continue;
    }
    if (prefs.email === null) {
      plan.skipped.push({ username: user.username, reason: "no_address" });
      continue;
    }
    if (user.profiles.length === 0) {
      plan.skipped.push({ username: user.username, reason: "no_profiles" });
      continue;
    }
    if (prefs.last_evening === todayKey) {
      plan.skipped.push({ username: user.username, reason: "already_sent_today" });
      continue;
    }

    // The mark only ever moves to a reply actually seen. A first email, with
    // no mark yet, looks back one day rather than through the whole mailbox.
    const mark = prefs.last_notified ?? "";
    const since = mark !== "" ? mark : new Date(now.getTime() - FIRST_WINDOW_MS).toISOString();
    const several = user.profiles.length > 1;
    const today: string[] = [];
    const tomorrow: string[] = [];
    const fresh: StoredSignal[] = [];
    const unreadable: string[] = [];
    let newest = mark;
    let todayCount = 0;
    let tomorrowCount = 0;

    for (const slug of user.profiles) {
      const found = await findingsFor(slug, now, prefs.last_evening);
      if (several && found.today.length > 0) today.push(`  [${slug}]`);
      today.push(...found.today);
      if (several && found.tomorrow.length > 0) tomorrow.push(`  [${slug}]`);
      tomorrow.push(...found.tomorrow);
      todayCount += found.todayCount;
      tomorrowCount += found.tomorrowCount;

      const signals = await readSignals(slug);
      if (signals === null) {
        unreadable.push(slug);
        continue;
      }
      for (const s of signals) {
        if (timeOf(s.received_at) <= timeOf(since)) continue;
        if (newest === "" || timeOf(s.received_at) > timeOf(newest)) newest = s.received_at;
        if (!found.shown.has(s.id)) fresh.push(s);
      }
    }
    fresh.sort((a, b) => timeOf(b.received_at) - timeOf(a.received_at));

    const lines: string[] = [`Hello ${user.display_name},`, "", `Today, ${dayName(now, 0)}:`];
    lines.push(...(today.length > 0 ? today : ["  Nothing needs you today."]));
    if (today.length > 0 && todayCount === 0) lines.push("  Nothing else needs you today.");
    lines.push("", `Tomorrow, ${dayName(now, 1)}:`);
    lines.push(...(tomorrow.length > 0 ? tomorrow : ["  Nothing in the diary or closing tomorrow."]));
    const heading = mark !== "" ? "New replies since the last email" : "New replies in the last day";
    lines.push("", `${heading}${fresh.length > 0 ? ` (${fresh.length})` : ""}:`);
    for (const s of fresh.slice(0, NEW_REPLY_LIMIT)) {
      lines.push(`  ${s.company ?? s.from ?? "An employer"} — ${s.kind}, ${shortDate(s.received_at)}: "${s.quote}"`);
    }
    if (fresh.length > NEW_REPLY_LIMIT) {
      lines.push(`  ...and ${fresh.length - NEW_REPLY_LIMIT} more, on the dashboard.`);
    }
    for (const slug of unreadable) lines.push(`  The replies recorded for ${slug} could not be read.`);
    if (fresh.length === 0 && unreadable.length === 0) lines.push("  None.");
    lines.push(
      "",
      "Nothing here has changed any status. What you do about each of these is yours to decide,",
      "beside the full message on the dashboard:",
      "",
      `  ${dashboardUrl}`,
      "",
      "To stop these, turn off the evening email in Settings.",
    );

    const later = tomorrowCount === 0 ? "nothing tomorrow" : `${plural(tomorrowCount, "thing")} tomorrow`;
    const subject =
      todayCount === 0 ? `Seeker: nothing needs you today, ${later}` : `Seeker: ${plural(todayCount, "thing")} today, ${later}`;
    plan.digests.push({
      kind: "evening",
      username: user.username,
      to: prefs.email,
      subject,
      body: lines.join("\n"),
      signals: fresh.length,
      profiles: user.profiles,
      newest,
    });
  }
  return plan;
}
