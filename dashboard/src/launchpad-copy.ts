// What the launchpad's "Make the PDFs" card says, on each kind of host.
//
// The button renders what is written and writes nothing. Where letters come
// from depends on the host, and the card says only what this host does
// (re-review of fix wave A, N6, 22 October 2026): research and "Make my
// application" need an AI provider key on the server, or Claude through the
// CLI for this profile (23 October 2026); a host with only the
// built-in model writes one letter from a job's own page; a host whose
// judgement is a person's own Claude writes none itself; and a host with no
// AI writes none at all.

import type { LaunchpadState } from "./api";

const PDFS = "Makes PDFs of the resumes written when jobs were scored, and of any letters already written.";

export function pdfCardBody(ai: LaunchpadState["ai"]): string {
  // Absent on a server older than the field. That is not "does not prepare":
  // such a server may hold a key, and saying it has no AI would be false
  // (final review A re-review, N8). The card promises no research and denies
  // nothing it cannot know.
  if (ai.prepares_documents === true) {
    return (
      `${PDFS} Letters for the jobs Seeker applies to are written just before it applies, from research on the ` +
      "employer; for any other job, use Make my application on its page."
    );
  }
  if (ai.in_force === "local-router") {
    return `${PDFS} This server has no AI provider key, so it does not research employers; a job's own page can write its letter with the built-in model.`;
  }
  if (ai.in_force === "claude-code") {
    return `${PDFS} This server writes no letters itself: your own Claude writes them, through Seeker's tools.`;
  }
  if (ai.in_force === "none") {
    return `${PDFS} This server has no AI connected, so it writes no letters.`;
  }
  return `${PDFS} This page cannot tell whether this server also writes letters; the AI page says what it does.`;
}

/**
 * What the launchpad says when Claude through the CLI is set up for this
 * profile but the server has no sign-in for it (`claude_cli_unsigned`), or
 * null. Set up is not answering: every run would end "not signed in". So it
 * is said, with what answers instead (re-review Minor 2, 23 October 2026).
 * Absent on an older server, which says nothing it cannot know.
 */
export function cliSignInNote(ai: LaunchpadState["ai"]): string | null {
  if (ai.claude_cli_unsigned !== true) return null;
  const instead =
    ai.in_force === "api-key"
      ? "the shared AI on the Seeker server answers instead"
      : ai.in_force === "local-router"
        ? "the built-in model on the Seeker server answers instead"
        : ai.in_force === "claude-code"
          ? "your own Claude, through Seeker's tools, answers instead"
          : "nothing answers: Score gives keyword estimates only";
  return (
    "Claude through the CLI is set up for this profile, but the Seeker server has no sign-in for it, so it is not answering. " +
    `Until the token from \`claude setup-token\` is in the server's .env as CLAUDE_CODE_OAUTH_TOKEN, ${instead}.`
  );
}
