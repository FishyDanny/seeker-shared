// Thin typed fetch wrapper for the backend. All paths are relative so they hit
// the Vite dev proxy (and, in production, the same origin). Robust error handling:
// every call returns a tagged result instead of throwing into render code.
//
// Every data call carries the active profile slug. The backend defaults it when
// absent, but the dashboard always sends it explicitly so a switch in the header
// can never be silently ignored.

import type {
  AwaitingAnswerWritten,
  HandledHow,
  OutreachSentVia,
  OutreachView,
  SpeculativeView,
  TodoView,
  HandoverView,
  ProgrammeWatchView,
  HandSendQueueView,
  NetworkMatch,
  NetworkSummary,
  ReferralTargetsView,
  SpecialRequestsResponse,
  SpecialRequestView,
  ActionId,
  BlockMirrorReport,
  RoleDebriefs,
  RoleTimeline,
  DebriefEntry,
  EmployerRating,
  Stage,
  UpcomingStage,
  Analytics,
  ApiError,
  ApplyAnswerBank,
  ApplyView,
  AutopilotView,
  AutoApplicationsView,
  FieldResolution,
  ContactsView,
  CoverLetterView,
  JobMeta,
  BoardJob,
  DashboardJob,
  LetterWriteState,
  ExportPlan,
  JobDetail,
  JobStatus,
  ApplicationState,
  PastedAd,
  PasteResult,
  RequestFailure,
  NewCorrespondence,
  Judgement,
  KeyStatus,
  ModelAccess,
  OperatorEntry,
  OutcomesResponse,
  OutreachDraft,
  PolicySettings,
  PolicyPatch,
  ProfileHealth,
  ProfilesResponse,
  ProfileSummary,
  SotSections,
  AccountView,
  RemindersView,
  ScrapeSummary,
  SearchResponse,
  SettingsView as SettingsViewData,
  SeekerConfig,
  VariantSummary,
} from "./types";

const API_BASE = "/api";

/**
 * Every call to the backend goes through here.
 *
 * Two things it adds, and both are the kind that are easy to forget on one call
 * out of forty-three:
 *
 * - **Credentials.** The session lives in an HttpOnly cookie. Same-origin fetch
 *   sends one by default, which is the dev proxy and the production build alike,
 *   but stating it means a future deployment that splits the origins does not
 *   silently sign everybody out on one endpoint at a time.
 * - **Noticing a 401.** A session that expires mid-session otherwise surfaces as
 *   "request_failed_401" inside whichever panel happened to poll first. Instead
 *   the app is told once, centrally, and renders the sign-in screen.
 */
type UnauthorisedHandler = () => void;

let onUnauthorised: UnauthorisedHandler = () => undefined;

export function setUnauthorisedHandler(handler: UnauthorisedHandler): void {
  onUnauthorised = handler;
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(input, { credentials: "same-origin", ...init });
  if (res.status === 401) {
    onUnauthorised();
  } else if (res.status === 503) {
    // Only `setup_required` -- an install with no accounts yet -- goes to the
    // sign-in screen, because that is where the first-run page lives. The
    // server also answers 503 for `storage_unavailable` and
    // `ledger_unavailable`, and until 24 September 2026 those drew the
    // sign-in screen too: a disk that could not be read looked like being
    // signed out. The body is peeked on a clone so the caller can still read it.
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { error?: string } | null;
    if (body?.error === "setup_required") onUnauthorised();
  }
  return res;
}

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      // Leave parsed null; the non-OK branch below will produce an error.
    }
  }
  if (!res.ok) {
    const err = parsed as ApiError | null;
    // `detail` wins where the endpoint wrote one. A refusal like "3 questions on
    // this form have no answer and no decision" is the whole point of that
    // response; showing "authorisation_refused" instead would read as a
    // malfunction rather than as the check doing its job.
    throw new Error(err?.detail ?? err?.error ?? `request_failed_${res.status}`);
  }
  return parsed as T;
}

function withProfile(path: string, profile: string): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}profile=${encodeURIComponent(profile)}`;
}

/** What happened after an application went out. Entirely the operator's record. */
export async function fetchStages(profile: string, id: string): Promise<RoleTimeline> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/stages`, profile),
  );
  return await parseJson<RoleTimeline>(res);
}

/**
 * What Glassdoor's job alerts said about this role's employer. Shown on the role page only.
 *
 * A 404 is "nothing collected" rather than a failure: a server older than the
 * route answers it, and so does a role that has gone, and neither has a rating
 * to show. A 500 is still an error, because that is a record that would not read.
 */
export async function fetchEmployerRating(profile: string, id: string): Promise<EmployerRating> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/employer-rating`, profile),
  );
  if (res.status === 404) return { state: "not-collected" };
  return await parseJson<EmployerRating>(res);
}

/**
 * Replace one role's timeline.
 *
 * The whole list rather than one stage, because the client already holds it and
 * a partial update means a merge - and a merge on a file two tabs can write is
 * where a lost edit comes from.
 */
export async function saveStages(
  profile: string,
  id: string,
  stages: Stage[],
): Promise<RoleTimeline> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/stages`, profile),
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stages }),
    },
  );
  return await parseJson<RoleTimeline>(res);
}

/**
 * Where one stage's calendar file downloads from. A URL rather than a fetch,
 * as the export is: the browser's own download handles it, with the session
 * cookie. `index` is the stage's place in the timeline the server returned.
 */
export function stageCalendarUrl(profile: string, id: string, index: number): string {
  return withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/stages/${String(index)}.ics`, profile);
}

/** His debriefs for one role. A file that will not read is an error, never an empty list. */
export async function fetchDebriefs(profile: string, id: string): Promise<RoleDebriefs> {
  const res = await apiFetch(withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/debriefs`, profile));
  return await parseJson<RoleDebriefs>(res);
}

/** Replace one role's debriefs, whole, as the stage timeline is replaced. */
export async function saveDebriefs(profile: string, id: string, entries: DebriefEntry[]): Promise<RoleDebriefs> {
  const res = await apiFetch(withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/debriefs`, profile), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ entries }),
  });
  return await parseJson<RoleDebriefs>(res);
}

/** Every date in the diary across the profile, soonest first, including ones that have passed. */
export async function fetchUpcoming(profile: string): Promise<UpcomingStage[]> {
  const res = await apiFetch(withProfile(`${API_BASE}/upcoming`, profile));
  const data = await parseJson<{ stages: UpcomingStage[] }>(res);
  return Array.isArray(data.stages) ? data.stages : [];
}

/** What each block records, and what its siblings record that it does not. */
export async function fetchBlockMirror(profile: string): Promise<BlockMirrorReport> {
  const res = await apiFetch(withProfile(`${API_BASE}/blocks`, profile));
  return await parseJson<BlockMirrorReport>(res);
}

/** Whether the fitness score predicts a reply, or why it cannot be said. */
export async function fetchOutcomes(profile: string): Promise<OutcomesResponse> {
  const res = await apiFetch(withProfile(`${API_BASE}/outcomes`, profile));
  return await parseJson<OutcomesResponse>(res);
}

/** Search generated documents within one profile. */
export async function runSearch(
  profile: string,
  query: string,
  block: string | null,
): Promise<SearchResponse> {
  const params = new URLSearchParams();
  if (query !== "") params.set("q", query);
  if (block !== null) params.set("block", block);
  const res = await apiFetch(withProfile(`${API_BASE}/search?${params.toString()}`, profile));
  return await parseJson<SearchResponse>(res);
}

/** What an export would contain, so its size can be stated before the download starts. */
export async function fetchExportPlan(profile: string): Promise<ExportPlan> {
  const res = await apiFetch(withProfile(`${API_BASE}/export/plan`, profile));
  return await parseJson<ExportPlan>(res);
}

/**
 * Where the export downloads from.
 *
 * A URL rather than a fetch: the archive is hundreds of megabytes and the
 * browser's own download manager handles it far better than anything that
 * buffers it into a blob first, which on a phone means holding the whole thing
 * in memory to save it to disk.
 */
export function exportUrl(profile: string): string {
  return withProfile(`${API_BASE}/export`, profile);
}

// Re-exported so a component importing the fetch can import its types from the
// same place, rather than reaching into ./types for one and ./api for the other.
export type {
  BlockMirrorReport,
  RoleTimeline,
  Stage,
  StageKind,
  UpcomingStage,
  ExportPlan,
  OutcomesResponse,
  ProfileSummary,
  SearchResponse,
} from "./types";

export interface HealthView {
  ok: boolean;
  /** Hostname of the machine serving the API. */
  host?: string;
}

/**
 * Which machine is answering.
 *
 * Deliberately not routed through `apiFetch`'s 401 handler: health is open, and
 * a failure here should leave the chip absent rather than bounce somebody to the
 * sign-in screen.
 */
export async function fetchHealth(): Promise<HealthView> {
  const res = await fetch(`${API_BASE}/health`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  return await parseJson<HealthView>(res);
}

export interface AuditEntry {
  at: string;
  kind: "service" | "impersonation";
  actor: string | null;
  subject: string | null;
  method: string;
  path: string;
}

export interface ViewingSession {
  actor: string;
  from: string;
  to: string;
  requests: number;
}

/** Every request by a principal reading a profile its account does not own. Admin only. */
export async function fetchAudit(): Promise<AuditEntry[]> {
  const res = await apiFetch(`${API_BASE}/admin/audit`, { headers: { accept: "application/json" } });
  const data = await parseJson<{ entries: AuditEntry[] }>(res);
  return Array.isArray(data.entries) ? data.entries : [];
}

/** When this account was viewed by an administrator. Open to the account holder. */
export async function fetchViewedMe(): Promise<ViewingSession[]> {
  const res = await apiFetch(`${API_BASE}/auth/viewed`, { headers: { accept: "application/json" } });
  const data = await parseJson<{ sessions: ViewingSession[] }>(res);
  return Array.isArray(data.sessions) ? data.sessions : [];
}

export interface RunStep {
  name: string;
  run_started_at: string;
  finished_at: string;
  status: number;
  state: "ok" | "fail" | "skipped";
  produced: { raw: number; jobs: number; letters: number; resumes: number };
  reason?: string;
}

export interface RunReport {
  slug: string;
  host: string;
  started_at: string;
  finished_at: string;
  status: number;
  /** Null is "not measured": the step never ran. It is not 0, and is not shown as 0. */
  counts: {
    scraped: number | null;
    queued: number | null;
    scored: number | null;
    sent: number | null;
  };
  steps?: RunStep[];
  failed_step?: string;
  stale: boolean;
  /** Why the run gave up, in its own words. Absent on one that finished. */
  aborted?: string;
}

export interface RunStatusView {
  runs: RunReport[];
  stale_after_hours: number;
}

export interface RunsView {
  runs: RunReport[];
}

/** Last night for one profile, with the binding reason nothing was sent. */
export interface NightRunView {
  host: string;
  started_at: string;
  finished_at: string;
  status: number;
  counts: RunReport["counts"];
  /** "apply cycle" for the daytime cycle; absent on the nightly. */
  label?: string;
  aborted?: string;
  failed_step?: string;
}

export interface NightSummary {
  slug: string;
  /** The newest run of any kind. */
  run: NightRunView | null;
  /** The newest full run when `run` is a labelled one (the apply cycle); else null. */
  full_run: NightRunView | null;
  failed_steps: Array<{ name: string; reason?: string }>;
  skipped_steps: Array<{ name: string; reason?: string }>;
  sent: number | null;
  nothing_sent_because: string | null;
  skipped_no_letter: number;
  /** Form questions the autopilot refused to answer, most roles first. */
  blocked_on_questions: Array<{ question: string; detail: string; roles: number; job_id: string }>;
  session: { checked_at: string | null; live: boolean | null; present: boolean | null; expires_at: string | null };
}

/** Faults that belong to whoever runs the install. Administrators only. */
export interface AdminHealth {
  service_token_configured: boolean;
  mail_configured: boolean;
  judgement: { mode: string; needs_key: boolean; router_configured: boolean };
  host: string;
  profiles: Array<{
    slug: string;
    label: string;
    finished_at: string | null;
    status: number | null;
    failed_step: string | null;
    sent: number | null;
    nothing_sent_because: string | null;
    session_live: boolean | null;
  }>;
}

export async function fetchRuns(profile: string): Promise<RunsView> {
  const res = await apiFetch(withProfile(`${API_BASE}/runs`, profile), { headers: { accept: "application/json" } });
  return await parseJson<RunsView>(res);
}

export async function fetchNight(profile: string): Promise<NightSummary> {
  const res = await apiFetch(withProfile(`${API_BASE}/night`, profile), { headers: { accept: "application/json" } });
  return await parseJson<NightSummary>(res);
}

export async function fetchAdminHealth(): Promise<AdminHealth> {
  const res = await apiFetch(`${API_BASE}/admin/health`, { headers: { accept: "application/json" } });
  return await parseJson<AdminHealth>(res);
}

/**
 * When each host last completed a nightly run.
 *
 * Its own call rather than part of the board load: a stale run is exactly the
 * situation where other calls may be failing, and this is the one that explains
 * why. It must not be taken down with them.
 */
export async function fetchRunStatus(profile: string): Promise<RunStatusView> {
  const res = await apiFetch(withProfile(`${API_BASE}/run-status`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<RunStatusView>(res);
}

/** Mint a single-use reset code for an account. Admin only; returned once. */
export async function createResetCode(
  id: string,
): Promise<{ username: string; code: string; expires_in_minutes: number }> {
  const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(id)}/reset-code`, {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
  return await parseJson<{ username: string; code: string; expires_in_minutes: number }>(res);
}

/**
 * Redeem a reset code and set a password.
 *
 * Not through `apiFetch`: this is called by somebody who is not signed in, and
 * routing a 401 here into "show the sign-in screen" would bounce them off the
 * form they are trying to use.
 */
export async function redeemResetCode(
  username: string,
  code: string,
  newPassword: string,
): Promise<SessionUser> {
  const res = await fetch(`${API_BASE}/auth/reset`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, code, new_password: newPassword }),
  });
  const data = await parseJson<{ user: SessionUser }>(res);
  return data.user;
}

/**
 * Confirm an address from the link in the signup mail.
 *
 * No session, deliberately: somebody who cannot sign in yet is exactly who
 * completes this, so it uses a bare fetch like the reset above rather than
 * `apiFetch`, which assumes one.
 */
export async function verifyEmail(username: string, token: string): Promise<SessionUser> {
  const res = await fetch(`${API_BASE}/auth/verify-email`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, token }),
  });
  const data = await parseJson<{ user: SessionUser }>(res);
  return data.user;
}

/**
 * Ask for the confirmation email again.
 *
 * Takes the password because that is what proves the asker owns the account —
 * without it this would say whether a username exists, and would let anybody
 * make mail arrive at somebody else's address.
 */
export async function resendVerification(
  username: string,
  password: string,
): Promise<{ already_confirmed?: boolean }> {
  const res = await fetch(`${API_BASE}/auth/resend-verification`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return parseJson<{ already_confirmed?: boolean }>(res);
}

export async function fetchProfiles(): Promise<ProfilesResponse> {
  const res = await apiFetch(`${API_BASE}/profiles`, { headers: { accept: "application/json" } });
  const data = await parseJson<ProfilesResponse>(res);
  if (!data || !Array.isArray(data.profiles)) {
    throw new Error("malformed_profiles_response");
  }
  return data;
}

/** The jobs table's rows: the board's columns only (see `BoardJob`). */
export async function fetchJobs(profile: string): Promise<BoardJob[]> {
  const res = await apiFetch(withProfile(`${API_BASE}/jobs?fields=board`, profile), {
    headers: { accept: "application/json" },
  });
  const jobs = await parseJson<BoardJob[]>(res);
  if (!Array.isArray(jobs)) {
    throw new Error("malformed_jobs_response");
  }
  return jobs;
}

/**
 * The token some installations require for settings mutations.
 *
 * Held in memory for the session rather than in localStorage. A token in
 * localStorage survives the tab, which turns a shared or borrowed browser into a
 * standing key — and the whole reason the gate exists is that this server has no
 * login of its own. Retyping it after a refresh is the correct cost.
 */
let adminToken = "";

export function setAdminToken(value: string): void {
  adminToken = value;
}

export function hasAdminToken(): boolean {
  return adminToken !== "";
}

function adminHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (adminToken !== "") headers["x-seeker-token"] = adminToken;
  return headers;
}

/**
 * The signed-in account: the name on it, and the addresses employers write to.
 *
 * Not profile-scoped. An account can own more than one profile and there is
 * still only one login, one name and one set of addresses behind them.
 */
export async function fetchAccount(): Promise<AccountView> {
  const res = await apiFetch(`${API_BASE}/account`, { headers: { accept: "application/json" } });
  return await parseJson<AccountView>(res);
}

export async function saveDisplayName(name: string): Promise<AccountView> {
  const res = await apiFetch(`${API_BASE}/account`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ display_name: name }),
  });
  return await parseJson<AccountView>(res);
}

/**
 * Replace the whole address list.
 *
 * Whole rather than row by row, because addresses have no ids -- they are just
 * addresses -- so a partial update would have nothing to name a row by.
 */
export async function saveAddresses(input: {
  primary_track: boolean;
  secondary: Array<{ address: string; track: boolean }>;
}): Promise<AccountView> {
  const res = await apiFetch(`${API_BASE}/account/addresses`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return await parseJson<AccountView>(res);
}

/**
 * Start setting up two-step sign-in.
 *
 * Returns the secret and the scan URI and changes nothing about signing in.
 * Enabling only happens once a code has been proved, so an abandoned setup
 * leaves the account exactly as it was.
 */
export async function beginTwoFactor(): Promise<{ secret: string; uri: string }> {
  const res = await apiFetch(`${API_BASE}/account/2fa/begin`, { method: "POST" });
  return await parseJson<{ secret: string; uri: string }>(res);
}

/** Prove the app is showing the right code. The recovery codes come back once. */
export async function enableTwoFactor(code: string): Promise<{ recovery: string[]; account: AccountView }> {
  const res = await apiFetch(`${API_BASE}/account/2fa/enable`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return await parseJson<{ recovery: string[]; account: AccountView }>(res);
}

export async function disableTwoFactor(password: string): Promise<AccountView> {
  const res = await apiFetch(`${API_BASE}/account/2fa/disable`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  return await parseJson<AccountView>(res);
}

export async function fetchSettings(profile: string): Promise<SettingsViewData> {
  const res = await apiFetch(withProfile(`${API_BASE}/settings`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<SettingsViewData>(res);
}

/**
 * Set one Operator Profile bullet in USER.md.
 *
 * Returns the re-parsed entries and the re-derived answer bank, so the page can
 * show what the pipeline's own parser made of the edit rather than what the
 * endpoint believed it wrote.
 */
export async function saveOperatorEntry(
  profile: string,
  label: string,
  value: string,
): Promise<{ entries: OperatorEntry[]; bank: ApplyAnswerBank | null }> {
  const res = await apiFetch(withProfile(`${API_BASE}/settings/operator`, profile), {
    method: "PUT",
    headers: adminHeaders(),
    body: JSON.stringify({ label, value }),
  });
  return await parseJson<{ entries: OperatorEntry[]; bank: ApplyAnswerBank | null }>(res);
}

export async function fetchSotSections(profile: string): Promise<SotSections> {
  const res = await apiFetch(withProfile(`${API_BASE}/settings/sot-sections`, profile));
  return await parseJson<SotSections>(res);
}

export async function saveSotSection(
  profile: string,
  section: "education" | "skills" | "resumeSummary" | "resumeContactLine",
  content: string,
): Promise<SotSections> {
  const res = await apiFetch(withProfile(`${API_BASE}/settings/sot-sections`, profile), {
    method: "PUT",
    headers: adminHeaders(),
    body: JSON.stringify({ section, content }),
  });
  return await parseJson<SotSections>(res);
}

export async function savePolicy(
  profile: string,
  patch: PolicyPatch,
): Promise<PolicySettings> {
  const res = await apiFetch(withProfile(`${API_BASE}/settings/policy`, profile), {
    method: "PUT",
    headers: adminHeaders(),
    body: JSON.stringify(patch),
  });
  return await parseJson<PolicySettings>(res);
}

/**
 * Choose where judgement comes from.
 *
 * Not profile-scoped: it is a property of the installation, and both containers
 * read the same `config/seeker.json`.
 */
export async function saveModelAccess(mode: ModelAccess): Promise<Judgement> {
  const res = await apiFetch(`${API_BASE}/settings/model-access`, {
    method: "PUT",
    headers: adminHeaders(),
    body: JSON.stringify({ mode }),
  });
  return await parseJson<Judgement>(res);
}

/**
 * This account's own notification preferences.
 *
 * No admin header and no profile parameter: the endpoint always reads and
 * writes the caller's own record, because whether somebody wants mail and at
 * which address is a personal detail rather than a profile one.
 */
export interface NotifySettings {
  signals: boolean;
  email: string | null;
  last_notified: string | null;
  /** Whether this host can actually send. Reported rather than implied. */
  transport_configured: boolean;
}

export async function fetchNotifications(): Promise<NotifySettings> {
  const res = await apiFetch(`${API_BASE}/notifications`);
  return await parseJson<NotifySettings>(res);
}

export async function saveNotifications(
  signals: boolean,
  email: string,
): Promise<NotifySettings> {
  const res = await apiFetch(`${API_BASE}/notifications`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ signals, email }),
  });
  return await parseJson<NotifySettings>(res);
}

/**
 * Whether this account has connected a mailbox, and whether it may be read.
 *
 * Two separate facts, deliberately. `connected` is whether Google was asked;
 * `consent` is whether this system was permitted. The panel shows both because
 * implying one from the other is the mistake the whole design avoids.
 */
export interface GmailSettings {
  connected: boolean;
  address: string | null;
  connected_at: string | null;
  /** Whether this host has an OAuth client at all. */
  configured: boolean;
  consent: boolean;
}

export async function fetchGmail(): Promise<GmailSettings> {
  const res = await apiFetch(`${API_BASE}/gmail`);
  return await parseJson<GmailSettings>(res);
}

/** Returns where to send the person. Nothing is granted until they arrive. */
export async function startGmailConnect(): Promise<{ url: string }> {
  const res = await apiFetch(`${API_BASE}/gmail/connect`, { method: "POST" });
  return await parseJson<{ url: string }>(res);
}

export async function disconnectGmail(): Promise<{ forgotten: boolean; detail: string }> {
  const res = await apiFetch(`${API_BASE}/gmail`, { method: "DELETE" });
  return await parseJson<{ forgotten: boolean; detail: string }>(res);
}

/** One kind of work somebody is looking for. */
export interface TrackSettings {
  id: string;
  label: string;
  keywords: string[];
  /** Set when this track's allowlist was hand-written. Shown, never rewritten. */
  customPattern: string | null;
}

/**
 * Record that this account has seen the welcome.
 *
 * Failure is swallowed by the caller: the worst case is a greeting shown twice,
 * and blocking somebody's first minute on a write that does not matter would be
 * the wrong trade in the wrong direction.
 */
export async function markWelcomed(): Promise<void> {
  const res = await apiFetch(`${API_BASE}/auth/welcomed`, {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
  await parseJson<unknown>(res);
}

export interface SeekConnectState {
  running: boolean;
  started_at: string | null;
  /**
   * Why this host cannot sign in at all, or null when it can.
   *
   * Reported by the GET rather than discovered by the POST, because the copy of
   * Seeker serving a public site runs in a container with no browser and no mail
   * reader -- so on that host the button could never work, and the failure it
   * would produce blames the mailbox. Drawing the button there and letting
   * somebody find out is the same defect as a Register link on an install that
   * refuses signups.
   */
  blocked: string | null;
}

/**
 * Start a SEEK sign-in.
 *
 * Answers 202 immediately; the work continues on the server. Whether it worked
 * is read from the session state on the settings endpoint afterwards, because a
 * run that exits cleanly having written no token is a failure and only the
 * session can say.
 */
export async function connectSeek(profile: string): Promise<void> {
  const res = await apiFetch(withProfile(`${API_BASE}/seek/connect`, profile), {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
  await parseJson<unknown>(res);
}

export async function seekConnectState(profile: string): Promise<SeekConnectState> {
  const res = await apiFetch(withProfile(`${API_BASE}/seek/connect`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<SeekConnectState>(res);
}

export interface SearchSettings {
  boards: { seek: boolean; jora: boolean; workforce: boolean; workable: boolean };
  location: string;
  keywords: string[];
  /** Set when the allowlist was hand-written. The app shows it and does not touch it. */
  customPattern: string | null;
  /**
   * Declared tracks, or empty for a profile with one search.
   *
   * Empty means "one search, edited through `keywords`" and never "no searches".
   */
  tracks: TrackSettings[];
}

/** One employer job board on a profile's list. */
export interface EmployerEntry {
  company: string;
  ats: string;
  slug: string;
  /**
   * `linked` — the address was published on the employer's own site.
   * `guessed` — it was constructed from their domain and a board answered.
   * Absent on entries added before this was recorded, which is not the same as
   * either and is shown as such.
   */
  confirmed_by?: "linked" | "guessed";
  confirmed_at?: string;
  confirmed_username?: string;
}

/** A board found by searching a company's website. */
export interface DiscoveredBoard {
  company: string;
  ats: string;
  slug: string;
  postings: number;
  found_on: string;
  quote: string;
}

export interface BoardSearch {
  domain: string;
  pages_read: string[];
  /** Published by the employer on their own site. */
  linked: DiscoveredBoard[];
  /** Constructed from their domain, and something answered. Needs an eye on it. */
  guessed: DiscoveredBoard[];
}

export async function fetchEmployers(
  profile: string,
): Promise<{ enabled: boolean; sources: EmployerEntry[] }> {
  const res = await apiFetch(`${API_BASE}/employers?profile=${encodeURIComponent(profile)}`);
  return parseJson(res);
}

export async function searchEmployerBoards(profile: string, domain: string): Promise<BoardSearch> {
  const res = await apiFetch(`${API_BASE}/employers/discover?profile=${encodeURIComponent(profile)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ domain }),
  });
  return parseJson(res);
}

export async function addEmployerBoard(
  profile: string,
  domain: string,
  entry: { company: string; ats: string; slug: string },
): Promise<EmployerEntry> {
  const res = await apiFetch(`${API_BASE}/employers?profile=${encodeURIComponent(profile)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ domain, entry }),
  });
  return parseJson(res);
}

export async function fetchSearchConfig(profile: string): Promise<SearchSettings> {
  const res = await apiFetch(`${API_BASE}/search-config?profile=${encodeURIComponent(profile)}`);
  return await parseJson<SearchSettings>(res);
}

export interface SearchEditInput {
  boards: SearchSettings["boards"];
  location: string;
  keywords: string[];
  /** Omit to leave the file's tracks untouched. */
  tracks?: Array<{ id: string; label: string; keywords: string[] }>;
}

export async function saveSearchConfig(
  profile: string,
  edit: SearchEditInput,
): Promise<SearchSettings> {
  const res = await apiFetch(`${API_BASE}/search-config?profile=${encodeURIComponent(profile)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(edit),
  });
  return await parseJson<SearchSettings>(res);
}

export async function saveApiKey(key: string): Promise<KeyStatus> {
  const res = await apiFetch(`${API_BASE}/settings/key`, {
    method: "PUT",
    headers: adminHeaders(),
    body: JSON.stringify({ key }),
  });
  return await parseJson<KeyStatus>(res);
}

export async function clearApiKey(): Promise<KeyStatus> {
  const res = await apiFetch(`${API_BASE}/settings/key`, {
    method: "DELETE",
    headers: adminHeaders(),
  });
  return await parseJson<KeyStatus>(res);
}

/**
 * Source of Truth readiness and artefact staleness.
 *
 * Fetched on demand rather than on the board's poll: both halves spawn a
 * pipeline script, and the staleness half reads every evaluation on disk.
 */
export async function fetchProfileHealth(profile: string): Promise<ProfileHealth> {
  const res = await apiFetch(withProfile(`${API_BASE}/profile/health`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<ProfileHealth>(res);
}

export async function fetchReminders(profile: string): Promise<RemindersView> {
  const res = await apiFetch(withProfile(`${API_BASE}/reminders`, profile), {
    headers: { accept: "application/json" },
  });
  const view = await parseJson<RemindersView>(res);
  if (!view || !Array.isArray(view.reminders)) {
    throw new Error("malformed_reminders_response");
  }
  return view;
}

/**
 * The scraped-ad summary. `counts` is what the board polls with: the totals and
 * `rows_omitted`, no rows. `full` is the Scraped ads tab's read, every row with
 * its body for the text search.
 */
export async function fetchScrapedAds(profile: string, detail: "counts" | "full"): Promise<ScrapeSummary> {
  const res = await apiFetch(withProfile(`${API_BASE}/raw${detail === "counts" ? "?counts=1" : ""}`, profile), {
    headers: { accept: "application/json" },
  });
  const summary = await parseJson<ScrapeSummary>(res);
  if (!summary || !Array.isArray(summary.ads)) {
    throw new Error("malformed_raw_response");
  }
  return summary;
}

export async function fetchJobDetail(profile: string, id: string): Promise<JobDetail> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}`, profile),
    { headers: { accept: "application/json" } },
  );
  const detail = await parseJson<JobDetail>(res);
  if (!detail || !detail.job) {
    throw new Error("malformed_job_detail_response");
  }
  return detail;
}

// Both correspondence calls return the whole detail payload rather than the one
// entry, so the timeline re-sorts server-side instead of being patched here.
export async function logCorrespondence(
  profile: string,
  id: string,
  entry: NewCorrespondence,
): Promise<JobDetail> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/correspondence`, profile),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(entry),
    },
  );
  return parseJson<JobDetail>(res);
}

export async function deleteCorrespondence(
  profile: string,
  id: string,
  entryId: string,
): Promise<JobDetail> {
  const res = await apiFetch(
    withProfile(
      `${API_BASE}/jobs/${encodeURIComponent(id)}/correspondence/${encodeURIComponent(entryId)}`,
      profile,
    ),
    { method: "DELETE" },
  );
  return parseJson<JobDetail>(res);
}

export async function fetchAnalytics(profile: string): Promise<Analytics> {
  const res = await apiFetch(withProfile(`${API_BASE}/analytics`, profile), {
    headers: { accept: "application/json" },
  });
  const data = await parseJson<Analytics>(res);
  if (!data || !Array.isArray(data.velocity)) {
    throw new Error("malformed_analytics_response");
  }
  return data;
}

/**
 * Update the operator's own fields on a role.
 *
 * `null` clears a field and an absent key leaves it alone, matching the server:
 * without the distinction there is no way to remove a deadline once set.
 */
export type MetaPatch = {
  [K in keyof Omit<JobMeta, "updated_at">]?: JobMeta[K] | null;
};

export async function patchMeta(
  profile: string,
  id: string,
  patch: MetaPatch,
): Promise<JobDetail> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/meta`, profile),
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  return parseJson<JobDetail>(res);
}

export async function setAction(
  profile: string,
  id: string,
  actionId: ActionId,
  state: "done" | "dismissed" | "open",
): Promise<JobDetail> {
  const res = await apiFetch(
    withProfile(
      `${API_BASE}/jobs/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}`,
      profile,
    ),
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state }),
    },
  );
  return parseJson<JobDetail>(res);
}

export async function patchStatus(
  profile: string,
  id: string,
  status: JobStatus,
): Promise<DashboardJob> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/status`, profile),
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status }),
    },
  );
  return parseJson<DashboardJob>(res);
}

/**
 * Thresholds and letter templates, from the server's config file.
 *
 * Fetched rather than hardcoded so the UI's explanation of why a role has no
 * tailored resume stays true if the threshold is ever tuned.
 */
export async function fetchConfig(): Promise<SeekerConfig> {
  const res = await apiFetch(`${API_BASE}/config`, { headers: { accept: "application/json" } });
  return parseJson<SeekerConfig>(res);
}

export async function fetchVariants(profile: string): Promise<VariantSummary[]> {
  const res = await apiFetch(withProfile(`${API_BASE}/variants`, profile), {
    headers: { accept: "application/json" },
  });
  const variants = await parseJson<VariantSummary[]>(res);
  if (!Array.isArray(variants)) throw new Error("malformed_variants_response");
  return variants;
}

/** Attach a pre-written variant, or pass null to detach. */
export async function setResumeVariant(
  profile: string,
  id: string,
  variant: string | null,
): Promise<JobDetail> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/resume-variant`, profile),
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ variant }),
    },
  );
  return parseJson<JobDetail>(res);
}

export async function fetchCoverLetter(profile: string, id: string): Promise<CoverLetterView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/cover-letter`, profile),
    { headers: { accept: "application/json" } },
  );
  return parseJson<CoverLetterView>(res);
}

/**
 * One editable field of a cover letter. Only the keys sent are overridden, and an
 * empty string is a real value — clearing the date is something you can want.
 */
export interface CoverLetterPatch {
  recipient?: string;
  company?: string;
  job_title?: string;
  date?: string;
  greeting?: string;
  paragraphs?: string[];
  sign_off?: string;
  template?: string;
}

export async function patchCoverLetter(
  profile: string,
  id: string,
  patch: CoverLetterPatch,
): Promise<CoverLetterView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/cover-letter`, profile),
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  return parseJson<CoverLetterView>(res);
}

/** Discard the operator's edits and fall back to the generated text. */
export async function revertCoverLetter(profile: string, id: string): Promise<CoverLetterView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/cover-letter/edits`, profile),
    { method: "DELETE" },
  );
  return parseJson<CoverLetterView>(res);
}

export async function renderCoverLetter(profile: string, id: string): Promise<CoverLetterView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/cover-letter/render`, profile),
    { method: "POST" },
  );
  return parseJson<CoverLetterView>(res);
}

/** Whether this role's letter can be written, and how the last attempt went. */
export async function fetchLetterWriteState(profile: string, id: string): Promise<LetterWriteState> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/cover-letter/write`, profile),
    { headers: { accept: "application/json" } },
  );
  return parseJson<LetterWriteState>(res);
}

/** Start writing this role's letter. Answers at once; poll the state. */
export async function writeCoverLetter(profile: string, id: string): Promise<LetterWriteState> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/cover-letter/write`, profile),
    { method: "POST" },
  );
  return parseJson<LetterWriteState>(res);
}

// Make my application.
//
// These calls do not use `parseJson`, which keeps only the server's sentence.
// The panel and the paste form need more than that: the status and the code say
// which refusal it was, and a refusal that comes after the ad was taken in
// carries the new role's id, without which a restricted or over-limit ad would
// vanish with only a sentence about it.

/** A refused application request, with the status and code the server gave. */
export class ApplicationRequestError extends Error implements RequestFailure {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly id: string | null;

  constructor(failure: RequestFailure) {
    super(failure.detail !== "" ? failure.detail : failure.code);
    this.name = "ApplicationRequestError";
    this.status = failure.status;
    this.code = failure.code;
    this.detail = failure.detail;
    this.id = failure.id;
  }
}

/** What the server writes when it refuses: a code, and where it wrote one a sentence and the role's id. */
interface ApplicationErrorBody {
  error?: unknown;
  detail?: unknown;
  id?: unknown;
}

async function parseApplicationJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      // Left null: the not-OK branch says what it can from the status.
    }
  }
  if (!res.ok) {
    const body: ApplicationErrorBody = typeof parsed === "object" && parsed !== null ? (parsed as ApplicationErrorBody) : {};
    throw new ApplicationRequestError({
      status: res.status,
      code: typeof body.error === "string" ? body.error : `request_failed_${String(res.status)}`,
      detail: typeof body.detail === "string" ? body.detail : "",
      id: typeof body.id === "string" ? body.id : null,
    });
  }
  // An answer that is OK and is not JSON (a proxy's page, an empty body) is not a state: handing back null
  // as one would fail later, inside the panel, as a TypeError instead of here as a request that failed.
  if (parsed === null) {
    throw new ApplicationRequestError({ status: res.status, code: "unreadable_response", detail: "", id: null });
  }
  return parsed as T;
}

/** Whether an application can be made for this role, how a run is going, and the application on file. */
export async function fetchApplicationState(profile: string, id: string): Promise<ApplicationState> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/application`, profile),
    { headers: { accept: "application/json" } },
  );
  return parseApplicationJson<ApplicationState>(res);
}

/**
 * Start making this role's application. Answers at once with the state (a run
 * in the background); poll `fetchApplicationState`. `again` replaces one already
 * made: without it the server answers 409 `pack_exists`.
 */
export async function makeApplication(profile: string, id: string, again = false): Promise<ApplicationState> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/application`, profile),
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      // The server refuses any key but `again`, so nothing else is ever sent.
      body: JSON.stringify(again ? { again: true } : {}),
    },
  );
  return parseApplicationJson<ApplicationState>(res);
}

/** The body of a paste that was taken in: 202 with a run started, or 200 with the ad waiting for a score. */
interface PasteResponseBody {
  id: string;
  started: boolean;
  waiting?: string;
  detail?: string;
  state: ApplicationState;
}

/**
 * Make an application for an ad that is not on the board: a link, or the ad's
 * text. Takes seconds (the ad is read first). A refusal after the ad was taken
 * in is an `ApplicationRequestError` whose `id` is the new role.
 */
export async function makeApplicationFromAd(profile: string, input: PastedAd): Promise<PasteResult> {
  const res = await apiFetch(withProfile(`${API_BASE}/applications/from-ad`, profile), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(input),
  });
  const body = await parseApplicationJson<PasteResponseBody>(res);
  return { id: body.id, started: body.started, waiting: body.waiting ?? null, detail: body.detail ?? null, state: body.state };
}

/** Where a file of the application on file is downloaded from. The name is one the pack lists. */
export function applicationFileUrl(profile: string, id: string, name: string): string {
  return withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/application/files/${encodeURIComponent(name)}`, profile);
}

// Contacts. Every mutating call returns the whole merged view rather than the
// one row, so the panel re-sorts server-side — confirming a contact changes
// where it sits in the list, and patching one row locally would leave it
// visually in the wrong place until the next reload.

export async function fetchContacts(profile: string, id: string): Promise<ContactsView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/contacts`, profile),
    { headers: { accept: "application/json" } },
  );
  return parseJson<ContactsView>(res);
}

/** Run the discovery step. Seconds with no provider; longer with one. */
export async function discoverContacts(profile: string, id: string): Promise<ContactsView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/contacts/discover`, profile),
    { method: "POST" },
  );
  return parseJson<ContactsView>(res);
}

export interface NewContactInput {
  email: string;
  name?: string;
  role_title?: string;
  /** Where they found it. Kept as the row's evidence, so it explains itself later. */
  note?: string;
}

export async function addContact(
  profile: string,
  id: string,
  input: NewContactInput,
): Promise<ContactsView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/contacts`, profile),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  return parseJson<ContactsView>(res);
}

export async function setContactDecision(
  profile: string,
  id: string,
  contactId: string,
  state: "confirmed" | "rejected" | "open",
  note?: string,
): Promise<ContactsView> {
  const res = await apiFetch(
    withProfile(
      `${API_BASE}/jobs/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}`,
      profile,
    ),
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state, note }),
    },
  );
  return parseJson<ContactsView>(res);
}

/** Only hand-added rows can be removed; a discovered one is rejected instead. */
export async function deleteContact(
  profile: string,
  id: string,
  contactId: string,
): Promise<ContactsView> {
  const res = await apiFetch(
    withProfile(
      `${API_BASE}/jobs/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}`,
      profile,
    ),
    { method: "DELETE" },
  );
  return parseJson<ContactsView>(res);
}

export async function verifyContact(
  profile: string,
  id: string,
  contactId: string,
): Promise<ContactsView> {
  const res = await apiFetch(
    withProfile(
      `${API_BASE}/jobs/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}/verify`,
      profile,
    ),
    { method: "POST" },
  );
  return parseJson<ContactsView>(res);
}

/** The follow-up draft. `contactId` picks who it is addressed to. */
export async function fetchOutreachDraft(
  profile: string,
  id: string,
  contactId?: string,
): Promise<OutreachDraft> {
  const base = `${API_BASE}/jobs/${encodeURIComponent(id)}/outreach`;
  const path = contactId ? `${base}?contact=${encodeURIComponent(contactId)}` : base;
  const res = await apiFetch(withProfile(path, profile), {
    headers: { accept: "application/json" },
  });
  return parseJson<OutreachDraft>(res);
}

// Resume URL helper — used by the Tailored Resume button. Same origin via proxy.
export function resumeUrl(profile: string, resumePath: string): string {
  const filename = resumePath.split(/[\\/]/).pop() ?? resumePath;
  return withProfile(`${API_BASE}/resumes/${encodeURIComponent(filename)}`, profile);
}

/**
 * URL for a rendered cover letter PDF.
 *
 * `v` is a cache-buster. Without it the browser serves the previous PDF from
 * cache after a re-render, so the operator edits a paragraph, hits render, opens
 * the letter and sees the old text — which reads as the edit having failed.
 */
export function coverLetterUrl(profile: string, id: string, version = ""): string {
  const base = withProfile(`${API_BASE}/cover-letters/${encodeURIComponent(`${id}.pdf`)}`, profile);
  return version === "" ? base : `${base}&v=${encodeURIComponent(version)}`;
}

export function jobUrl(url: string): string {
  return url;
}

// ------------------------------------------------------------------ auto-apply

export async function fetchApplyView(profile: string, id: string): Promise<ApplyView> {
  const res = await apiFetch(withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/apply`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<ApplyView>(res);
}

/** Build or rebuild the fill plan by running the pipeline step. */
export async function buildApplyPlan(profile: string, id: string): Promise<ApplyView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/apply/plan`, profile),
    { method: "POST", headers: { accept: "application/json" } },
  );
  return await parseJson<ApplyView>(res);
}

/**
 * Record the operator authorising this application.
 *
 * Throws when the server refuses because a question has no answer and no
 * decision. That throw is expected behaviour rather than an error condition —
 * the caller shows the message and lets them finish accounting for the gaps.
 */
export async function authoriseApply(
  profile: string,
  id: string,
  resolutions: FieldResolution[],
  note: string | undefined,
  planHash: string,
): Promise<ApplyView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/apply/authorise`, profile),
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      // The hash of the plan on screen, so the server refuses if the plan on
      // disk has moved since this page loaded.
      body: JSON.stringify({ resolutions, note, plan_hash: planHash }),
    },
  );
  return await parseJson<ApplyView>(res);
}

export async function revokeApplyAuthorisation(profile: string, id: string): Promise<ApplyView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/apply/authorise`, profile),
    { method: "DELETE", headers: { accept: "application/json" } },
  );
  return await parseJson<ApplyView>(res);
}

/**
 * Set one answer USER.md does not carry.
 *
 * The server answers 403 for any key USER.md is responsible for, and its message
 * says where the answer belongs. Nothing here filters the key list first: one
 * place enforcing that rule is better than two that can drift apart.
 */
export async function setApplyAnswer(
  profile: string,
  key: string,
  value: string,
): Promise<ApplyAnswerBank> {
  const res = await apiFetch(withProfile(`${API_BASE}/apply/answers`, profile), {
    method: "PUT",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ key, value }),
  });
  return await parseJson<ApplyAnswerBank>(res);
}

/** The person's imported LinkedIn connections, in summary. */
export async function fetchNetwork(profile: string): Promise<NetworkSummary> {
  const res = await apiFetch(withProfile(`${API_BASE}/network`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<NetworkSummary>(res);
}

/**
 * Replace the imported connections with this export.
 *
 * Sent as text, because the file can be larger than the JSON body limit. The
 * email column is dropped by the server and never stored.
 */
export async function importNetwork(profile: string, csv: string): Promise<NetworkSummary> {
  const res = await apiFetch(withProfile(`${API_BASE}/network`, profile), {
    method: "POST",
    headers: { "content-type": "text/csv", accept: "application/json" },
    body: csv,
  });
  return await parseJson<NetworkSummary>(res);
}

export async function deleteNetwork(profile: string): Promise<void> {
  const res = await apiFetch(withProfile(`${API_BASE}/network`, profile), { method: "DELETE" });
  await parseJson<{ ok: boolean }>(res);
}

/**
 * The referral target list for To do. Its own request, never part of the To do
 * payload, because that payload also builds the evening email.
 */
export async function fetchReferralTargets(profile: string): Promise<ReferralTargetsView> {
  const res = await apiFetch(withProfile(`${API_BASE}/referral-targets`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<ReferralTargetsView>(res);
}

export async function fetchNetworkMatches(profile: string): Promise<NetworkMatch[]> {
  const res = await apiFetch(withProfile(`${API_BASE}/network/matches`, profile), {
    headers: { accept: "application/json" },
  });
  return (await parseJson<{ matches: NetworkMatch[] }>(res)).matches;
}

/**
 * "I sent it": record a hand-sent application in the submission ledger, marked
 * as the person's own, and set the role to Applied. The ledger entry is what
 * stops the autopilot sending a copy of the same role. Answers 503, changing
 * nothing, when the ledger cannot be written.
 */
export async function markHandoverSent(profile: string, id: string): Promise<DashboardJob> {
  const res = await apiFetch(withProfile(`${API_BASE}/handovers/${encodeURIComponent(id)}/sent`, profile), {
    method: "POST",
    headers: { accept: "application/json" },
  });
  return await parseJson<DashboardJob>(res);
}

/** The graduate programmes this profile watches, as step 1k last read them. Reads only. */
export async function fetchProgrammes(profile: string): Promise<ProgrammeWatchView> {
  const res = await apiFetch(withProfile(`${API_BASE}/programmes`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<ProgrammeWatchView>(res);
}

/** The hand-send queue: at most five in-field early-career roles to send yourself. Reads only. */
export async function fetchHandSendQueue(profile: string): Promise<HandSendQueueView> {
  const res = await apiFetch(withProfile(`${API_BASE}/handovers/queue`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<HandSendQueueView>(res);
}

/**
 * "Not sending": take this role, and the same role under any other id, off the
 * hand-send queue. Writes no status. Answers with the queue as it now stands.
 */
export async function skipHandSendRole(profile: string, id: string): Promise<HandSendQueueView> {
  const res = await apiFetch(withProfile(`${API_BASE}/handovers/queue/${encodeURIComponent(id)}/skip`, profile), {
    method: "POST",
    headers: { accept: "application/json" },
  });
  return await parseJson<HandSendQueueView>(res);
}

/** The applications this person has to send themselves. Reads only. */
export async function fetchHandovers(profile: string): Promise<HandoverView> {
  const res = await apiFetch(withProfile(`${API_BASE}/handovers`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<HandoverView>(res);
}

export async function fetchApplyAnswers(profile: string): Promise<ApplyAnswerBank> {
  const res = await apiFetch(withProfile(`${API_BASE}/apply/answers`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<ApplyAnswerBank>(res);
}

/**
 * Record an ATS login. There is no password parameter and there will not be one.
 *
 * `passwordLocation` is free text saying where the operator filed it, such as
 * "1Password, personal vault". The server rejects a body carrying a `password`
 * key outright rather than dropping it, so no caller can believe it saved one.
 */
export async function addApplyAccount(
  profile: string,
  id: string,
  account: { host: string; username: string; passwordLocation?: string; note?: string },
): Promise<ApplyView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/apply/accounts`, profile),
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        host: account.host,
        username: account.username,
        password_location: account.passwordLocation,
        note: account.note,
      }),
    },
  );
  return await parseJson<ApplyView>(res);
}

export async function deleteApplyAccount(
  profile: string,
  id: string,
  index: number,
): Promise<ApplyView> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/jobs/${encodeURIComponent(id)}/apply/accounts/${index}`, profile),
    { method: "DELETE", headers: { accept: "application/json" } },
  );
  return await parseJson<ApplyView>(res);
}

export async function fetchAutopilot(profile: string): Promise<AutopilotView> {
  const res = await apiFetch(withProfile(`${API_BASE}/autopilot`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<AutopilotView>(res);
}

/** Set or clear the stop switch. Returns the refreshed view. */
export async function setAutopilotPause(
  profile: string,
  paused: boolean,
  reason?: string,
): Promise<AutopilotView> {
  const res = await apiFetch(withProfile(`${API_BASE}/autopilot/pause`, profile), {
    method: "PUT",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ paused, reason }),
  });
  return await parseJson<AutopilotView>(res);
}

/** Everything sent under the operator's name, grouped by day. Read-only. */
export async function fetchAutoApplications(profile: string): Promise<AutoApplicationsView> {
  const res = await apiFetch(withProfile(`${API_BASE}/auto-applications`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<AutoApplicationsView>(res);
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

export interface SessionUser {
  id: string;
  username: string;
  display_name: string;
  profiles: string[];
  admin: boolean;
  must_change_password: boolean;
  created_at: string;
  token_count: number;
  /**
   * Whether this account has been shown the welcome.
   *
   * Absent on a response from a server that predates the field, and
   * absent is read as "not yet" -- the failure that produces is one
   * extra greeting, and the other direction is somebody new getting no
   * orientation at all.
   */
  welcomed?: boolean;
}

export interface SessionView {
  authenticated: boolean;
  bootstrap_required: boolean;
  /**
   * The account being VIEWED — normally you, and somebody else while an
   * administrator is impersonating. The app renders this one, which is what
   * makes the view show what the other person actually sees.
   */
  user: SessionUser | null;
  /** Who is really signed in, when that differs from `user`. Null otherwise. */
  impersonator: SessionUser | null;
  service_token_configured: boolean;
  /**
   * Whether this install takes public signups.
   *
   * Sent only on the signed-out branches, so it is optional here rather than
   * required. Absent is treated as false everywhere it is read: a capability
   * flag that defaults to "yes, offer it" would put a Register link in front of
   * every install whose server predates this field.
   */
  registration_open?: boolean;
  /** Whether this host can send email at all. Same default reasoning as above. */
  mail_configured?: boolean;
}

export interface ConsentText {
  version: string;
  sha: string;
  text: string;
}

/** The mailbox-reading wording, for a signup with no invitation behind it. */
export async function fetchConsentText(): Promise<ConsentText> {
  const res = await fetch(`${API_BASE}/auth/consent`, { headers: { accept: "application/json" } });
  return await parseJson<ConsentText>(res);
}

export interface RegisterInput {
  displayName: string;
  password: string;
  email: string;
  discipline: string;
  consent: boolean;
  consentSha: string;
}

/** Create an account. Signs in on success, so the caller only has to reload. */
/** What a signup produced, so the screen can say what happens next. */
export interface RegisterOutcome {
  /** Whether the confirmation actually left this server. */
  verification_sent: boolean;
  /** Why not, verbatim from the provider. Null when it went. */
  verification_problem: string | null;
}

export async function register(input: RegisterInput): Promise<RegisterOutcome> {
  const res = await fetch(`${API_BASE}/auth/register`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      // No username. The server names the account from the address, because
      // that is the only identifier the person supplied and the handle is an
      // internal one -- see `handleFromEmail`.
      display_name: input.displayName,
      password: input.password,
      email: input.email,
      // Sent under the old name too, so a browser holding a cached bundle
      // against a newer server still registers rather than being refused for
      // an address it did supply.
      notify_email: input.email,
      discipline: input.discipline,
      consent: input.consent,
      consent_sha: input.consentSha,
    }),
  });
  const data = await parseJson<Partial<RegisterOutcome>>(res);
  return {
    verification_sent: data.verification_sent === true,
    verification_problem:
      typeof data.verification_problem === "string" ? data.verification_problem : null,
  };
}

/**
 * Ask for a reset code by email.
 *
 * Resolves for every outcome the server treats as ordinary, including "no such
 * account" -- that is the point of it, and a client that distinguished them
 * would hand back the username oracle the server just refused to be. Only a
 * rate limit or a broken server rejects.
 */
export async function requestPasswordReset(username: string): Promise<string> {
  const res = await fetch(`${API_BASE}/auth/forgot`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username }),
  });
  const data = await parseJson<{ detail?: string }>(res);
  return data.detail ?? "If that account exists, a reset code is on its way.";
}

/**
 * Who am I?
 *
 * Deliberately does NOT go through `apiFetch`'s 401 handler — this is the call
 * that decides whether to show the sign-in screen, so routing its own answer
 * back into "show the sign-in screen" would be circular. It answers 200 for
 * everybody, signed in or not.
 */
export async function fetchSession(): Promise<SessionView> {
  const res = await fetch(`${API_BASE}/auth/session`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  return await parseJson<SessionView>(res);
}

/**
 * The password was right and a second-step code is wanted.
 *
 * Its own type rather than a string match on the message, because the screen
 * has to tell this apart from a wrong password and the two are one status code
 * apart. `parseJson` throws away the machine-readable `error` and keeps only
 * the sentence, which is right nearly everywhere and wrong here.
 */
export class NeedsCode extends Error {}

export async function login(
  username: string,
  password: string,
  code?: string,
): Promise<SessionUser> {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password, code }),
  });

  // Read before parseJson, which would collapse this into a plain Error and
  // leave the screen guessing from wording.
  if (res.status === 401) {
    const text = await res.clone().text();
    let body: { error?: string; detail?: string } = {};
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      // Falls through to parseJson below, which produces the generic error.
    }
    if (body.error === "code_required" || body.error === "bad_code") {
      throw new NeedsCode(body.detail ?? "Enter the code from your authenticator app.");
    }
  }

  const data = await parseJson<{ user: SessionUser }>(res);
  return data.user;
}

export async function logout(): Promise<void> {
  await apiFetch(`${API_BASE}/auth/logout`, { method: "POST" });
}

/**
 * Start viewing the dashboard as another account.
 *
 * The whole session changes shape after this resolves, so callers reload rather
 * than patching state: every panel on screen belongs to the previous account.
 */
export async function startImpersonation(username: string): Promise<SessionUser> {
  const res = await apiFetch(`${API_BASE}/auth/impersonate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username }),
  });
  const data = await parseJson<{ viewing: SessionUser }>(res);
  return data.viewing;
}

export async function stopImpersonation(): Promise<void> {
  await apiFetch(`${API_BASE}/auth/impersonate`, { method: "DELETE" });
}

/**
 * Which profile directories already exist, so the first-run form can offer them.
 *
 * Gated on the one-time code, which is why it takes one. Profile slugs are
 * people's names, and listing them to anybody who can reach the login page would
 * say who uses this install.
 */
export async function bootstrapProfiles(code: string): Promise<ProfileSummary[]> {
  const res = await fetch(`${API_BASE}/auth/bootstrap/profiles`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const data = await parseJson<{ profiles: ProfileSummary[] }>(res);
  return Array.isArray(data.profiles) ? data.profiles : [];
}

export interface BootstrapRequest {
  code: string;
  username: string;
  displayName: string;
  password: string;
  /** Existing profile slugs this account should own. Empty is normal. */
  adopt?: string[];
  /** Scaffold a new profile and grant it. */
  createProfile?: { slug: string; name: string; discipline: string };
}

export async function bootstrap(req: BootstrapRequest): Promise<SessionUser> {
  const res = await fetch(`${API_BASE}/auth/bootstrap`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: req.code,
      username: req.username,
      display_name: req.displayName,
      password: req.password,
      adopt: req.adopt ?? [],
      create_profile: req.createProfile,
    }),
  });
  const data = await parseJson<{ user: SessionUser }>(res);
  return data.user;
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<SessionUser> {
  const res = await apiFetch(`${API_BASE}/auth/password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  });
  const data = await parseJson<{ user: SessionUser }>(res);
  return data.user;
}

// ---------------------------------------------------------------------------
// Access tokens, for the MCP server
// ---------------------------------------------------------------------------

/** One document somebody uploaded about themselves. See server/src/uploads.ts. */
export interface UploadRecord {
  name: string;
  bytes: number;
  uploaded_at: string;
  /** The document as text, or null when it could not be read. */
  text: string | null;
  /**
   * Why there is no text. Null when there is.
   *
   * Kept distinct from an empty string on purpose: "" reads as "this document
   * says nothing", which is a claim about the document, and the true claim is
   * about the reader.
   */
  unreadable: string | null;
}

/** What one document appears to be, and the phrase that decided it. */
export interface Triaged {
  name: string;
  kind: string;
  /** Empty when the guess came from the filename, which is not evidence. */
  because: string;
  useful: string;
}

export async function fetchUploads(
  profile: string,
): Promise<{ uploads: UploadRecord[]; triage: Triaged[] }> {
  const res = await apiFetch(withProfile(`${API_BASE}/uploads`, profile), {
    headers: { accept: "application/json" },
  });
  const data = await parseJson<{ uploads: UploadRecord[]; triage?: Triaged[] }>(res);
  return { uploads: data.uploads, triage: data.triage ?? [] };
}

/**
 * Store one document.
 *
 * Raw bytes with the name in a header rather than multipart, matching the
 * endpoint: there is no multipart parser in the server and adding one for a
 * single route is a parser's worth of surface for nothing.
 */
export async function uploadDocument(profile: string, file: File): Promise<UploadRecord> {
  const res = await apiFetch(withProfile(`${API_BASE}/uploads`, profile), {
    method: "POST",
    headers: {
      "content-type": file.type === "" ? "application/octet-stream" : file.type,
      "x-upload-name": file.name,
    },
    body: await file.arrayBuffer(),
  });
  return await parseJson<UploadRecord>(res);
}

/**
 * Store a document from a Google Drive or Google Docs link. It must be shared
 * "Anyone with the link can view"; the refusal says so when it is not.
 */
export async function uploadLink(profile: string, url: string): Promise<UploadRecord> {
  const res = await apiFetch(withProfile(`${API_BASE}/uploads/link`, profile), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
  return await parseJson<UploadRecord>(res);
}

/** Store a note typed into a box, filed like any other document. */
export async function uploadNote(profile: string, title: string, text: string): Promise<UploadRecord> {
  const res = await apiFetch(withProfile(`${API_BASE}/uploads/note`, profile), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title, text }),
  });
  return await parseJson<UploadRecord>(res);
}

export async function deleteUpload(profile: string, name: string): Promise<void> {
  await apiFetch(withProfile(`${API_BASE}/uploads/${encodeURIComponent(name)}`, profile), {
    method: "DELETE",
  });
}

export interface DesktopBuild {
  /** "win", "mac" or "linux". */
  platform: string;
  /** Where to get it. Relative to this server. */
  url: string;
  /** Human-readable, e.g. "94 MB". */
  size: string;
}

/**
 * Which installers this site actually has.
 *
 * Read from the server rather than hardcoded in the page, so a download button
 * exists only where a file does. An installer link that 404s is the same defect
 * as a Register link on an install that refuses signups: the page promises
 * something the server does not have.
 *
 * Open, like the download page itself -- somebody who has just been invited has
 * not signed in anywhere yet.
 */
export async function fetchDownloads(): Promise<DesktopBuild[]> {
  const res = await fetch(`${API_BASE}/downloads`, { headers: { accept: "application/json" } });
  const data = await parseJson<{ builds: DesktopBuild[] }>(res);
  return data.builds;
}

export interface RunnableStep {
  id: string;
  label: string;
}

export interface StepRun {
  step: string;
  running: boolean;
  ok: boolean;
  started_at: string;
  finished_at: string | null;
  /** The tail of what the step printed. Every one of them ends with its counts. */
  output: string;
}

/**
 * A named run of several steps.
 *
 * `steps` is carried so a screen can state what pressing this will do, and so
 * that statement can be checked against what the server will actually run
 * rather than against what a build happened to hardcode.
 */
export interface SequenceOffer {
  id: string;
  label: string;
  steps: string[];
}

export interface RunState {
  steps: RunnableStep[];
  /** Named runs of several steps, e.g. the whole search. */
  sequences: SequenceOffer[];
  runs: StepRun[];
}

export async function fetchRunState(profile: string): Promise<RunState> {
  const res = await apiFetch(withProfile(`${API_BASE}/run`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<RunState>(res);
}

/**
 * Start one pipeline step.
 *
 * Answers immediately; the work continues on the server. Whether it worked is
 * read back from `fetchRunState`, because these scripts report their counts
 * rather than their exit codes -- "0 written" and "the endpoint moved" are the
 * same exit code and different situations.
 */
/** Start a named sequence of steps -- the whole search, rather than one part. */
export async function runPipelineSequence(profile: string, name: string): Promise<void> {
  const res = await apiFetch(
    withProfile(`${API_BASE}/run/sequence/${encodeURIComponent(name)}`, profile),
    { method: "POST", headers: { "content-type": "application/json" } },
  );
  await parseJson<unknown>(res);
}

export async function runPipelineStep(profile: string, step: string): Promise<void> {
  const res = await apiFetch(withProfile(`${API_BASE}/run/${encodeURIComponent(step)}`, profile), {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
  await parseJson<unknown>(res);
}

export interface DraftBlock {
  id: string;
  /** The block exactly as it would be appended, heading and all. */
  markdown: string;
  /**
   * Lines copied verbatim out of the uploaded document.
   *
   * Shown beside the draft rather than hidden behind a disclosure. A wrong
   * transcription is invisible on its own and obvious next to its source, which
   * is the same reason every email signal quotes the employer sentence that
   * decided it.
   */
  evidence: string[];
  /** Bracketed placeholders left in the draft, which are blockers, not errors. */
  placeholders: string[];
}

/**
 * Ask the installation to draft blocks from a document already uploaded.
 *
 * Needs an API key on the host. Answers 422 with a reason when there is none,
 * which is the honest outcome rather than a failure: the same job is done by
 * connecting Claude over MCP, and the reason says so.
 *
 * This RETURNS drafts. Nothing is written until the person sends one through
 * `appendSotBlock` below, having read it.
 */
export async function draftSotBlocks(profile: string, upload: string): Promise<DraftBlock[]> {
  const res = await apiFetch(withProfile(`${API_BASE}/sot/draft`, profile), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ upload }),
  });
  const data = await parseJson<{ drafts: DraftBlock[] }>(res);
  return data.drafts;
}

/** Append one block to USER.md. The only write path there is. */
export async function appendSotBlock(profile: string, markdown: string): Promise<string[]> {
  const res = await apiFetch(withProfile(`${API_BASE}/sot/append`, profile), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ markdown }),
  });
  const data = await parseJson<{ ids: string[] }>(res);
  return data.ids;
}

export interface AccessToken {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export async function fetchTokens(): Promise<AccessToken[]> {
  const res = await apiFetch(`${API_BASE}/auth/tokens`, { headers: { accept: "application/json" } });
  const data = await parseJson<{ tokens: AccessToken[] }>(res);
  return data.tokens;
}

/** The plain token comes back exactly once. Nothing can read it again. */
export async function createAccessToken(name: string): Promise<{ id: string; token: string }> {
  const res = await apiFetch(`${API_BASE}/auth/tokens`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return await parseJson<{ id: string; token: string }>(res);
}

/** Delete your own account and everything held about you. The phrase is the confirmation. */
export async function deleteOwnAccount(confirm: string, password: string): Promise<{ removed_profiles: string[]; kept_shared_profiles: string[] }> {
  const res = await apiFetch(`${API_BASE}/account`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ confirm, password }),
  });
  return await parseJson<{ removed_profiles: string[]; kept_shared_profiles: string[] }>(res);
}

export async function deleteAccessToken(id: string): Promise<void> {
  await apiFetch(`${API_BASE}/auth/tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Administering accounts
// ---------------------------------------------------------------------------

/**
 * One account as the admin screen sees it.
 *
 * `SessionUser` plus the address they supplied. Null where they gave none,
 * which is a legitimate state -- an account with no address cannot be sent a
 * reset code and has to be given one by hand.
 */
export interface AdminUser extends SessionUser {
  notify_email: string | null;
}

export interface AdminUsersView {
  users: AdminUser[];
  profiles: string[];
}

export async function fetchUsers(): Promise<AdminUsersView> {
  const res = await apiFetch(`${API_BASE}/admin/users`, { headers: { accept: "application/json" } });
  return await parseJson<AdminUsersView>(res);
}

export interface NewUserRequest {
  username: string;
  display_name: string;
  password: string;
  admin?: boolean;
  profiles?: string[];
  create_profile?: { slug: string; name: string; discipline: string };
}

export async function createUser(request: NewUserRequest): Promise<SessionUser> {
  const res = await apiFetch(`${API_BASE}/admin/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const data = await parseJson<{ user: SessionUser }>(res);
  return data.user;
}

export async function updateUser(
  id: string,
  patch: { profiles?: string[]; admin?: boolean; display_name?: string },
): Promise<SessionUser> {
  const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  const data = await parseJson<{ user: SessionUser }>(res);
  return data.user;
}

export async function resetUserPassword(id: string, password: string): Promise<SessionUser> {
  const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(id)}/password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const data = await parseJson<{ user: SessionUser }>(res);
  return data.user;
}

export async function deleteUser(id: string): Promise<{ profiles_left_on_disk: string[] }> {
  const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  return await parseJson<{ profiles_left_on_disk: string[] }>(res);
}

// ---------------------------------------------------------------------------
// The setup guide
// ---------------------------------------------------------------------------

export interface SetupStepLink {
  label: string;
  href: string;
}

/** Where a step stands. Computed from the profile, never ticked by hand. */
export type SetupState = "done" | "todo" | "blocked" | "optional";

export interface SetupStep {
  id: string;
  title: string;
  state: SetupState;
  /** One line on why this step exists at all. */
  why: string;
  /** What to actually do, as ordered prose. */
  how: string[];
  /** What readiness said, where it said anything. */
  findings: string[];
  links: SetupStepLink[];
}

export interface SetupGuide {
  profile: string;
  generated_at: string;
  /** Steps done over steps that can be done. Optional steps are not counted. */
  progress: { done: number; total: number };
  steps: SetupStep[];
  /** Present when readiness could not be read at all. */
  error: string | null;
}

export async function fetchSetupGuide(profile: string): Promise<SetupGuide> {
  const res = await apiFetch(withProfile(`${API_BASE}/setup`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<SetupGuide>(res);
}

// ---------------------------------------------------------------- launchpad

export type CompletenessLevel = "empty" | "thin" | "good";

/** Whether the profile holds enough for the AI to do good work. See server/src/completeness.ts. */
export interface Completeness {
  level: CompletenessLevel;
  headline: string;
  missing: string[];
  counts: {
    entries_ready: number;
    entries_total: number;
    entries_waiting: number;
    uploads: number;
    answers_total: number;
    answers_missing: number;
  };
  error: string | null;
}

export async function fetchCompleteness(profile: string): Promise<Completeness> {
  const res = await apiFetch(withProfile(`${API_BASE}/profile/completeness`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<Completeness>(res);
}

export interface UsageTotals {
  calls: number;
  priced_calls: number;
  unpriced_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_usd: number;
}

export interface UsageSummary {
  profile: string;
  this_month: UsageTotals;
  all_time: UsageTotals;
  by_step: Record<string, UsageTotals>;
  price_source: string;
}

export interface AdminUsageRow extends UsageSummary {
  owners: string[];
}

export async function fetchAdminUsage(): Promise<AdminUsageRow[]> {
  const res = await apiFetch(`${API_BASE}/admin/usage`, { headers: { accept: "application/json" } });
  const data = await parseJson<{ profiles: AdminUsageRow[] }>(res);
  return data.profiles;
}

export interface LaunchpadState {
  ai: {
    in_force: "claude-code" | "claude-cli" | "api-key" | "local-router" | "none";
    model: string | null;
    server_can_judge: boolean;
    /**
     * The server can research employers and write the documents the autopilot
     * sends for this profile, so "Make my application" can run: it holds an AI
     * provider key, or Claude answers through the CLI for this profile (since
     * 23 October 2026). Absent on an older server.
     */
    prepares_documents?: boolean;
    /**
     * Claude through the CLI is set up for this profile, but the server has no
     * sign-in for it, so it is not answering (re-review Minor 2, 23 October
     * 2026). Absent on an older server.
     */
    claude_cli_unsigned?: boolean;
  };
  apply: {
    applying: boolean;
    enabled: boolean;
    consented: boolean;
    min_score: number;
    daily_cap: number;
  };
  usage: { this_month: UsageTotals; price_source: string };
  sequences: SequenceOffer[];
  runs: StepRun[];
}

export async function fetchLaunchpad(profile: string): Promise<LaunchpadState> {
  const res = await apiFetch(withProfile(`${API_BASE}/launchpad`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<LaunchpadState>(res);
}

/** Every special request, newest first, with results joined from the evaluations. */
export async function fetchSpecialRequests(profile: string): Promise<SpecialRequestsResponse> {
  const res = await apiFetch(withProfile(`${API_BASE}/special-requests`, profile), {
    headers: { accept: "application/json" },
  });
  return await parseJson<SpecialRequestsResponse>(res);
}

/** Ask for a search. It waits as pending until a Claude session does it. */
export async function createSpecialRequest(profile: string, text: string): Promise<SpecialRequestView> {
  const res = await apiFetch(withProfile(`${API_BASE}/special-requests`, profile), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ text }),
  });
  return (await parseJson<{ request: SpecialRequestView }>(res)).request;
}

/** Withdraw a request that has no results yet. */
export async function withdrawSpecialRequest(profile: string, id: string): Promise<void> {
  const res = await apiFetch(withProfile(`${API_BASE}/special-requests/${encodeURIComponent(id)}`, profile), {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  await parseJson<unknown>(res);
}

/** What needs the person: replies to act on, near diary dates, due closing dates. */
export async function fetchTodo(profile: string): Promise<TodoView> {
  const res = await apiFetch(withProfile(`${API_BASE}/todo`, profile), {
    headers: { accept: "application/json" },
  });
  const view = await parseJson<TodoView>(res);
  if (!view || !Array.isArray(view.replies)) throw new Error("malformed_todo_response");
  return view;
}

/**
 * Answer one question on the "Waiting for your answer" list. The server writes
 * only an item it offers, as a line in USER.md's Operator Profile, and returns
 * the line and the list as it now stands.
 */
export async function answerAwaitingQuestion(
  profile: string,
  questionKey: string,
  value: string,
): Promise<{ written: AwaitingAnswerWritten; todo: TodoView }> {
  const res = await apiFetch(withProfile(`${API_BASE}/todo/answers`, profile), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ question_key: questionKey, value }),
  });
  const body = await parseJson<{ written?: AwaitingAnswerWritten; todo?: TodoView }>(res);
  if (!body?.written || !body.todo || !Array.isArray(body.todo.replies)) throw new Error("malformed_answer_response");
  return { written: body.written, todo: body.todo };
}

/** A next-steps document written from an employer's reply, as markdown. */
export async function fetchPrep(profile: string, key: string): Promise<string> {
  const res = await apiFetch(withProfile(`${API_BASE}/prep/${encodeURIComponent(key)}`, profile), {
    headers: { accept: "application/json" },
  });
  const body = await parseJson<{ markdown?: unknown }>(res);
  if (typeof body?.markdown !== "string") throw new Error("malformed_prep_response");
  return body.markdown;
}

/** The notes to recruiters and due follow-ups. Drafts only: nothing here sends. */
export async function fetchOutreach(profile: string): Promise<OutreachView> {
  const res = await apiFetch(withProfile(`${API_BASE}/outreach`, profile), {
    headers: { accept: "application/json" },
  });
  const view = await parseJson<OutreachView>(res);
  if (!view || !Array.isArray(view.notes) || !Array.isArray(view.followups)) throw new Error("malformed_outreach_response");
  return view;
}

/** "I sent it": records that the person sent this note or follow-up themselves. Never sends it. */
export async function markOutreachSent(
  profile: string,
  kind: "recruiter-note" | "follow-up",
  jobId: string,
  via?: OutreachSentVia,
): Promise<OutreachView> {
  const res = await apiFetch(withProfile(`${API_BASE}/outreach/sent`, profile), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ kind, job_id: jobId, via }),
  });
  return await parseJson<OutreachView>(res);
}

/** "They asked me not to write again": no draft goes to this address again. */
export async function markOutreachOptOut(profile: string, jobId: string, address: string): Promise<OutreachView> {
  const res = await apiFetch(withProfile(`${API_BASE}/outreach/opt-out`, profile), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ job_id: jobId, address }),
  });
  return await parseJson<OutreachView>(res);
}

/** This week's speculative letters. Drafts only: nothing here sends. */
export async function fetchSpeculative(profile: string): Promise<SpeculativeView> {
  const res = await apiFetch(withProfile(`${API_BASE}/speculative`, profile), {
    headers: { accept: "application/json" },
  });
  const view = await parseJson<SpeculativeView>(res);
  if (!view || !Array.isArray(view.targets) || !Array.isArray(view.sent)) throw new Error("malformed_speculative_response");
  return view;
}

/** "I sent it", "Not this one" or "They asked me not to write again" on a speculative letter. Never sends anything. */
export async function markSpeculative(profile: string, action: "sent" | "skip" | "opt-out", employerKey: string): Promise<SpeculativeView> {
  const res = await apiFetch(withProfile(`${API_BASE}/speculative/${action}`, profile), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ employer_key: employerKey }),
  });
  return await parseJson<SpeculativeView>(res);
}

/** Mark replies as not a task, or dealt with. Returns the list as it now stands. */
export async function markRepliesHandled(profile: string, signalIds: string[], how: HandledHow): Promise<TodoView> {
  const res = await apiFetch(withProfile(`${API_BASE}/todo/handled`, profile), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ signal_ids: signalIds, how }),
  });
  return await parseJson<TodoView>(res);
}

/**
 * Add one stage to a role's diary.
 *
 * Reads the timeline as it is now and writes it back with the stage added,
 * because the route replaces the whole timeline: appending to a copy fetched
 * minutes ago would drop whatever was recorded in between.
 */
export async function appendStage(profile: string, jobId: string, stage: Stage): Promise<RoleTimeline> {
  const current = await fetchStages(profile, jobId);
  return await saveStages(profile, jobId, [...current.stages, stage]);
}
