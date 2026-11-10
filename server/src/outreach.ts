// A follow-up email, drafted for one role.
//
// This is generated prose about a real person's real experience, so CLAUDE.md's
// guardrails bind it exactly as they bind a resume or a cover letter. It obeys
// them by construction rather than by care: every sentence that says anything
// about the operator is a talking point's `pitch`, reproduced VERBATIM from the
// evaluation, and every one of those already cites the Source of Truth block
// behind it. Nothing here rewrites a pitch, summarises one, or joins two
// together — rephrasing is where a number moves or a channel changes, and there
// is no reason to accept that risk for an email the operator will edit anyway.
//
// The sentences this file does write are the scaffolding: a greeting, a line
// saying which role and when it was applied for, and a sign-off. Not one of them
// makes a claim about the operator's experience, so not one of them can invent
// an achievement. That is why the draft carries source_of_truth_blocks and why
// the list is exactly the blocks the reused pitches cite — no more, because
// nothing else was said, and no fewer, because everything said is traceable.
//
// Nothing is sent. The draft opens in the operator's own mail client through a
// mailto: link, and they send it after reading it. Seeker has no outbox and this
// is not the file to give it one in: an automated cold email that turned out to
// be addressed to a constructed guess is a mistake nobody can take back.

import type { ProfileDirs } from "./profiles.js";
import { getDashboardJob, readOverride, statusHistory } from "./store.js";
import { getCoverLetter, profileSender } from "./cover-letters.js";
import { bestContact, getContacts } from "./contacts.js";
import type { ContactView, OutreachDraft, TalkingPoint } from "./types.js";

/**
 * How many talking points go in.
 *
 * Two, not all of them. A follow-up that scrolls is a follow-up that does not
 * get read, and the point of the email is to earn a reply — the resume carries
 * the rest. The operator can paste in more from the talking-points panel.
 */
const MAX_POINTS = 2;

/** Their first name, for the greeting. Falls back to nothing rather than guessing. */
function firstName(contact: ContactView | null): string | null {
  return firstNameOf(contact?.name ?? null);
}

/** The first word of a name the ad printed, or null. Shared with the note to the recruiter. */
export function firstNameOf(name: string | null): string | null {
  if (!name) return null;
  const first = name.trim().split(/\s+/)[0];
  return first && first.length > 1 ? first : null;
}

function formatDate(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  return new Date(time).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/**
 * Build the draft.
 *
 * `contactId` picks a specific candidate; without it the best available one is
 * used. Either way the address is reported back so the panel can show which one
 * the mailto will open against — a draft addressed to a different person from
 * the one on screen is the kind of surprise that gets sent by accident.
 */
export async function buildOutreachDraft(
  dirs: ProfileDirs,
  jobId: string,
  contactId?: string,
): Promise<OutreachDraft | null> {
  const job = await getDashboardJob(dirs, jobId);
  if (!job) return null;

  const [view, override, letter, sender] = await Promise.all([
    getContacts(dirs, jobId),
    readOverride(dirs, jobId),
    getCoverLetter(dirs, jobId),
    profileSender(dirs),
  ]);

  const chosen = contactId
    ? view.contacts.find((c) => c.id === contactId) ?? null
    : bestContact(view);

  const warnings: string[] = [];
  if (!chosen) {
    warnings.push(
      "No address has been found for this role yet, so there is nobody to send this to. Run the search above, or add an address you found yourself.",
    );
  } else if (!chosen.established) {
    warnings.push(
      `${chosen.email} was constructed from a naming convention, not published by the employer. Check it before sending — mail to a guessed address either bounces or reaches a stranger.`,
    );
  }
  if (chosen?.verification === "no_mx") {
    warnings.push(`${chosen.domain} publishes no mail servers, so this address cannot receive mail.`);
  }

  // Verbatim, and only from points that actually cite a block. A talking point
  // with no evidence_block_id has no audit trail, and guardrail 3 says a claim
  // that cannot be backed does not appear.
  const points: TalkingPoint[] = job.talking_points.filter(
    (point) => point.evidence_block_id.trim() !== "" && point.pitch.trim() !== "",
  );
  const used = points.slice(0, MAX_POINTS);
  if (used.length === 0) {
    warnings.push(
      "This role has no talking points with a cited block, so the draft is scaffolding only — everything you add about your experience is yours to write and to back up.",
    );
  }

  const appliedAt = statusHistory(override).find((change) => change.status === "Applied");
  const appliedOn = appliedAt ? formatDate(appliedAt.at) : "";

  const greeting = firstName(chosen) ? `Hi ${firstName(chosen)},` : "Hello,";

  // Every line below states a fact about the application or asks for a reply.
  // None of them says anything about the operator's experience — those come from
  // the pitches, unaltered.
  const opening = appliedOn
    ? `I applied for the ${job.job_title} role at ${job.company} on ${appliedOn}, and wanted to follow up with you directly.`
    : `I'm writing about the ${job.job_title} role at ${job.company}.`;

  // Deliberately does not say the resume is attached. This opens in a mailto:
  // link, which cannot carry an attachment — so a draft claiming one either goes
  // out as a visible lie or forces the operator to notice and rewrite the line.
  const closing =
    "I'd be glad to talk this through if the role is still open, and I can send my resume or anything else that would help.";

  // The role's own letter names the sender; a role below the threshold has no
  // letter, so any letter in the profile answers it — the person is the same.
  const name = letter?.current.sender.name || sender?.name || "";
  const signOff = name !== "" ? `Best regards,\n${name}` : "Best regards,";

  const paragraphs = [
    greeting,
    opening,
    ...used.map((point) => point.pitch.trim()),
    closing,
    signOff,
  ];

  const subject = appliedOn
    ? `Following up: ${job.job_title} application`
    : `${job.job_title} at ${job.company}`;

  return {
    job_id: jobId,
    to: chosen?.email ?? null,
    recipient_name: chosen?.name ?? null,
    subject,
    paragraphs,
    source_of_truth_blocks: [...new Set(used.map((point) => point.evidence_block_id))],
    mailto: chosen ? mailtoUrl(chosen.email, subject, paragraphs) : null,
    warnings,
  };
}

/**
 * A mailto: URL the operator's own client opens.
 *
 * The query parts are percent-encoded because they must be — an unencoded
 * subject containing an ampersand silently truncates the body, and the operator
 * finds out by having sent half an email. The address is not, beyond the
 * characters that genuinely need it: RFC 6068 allows "@" in the path, and
 * encoding it to %40 is legal but renders as a mangled address in enough mail
 * clients to be worth avoiding.
 */
export function mailtoUrl(to: string, subject: string, paragraphs: string[]): string {
  const body = paragraphs.join("\n\n");
  const address = encodeURIComponent(to).replace(/%40/g, "@");
  return (
    `mailto:${address}` +
    `?subject=${encodeURIComponent(subject)}` +
    `&body=${encodeURIComponent(body)}`
  );
}
