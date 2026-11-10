// The applications a person still has to send themselves, and filling one in.
//
// Employers who run their own job board put a "prove you are human" check on the
// application — measured on the live pages, Greenhouse serves an invisible
// reCAPTCHA and Lever serves hCaptcha. Nothing may submit one, and CLAUDE.md
// records that as a wall rather than a gap.
//
// So the last step is a person's, and the whole job of this file is to make that
// step small: find the roles whose form has been read and answered, and open one
// with the answers already in it.
//
// **It sends nothing.** `prefillForm` never locates a submit control, and this
// adds nothing that does. Nor is it a second authorisation: an authorisation is
// a record against a plan hash on the server, and opening a window is not one.
// The person is standing at the form; they are the authorisation.


/** One role whose form has been read and whose answers are ready. */
export interface Handover {
  jobId: string;
  title: string;
  company: string;
  /** Where the form lives, so the person can see whose it is before opening it. */
  formUrl: string;
  answered: number;
  /** Questions with no answer. They are shown, never guessed at. */
  outstanding: number;
  /**
   * An Ashby or Workable role: nothing was read in advance, so the form is
   * filled as it stands on screen when the person opens it (live-fill.ts).
   */
  live: boolean;
}

interface PlanShape {
  job_id: string;
  form_url: string;
  source: string;
  fields: Array<{ question: string; value?: unknown }>;
  unresolved: unknown[];
}

/**
 * Roles this person can finish now.
 *
 * SEEK roles are excluded, and not because they are unimportant: they are the
 * ones the app CAN send, through the session the person signed in to themselves.
 * Listing them here would offer somebody a manual job the machine already does.
 */
export function handoversFrom(
  plans: PlanShape[],
  titles: Map<string, { title: string; company: string }>,
): Handover[] {
  const out: Handover[] = [];
  for (const plan of plans) {
    if (plan.source === "seek-dom" || plan.source === "none") continue;
    if (typeof plan.form_url !== "string" || plan.form_url === "") continue;
    const named = titles.get(plan.job_id);
    out.push({
      jobId: plan.job_id,
      title: named?.title ?? plan.job_id,
      company: named?.company ?? "",
      formUrl: plan.form_url,
      answered: plan.fields.filter(
        (f) => f.value !== undefined && f.value !== null && String(f.value).trim() !== "",
      ).length,
      outstanding: Array.isArray(plan.unresolved) ? plan.unresolved.length : 0,
      live: false,
    });
  }
  return out;
}

/** One entry of `GET /api/handovers`, as far as this list reads it. */
interface HandoverItemShape {
  id?: unknown;
  title?: unknown;
  company?: unknown;
  kind?: unknown;
  apply_url?: unknown;
  answered?: unknown;
  outstanding?: unknown;
}

/**
 * Ask the server which forms have been read and answered.
 *
 * Fetched rather than read from disk. The first version of this read a local
 * `apply-plans` directory "the runner already brings down" — it does not; it
 * pulls USER.md, the search settings and the policy, and nothing else. The
 * function would have returned an empty list forever, and the panel would have
 * said there was nothing to finish while the server held a dozen prepared
 * applications.
 *
 * It reads `/api/handovers` rather than the raw plans since 1 October 2026.
 * The plans carried no title, so every row read as a job id with no company,
 * and nothing left out a role already sent: the list offered an application
 * the person had made by hand the day before. The server's list applies the
 * status, ledger and liveness exclusions, and this keeps only the forms it can
 * fill.
 */
export async function fetchHandovers(
  get: (path: string) => Promise<{ status: number; body: string }>,
): Promise<Handover[]> {
  const res = await get("/api/handovers");
  if (res.status !== 200) {
    throw new Error("The website could not be asked which applications are ready.");
  }
  const parsed = JSON.parse(res.body) as { items?: HandoverItemShape[] };
  const out: Handover[] = [];
  for (const item of parsed.items ?? []) {
    if (item.kind !== "prefill" && item.kind !== "live-fill") continue;
    if (typeof item.id !== "string" || typeof item.apply_url !== "string") continue;
    out.push({
      jobId: item.id,
      title: typeof item.title === "string" ? item.title : item.id,
      company: typeof item.company === "string" ? item.company : "",
      formUrl: item.apply_url,
      answered: typeof item.answered === "number" ? item.answered : 0,
      outstanding: typeof item.outstanding === "number" ? item.outstanding : 0,
      live: item.kind === "live-fill",
    });
  }
  return out;
}

/**
 * Where to open a role the server lists as `live-fill`, or null when it lists
 * it otherwise or not at all. Taken from the server's list rather than built
 * here, so the app opens exactly what the website offered.
 */
export function liveFillTarget(listBody: string, jobId: string): string | null {
  const parsed = JSON.parse(listBody) as { items?: HandoverItemShape[] };
  for (const item of parsed.items ?? []) {
    if (item.id === jobId && item.kind === "live-fill" && typeof item.apply_url === "string" && item.apply_url.startsWith("https://")) {
      return item.apply_url;
    }
  }
  return null;
}

/** One cover letter as `GET /api/jobs/:id/cover-letter` returns it, as far as this reads it. */
interface LetterShape {
  greeting?: unknown;
  paragraphs?: unknown;
  sign_off?: unknown;
  sender?: { name?: unknown };
}

/**
 * The role's letter as text for a "Cover letter" box: greeting, paragraphs,
 * sign-off and name, with the person's own edits already merged by the server.
 * Null when there is no usable letter, so the box is left for the person.
 */
export function letterText(body: string): string | null {
  const letter = JSON.parse(body) as LetterShape;
  const paragraphs = Array.isArray(letter.paragraphs)
    ? letter.paragraphs.filter((p): p is string => typeof p === "string" && p.trim() !== "")
    : [];
  if (paragraphs.length === 0) return null;
  const parts: string[] = [];
  if (typeof letter.greeting === "string" && letter.greeting.trim() !== "") parts.push(letter.greeting.trim());
  parts.push(...paragraphs.map((p) => p.trim()));
  const close = [letter.sign_off, letter.sender?.name].filter((v): v is string => typeof v === "string" && v.trim() !== "");
  if (close.length > 0) parts.push(close.join("\n"));
  return parts.join("\n\n");
}
