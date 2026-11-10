// Seeker backend — serves a profile's sync directory to the dashboard.
// Endpoints:
//   GET    /api/health          -> { ok: true }. Open: the container healthcheck
//                                  calls it, and one that 401s makes
//                                  `restart: unless-stopped` cycle forever.
//   GET    /api/auth/session    -> who is signed in, or whether this install
//                                  needs its first account. Open.
//   POST   /api/auth/bootstrap  -> creates the first account. Open, gated on a
//                                  one-time code printed to the log; 409 once
//                                  any account exists.
//   POST   /api/auth/login      -> sets the session cookie. Open.
//   POST   /api/auth/logout     -> clears it. Open.
//   POST   /api/auth/password   -> changes your own. Session only, never a token.
//   GET    /api/auth/tokens     -> your access tokens. Never the secrets.
//   POST   /api/auth/tokens     -> mints one. The ONLY time it is ever returned.
//   DELETE /api/auth/tokens/:id -> revokes one
//   GET    /api/admin/users     -> accounts. Administrators only.
//   POST   /api/admin/users     -> creates one, optionally scaffolding a profile
//   PATCH  /api/admin/users/:id -> profiles, display name, admin flag
//   POST   /api/admin/users/:id/password -> sets a temporary one
//   DELETE /api/admin/users/:id -> removes the account, never the profile files
//   GET    /api/setup           -> the onboarding guide, computed from readiness
//   GET    /api/sot             -> the profile's USER.md, verbatim
//   GET    /api/queue           -> ads awaiting judgement, with bodies
//   POST   /api/evaluations     -> lands a scored batch through the pipeline's
//                                  own writer. 422 with the reason if refused.
//   POST   /api/cover-letters   -> the same, for letters
//   POST   /api/validate        -> runs the guardrail check
//   GET    /api/mcp/download    -> mcp/seeker-mcp.mjs
//   GET    /api/profiles        -> the profiles THIS caller may open, and which
//                                  one to open first
//   GET    /api/jobs            -> DashboardJob[] (with resume_ready flag)
//   GET    /api/raw             -> ScrapeSummary (scraped ads + pre-filter verdicts)
//   GET    /api/analytics       -> pipeline rates, funnel, velocity, company outcomes
//   GET    /api/profile/health  -> Source of Truth readiness + artefact staleness
//   GET    /api/reminders       -> closing dates and follow-ups falling due
//   GET    /api/settings        -> policy + API key status + SEEK session + operator details
//   GET    /api/settings/auth   -> whether settings mutations need a token
//   GET    /api/settings/operator -> the Operator Profile bullets in USER.md
//   PUT    /api/settings/operator -> sets one of those bullets, in USER.md itself
//   PUT    /api/settings/policy -> daily cap, score floor, pacing, on/off
//   PUT    /api/settings/model-access -> claude-code or api-key
//   PUT    /api/settings/key    -> stores the API key. Nothing ever returns it.
//   DELETE /api/settings/key    -> removes it
//   GET    /api/jobs/:id        -> JobDetail (evaluation + ad + verdict + timeline)
//   PATCH  /api/jobs/:id/meta   -> priority, closing date, notes, rejection reason
//   PATCH  /api/jobs/:id/status -> updates interactive status, persists override
//                                  optional `at` backdates it to when it happened
//   POST   /api/jobs/:id/correspondence      -> logs a message against the job
//   DELETE /api/jobs/:id/correspondence/:eid -> removes one logged message
//   PUT    /api/jobs/:id/actions/:actionId   -> ticks, dismisses or reopens an action
//   GET    /api/config          -> tailoring and cover-letter thresholds
//   GET    /api/variants        -> the profile's pre-written resume variants
//   PUT    /api/jobs/:id/resume-variant      -> attaches a variant, or detaches with null
//   GET    /api/jobs/:id/cover-letter        -> generated + merged letter
//   PATCH  /api/jobs/:id/cover-letter        -> saves the operator's edits
//   DELETE /api/jobs/:id/cover-letter/edits  -> reverts to the generated text
//   POST   /api/jobs/:id/cover-letter/render -> re-renders the PDF
//   GET    /api/jobs/:id/contacts            -> discovered + operator contacts
//   POST   /api/jobs/:id/contacts/discover   -> runs the discovery step
//   POST   /api/jobs/:id/contacts            -> adds an address found by hand
//   PUT    /api/jobs/:id/contacts/:cid       -> confirms, rejects or reopens one
//   DELETE /api/jobs/:id/contacts/:cid       -> removes a hand-added address
//   POST   /api/jobs/:id/contacts/:cid/verify -> re-checks deliverability
//   GET    /api/jobs/:id/outreach            -> a follow-up draft + mailto link
//   GET    /api/outreach                     -> notes to recruiters and due follow-ups (drafts only)
//   POST   /api/outreach/sent                -> records that the person sent one
//   POST   /api/outreach/opt-out             -> records that someone asked not to be written to
//   GET    /api/speculative                  -> this week's speculative letters (drafts only)
//   POST   /api/speculative/sent             -> records that the person sent one
//   POST   /api/speculative/skip             -> "Not this one": the employer leaves the list for 90 days
//   POST   /api/speculative/opt-out          -> records that the employer asked not to be written to
//   GET    /api/apply/answers                -> the profile's application-answer bank
//   PUT    /api/apply/answers                -> sets one answer USER.md does not carry
//   GET    /api/jobs/:id/apply               -> fill plan + authorisation + accounts
//   POST   /api/jobs/:id/apply/plan          -> builds or rebuilds the fill plan
//   POST   /api/jobs/:id/apply/authorise     -> records the operator authorising it
//   DELETE /api/jobs/:id/apply/authorise     -> withdraws that authorisation
//   POST   /api/jobs/:id/apply/accounts      -> records an ATS login (never a password)
//   DELETE /api/jobs/:id/apply/accounts/:i   -> removes one
//   GET    /api/resumes/:name   -> the PDF (or 404 / 400)
//   GET    /api/cover-letters/:name          -> the letter PDF (or 404 / 400)
//
// Every data endpoint takes an optional ?profile=<slug>. Omitted, it serves the
// caller's own first profile — NOT an installation-wide default, which on a
// shared install would be somebody else's.
//
// Everything except the paths marked "Open" above is behind `requireAuth`, which
// is registered before any route so that a handler added later is behind the wall
// by default rather than by somebody remembering. Ownership is checked in exactly
// one place, `resolveDirs`; see docs/multi-user.md for why that matters and what
// breaks it.

import express from "express";
import { deleteAccountAndData } from "./account-delete.js";
import type { Request, Response } from "express";
import cors from "cors";
import compression from "compression";
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { getConsentText, postForgot, postRegister } from "./self-serve.js";
import { buildPath, listBuilds } from "./downloads.js";
import {
  APPLY_CONSENT_TEXT,
  APPLY_CONSENT_VERSION,
  applyConsentDigest,
} from "./apply-consent.js";
import { getLedger, postLedger } from "./ledger-routes.js";
import {
  draftBlocksFrom,
  writeRawAds,
  writeEmailSignals as writeEmailSignalsBatch,
  lastJsonLine,
  applicationRunName,
  ingestAd,
  ingestMessage,
  makeApplicationFor,
  isRunnableStep,
  isSequence,
  SEQUENCES,
  discoverEmployerBoards,
  runSequence,
  stepSummary,
  runnableSteps,
  runStep,
  seekLogin,
  seekLoginBlocker,
  usesModel,
} from "./pipeline-run.js";
import { deleteUpload, listUploads, MAX_UPLOAD_BYTES, MAX_UPLOADS_PER_PROFILE, saveUpload } from "./uploads.js";
import {
  describeDocxProblem,
  describeDriveLinkProblem,
  describeFetchProblem,
  docxToText,
  fetchGoogleDocument,
  noteAsUpload,
  parseDriveLink,
  storableFromFetched,
} from "./intake.js";
import { readCompleteness } from "./completeness.js";
import { readUsage } from "./usage.js";
import { buildWorkerBundle } from "./worker-bundle.js";
import { serverPreparesJustInTime } from "./fresh-documents.js";
import { addEmployer, listEmployers } from "./employers-edit.js";
import { triageAll } from "./triage.js";
import { postMcp } from "./mcp-http.js";
import {
  beginTwoFactor,
  disableTwoFactor,
  enableTwoFactor,
  getAccount,
  patchAccount,
  putAddresses,
} from "./account.js";
import { appendBlocks } from "./sot-append.js";
import {
  getDashboardJob,
  listDashboardJobs,
  setStatus,
  resolveResume,
  toBoardJob,
  type DashboardJob,
} from "./store.js";
import {
  deleteGmail,
  getGmail,
  getGmailCallback,
  postGmailConnect,
} from "./gmail-routes.js";
import { readSearch, readSearchFile, writeSearch } from "./search-config.js";
import { listScrapedAds } from "./raw.js";
import { getJobDetail } from "./detail.js";
import {
  addCorrespondence,
  removeCorrespondence,
  type NewCorrespondence,
} from "./correspondence.js";
import { isActionId, setActionRecord } from "./actions.js";
import { coerceMetaPatch, updateMeta } from "./meta.js";
import { buildAnalytics } from "./analytics.js";
import { getProfileHealth } from "./profile-health.js";
import { buildSetupGuide } from "./setup-guide.js";
import {
  getQueue,
  getSourceOfTruth,
  postCoverLetters,
  postEvaluations,
  postValidate,
} from "./mcp-routes.js";
import { buildReminders } from "./reminders.js";
import {
  ProfileEditRefused,
  readOperatorEntries,
  setOperatorEntry,
} from "./operator-profile.js";
import { readSotSections, SectionEditRefused, setSotSection } from "./sot-sections.js";
import {
  claudeCliCoverage,
  clearKey,
  ENABLE_CONFIRMATION,
  readJudgement,
  scoringLeftToSession,
  readKeyStatus,
  readPolicySettings,
  readPolicyFileFor,
  readSeekConnection,
  SettingsRefused,
  writeKey,
  writeModelAccess,
  writePolicySettings,
  type PolicyPatch,
} from "./settings.js";
import { getAutopilotView, setPause } from "./autopilot.js";
import { summariseNight } from "./night-summary.js";
import { mailConfigured } from "./mail.js";
import { hostname } from "node:os";
import { getOutcomes } from "./outcomes.js";
import { listHandovers, markSentByHand, NotOnHandoverList } from "./handovers.js";
import { LedgerUnavailable } from "./ledger-routes.js";
import { LockHeldError } from "./file-lock.js";
import { buildHandSendQueue, HandSendSkipsUnreadable, NotInHandSendQueue, skipQueuedRole } from "./hand-send-queue.js";
import {
  deleteNetwork,
  importNetwork,
  NetworkImportError,
  networkMatches,
  readNetwork,
  summarise as summariseNetwork,
} from "./network.js";
import { listReferralTargets, NetworkUnreadable } from "./referral-targets.js";
import { employerRatingFor, readEmployerRatings } from "./employer-ratings.js";
import { readBlockMirror, recordSpecialRequest } from "./pipeline-run.js";
import {
  BadRequestText,
  createRequest,
  isSafeRequestId,
  listRequests,
  RequestAlreadyDone,
  RequestNotFound,
  withdrawRequest,
} from "./special-requests.js";
import { jobIdParam } from "./job-id-guard.js";
import { lockBusy, modelRunBusy } from "./busy.js";
import {
  blockerFor,
  evictFinishedRuns,
  keepTail,
  lastStep,
  ledgerBlocker,
  listPacksOnServer,
  packFileAllowed,
  parseFromAd,
  parseStartBody,
  pasteLimiter,
  providerRouteKind,
  RateWindow,
  readBudget,
  readPackOnServer,
  reasonFromOutput,
  runReason,
  sameEmployer,
  type ApplicationState,
  type PackManifest,
  type RoleContext,
} from "./application-pack.js";
import { originAllowed } from "./cors-origins.js";
import { coerceStages, readTimeline, upcoming, writeTimeline } from "./stages.js";
import { calendarFileName, stageCalendar } from "./stage-ics.js";
import { coerceDebriefs, DebriefsUnreadable, readRoleDebriefs, writeRoleDebriefs } from "./debriefs.js";
import { buildTodo, markHandled, TodoRequestError } from "./todo.js";
import { programmeWatchView, ProgrammeWatchUnreadable } from "./programmes.js";
import { answerAwaiting, AwaitingRequestError } from "./awaiting-answers.js";
import { buildOutreachView, markOptedOut, markOutreachSent, OutreachRequestError } from "./outreach-drafts.js";
import { OutreachRecordUnreadable } from "./outreach-record.js";
import {
  buildSpeculativeView,
  markSpeculativeOptOut,
  markSpeculativeSent,
  markSpeculativeSkipped,
  SpeculativeRequestError,
  SpeculativeTargetsUnreadable,
} from "./speculative.js";
import { blockCitations, search } from "./search.js";
import { buildExport, planExport } from "./export.js";
import { getAutoApplications } from "./auto-applications.js";
import {
  defaultProfile,
  listProfiles,
  profileDirs,
  REPO_ROOT,
  ROOT,
  type ProfileDirs,
} from "./profiles.js";
import {
  ownsProfile,
  requireAdmin,
  requireAuth,
  serviceTokenConfigured,
  visibleProfiles,
  type AuthedRequest,
  secretMatches,
loadUsers,
SESSION_COOKIE,
  verifyPassword,
} from "./auth.js";
import {
  createResetCode,
  createToken,
  createUser,
  getAudit,
  deleteImpersonate,
  deleteToken,
  deleteUser,
  getSession,
  getViewedMe,
  listTokens,
  listUsers,
  logBootstrapNotice,
  patchUser,
  postBootstrap,
  postBootstrapProfiles,
  postImpersonate,
  postLogin,
  postLogout,
  postPassword,
  postResendVerification,
  postVerifyEmail,
  redeemResetCode,
  resetUserPassword,
  getInvite,
  getNotifications,
  postInviteRedeem,
  putNotifications,
  postWelcomed,
} from "./auth-routes.js";
import { describeSource } from "./env.js";
import { cache } from "./cache.js";
import {
  countTotals,
  isStale,
  readReports,
  recordWebRun,
  STALE_AFTER_HOURS,
  readRunHistory,
  withStaleness,
} from "./run-status.js";
import { StorageUnavailableError } from "./storage.js";
import { isJobStatus, JOB_STATUSES } from "./types.js";
import { CONFIG } from "./config.js";
import { attachVariant, detachVariant, listVariants } from "./variants.js";
import {
  discoverContacts,
  renderCoverLetter,
  isSafeJobId,
  isSafeEmail,
  letterRunName,
  verifyContact,
  writeLetterFor,
} from "./pipeline-run.js";
import {
  addManualContact,
  ContactStateUnreadable,
  getContacts,
  isEmail,
  isVerification,
  recordVerification,
  removeManualContact,
  setDecision,
  type NewContact,
} from "./contacts.js";
import { buildOutreachDraft } from "./outreach.js";
import {
  addAccount,
  authorise,
  AuthorisationRefused,
  deleteAccount,
  getApplyView,
  readBank,
  readPlan,
  refreshPlan,
  revokeAuthorisation,
  setAnswer,
} from "./apply.js";
import type { AuthorisationRequest } from "./apply.js";
import { isOperatorAnswerKey } from "./apply-types.js";
import type { FieldResolution } from "./apply-types.js";
import {
  clearCoverLetterEdit,
  coerceEditPatch,
  getCoverLetter,
  LETTER_TEMPLATE_NAMES,
  resolveCoverLetterPdf,
  saveCoverLetterEdit,
} from "./cover-letters.js";

/**
 * Say something before dying.
 *
 * The server has now died silently twice in CI, both times partway through the
 * auth suite, and both times the evidence was: no stack, no error, memory
 * nowhere near exhausted, no OOM in dmesg, and a log ending mid-request. Node
 * exits on an unhandled rejection or an uncaught exception and normally prints
 * a stack to stderr first -- which is a file here -- so a death with no stack at
 * all is the one shape that tells you nothing.
 *
 * These handlers do not swallow anything. They log and then exit with the same
 * failure, because a process that continues after an uncaught exception is a
 * process in an unknown state, and this one serves several people's employment
 * histories. What changes is that the next occurrence leaves a stack instead of
 * a silence, which is the whole of what #39 has been missing.
 *
 * Installed before anything else is constructed, so a throw during startup is
 * caught by them too.
 */
process.on("uncaughtException", (err) => {
  console.error("[fatal] uncaught exception:", err instanceof Error ? err.stack : err);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("[fatal] unhandled rejection:", reason instanceof Error ? reason.stack : reason);
  process.exit(1);
});

const app = express();
// Credentials are on, and the allowed origin is echoed rather than "*". A
// wildcard origin and a session cookie are mutually exclusive by spec, so the
// previous bare cors() would have meant the dashboard could never send one from
// a different origin than the API — which is exactly the Vite dev setup.
// Which origins may make credentialed cross-origin requests. Until 29 August
// 2026 this echoed ANY origin back with credentials on, which is one cookie
// attribute away from letting any website read a signed-in person's board.
// Same-origin requests carry no Origin header and need nothing here; the Vite
// dev server on localhost and the two configured public addresses are the
// only other places a browser legitimately runs this dashboard from.
const ALLOWED_ORIGINS = new Set(
  [process.env.SEEKER_PUBLIC_URL, process.env.SEEKER_DASHBOARD_URL]
    .filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .map((v) => {
      try {
        return new URL(v).origin;
      } catch {
        return "";
      }
    })
    .filter((v) => v !== ""),
);
// The Vite dev server and this server's own port. Any other localhost port
// used to be allowed too, which made every local app a trusted origin.
app.use(
  cors({
    origin: (origin, callback) => {
      if (origin === undefined) return callback(null, true);
      callback(null, originAllowed(origin, ALLOWED_ORIGINS, [Number(process.env.PORT ?? 4321)]) ? origin : false);
    },
    credentials: true,
  }),
);

// Response headers every page gets. No helmet: four headers is not a
// dependency. `frame-ancestors` is the one that matters here -- the
// consent paragraph and the typed phrase must not be framable by another site;
// 'self' rather than 'none' because the dashboard shows its own PDFs inline.
// HSTS only when the request actually arrived over TLS (Cloudflare sets the
// forwarded protocol), because the LAN and Tailscale addresses are plain HTTP
// and an HSTS header on those would lock a browser out of them.
app.disable("x-powered-by");
app.use((req: Request, res: Response, next: () => void) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
  res.setHeader("Referrer-Policy", "same-origin");
  if (req.header("x-forwarded-proto") === "https" || req.protocol === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=15552000");
  }
  next();
});
// Gzip for every response that is worth it. The site is reached over plain
// HTTP on the Pi with nothing in front of it, so nothing was compressing: the
// jobs list went out as 37 MB of JSON and the dashboard bundle uncompressed.
// JSON this repetitive shrinks by about ten times. Server-sent streams are
// left alone, because a compressor buffers and an event stream must not wait.
app.use(
  compression({
    filter: (req, res) =>
      !String(res.getHeader("Content-Type") ?? "").startsWith("text/event-stream") &&
      compression.filter(req, res),
  }),
);
app.use(express.json());

// Every route carrying `:id` refuses an id that could leave the profile's own
// directory, before the handler runs. See job-id-guard.ts for the incident.
app.param("id", jobIdParam);

// Everything below this line is behind the auth wall except /api/health and the
// auth endpoints themselves. Registered before any route so a handler added
// later cannot be open by having been written without thinking about it — the
// same reasoning `useHref` applies to profile slugs in the dashboard.
app.use(requireAuth);

const PORT = Number(process.env.PORT ?? 4321);

/**
 * Resolve ?profile= into directories, or write the error response and return
 * null.
 *
 * This is the single chokepoint for turning a slug into paths — 41 handlers go
 * through it, one reads `req.query.profile`, and `profileDirs` is called in one
 * place. That is what makes per-user isolation a property of the server rather
 * than a property of every handler remembering to check, and it is worth
 * keeping that way: a route that resolves its own directories from a slug would
 * be a hole with no other symptom.
 *
 * Two checks, in order. The slug must be structurally valid, because it becomes
 * a path component. Then the caller must own it, because a valid slug they do
 * not own is somebody else's employment history.
 *
 * The 404 on an unowned profile is deliberate: a 403 would confirm the profile
 * exists, and "which of my friends is using this" is not a question this should
 * answer to somebody who is not in it.
 */
async function resolveDirs(req: AuthedRequest, res: Response): Promise<ProfileDirs | null> {
  const principal = req.principal;
  if (!principal) {
    res.status(401).json({ error: "not_signed_in" });
    return null;
  }

  const raw = req.query.profile;
  const explicit = typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
  // Without an explicit slug, serve the caller's own first profile rather than
  // the installation-wide default. The old behaviour — fall back to one fixed slug —
  // would hand a request with no ?profile= to whichever profile happens to sort
  // first on disk, which for a signed-in user is somebody else's.
  const slug =
    explicit ??
    (principal.kind === "user" ? principal.user.profiles[0] ?? "" : await defaultProfile());

  if (slug === "") {
    res.status(409).json({
      error: "no_profile",
      detail:
        "Your account has no profile yet. Ask whoever set this up to create one for you, " +
        "or open Setup if you are an administrator.",
    });
    return null;
  }

  const dirs = profileDirs(slug);
  if (!dirs) {
    res.status(400).json({ error: "invalid_profile", profile: slug });
    return null;
  }
  if (!ownsProfile(principal, slug)) {
    res.status(404).json({ error: "no_such_profile", profile: slug });
    return null;
  }
  return dirs;
}

/**
 * Which desktop installers this site has, and the installers themselves.
 *
 * Both open. The person reading the download page has just been invited and has
 * no account, and a page telling them what an app will do on their own computer
 * has to be readable before they decide whether to install it.
 *
 * The listing is what is on disk, never a fixed set of links. A download button
 * for a build that does not exist is the same defect as a Register link on an
 * install that refuses signups.
 */
app.get("/api/downloads", async (_req, res) => {
  try {
    res.json({ builds: await listBuilds() });
  } catch (err) {
    console.error("[api] GET /api/downloads failed:", err);
    res.status(500).json({ error: "failed_to_list_downloads" });
  }
});

app.get("/api/downloads/:name", async (req, res) => {
  const path = await buildPath(req.params.name);
  if (path === null) {
    // The name is matched against the published listing rather than joined onto
    // a directory, so a miss here covers "no such file", "not a build we
    // publish" and every traversal attempt with the same answer.
    res.status(404).type("text/plain; charset=utf-8").send("Not found.\n");
    return;
  }
  res.download(path);
});

app.get("/api/health", (_req, res) => {
  // `host` is here so the dashboard can say which machine answered.
  //
  // Two dev servers on adjacent ports, one proxying to the Pi and one to a local
  // backend, render identically — and every write lands on whichever host that
  // instance points at. `strictPort` in the Vite config stops the second one
  // existing by accident; this is what makes the distinction visible when one
  // exists on purpose, which is normal and useful.
  //
  // The hostname of the machine running the server, not an inference about
  // whether it is "local": the client cannot tell, and a wrong guess here would
  // be worse than no chip at all.
  // The version this image was built from (deploy-pi.mjs passes the git SHA
  // as a build argument), so a health check can say what is running.
  res.json({ ok: true, host: hostname(), version: process.env.SEEKER_VERSION ?? "dev" });
});

// --- authentication -------------------------------------------------------

app.get("/api/auth/session", getSession);
app.post("/api/auth/bootstrap", postBootstrap);
// What is already on disk, so the first-run form can offer it. Gated on the same
// one-time code as bootstrap itself: profile slugs are people's names.
app.post("/api/auth/bootstrap/profiles", postBootstrapProfiles);
app.post("/api/auth/login", postLogin);
app.post("/api/auth/logout", postLogout);

/**
 * Delete your own account and everything held about you. See
 * account-delete.ts for what goes and what is kept. The typed phrase is the
 * confirmation; an impersonated session is refused by the method rule in
 * requireAuth, so an administrator viewing as somebody cannot do this to them.
 */
app.delete("/api/account", async (req: AuthedRequest, res) => {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "unauthorised" });
    return;
  }
  const body = (req.body ?? {}) as { confirm?: unknown; password?: unknown };
  if (body.confirm !== "delete my account") {
    res.status(400).json({ error: "confirmation_required", detail: 'Type "delete my account" to confirm.' });
    return;
  }
  try {
    // The password as well as the phrase, as changing a password requires it:
    // a session left open on a shared machine must not be enough.
    if (typeof body.password !== "string" || !(await verifyPassword(principal.user.password, body.password))) {
      res.status(403).json({ error: "wrong_password", detail: "Your current password is needed to delete the account." });
      return;
    }
    const file = await loadUsers();
    if (principal.user.admin && file.users.filter((u) => u.admin).length === 1) {
      res.status(400).json({ error: "last_admin", detail: "You are the only administrator. Make another one first." });
      return;
    }
    const result = await deleteAccountAndData(principal.user.id);
    console.log(`[account] ${principal.user.id} deleted their account; profiles removed: ${result.removed_profiles.join(", ") || "none"}`);
    res.clearCookie(SESSION_COOKIE);
    res.json(result);
  } catch (err) {
    console.error("[api] DELETE /api/account failed:", err);
    res.status(500).json({ error: "delete_failed" });
  }
});
app.post("/api/auth/password", postPassword);
app.get("/api/auth/tokens", listTokens);
app.post("/api/auth/tokens", createToken);
app.delete("/api/auth/tokens/:id", deleteToken);

// Whether this account wants a daily digest of what the mailbox found, and
// where to send it. The caller's own, always — see the handlers. PUT is refused
// during impersonation by `requireAuth`, which enforces read-only by method
// rather than per handler.
// Redeeming an invitation. Open, because somebody redeeming one has no session
// yet — the same reason the password-reset redemption is open. What protects it
// is a 24-byte token and the fact that every failure answers identically.
app.get("/api/auth/invite/:token", getInvite);
app.post("/api/auth/invite/redeem", postInviteRedeem);
// Public self-service. Both are open paths; `postRegister` refuses on its own
// unless the host set SEEKER_OPEN_REGISTRATION, and `postForgot` answers
// identically whatever it finds.
app.post("/api/auth/register", postRegister);
app.post("/api/auth/forgot", postForgot);
// Confirming an address from the link in the signup mail. Open by necessity:
// somebody who cannot sign in yet is exactly who completes it.
app.post("/api/auth/verify-email", postVerifyEmail);
// Sending the confirmation again. Open, and the password is required inside:
// somebody who cannot sign in yet is exactly who needs it, and proving they own
// the account is what stops it being a way to discover usernames or to make
// mail arrive at somebody else's address.
app.post("/api/auth/resend-verification", postResendVerification);

// MCP over HTTP, so connecting Claude is a URL and a token rather than a file
// on somebody's disk. Open in the route table and authenticated inside: the
// token arrives as `x-api-key`, and every tool behind it is a call this server
// already answers with the same ownership check. See mcp-http.ts.
app.post("/api/mcp", postMcp);
app.get("/api/auth/consent", getConsentText);
// Recording that an account has seen the welcome. Write-only and idempotent.
app.post("/api/auth/welcomed", postWelcomed);

// Somebody's own account: the name on it and the addresses employers write to.
//
// Separate from /api/profiles, which is the career record. Nothing here is a
// claim about their history, so guardrails 1-8 do not reach it -- and nothing
// here holds a credential, which account.ts states as a rule rather than a
// description. The password endpoint stays at /api/auth/password, where the
// impersonation refusal already names it.
app.get("/api/account", getAccount);
app.patch("/api/account", patchAccount);
app.put("/api/account/addresses", putAddresses);
// Two-step sign-in. Three steps, because enabling on the first request would
// lock out anybody whose app was not actually set up -- and the thing they
// would need to fix it is the thing that is broken.
app.post("/api/account/2fa/begin", beginTwoFactor);
app.post("/api/account/2fa/enable", enableTwoFactor);
app.post("/api/account/2fa/disable", disableTwoFactor);

// Connecting Gmail. Every one of these needs a session, including the callback:
// Google redirects the person's own browser back here, so the cookie is there.
// Deliberately absent from OPEN_PATHS for that reason.
// What this person is searching for. Owned by the account, like their profile.
app.get("/api/search-config", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  // `?raw=1` answers with the file itself rather than the panel's view of it.
  // A worker needs what `coerceSearch` parses; the settings panel needs
  // keywords split out and boards flattened. Reconstructing one from the other
  // would be a second writer of the format, and a track the view does not model
  // would be dropped silently on the way through -- which is a whole discipline
  // that stops being searched for.
  if (req.query.raw === "1") {
    const text = await readSearchFile(dirs.slug);
    if (text === null) {
      res.status(404).json({ error: "no_search_config", detail: "This profile has no search.json." });
      return;
    }
    res.type("application/json").send(text);
    return;
  }

  const view = await readSearch(dirs.slug);
  if (view === null) {
    res.status(404).json({ error: "no_search_config", detail: "This profile has no search.json." });
    return;
  }
  res.json(view);
});

app.put("/api/search-config", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const boards = (typeof b.boards === "object" && b.boards !== null ? b.boards : {}) as Record<string, unknown>;
  const result = await writeSearch(dirs.slug, {
    boards: {
      seek: boards.seek === true,
      jora: boards.jora === true,
      workforce: boards.workforce === true,
      workable: boards.workable === true,
    },
    location: typeof b.location === "string" ? b.location : "",
    keywords: Array.isArray(b.keywords) ? b.keywords.filter((k): k is string => typeof k === "string") : [],
  });
  if (!result.ok) {
    const detail =
      result.problem === "no_keywords"
        ? "Add at least one word. An empty list would match every job on every board."
        : result.problem === "no_location"
          ? "Say where you want to work."
          : "That profile's search.json could not be read.";
    res.status(result.problem === "unreadable" ? 503 : 400).json({ error: result.problem, detail });
    return;
  }
  res.json(await readSearch(dirs.slug));
});

app.get("/api/gmail", getGmail);
app.post("/api/gmail/connect", postGmailConnect);
app.get("/api/gmail/callback", getGmailCallback);
app.delete("/api/gmail", deleteGmail);

app.get("/api/notifications", getNotifications);
app.put("/api/notifications", putNotifications);

// Viewing the dashboard as another account. POST needs an administrator who is
// not already doing it; DELETE always works, so nobody can be stuck as somebody
// else. Everything in between is read-only and logged, in auth.ts.
// Password reset without shell access. The admin mints a single-use code and
// sends it however they already talk to the person; the person redeems it and
// chooses a password the admin never learns. Redemption is open, because
// somebody who cannot sign in cannot authenticate to ask.
app.post("/api/admin/users/:id/reset-code", createResetCode);
app.post("/api/auth/reset", redeemResetCode);

app.post("/api/auth/impersonate", postImpersonate);
app.delete("/api/auth/impersonate", deleteImpersonate);

// The audit trail. `/api/admin/audit` names who looked at whom across the whole
// install and is admin-only; `/api/auth/viewed` is the account holder's own view
// of when they were viewed, and is deliberately not gated on anything but being
// signed in as themselves.
app.get("/api/admin/audit", getAudit);
app.get("/api/auth/viewed", getViewedMe);

app.get("/api/admin/users", listUsers);
app.post("/api/admin/users", createUser);
app.patch("/api/admin/users/:id", patchUser);
app.post("/api/admin/users/:id/password", resetUserPassword);
app.delete("/api/admin/users/:id", deleteUser);

/**
 * The profiles this caller may open, and which one to open first.
 *
 * Filtered rather than listed-and-hidden-in-the-UI. The profile switcher used to
 * render everything on disk; on a single-person install that was a convenience,
 * and on a shared one it would be a directory of everybody using it.
 */
/**
 * The onboarding guide for one profile.
 *
 * Built from `readiness.ts` plus what is on disk, so a step cannot be ticked off
 * while still broken and cannot linger after it has been fixed. There is no
 * "mark as done" endpoint and none may be added — a dismissable checklist would
 * let somebody dismiss the step that is producing thin resumes.
 */
app.get("/api/setup", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await buildSetupGuide(dirs.slug));
  } catch (err) {
    console.error("[api] GET /api/setup failed:", err);
    res.status(500).json({ error: "failed_to_build_setup_guide" });
  }
});

// --- the MCP surface ------------------------------------------------------
//
// Registered together so the whole of what a personal access token can reach is
// visible in one place. Each goes through resolveDirs, so a token is bound to
// exactly the profiles its account owns, exactly as a browser session is.

/**
 * The MCP server itself, for download.
 *
 * Served from the app rather than published to a registry because the people
 * running it are friends with a laptop, not operators with a package manager
 * habit. One file, no dependencies, runs under whatever Node they have.
 *
 * Behind the auth wall like everything else. It contains no secret — the token
 * is supplied through the environment — but an unauthenticated download endpoint
 * on a box that otherwise answers nothing is a needless thing to have.
 */
app.get("/api/mcp/download", async (req: AuthedRequest, res) => {
  // REPO_ROOT, not ROOT: this file ships with the checkout. Pointing the data
  // root elsewhere must not make it unfindable.
  const path = join(REPO_ROOT, "mcp", "seeker-mcp.mjs");
  if (!existsSync(path)) {
    res.status(404).json({
      error: "mcp_server_missing",
      detail: "mcp/seeker-mcp.mjs is not in this deployment.",
    });
    return;
  }
  res.setHeader("content-type", "text/javascript; charset=utf-8");
  res.setHeader("content-disposition", 'attachment; filename="seeker-mcp.mjs"');
  res.send(await readFile(path, "utf8"));
});

/** The profile's USER.md, verbatim. */
app.get("/api/sot", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    await getSourceOfTruth(req, res, dirs);
  } catch (err) {
    console.error("[api] GET /api/sot failed:", err);
    res.status(500).json({ error: "failed_to_read_source_of_truth" });
  }
});

/** Ads awaiting judgement, with their bodies. The input to step 3. */
app.get("/api/queue", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    await getQueue(req, res, dirs);
  } catch (err) {
    console.error("[api] GET /api/queue failed:", err);
    res.status(500).json({ error: "failed_to_read_queue" });
  }
});

/** Land scored evaluations, through the pipeline's own writer and its refusals. */
app.post("/api/evaluations", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    await postEvaluations(req, res, dirs);
  } catch (err) {
    console.error("[api] POST /api/evaluations failed:", err);
    res.status(500).json({ error: "failed_to_write_evaluations" });
  }
});

/** Land cover letters, likewise. */
app.post("/api/cover-letters", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    await postCoverLetters(req, res, dirs);
  } catch (err) {
    console.error("[api] POST /api/cover-letters failed:", err);
    res.status(500).json({ error: "failed_to_write_cover_letters" });
  }
});

/** Run the guardrail check over everything this profile has generated. */
app.post("/api/validate", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    await postValidate(req, res, dirs);
  } catch (err) {
    console.error("[api] POST /api/validate failed:", err);
    res.status(500).json({ error: "failed_to_validate" });
  }
});

/**
 * When each host last completed a nightly run.
 *
 * Not profile-scoped in what it reports, and deliberately: the question is
 * whether a host is running at all, and a host that has stopped affects every
 * profile on it. It still goes through resolveDirs, because it needs a path
 * inside sync/ and because a caller with no profile has no business asking.
 *
 * The counts are for a person deciding whether the run did anything. Nothing
 * acts on them.
 */
app.get("/api/run-status", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const reports = await readReports(dirs.jobsDir, dirs.slug);
    res.json({
      runs: withStaleness(reports),
      stale_after_hours: STALE_AFTER_HOURS,
    });
  } catch (err) {
    sendStorageError(res, "GET /api/run-status", err, "failed_to_read_run_status");
  }
});

app.get("/api/profiles", async (req: AuthedRequest, res) => {
  const principal = req.principal;
  if (!principal) {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  try {
    const all = await listProfiles();
    const allowed = visibleProfiles(
      principal,
      all.map((p) => p.slug),
    );
    const profiles = all.filter((p) => allowed.includes(p.slug));
    res.json({ profiles, default: profiles[0]?.slug ?? null });
  } catch (err) {
    // 503 when the directory is there and unreadable, rather than 500. The
    // difference decides whether somebody looks at the bind mount or at the
    // code, and this is the endpoint where an empty answer is indistinguishable
    // from an account that legitimately owns nothing.
    sendStorageError(res, "GET /api/profiles", err, "failed_to_list_profiles");
  }
});

/**
 * Turn a storage failure into an answer that cannot be mistaken for an empty
 * result.
 *
 * 503 rather than 500, and a distinct error code, for the reason the MCP write
 * endpoints answer 422 rather than 500: a store that is unreachable and a server
 * that has a bug are different situations with different next moves, and
 * collapsing them costs whoever is looking at it the one clue that matters.
 *
 * The alternative — which is what happened before — is a 200 with an empty
 * array, which renders as a board with no roles on it and reads as a quiet week.
 */
function sendStorageError(
  res: Response,
  route: string,
  err: unknown,
  fallbackCode = "failed_to_read_jobs",
): void {
  if (err instanceof StorageUnavailableError) {
    console.error(`[api] ${route}: ${err.message}`);
    res.status(503).json({
      error: "storage_unavailable",
      detail: err.message,
      backend: err.backend,
    });
    return;
  }
  console.error(`[api] ${route} failed:`, err);
  res.status(500).json({ error: fallbackCode });
}

app.get("/api/jobs", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const jobs = await listDashboardJobs(dirs);
    // `?fields=board` is what the dashboard asks for: the table's columns and
    // nothing else. The full shape was 37 MB on the Pi, every minute. The
    // default stays full because the MCP tool reads it.
    //
    // `no-cache` lets the browser keep the body and revalidate it: Express
    // already sends an ETag, so an unchanged board answers 304 with no body.
    res.setHeader("Cache-Control", "private, no-cache");
    res.json(req.query.fields === "board" ? jobs.map(toBoardJob) : jobs);
  } catch (err) {
    sendStorageError(res, "GET /api/jobs", err);
  }
});

app.get("/api/raw", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    // `?counts=1` is what the board polls with: the totals and no rows, which
    // were ten megabytes on the Pi. `?bodies=0` is every row with its body
    // blank (`body_chars` stays, so the sort by length works). The bare route
    // is the Scraped ads tab's full read, bodies and all.
    const detail = req.query.counts === "1" ? "counts" : req.query.bodies === "0" ? "rows" : "full";
    res.setHeader("Cache-Control", "private, no-cache");
    res.json(await listScrapedAds(dirs, detail));
  } catch (err) {
    sendStorageError(res, "GET /api/raw", err, "failed_to_read_raw_ads");
  }
});

/**
 * The optional gate on settings that change how the system behaves.
 *
 * This server has never had authentication, and every mutating endpoint on it —
 * status, answers, authorisations, pause — has been open for as long as they
 * have existed. The settings below are a step up from that in consequence
 * though, not just in kind: one of them stores an API key and one of them can
 * turn on unattended applications to real employers under the operator's name.
 *
 * So: unset, they behave like the rest of the API, because silently locking
 * somebody out of their own dashboard is not a security improvement. Set, the
 * four settings mutations require the token and nothing else changes. The
 * settings page states which of the two is in force rather than leaving it to be
 * discovered.
 *
 * The stronger fix is upstream and is one line of docker-compose.yml: bind
 * 8082 to the Tailscale address, as other services on a shared
 * box commonly do, instead of 0.0.0.0. That is the operator's call to make, so it is
 * documented there and not done here.
 */
const ADMIN_TOKEN = process.env.SEEKER_ADMIN_TOKEN ?? "";

/**
 * Guard the two settings that belong to the WHOLE installation.
 *
 * The API key and the judgement route are one per host, shared by everybody on
 * it. `adminAllowed` below is not enough for them: it returns true whenever
 * `SEEKER_ADMIN_TOKEN` is unset, which is the ordinary state of every install --
 * so on a machine with friends on it, any signed-in account could replace the
 * key everybody's mailbox scanning and resume drafting runs on, or switch the
 * whole install's judgement route.
 *
 * That was invisible because the dashboard only DRAWS those cards for
 * administrators. Hiding a control is presentation; this is the check.
 *
 * The per-profile settings deliberately do NOT use this. Somebody's applying
 * policy and their own details are theirs, `resolveDirs` already scopes them to
 * profiles their account owns, and requiring an administrator there would mean
 * nobody could switch their own applying on -- which is exactly the thing that
 * has to be their decision and no one else's.
 */
function installAdminAllowed(req: AuthedRequest, res: Response): boolean {
  if (requireAdmin(req, res) === null) return false;
  // The token, where one is set, is an extra lock on top rather than an
  // alternative to being an administrator.
  return adminAllowed(req, res);
}

function adminAllowed(req: Request, res: Response): boolean {
  if (ADMIN_TOKEN === "") return true;
  const supplied = req.header("x-seeker-token") ?? "";
  if (secretMatches(supplied, ADMIN_TOKEN)) return true;
  res.status(403).json({
    error: "admin_token_required",
    detail:
      "This installation sets SEEKER_ADMIN_TOKEN, so changing settings needs that token in " +
      "an x-seeker-token header.",
  });
  return false;
}

/** Whether settings mutations are gated, so the page can say which state it is in. */
app.get("/api/settings/auth", (_req, res) => {
  res.json({ token_required: ADMIN_TOKEN !== "" });
});

/** The operator's own details, as USER.md's Operator Profile bullets carry them. */
app.get("/api/settings/operator", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json({ entries: await readOperatorEntries(dirs.slug) });
  } catch (err) {
    console.error("[api] GET /api/settings/operator failed:", err);
    res.status(500).json({ error: "failed_to_read_operator_profile" });
  }
});

/**
 * Set one Operator Profile bullet in USER.md.
 *
 * Writes the Source of Truth itself rather than a settings file, which is the
 * only way to add a fact without creating the second record CLAUDE.md forbids.
 * The response carries the re-parsed entries AND the re-derived answer bank, so
 * the operator sees what the pipeline's own parser made of the edit rather than
 * what this endpoint believes it wrote.
 */
app.put("/api/settings/operator", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!adminAllowed(req, res)) return;

  const body = req.body as { label?: unknown; value?: unknown } | null;
  if (!body || typeof body.label !== "string" || typeof body.value !== "string") {
    res.status(400).json({ error: "invalid_edit", detail: "label and value must both be strings" });
    return;
  }

  try {
    const entries = await setOperatorEntry(dirs.slug, { label: body.label, value: body.value });
    let bank = null;
    try {
      bank = await readBank(dirs);
    } catch {
      // The edit landed; deriving the bank spawns the pipeline and can fail on a
      // host where it is not installed. Returning the entries without it is more
      // useful than a 500 over a read that is not what was asked for.
    }
    res.json({ entries, bank });
  } catch (err) {
    if (err instanceof ProfileEditRefused) {
      res.status(400).json({ error: "edit_refused", detail: err.message });
      return;
    }
    console.error("[api] PUT /api/settings/operator failed:", err);
    res.status(500).json({ error: "failed_to_write_operator_profile" });
  }
});

/** Extended SOT sections: Education, Core Skills, and Summary. */
app.get("/api/settings/sot-sections", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await readSotSections(dirs.slug));
  } catch (err) {
    console.error("[api] GET /api/settings/sot-sections failed:", err);
    res.status(500).json({ error: "failed_to_read_sot_sections" });
  }
});

app.put("/api/settings/sot-sections", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!adminAllowed(req, res)) return;

  const body = req.body as { section?: unknown; content?: unknown } | null;
  if (!body || typeof body.section !== "string" || typeof body.content !== "string") {
    res.status(400).json({ error: "invalid_edit", detail: "section and content must both be strings" });
    return;
  }

  try {
    if (
      body.section !== "education" &&
      body.section !== "skills" &&
      body.section !== "resumeSummary" &&
      body.section !== "resumeContactLine"
    ) {
      res.status(400).json({ error: "invalid_section", detail: `Unknown section: ${body.section}` });
      return;
    }
    // The re-parsed state, not an echo of the request. What comes back is what
    // the file now holds, read through the same shapes the pipeline reads, so a
    // person sees what their resume will print rather than what they typed.
    res.json(await setSotSection(dirs.slug, body.section, body.content));
  } catch (err) {
    if (err instanceof SectionEditRefused || err instanceof ProfileEditRefused) {
      res.status(400).json({ error: "edit_refused", detail: err.message });
      return;
    }
    console.error("[api] PUT /api/settings/sot-sections failed:", err);
    res.status(500).json({ error: "failed_to_write_sot_section" });
  }
});

/** How aggressively to apply, plus the SEEK session and the API key's status. */
app.get("/api/settings", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const [policy, key, seek, entries, judgement] = await Promise.all([
      readPolicySettings(dirs.slug),
      readKeyStatus(),
      readSeekConnection(dirs),
      readOperatorEntries(dirs.slug),
      // For this profile: what answers may be Danny's subscription through
      // the CLI, which is a profile's answer and never the host's.
      readJudgement(dirs.slug),
    ]);
    res.json({
      policy,
      key,
      seek,
      entries,
      judgement,
      token_required: ADMIN_TOKEN !== "",
      enable_confirmation: ENABLE_CONFIRMATION,
      // The wording itself, served rather than duplicated into the dashboard
      // bundle. A third copy is a third thing to drift, and this one would be
      // the copy somebody actually reads while the digest recorded against
      // their agreement came from one of the other two.
      apply_consent: {
        version: APPLY_CONSENT_VERSION,
        text: APPLY_CONSENT_TEXT,
        sha: applyConsentDigest(),
      },
    });
  } catch (err) {
    console.error("[api] GET /api/settings failed:", err);
    res.status(500).json({ error: "failed_to_read_settings" });
  }
});

/**
 * The standing policy alone, for a caller that wants the limits and not the
 * key fingerprint or the operator's own details that `GET /api/settings`
 * carries beside them. Added for the MCP tools, which read this before
 * proposing a change so the answer can name the number in force.
 */
app.get("/api/settings/policy", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await readPolicySettings(dirs.slug));
  } catch (err) {
    console.error("[api] GET /api/settings/policy failed:", err);
    res.status(500).json({ error: "failed_to_read_policy" });
  }
});

app.put("/api/settings/policy", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!adminAllowed(req, res)) return;
  try {
    res.json(await writePolicySettings(dirs.slug, (req.body ?? {}) as PolicyPatch));
  } catch (err) {
    if (err instanceof SettingsRefused) {
      res.status(400).json({ error: "policy_refused", detail: err.message });
      return;
    }
    console.error("[api] PUT /api/settings/policy failed:", err);
    res.status(500).json({ error: "failed_to_write_policy" });
  }
});

/**
 * Choose where judgement comes from: a person's Claude Code session, or a key.
 *
 * Not gated on the profile, and deliberately: this is a property of the
 * installation rather than of one job search, and the same `config/seeker.json`
 * is read by every profile and by both containers.
 */
/**
 * Documents somebody uploaded about themselves.
 *
 * An upload is evidence to transcribe from, never a source to generate from --
 * see the header of uploads.ts. Reading one is how a person and their model get
 * the facts into USER.md once, deliberately, rather than by retyping a career.
 */
app.get("/api/uploads", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const uploads = await listUploads(dirs.slug);
    res.json({
      uploads,
      // What each document appears to be, so a pile of files becomes a list
      // somebody can read. It labels and quotes the phrase that decided it; it
      // reads no facts out of anything and writes nothing -- see triage.ts.
      triage: triageAll(uploads),
      // Said in the payload rather than only in a doc, because the model reading
      // this is the one that has to not overstep it.
      note:
        "These are the person's own documents. Read them to help write USER.md. " +
        "Nothing generated may cite an upload: a fact that is only here has not been recorded yet.",
    });
  } catch (err) {
    sendStorageError(res, "GET /api/uploads", err, "failed_to_list_uploads");
  }
});

/**
 * Store one document.
 *
 * Raw bytes with the name in a header, rather than multipart: there is no
 * multipart parser in this server and adding one for a single endpoint is a
 * dependency and a parser's worth of surface for no gain.
 */
app.post("/api/uploads", express.raw({ type: "*/*", limit: MAX_UPLOAD_BYTES }), async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const name = typeof req.headers["x-upload-name"] === "string" ? req.headers["x-upload-name"] : "";
  const body = req.body;
  if (!Buffer.isBuffer(body) || body.byteLength === 0) {
    res.status(400).json({ error: "empty", detail: "No file arrived." });
    return;
  }

  // A Word file is turned into text here and stored as `.txt`, so every reader
  // of an upload keeps knowing three formats rather than learning a fourth.
  // intake.ts records why.
  let storedName = name;
  let storedBytes: Buffer = body;
  if (/\.docx$/i.test(name)) {
    const converted = docxToText(body);
    if (!converted.ok) {
      res.status(400).json({ error: "bad_type", detail: describeDocxProblem(converted.problem) });
      return;
    }
    storedName = name.replace(/\.docx$/i, "-from-word.txt");
    storedBytes = Buffer.from(converted.text, "utf8");
  } else if (/\.doc$/i.test(name)) {
    res.status(400).json({
      error: "bad_type",
      detail: "Older .doc files cannot be read. Open it in Word and save it as .docx or PDF, then upload that.",
    });
    return;
  }

  const saved = await saveUpload(dirs.slug, storedName, storedBytes);
  if (!saved.ok) {
    const detail =
      saved.problem === "bad_type"
        ? "Only PDF, Word (.docx), plain text and markdown can be uploaded, and the file has to be what its name says it is."
        : saved.problem === "too_big"
          ? "That file is larger than 8 MB."
          : saved.problem === "quota"
            ? `This profile already holds ${MAX_UPLOADS_PER_PROFILE} documents. Remove one to add another.`
            : "The file could not be saved.";
    const status = saved.problem === "write_failed" ? 500 : saved.problem === "quota" ? 409 : 400;
    res.status(status).json({ error: saved.problem, detail });
    return;
  }
  console.log(`[uploads] ${dirs.slug} added ${saved.record.name} (${saved.record.bytes} bytes)`);
  res.status(201).json(saved.record);
});

app.delete("/api/uploads/:name", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const removed = await deleteUpload(dirs.slug, req.params.name);
  if (!removed) {
    res.status(404).json({ error: "no_such_upload" });
    return;
  }
  console.log(`[uploads] ${dirs.slug} removed ${req.params.name}`);
  res.json({ removed: true });
});

/** What `saveUpload` refused, in words. Shared by the link and note routes. */
function uploadRefusal(problem: "bad_type" | "too_big" | "quota" | "write_failed"): { status: number; detail: string } {
  if (problem === "quota") {
    return { status: 409, detail: `This profile already holds ${MAX_UPLOADS_PER_PROFILE} documents. Remove one to add another.` };
  }
  if (problem === "too_big") return { status: 400, detail: "That document is larger than 8 MB." };
  if (problem === "write_failed") return { status: 500, detail: "The document could not be saved." };
  return { status: 400, detail: "That document could not be stored." };
}

/** One link fetch per profile at a time. A second press while one runs is refused, not queued. */
const linkFetches = new Set<string>();

/**
 * Store a document from a Google Drive or Google Docs link.
 *
 * The link has to be shared "Anyone with the link can view". It is fetched
 * once, now, and stored like an uploaded file; nothing keeps a live connection
 * to the person's Drive, and a later edit there is not seen until they add the
 * link again. intake.ts records how the fetch is kept to Google's own hosts.
 */
app.post("/api/uploads/link", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const body = req.body as { url?: unknown } | null;
  const url = typeof body?.url === "string" ? body.url : "";
  const parsed = parseDriveLink(url);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.problem, detail: describeDriveLinkProblem(parsed.problem) });
    return;
  }
  if (linkFetches.has(dirs.slug)) {
    res.status(409).json({ error: "busy", detail: "Another link is being read. Give it a moment." });
    return;
  }
  linkFetches.add(dirs.slug);
  try {
    const fetched = await fetchGoogleDocument(parsed.link, MAX_UPLOAD_BYTES);
    if (!fetched.ok) {
      console.log(`[uploads] ${dirs.slug} link refused: ${fetched.problem} (${fetched.detail})`);
      res.status(fetched.problem === "failed" ? 502 : 400).json({
        error: fetched.problem,
        detail: describeFetchProblem(fetched.problem),
      });
      return;
    }
    const storable = storableFromFetched(parsed.link, fetched.doc);
    if (!storable.ok) {
      res.status(400).json({ error: "bad_type", detail: storable.detail });
      return;
    }
    const saved = await saveUpload(dirs.slug, storable.name, storable.bytes);
    if (!saved.ok) {
      const refusal = uploadRefusal(saved.problem);
      res.status(refusal.status).json({ error: saved.problem, detail: refusal.detail });
      return;
    }
    console.log(`[uploads] ${dirs.slug} added ${saved.record.name} from a Google link (${saved.record.bytes} bytes)`);
    res.status(201).json(saved.record);
  } finally {
    linkFetches.delete(dirs.slug);
  }
});

/**
 * Store a note typed into a box: anything about themselves somebody would
 * rather write than find a file for. Filed as a `.txt` upload, under the same
 * rule as every other document -- transcribed from, never generated from.
 */
app.post("/api/uploads/note", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const body = req.body as { title?: unknown; text?: unknown } | null;
  const note = noteAsUpload(
    typeof body?.title === "string" ? body.title : "",
    typeof body?.text === "string" ? body.text : "",
  );
  if (!note.ok) {
    res.status(400).json({ error: "bad_note", detail: note.detail });
    return;
  }
  const saved = await saveUpload(dirs.slug, note.name, note.bytes);
  if (!saved.ok) {
    const refusal = uploadRefusal(saved.problem);
    res.status(refusal.status).json({ error: saved.problem, detail: refusal.detail });
    return;
  }
  console.log(`[uploads] ${dirs.slug} added note ${saved.record.name}`);
  res.status(201).json(saved.record);
});

/**
 * Whether this profile knows enough for the AI to do good work, for the banner
 * on the launchpad and the board. completeness.ts records why it measures the
 * record rather than the uploads.
 */
app.get("/api/profile/completeness", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await readCompleteness(dirs.slug));
  } catch (err) {
    sendStorageError(res, "GET /api/profile/completeness", err, "failed_to_read_completeness");
  }
});

/** This profile's use of the install's model: tokens as recorded, dollars as an estimate. */
app.get("/api/usage", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await readUsage(dirs.slug));
  } catch (err) {
    sendStorageError(res, "GET /api/usage", err, "failed_to_read_usage");
  }
});

/**
 * Append achievement blocks to a profile's USER.md.
 *
 * Append-only, checked rather than trusted. See the header of sot-append.ts for
 * what that does and does not guarantee -- the short version is that nothing
 * already in the file can be altered, and nothing can verify that what was added
 * is true, which is why the tool that calls this is told to show the person the
 * text first.
 */
/** One line of JSON from pipeline/src/draft-blocks.ts. */
interface DraftReply {
  ok?: boolean;
  problem?: string;
  detail?: string;
  drafts?: unknown;
}

/**
 * Draft blocks from an uploaded resume, for somebody whose install has a key.
 *
 * Returns drafts. It does not write them, and no endpoint may be added that
 * writes them without a person having seen the exact bytes -- that is the whole
 * argument for letting a model near this file at all, and it is stated at
 * length in pipeline/src/draft-blocks.ts.
 *
 * Adding one goes through POST /api/sot/append like anything else, which is
 * where the append-only guarantee and the duplicate-id check live.
 */
/**
 * Receive scraped ads from a worker running somewhere else.
 *
 * The counterpart of POST /api/evaluations, one step earlier in the pipeline,
 * and held to the same rule: this handler writes nothing. It hands the batch to
 * `write-raw.ts`, which is where the body floor, the truncation checks, the
 * recomputed hash and the stamped timestamp live. There is deliberately no code
 * path from here to `sync/<slug>/raw/`.
 *
 * A batch is not all-or-nothing, unlike an evaluation batch. A night's scraping
 * covers several boards and one employer publishing a truncated body is not a
 * reason to discard the other hundred and forty, so refusals are per-ad, named,
 * and reported back with the ads that landed.
 */
/**
 * The submission ledger: what has actually been sent, for this profile.
 *
 * Read and appended by any machine that applies for this person, so a laptop's
 * duplicate check can see what the Pi already sent. Append-only and merged by a
 * stable id; `ledger-routes.ts` records why there is no delete and no replace.
 */
/**
 * This profile's applying policy, as the pipeline's own loader parses it.
 *
 * For a machine that applies on this person's behalf and needs the standing
 * instruction to obey. Read-only: the policy is edited on the settings page and
 * nowhere else, and a worker that could rewrite its own limits would not be
 * bound by them.
 */
app.get("/api/apply-policy", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await readPolicyFileFor(dirs.slug));
  } catch (err) {
    console.error("[api] GET /api/apply-policy failed:", err);
    res.status(500).json({ error: "failed_to_read_policy" });
  }
});

app.get("/api/submission-ledger", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    await getLedger(req, res, dirs);
  } catch (err) {
    console.error("[api] GET /api/submission-ledger failed:", err);
    res.status(500).json({ error: "failed_to_read_ledger" });
  }
});

app.post("/api/submission-ledger", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    await postLedger(req, res, dirs);
  } catch (err) {
    // The ledger lock held for the whole wait is a worker to retry, not a
    // server that broke: 503 with Retry-After rather than 500.
    const busy = lockBusy(err);
    if (busy !== null) {
      res.setHeader("Retry-After", busy.retryAfter);
      res.status(busy.status).json(busy.body);
      return;
    }
    console.error("[api] POST /api/submission-ledger failed:", err);
    res.status(500).json({ error: "failed_to_write_ledger" });
  }
});

/**
 * A mailbox scan from the machine that holds the mailbox credential.
 *
 * The counterpart of POST /api/raw, and it exists for the same reason: the
 * machine that can do the work is not the one serving this page. For everybody
 * but the operator it never is -- reading mail needs a password, and that stays
 * on the person's own computer.
 *
 * An empty list is accepted and written. "The mailbox was read and nobody had
 * replied" is a different fact from "the mailbox has never been read", and
 * refusing the first would leave the two indistinguishable, which is exactly
 * what this part of the system exists to tell apart.
 */
app.post("/api/email-signals", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const body = req.body as { signals?: unknown } | null;
  if (!Array.isArray(body?.signals)) {
    res.status(400).json({ error: "no_signals", detail: "Send { signals: [ ... ] }." });
    return;
  }

  const result = await writeEmailSignalsBatch(dirs.slug, body);
  const output = result.output.trim();
  const summary = /(\d+) submitted, (\d+) written, (\d+) refused/.exec(output);
  if (summary === null) {
    console.error(`[api] write-email-signals for ${dirs.slug} produced no summary:`, output.slice(-400));
    res.status(500).json({ error: "ingest_failed", detail: output.slice(-400) });
    return;
  }

  const refusals = output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("REFUSED "))
    .map((line) => line.slice("REFUSED ".length));

  console.log(
    `[email-signals] ${dirs.slug}: ${summary[2]} written, ${summary[3]} refused (from ${req.principal?.kind ?? "?"})`,
  );
  res.json({
    submitted: Number(summary[1]),
    written: Number(summary[2]),
    refused: Number(summary[3]),
    reasons: refusals,
  });
});

app.post("/api/raw", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const body = req.body as { ads?: unknown } | null;
  if (!Array.isArray(body?.ads)) {
    res.status(400).json({ error: "no_ads", detail: "Send { ads: [ ... ] }." });
    return;
  }
  if (body.ads.length === 0) {
    res.status(400).json({ error: "empty_batch", detail: "The batch has no ads in it." });
    return;
  }

  const result = await writeRawAds(dirs.slug, body.ads);
  const output = result.output.trim();

  // Counts read back out of the child's own summary line rather than recomputed
  // here. A second count in the server is a second answer to "how many landed",
  // and the two would eventually disagree in front of somebody.
  const summary = /(\d+) submitted, (\d+) written, (\d+) refused/.exec(output);
  const refusals = output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("REFUSED "))
    .map((line) => line.slice("REFUSED ".length));

  if (summary === null) {
    console.error(`[api] write-raw for ${dirs.slug} produced no summary:`, output.slice(-400));
    res.status(500).json({ error: "ingest_failed", detail: output.slice(-400) });
    return;
  }

  const written = Number(summary[2]);
  // Ads this profile already holds are left alone (write-raw.ts records why),
  // and a batch of nothing but those is not a refusal.
  const known = Number(/(\d+) already known/.exec(output)?.[1] ?? "0");
  // 422 when nothing landed, with every reason verbatim. Not 500: a batch
  // rejected on its merits and a server that fell over are different situations
  // with different next moves, which is the distinction POST /api/evaluations
  // already draws.
  res.status(written === 0 && known === 0 ? 422 : 200).json({
    submitted: Number(summary[1]),
    written,
    refused: Number(summary[3]),
    known,
    // Always present, even when empty. A caller that cannot tell "nothing was
    // refused" from "the field is missing" will eventually report one as the
    // other.
    reasons: refusals,
  });
});

app.post("/api/sot/draft", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const body = req.body as { upload?: unknown } | null;
  const upload = typeof body?.upload === "string" ? body.upload : "";
  if (upload === "") {
    res.status(400).json({ error: "no_upload", detail: "Name one uploaded document." });
    return;
  }

  const result = await draftBlocksFrom(dirs.slug, upload);
  // The script reports its own refusals as JSON on stdout and exits non-zero, so
  // a failed run is not automatically a broken one. `lastJsonLine` explains why
  // this cannot simply take the final line.
  const line = lastJsonLine(result.output);
  const parsed: DraftReply | null = line === null ? null : (JSON.parse(line) as DraftReply);

  if (parsed === null) {
    console.error(`[api] draft-blocks for ${dirs.slug} produced no JSON:`, result.output.slice(-400));
    res.status(500).json({ error: "draft_failed", detail: result.output.slice(-400) });
    return;
  }
  if (parsed.ok !== true) {
    // 422, not 500. A batch refused on its merits and a server that fell over
    // are different situations with different next moves -- the same
    // distinction POST /api/evaluations already draws.
    res.status(422).json({ error: parsed.problem ?? "refused", detail: parsed.detail ?? "" });
    return;
  }
  res.json({ drafts: parsed.drafts ?? [] });
});

app.post("/api/sot/append", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const body = req.body as { markdown?: unknown } | null;
  const markdown = typeof body?.markdown === "string" ? body.markdown : "";

  const result = await appendBlocks(dirs.slug, markdown);
  if (!result.ok) {
    // 422 for a refusal on the merits, 500 only for a server that failed --
    // the same split the evaluation write path uses, because a batch rejected
    // on its content and a broken server need different next moves.
    res.status(result.problem === "unreadable" ? 500 : 422).json({
      error: result.problem,
      detail: result.detail ?? "The append was refused.",
    });
    return;
  }
  console.log(`[sot] ${dirs.slug} appended ${result.ids?.join(", ") ?? "?"}`);
  // `appended` AND `ids`, because the dashboard reads `ids` and the field was
  // called `appended`. The block landed, the draft was marked added, and then
  // `ids.join` threw on undefined and the person was shown a red error over a
  // write that had worked. Both are sent rather than renaming one, so an older
  // dashboard bundle served from a stale image keeps working.
  res.status(201).json({ appended: result.ids, ids: result.ids });
});

/**
 * Running a pipeline step, and reading what it said.
 *
 * These take minutes -- a SEEK sweep opens a browser and walks pages -- so the
 * POST answers immediately and the output is collected here. Kept in memory and
 * lost on restart, deliberately: it is a transcript of a run, not a record of
 * anything, and everything that matters was written to `sync/` by the step
 * itself.
 *
 * One run per profile per step at a time. Two concurrent SEEK sweeps write the
 * same raw files and read the same session, and the only thing gained is twice
 * the load on somebody else's server.
 */
interface StepRun {
  step: string;
  slug: string;
  startedAt: number;
  finishedAt: number | null;
  ok: boolean | null;
  output: string;
  /**
   * What the run wrote to stderr, kept apart for the one run that states its
   * reason there (make-application, found by its prefix; see `runReason`).
   */
  stderr?: string;
  /** The last `step:` line seen, kept on its own so bounding `output` cannot lose it. */
  lastStep?: string | null;
  /** The reason the run gave, taken from stderr when it ended (stderr is then dropped). */
  reason?: string | null;
}
const stepRuns = new Map<string, StepRun>();
const runKey = (slug: string, step: string): string => `${slug}:${step}`;

app.get("/api/run", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  res.json({
    steps: runnableSteps(),
    // Listed beside the steps so the dashboard can draw a button only for what
    // this server actually offers, rather than for what a build happened to
    // hardcode.
    // `steps` is sent as well as the label, because the board makes a claim
    // about what a sequence does -- "it does not go looking again" under the
    // button for already-found ads -- and a claim shown to somebody has to be
    // checkable against what the server will actually run. Without this the
    // only way to be wrong about it is silently.
    sequences: Object.entries(SEQUENCES).map(([id, s]) => ({
      id,
      label: s.label,
      steps: [...s.steps],
    })),
    runs: [...stepRuns.values()]
      .filter((r) => r.slug === dirs.slug)
      .map((r) => ({
        step: r.step,
        running: r.finishedAt === null,
        ok: r.ok,
        started_at: new Date(r.startedAt).toISOString(),
        finished_at: r.finishedAt === null ? null : new Date(r.finishedAt).toISOString(),
        // Tail rather than head. Every one of these scripts prints its counts
        // last, and the counts are the part somebody needs.
        output: r.output.slice(-4000),
      })),
  });
});

/**
 * Run a named sequence of steps, in order.
 *
 * Tracked exactly like a single step, under the sequence name, so the existing
 * polling and reporting work unchanged. The output accumulates as it goes, so
 * somebody watching sees each stage rather than a spinner and then everything.
 */
app.post("/api/run/sequence/:name", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const name = req.params.name;
  if (!isSequence(name)) {
    res.status(404).json({ error: "no_such_sequence", detail: `There is nothing called "${name}".` });
    return;
  }

  const key = runKey(dirs.slug, name);
  const existing = stepRuns.get(key);
  if (existing !== undefined && existing.finishedAt === null) {
    res.status(409).json({
      error: "already_running",
      detail: "That is already running. Give it a few minutes.",
    });
    return;
  }

  // One model-spending run per profile at a time, whatever it is called.
  // `score_found`, `after_gathering` and a bare `score` all score, and two
  // scorers racing over one work list write the same evaluations and pay for
  // them twice -- on a key somebody else is paying for.
  if (usesModel(name)) {
    const busy = [...stepRuns.values()].find(
      (r) => r.slug === dirs.slug && r.finishedAt === null && usesModel(r.step),
    );
    if (busy !== undefined) {
      res.status(409).json({
        error: "model_busy",
        detail: `Something that uses the AI is already running for you (${busy.step}). Wait for it to finish.`,
      });
      return;
    }
    // And in any other process: the nightly, the apply cycle and the morning's
    // fallback run the same scripts in the pipeline container, which this
    // server's memory never saw. See busy.ts.
    const held = await modelRunBusy(dirs.syncRoot);
    if (held !== null) {
      res.setHeader("Retry-After", held.retryAfter);
      res.status(held.status).json(held.body);
      return;
    }
  }

  const record: StepRun = {
    step: name,
    slug: dirs.slug,
    startedAt: Date.now(),
    finishedAt: null,
    ok: null,
    output: "",
  };
  stepRuns.set(key, record);
  console.log(`[run] sequence ${name} started for ${dirs.slug}`);

  // Counted before anything runs, so the report can say what THIS run added
  // rather than what is on disk in total.
  const before = await countTotals(dirs.rawDir, dirs.jobsDir, dirs.queueFile);

  void runSequence(name, dirs.slug, (step, result) => {
    // Each step's own last meaningful line, as it finishes. Every one of these
    // scripts prints its counts including the zeroes, and that is the part
    // somebody needs -- "0 written" and "the board changed its markup" are the
    // same exit code and different situations.
    const tail = stepSummary(result.ok, result.output);
    record.output += `${step}: ${result.ok ? "" : "FAILED — "}${tail}\n`;
    // A failed step inside a sequence was not logged anywhere. The sequence
    // reports ok from the scoring step alone -- deliberately, because a sweep of
    // a board somebody does not use is not a failed night -- so a crashed
    // scraper left no trace at all on the host.
    if (!result.ok) {
      console.error(`[run] ${step} FAILED for ${dirs.slug}:\n${result.output.trim().slice(-2000)}`);
    }
  })
    .then((outcome) => {
      record.ok = outcome.ok;
      console.log(`[run] sequence ${name} for ${dirs.slug} finished, ok=${String(outcome.ok)}`);
    })
    .catch((err: unknown) => {
      record.ok = false;
      record.output += err instanceof Error ? err.message : String(err);
      console.error(`[run] sequence ${name} for ${dirs.slug} threw:`, err);
    })
    .finally(() => {
      record.finishedAt = Date.now();
      // The board's own record that a search happened. Without it a person who
      // pressed this, watched it work and came back to roles on their board was
      // still told "No run yet" underneath them, and — once a nightly for
      // somebody else had run on the same host — warned that nothing had looked
      // in thirty hours.
      void (async () => {
        await recordWebRun({
          anyProfileDir: dirs.jobsDir,
          slug: dirs.slug,
          startedAt: record.startedAt,
          ok: record.ok === true,
          before,
          after: await countTotals(dirs.rawDir, dirs.jobsDir, dirs.queueFile),
        });
      })();
    });

  res.status(202).json({ started: true, sequence: name });
});
app.post("/api/run/:step", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const step = req.params.step;
  if (!isRunnableStep(step)) {
    // 404 rather than 400: there is no such step, as opposed to a step given
    // badly. The list of what exists is on GET /api/run.
    res.status(404).json({ error: "no_such_step", detail: `There is no step called "${step}".` });
    return;
  }

  const key = runKey(dirs.slug, step);
  const existing = stepRuns.get(key);
  if (existing !== undefined && existing.finishedAt === null) {
    res.status(409).json({
      error: "already_running",
      detail: "That step is already running for this profile.",
    });
    return;
  }

  // One model-spending run per profile at a time, whatever it is called.
  // `score_found`, `after_gathering` and a bare `score` all score, and two
  // scorers racing over one work list write the same evaluations and pay for
  // them twice -- on a key somebody else is paying for.
  if (usesModel(step)) {
    const busy = [...stepRuns.values()].find(
      (r) => r.slug === dirs.slug && r.finishedAt === null && usesModel(r.step),
    );
    if (busy !== undefined) {
      res.status(409).json({
        error: "model_busy",
        detail: `Something that uses the AI is already running for you (${busy.step}). Wait for it to finish.`,
      });
      return;
    }
    // And in any other process. See the sequence route above and busy.ts.
    const held = await modelRunBusy(dirs.syncRoot);
    if (held !== null) {
      res.setHeader("Retry-After", held.retryAfter);
      res.status(held.status).json(held.body);
      return;
    }
  }

  const record: StepRun = {
    step,
    slug: dirs.slug,
    startedAt: Date.now(),
    finishedAt: null,
    ok: null,
    output: "",
  };
  stepRuns.set(key, record);
  console.log(`[run] ${step} started for ${dirs.slug}`);

  void runStep(step, dirs.slug)
    .then((result) => {
      record.ok = result.ok;
      record.output = result.output;
      console.log(`[run] ${step} for ${dirs.slug} ${result.ok ? "finished" : "FAILED"}`);
    })
    .catch((err: unknown) => {
      record.ok = false;
      record.output = err instanceof Error ? err.message : String(err);
      console.error(`[run] ${step} for ${dirs.slug} threw:`, err);
    })
    .finally(() => {
      record.finishedAt = Date.now();
    });

  res.status(202).json({ started: true, step });
});

/**
 * Everything the launchpad needs to draw its buttons honestly, in one read.
 *
 * Which AI will answer is said before anybody presses a button that spends it:
 * `claude-code` mode never delegates, so on an install in that mode Score
 * produces estimates, and an estimate earns no resume, no letter and no plan.
 * A button labelled "Score" that quietly did that would be the empty-result
 * shape this repository is written against.
 *
 * Applying is described by the consent-aware `applying`, never by `enabled`:
 * the two differ exactly when somebody turned it on and later withdrew their
 * agreement, and only one of them is what the autopilot will do.
 */
app.get("/api/launchpad", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const [judgement, policy, usage, cli] = await Promise.all([
      readJudgement(dirs.slug),
      readPolicySettings(dirs.slug),
      readUsage(dirs.slug),
      claudeCliCoverage(dirs.slug),
    ]);
    const model =
      judgement.in_force === "api-key"
        ? (process.env.SEEKER_OPENAI_MODEL ?? "").trim() || "gpt-4o-mini"
        : judgement.in_force === "local-router"
          ? judgement.router.model
          : null;
    res.json({
      ai: {
        in_force: judgement.in_force,
        model,
        // Scoring from a button runs on this server. It produces a real
        // judgement only when this host has a route of its own: a key, the
        // router, or Danny's subscription through the CLI for this profile,
        // signed in on this server.
        server_can_judge:
          judgement.in_force === "api-key" || judgement.in_force === "local-router" || (cli.score && judgement.claude_cli?.signed_in === true),
        // The CLI set up for this profile with no sign-in on this server: the
        // page says so, and names what answers instead (re-review Minor 2).
        claude_cli_unsigned: judgement.claude_cli !== null && judgement.claude_cli.scores && !judgement.claude_cli.signed_in,
        // What research and "Make my application" need, whatever judges the
        // scoring: a provider key, or the CLI researching and writing for this
        // profile. The launchpad's PDF card says where letters come from.
        prepares_documents: ["api-key", "claude-cli"].includes(providerRouteKind(judgement, cli)),
      },
      apply: {
        applying: policy.applying,
        enabled: policy.enabled,
        consented: policy.consent !== null && policy.consent.withdrawn_at === undefined,
        min_score: policy.minScore,
        daily_cap: policy.effectiveDailyCap,
      },
      usage: { this_month: usage.this_month, price_source: usage.price_source },
      sequences: Object.entries(SEQUENCES).map(([id, s]) => ({ id, label: s.label, steps: [...s.steps] })),
      runs: [...stepRuns.values()]
        .filter((r) => r.slug === dirs.slug)
        .map((r) => ({
          step: r.step,
          running: r.finishedAt === null,
          ok: r.ok,
          started_at: new Date(r.startedAt).toISOString(),
          finished_at: r.finishedAt === null ? null : new Date(r.finishedAt).toISOString(),
          output: r.output.slice(-4000),
        })),
    });
  } catch (err) {
    sendStorageError(res, "GET /api/launchpad", err, "failed_to_read_launchpad");
  }
});

/**
 * Every profile's use of the install's model, for the administrator who pays
 * for it. Per profile rather than per account, because two accounts may share
 * one profile and summing per account would bill that profile twice; the
 * owners are listed beside it instead.
 */
app.get("/api/admin/usage", async (req: AuthedRequest, res) => {
  if (requireAdmin(req, res) === null) return;
  try {
    const [profiles, users] = await Promise.all([listProfiles(), loadUsers()]);
    const rows = [];
    for (const p of profiles) {
      rows.push({
        ...(await readUsage(p.slug)),
        owners: users.users.filter((u) => u.profiles.includes(p.slug)).map((u) => u.display_name || u.username),
      });
    }
    rows.sort((a, b) => b.this_month.estimated_usd - a.this_month.estimated_usd);
    res.json({ profiles: rows });
  } catch (err) {
    sendStorageError(res, "GET /api/admin/usage", err, "failed_to_read_usage");
  }
});

/**
 * What the desktop app needs on disk before its autopilot can see anything to
 * apply to. worker-bundle.ts records the gap this closes. A read: nothing here
 * changes the record, and nothing the app does with it comes back.
 */
app.get("/api/worker/apply-bundle", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const policy = await readPolicySettings(dirs.slug);
    // The server judges freshness for the laptop: when it prepares documents
    // just in time, it hands over only the roles whose documents are fresh.
    res.json(
      await buildWorkerBundle(dirs, policy.minScore, {
        freshOnly: await serverPreparesJustInTime(dirs.slug),
        employerCooldownDays: policy.employerCooldownDays,
      }),
    );
  } catch (err) {
    sendStorageError(res, "GET /api/worker/apply-bundle", err, "failed_to_build_bundle");
  }
});

/**
 * Sign in to SEEK, using the code SEEK emails.
 *
 * Long-running -- it opens a browser, asks SEEK for a code, and waits for the
 * mail -- so it answers immediately and the work continues behind it. The result
 * is read from the session state the settings endpoint already reports, which is
 * the only thing that actually proves it worked: a run that exits 0 having
 * written no token is a failure, and `seek-session.ts` is careful to leave any
 * existing session untouched in that case.
 *
 * One at a time, per profile. Two concurrent logins race on the same session
 * file, and the loser can overwrite a good credential with a half-captured one.
 */
const seekLoginsRunning = new Map<string, { startedAt: number; note: string }>();

app.post("/api/seek/connect", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  // Before the 409, because a host that can never do this should say so
  // whether or not something is already in flight.
  const blocker = seekLoginBlocker();
  if (blocker !== null) {
    res.status(503).json({ error: "cannot_sign_in_here", detail: blocker });
    return;
  }

  const running = seekLoginsRunning.get(dirs.slug);
  if (running !== undefined) {
    res.status(409).json({
      error: "already_running",
      detail: "A sign-in is already in progress for this profile. Give it a minute.",
    });
    return;
  }

  seekLoginsRunning.set(dirs.slug, { startedAt: Date.now(), note: "asking SEEK for a code" });
  console.log(`[seek] sign-in started for ${dirs.slug}`);

  void seekLogin(dirs.slug)
    .then((result) => {
      console.log(
        `[seek] sign-in for ${dirs.slug} ${result.ok ? "succeeded" : "failed"}: ` +
          result.output.slice(-400),
      );
    })
    .catch((err: unknown) => {
      console.error(`[seek] sign-in for ${dirs.slug} threw:`, err);
    })
    .finally(() => {
      seekLoginsRunning.delete(dirs.slug);
    });

  res.status(202).json({ started: true });
});

/** Whether a sign-in is in flight, so the card can say so rather than look idle. */
app.get("/api/seek/connect", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const running = seekLoginsRunning.get(dirs.slug);
  res.json({
    running: running !== undefined,
    started_at: running === undefined ? null : new Date(running.startedAt).toISOString(),
    // Reported rather than left for the POST to discover, so the card can
    // explain instead of offering a button that answers 503.
    blocked: seekLoginBlocker(),
  });
});

app.put("/api/settings/model-access", async (req: AuthedRequest, res) => {
  if (!installAdminAllowed(req, res)) return;
  const body = req.body as { mode?: unknown } | null;
  try {
    res.json(await writeModelAccess(body?.mode));
  } catch (err) {
    if (err instanceof SettingsRefused) {
      res.status(400).json({ error: "mode_refused", detail: err.message });
      return;
    }
    console.error("[api] PUT /api/settings/model-access failed:", err);
    res.status(500).json({ error: "failed_to_write_model_access" });
  }
});

/**
 * Store the API key.
 *
 * There is no GET that returns it, and none may be added — see
 * server/src/settings.ts. The value is never logged, which is why the catch
 * below reports the error class rather than the request body.
 */
app.put("/api/settings/key", async (req: AuthedRequest, res) => {
  if (!installAdminAllowed(req, res)) return;
  const body = req.body as { key?: unknown } | null;
  if (!body || typeof body.key !== "string") {
    res.status(400).json({ error: "invalid_key" });
    return;
  }
  try {
    res.json(await writeKey(body.key));
  } catch (err) {
    if (err instanceof SettingsRefused) {
      res.status(400).json({ error: "key_refused", detail: err.message });
      return;
    }
    console.error("[api] PUT /api/settings/key failed");
    res.status(500).json({ error: "failed_to_write_key" });
  }
});

app.delete("/api/settings/key", async (req: AuthedRequest, res) => {
  if (!installAdminAllowed(req, res)) return;
  try {
    res.json(await clearKey());
  } catch (err) {
    console.error("[api] DELETE /api/settings/key failed");
    res.status(500).json({ error: "failed_to_clear_key" });
  }
});

/**
 * Whether the Source of Truth is complete, and whether the documents built from
 * it still match it. See server/src/profile-health.ts.
 *
 * Not on the board's polling loop. Both halves spawn a pipeline script and the
 * staleness half reads every evaluation on disk, so this is fetched when the
 * page asking the question is opened rather than every fifteen seconds.
 */
app.get("/api/profile/health", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await getProfileHealth(dirs.slug));
  } catch (err) {
    console.error("[api] GET /api/profile/health failed:", err);
    res.status(500).json({ error: "failed_to_read_profile_health" });
  }
});

/** Closing dates and follow-ups falling due across every live role. */
app.get("/api/reminders", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await buildReminders(dirs));
  } catch (err) {
    console.error("[api] GET /api/reminders failed:", err);
    res.status(500).json({ error: "failed_to_build_reminders" });
  }
});

app.get("/api/analytics", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await buildAnalytics(dirs));
  } catch (err) {
    console.error("[api] GET /api/analytics failed:", err);
    res.status(500).json({ error: "failed_to_build_analytics" });
  }
});

/**
 * What happened after the application went out.
 *
 * Entirely the operator's record: no pipeline step writes `stages.json`, nothing
 * infers a stage from a mailbox signal, and there is no stage meaning "no reply".
 * See server/src/stages.ts.
 */
app.get("/api/jobs/:id/stages", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id" });
    return;
  }
  try {
    res.json(await readTimeline(dirs, req.params.id));
  } catch (err) {
    console.error("[api] GET stages failed:", err);
    res.status(500).json({ error: "failed_to_read_stages" });
  }
});

app.put("/api/jobs/:id/stages", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id" });
    return;
  }
  const body = req.body as { stages?: unknown } | undefined;
  const stages = coerceStages(body?.stages);
  if (stages === null) {
    // Refused rather than partially accepted. This is a file the operator owns
    // and nothing else can reconstruct, so a malformed batch writing half of
    // itself would be worse than a rejection they can see.
    res.status(400).json({
      error: "invalid_stages",
      detail: "Each stage needs a known kind and a YYYY-MM-DD date. A result, an HH:MM time and a time zone are optional, and a zone needs a time.",
    });
    return;
  }
  try {
    res.json(await writeTimeline(dirs, req.params.id, stages));
  } catch (err) {
    console.error("[api] PUT stages failed:", err);
    res.status(500).json({ error: "failed_to_write_stages" });
  }
});

/**
 * One stage as an iCalendar file, for Danny to add to his own calendar.
 *
 * Timed in the stage's zone when it has a time, all-day otherwise. No
 * attendee, no organiser and no invitation: nothing is sent to anyone, and no
 * calendar account is connected. `:index` is the stage's place in the stored
 * timeline, which is kept in date order. See server/src/stage-ics.ts.
 */
app.get("/api/jobs/:id/stages/:index.ics", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id" });
    return;
  }
  const index = /^\d{1,3}$/.test(req.params.index ?? "") ? Number(req.params.index) : -1;
  try {
    const timeline = await readTimeline(dirs, req.params.id);
    const stage = index >= 0 ? timeline.stages[index] : undefined;
    if (stage === undefined) {
      res.status(404).json({ error: "no_such_stage" });
      return;
    }
    // The title and employer as the evaluation records them; the id when there
    // is no evaluation, never an invented name.
    const job = await getDashboardJob(dirs, req.params.id);
    const body = stageCalendar({
      stage,
      jobId: req.params.id,
      title: job?.job_title ?? req.params.id,
      company: job?.company ?? "",
      now: new Date(),
    });
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${calendarFileName(req.params.id, index)}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(body);
  } catch (err) {
    console.error("[api] GET stage calendar failed:", err);
    res.status(500).json({ error: "failed_to_build_calendar" });
  }
});

/**
 * Danny's debriefs of an interview or assessment for one role: what was asked,
 * what went well, what to change, the format and the result, as he typed them.
 *
 * Operator-owned and read by one pipeline step only (prep-docs.ts), which quotes
 * them in the next prep document for that employer. A file that will not read
 * answers 500 and is never served or overwritten as empty. See
 * server/src/debriefs.ts.
 */
app.get("/api/jobs/:id/debriefs", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id" });
    return;
  }
  try {
    res.json(await readRoleDebriefs(dirs, req.params.id));
  } catch (err) {
    console.error("[api] GET debriefs failed:", err);
    res.status(500).json({
      error: err instanceof DebriefsUnreadable ? "debriefs_unreadable" : "failed_to_read_debriefs",
      ...(err instanceof DebriefsUnreadable ? { detail: err.message } : {}),
    });
  }
});

app.put("/api/jobs/:id/debriefs", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id" });
    return;
  }
  const body = req.body as { entries?: unknown } | undefined;
  const entries = coerceDebriefs(body?.entries);
  if (entries === null) {
    res.status(400).json({
      error: "invalid_debriefs",
      detail: "Each entry needs a kind (interview or assessment) and a YYYY-MM-DD date; every other field is text.",
    });
    return;
  }
  try {
    const job = await getDashboardJob(dirs, req.params.id);
    res.json(
      await writeRoleDebriefs(dirs, req.params.id, entries, {
        ...(job?.company ? { company: job.company } : {}),
        ...(job?.job_title ? { job_title: job.job_title } : {}),
      }),
    );
  } catch (err) {
    console.error("[api] PUT debriefs failed:", err);
    res.status(500).json({
      error: err instanceof DebriefsUnreadable ? "debriefs_unreadable" : "failed_to_write_debriefs",
      ...(err instanceof DebriefsUnreadable ? { detail: err.message } : {}),
    });
  }
});

/**
 * Everything with a date in the diary, soonest first.
 *
 * Includes dates that have already passed. An interview that was yesterday and
 * has not been marked as happened is the most important thing on the board, and
 * dropping it once the date slips is what makes a reminder useless.
 */
app.get("/api/upcoming", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const jobs = await listDashboardJobs(dirs);
    const titles = new Map<string, { title: string; company: string }>(
      jobs.map((j) => [j.id, { title: j.job_title, company: j.company }]),
    );
    res.json({ stages: await upcoming(dirs, titles) });
  } catch (err) {
    console.error("[api] GET /api/upcoming failed:", err);
    res.status(500).json({ error: "failed_to_read_upcoming" });
  }
});

/**
 * What needs the person: replies asking for something, near diary dates, and
 * due closing dates. An item leaves only by something the person recorded.
 * See server/src/todo.ts.
 */
app.get("/api/todo", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await buildTodo(dirs));
  } catch (err) {
    console.error("[api] GET /api/todo failed:", err);
    res.status(500).json({ error: "failed_to_build_todo" });
  }
});

/**
 * The graduate programmes this profile watches, as step 1k last read their
 * pages. Read-only. A record that will not parse is a 500 naming it, never an
 * empty list. See server/src/programmes.ts.
 */
app.get("/api/programmes", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await programmeWatchView(dirs));
  } catch (err) {
    if (err instanceof ProgrammeWatchUnreadable) {
      res.status(500).json({ error: "programme_watch_unreadable", detail: err.message });
      return;
    }
    console.error("[api] GET /api/programmes failed:", err);
    res.status(500).json({ error: "failed_to_read_programmes" });
  }
});

/**
 * A next-steps document, as `pipeline/src/prep-docs.ts` wrote it from an
 * employer's reply. Read-only; the key is a job id or `mail-<signal id>`, and
 * is checked before it is joined into a path.
 */
app.get("/api/prep/:key", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const key = String(req.params.key ?? "");
  if (!isSafeJobId(key)) {
    res.status(400).json({ error: "invalid_key" });
    return;
  }
  try {
    const markdown = await readFile(join(dirs.syncRoot, "prep", `${key}.md`), "utf8");
    res.json({ key, markdown });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      res.status(404).json({ error: "no_prep_document" });
      return;
    }
    console.error("[api] GET /api/prep failed:", err);
    res.status(500).json({ error: "failed_to_read_prep" });
  }
});

/** Mark replies as not a task, or dealt with. Refuses an id the mailbox never held. */
app.post("/api/todo/handled", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const body = req.body as { signal_ids?: unknown; how?: unknown } | undefined;
  try {
    res.json(await markHandled(dirs, body?.signal_ids, body?.how));
  } catch (err) {
    if (err instanceof TodoRequestError) {
      res.status(400).json({ error: "invalid_request", detail: err.message });
      return;
    }
    console.error("[api] POST /api/todo/handled failed:", err);
    res.status(500).json({ error: "failed_to_mark_handled" });
  }
});

/** Thirty answers in ten minutes per profile: a sitting's worth, and no more. */
const answerLimiter = new RateWindow(30, 10 * 60 * 1000);

/**
 * Answer one form question on the "Waiting for your answer" list, writing its
 * line into USER.md's Operator Profile (server/src/awaiting-answers.ts). Only
 * an item the list offers now, only a signed-in session: approval happens on
 * the dashboard, so an access token or the service token is refused.
 */
app.post("/api/todo/answers", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  // The same extra lock the Settings page's own USER.md editor has, where an
  // install sets SEEKER_ADMIN_TOKEN: this route writes the same file.
  if (!adminAllowed(req, res)) return;
  const principal = req.principal;
  if (principal?.kind !== "user" || principal.via !== "session") {
    res.status(403).json({
      error: "dashboard_only",
      detail: "An answer is approved on the dashboard, signed in. An access token cannot write one.",
    });
    return;
  }
  const turn = answerLimiter.take(`todo-answers:${dirs.slug}`);
  if (!turn.allowed) {
    res.setHeader("Retry-After", String(turn.retryAfterSeconds));
    res.status(429).json({ error: "too_many_answers", detail: "That is a lot of answers at once. Try again in a few minutes." });
    return;
  }
  try {
    const written = await answerAwaiting(dirs, req.body);
    res.json({ written, todo: await buildTodo(dirs) });
  } catch (err) {
    if (err instanceof AwaitingRequestError) {
      res.status(err.status).json({ error: "answer_refused", detail: err.message });
      return;
    }
    if (err instanceof ProfileEditRefused) {
      res.status(400).json({ error: "answer_refused", detail: err.message });
      return;
    }
    console.error("[api] POST /api/todo/answers failed:", err);
    res.status(500).json({ error: "failed_to_write_answer" });
  }
});

/**
 * The note to the recruiter and the one follow-up (W18), drafted and never
 * sent. See server/src/outreach-drafts.ts. "I sent it" and "They asked me not
 * to write again" write the person's own record, outreach.json, and nothing
 * else: no ledger entry, no status, and no message leaves this server.
 */
function outreachFailed(res: Response, err: unknown, what: string): void {
  if (err instanceof OutreachRequestError || err instanceof SpeculativeRequestError) {
    res.status(400).json({ error: "invalid_request", detail: err.message });
    return;
  }
  if (
    err instanceof OutreachRecordUnreadable ||
    err instanceof LedgerUnavailable ||
    err instanceof ContactStateUnreadable ||
    err instanceof SpeculativeTargetsUnreadable
  ) {
    // Never read as empty: that would bring back drafts to people who said stop.
    console.error(`[outreach] ${err.message}`);
    res.status(503).json({ error: "record_unreadable", detail: err.message });
    return;
  }
  const busy = lockBusy(err);
  if (busy !== null) {
    res.setHeader("Retry-After", busy.retryAfter);
    res.status(busy.status).json(busy.body);
    return;
  }
  console.error(`[api] ${what} failed:`, err);
  res.status(500).json({ error: "failed_outreach", detail: String(err) });
}

app.get("/api/outreach", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await buildOutreachView(dirs));
  } catch (err) {
    outreachFailed(res, err, "GET /api/outreach");
  }
});

app.post("/api/outreach/sent", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await markOutreachSent(dirs, req.body));
  } catch (err) {
    outreachFailed(res, err, "POST /api/outreach/sent");
  }
});

app.post("/api/outreach/opt-out", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await markOptedOut(dirs, req.body));
  } catch (err) {
    outreachFailed(res, err, "POST /api/outreach/opt-out");
  }
});

/**
 * Speculative letters (W18 part 3), at most five a week, built by pipeline
 * step speculative-targets.ts and drafted, never sent. See
 * server/src/speculative.ts. The three writes go to the person's own record
 * of approaches and nowhere else: no ledger entry, no status, no message.
 */
app.get("/api/speculative", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await buildSpeculativeView(dirs));
  } catch (err) {
    outreachFailed(res, err, "GET /api/speculative");
  }
});

app.post("/api/speculative/sent", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await markSpeculativeSent(dirs, req.body));
  } catch (err) {
    outreachFailed(res, err, "POST /api/speculative/sent");
  }
});

app.post("/api/speculative/skip", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await markSpeculativeSkipped(dirs, req.body));
  } catch (err) {
    outreachFailed(res, err, "POST /api/speculative/skip");
  }
});

app.post("/api/speculative/opt-out", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await markSpeculativeOptOut(dirs, req.body));
  } catch (err) {
    outreachFailed(res, err, "POST /api/speculative/opt-out");
  }
});

/**
 * What each block records, and what it does not.
 *
 * The one check in this system that runs over the *input* rather than the
 * output. Everything else — validate, placement, stale, readiness — can only
 * see what USER.md said; none of them can see what it never said, and a
 * document written from an incomplete block is not false, it is thinner than
 * the person.
 *
 * Spawns `block-mirror.ts` rather than parsing USER.md here, so there is one
 * parser. Joined with how many documents cite each block, which is the server's
 * to answer and the number that says which omissions cost most.
 */
app.get("/api/blocks", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const [mirror, citations] = await Promise.all([
      readBlockMirror(dirs.slug),
      blockCitations(dirs),
    ]);
    if (!mirror.ok) {
      // Reported rather than swallowed into an empty panel. A mirror that could
      // not run and a profile with nothing to notice look identical otherwise,
      // and the second is the answer somebody wants to be true.
      res.status(503).json({
        error: "mirror_unavailable",
        detail:
          "The block mirror could not run, so nothing here is a statement about your profile. " +
          mirror.output.slice(0, 400),
      });
      return;
    }
    const report = JSON.parse(mirror.output) as { blocks: { id: string }[] };
    res.json({ ...report, citations });
  } catch (err) {
    console.error("[api] GET /api/blocks failed:", err);
    res.status(500).json({ error: "failed_to_read_blocks" });
  }
});

/**
 * Does the score predict a reply?
 *
 * Three thresholds rest on the fitness score and nothing has ever checked the
 * scale against outcomes. Reads only; see server/src/outcomes.ts for why every
 * figure carries its denominator, why small cells refuse to print a rate, and
 * why the two scoring instruments are never mixed.
 */
app.get("/api/outcomes", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await getOutcomes(dirs));
  } catch (err) {
    console.error("[api] GET /api/outcomes failed:", err);
    res.status(500).json({ error: "failed_to_build_outcomes" });
  }
});

/**
 * Search what has already been written about this person.
 *
 * Resumes, letters, the operator's edits over them, evaluation prose and
 * authored variants. Plain substring, plus a filter on cited block id.
 *
 * Every path comes from `dirs`, which came from `resolveDirs`. A search
 * endpoint that walked `sync/` itself would be the hole docs/multi-user.md
 * warns about, and it would have no other symptom.
 */
app.get("/api/search", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const block = typeof req.query.block === "string" && req.query.block.trim() !== ""
    ? req.query.block.trim()
    : null;
  if (query === "" && block === null) {
    // Not an error and not an empty result: an empty query is a question that
    // has not been asked yet, and answering it with "nothing found" would read
    // as a finding about the corpus.
    res.json({
      query: "",
      block: null,
      examined: 0,
      matched: 0,
      truncated: false,
      hits: [],
      known_blocks: [],
    });
    return;
  }
  try {
    res.json(await search(dirs, query, block));
  } catch (err) {
    console.error("[api] GET /api/search failed:", err);
    res.status(500).json({ error: "failed_to_search" });
  }
});

/**
 * What an export would contain, before one is started.
 *
 * Separate from the download so somebody is told the size before they click,
 * which on a phone is the difference between a feature and a surprise.
 */
app.get("/api/export/plan", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await planExport(dirs));
  } catch (err) {
    console.error("[api] GET /api/export/plan failed:", err);
    res.status(500).json({ error: "failed_to_plan_export" });
  }
});

/**
 * The whole record, as a zip.
 *
 * Streamed rather than built: a few hundred megabytes assembled in memory on a
 * Raspberry Pi is the request that takes the server down for everybody else.
 *
 * Refused under impersonation, in `impersonationRefusal` rather than here, so
 * the rule sits beside the other exceptions and every future bulk endpoint
 * passes through the same function.
 */
app.get("/api/export", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const exportedAt = new Date().toISOString();
    const plan = await planExport(dirs);
    const zip = await buildExport(dirs, plan, exportedAt);

    const stamp = exportedAt.slice(0, 10);
    res.setHeader("content-type", "application/zip");
    res.setHeader(
      "content-disposition",
      `attachment; filename="seeker-${dirs.slug}-${stamp}.zip"`,
    );
    // No content-length: the archive is compressed as it is written and its
    // final size is not known until it is finished. Declaring a wrong one would
    // truncate the download.
    res.setHeader("x-seeker-export-files", String(zip.count));

    const skipped: string[] = [];
    const stream = zip.stream((name, reason) => skipped.push(`${name}: ${reason}`));
    stream.on("error", (err: unknown) => {
      console.error("[api] GET /api/export failed mid-stream:", err);
      // The response has already started, so there is no status left to send.
      // Destroying it is what makes the client see a broken download rather
      // than a short archive that opens and is quietly missing files.
      res.destroy();
    });
    stream.on("end", () => {
      if (skipped.length > 0) {
        console.warn(`[api] export ${dirs.slug} skipped ${skipped.length}: ${skipped.join("; ")}`);
      }
    });
    stream.pipe(res);
  } catch (err) {
    console.error("[api] GET /api/export failed:", err);
    res.status(500).json({ error: "failed_to_export" });
  }
});

/**
 * What the unattended run did, and whether it is allowed to run.
 *
 * Pure file reads. This is the page somebody opens when they think something is
 * wrong, so it must answer when the rest of the API cannot — no spawning the
 * pipeline, no work that can fail. See server/src/autopilot.ts.
 */
/**
 * Last night for this profile, with the binding reason nothing was sent named
 * in one sentence. The digest, the Today tab and the MCP tool read this same
 * function; see night-summary.ts.
 */
app.get("/api/night", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await summariseNight(dirs));
  } catch (err) {
    sendStorageError(res, "GET /api/night", err, "failed_to_read_night");
  }
});

/** The last thirty run reports for this profile, newest first, with their steps. */
app.get("/api/runs", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const runs = await readRunHistory(dirs.jobsDir, dirs.slug);
    res.json({ runs: runs.map((r) => ({ ...r, stale: isStale(r) })) });
  } catch (err) {
    sendStorageError(res, "GET /api/runs", err, "failed_to_read_runs");
  }
});

/**
 * Faults that belong to whoever runs the install, not to the person whose
 * settings page they used to appear on: a missing service token, no mail
 * transport, no model route, and each profile's last night. Administrators
 * only; a profile's own night is on its Today tab.
 */
app.get("/api/admin/health", async (req: AuthedRequest, res) => {
  if (requireAdmin(req, res) === null) return;
  try {
    const judgement = await readJudgement();
    const profiles = await listProfiles();
    const nights = [];
    for (const summary of profiles) {
      const dirs = profileDirs(summary.slug);
      if (!dirs) continue;
      const night = await summariseNight(dirs);
      nights.push({
        slug: summary.slug,
        label: summary.label,
        finished_at: night.run?.finished_at ?? null,
        status: night.run?.status ?? null,
        failed_step: night.run?.failed_step ?? null,
        sent: night.sent,
        nothing_sent_because: night.nothing_sent_because,
        session_live: night.session.live,
      });
    }
    res.json({
      service_token_configured: serviceTokenConfigured(),
      mail_configured: mailConfigured(),
      judgement: { mode: judgement.mode, needs_key: judgement.needs_key, router_configured: judgement.router.configured },
      host: process.env.SEEKER_HOST ?? hostname(),
      profiles: nights,
    });
  } catch (err) {
    sendStorageError(res, "GET /api/admin/health", err, "failed_to_read_health");
  }
});

app.get("/api/autopilot", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await getAutopilotView(dirs));
  } catch (err) {
    console.error("[api] GET /api/autopilot failed:", err);
    res.status(500).json({ error: "failed_to_read_autopilot" });
  }
});

/**
 * The permanent record of what went out under the operator's name.
 *
 * Distinct from `/api/autopilot`, which describes the last run and is empty by
 * morning. This is the submission ledger joined to the driver's run reports, the
 * letters that were sent, and whatever the mailbox has said since — the question
 * being answered is "what did I apply to, and has anyone replied", which outlives
 * any one night.
 *
 * Reads only. The email signals it carries propose statuses and nothing here
 * applies one; that goes through the status endpoint the dropdown already uses,
 * so the operator's record keeps having an operator behind it.
 */
app.get("/api/auto-applications", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await getAutoApplications(dirs));
  } catch (err) {
    console.error("[api] GET /api/auto-applications failed:", err);
    res.status(500).json({ error: "failed_to_read_auto_applications" });
  }
});

/**
 * The stop switch.
 *
 * A primary control rather than a setting, so it is one call with no
 * preconditions: pausing must work when everything else is broken, which is
 * exactly when somebody reaches for it. Unpausing takes no reason — resuming is
 * a return to the default, and demanding a justification for it would make the
 * safe direction the inconvenient one.
 */
app.put("/api/autopilot/pause", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const body = req.body as unknown;
  if (!body || typeof body !== "object" || typeof (body as { paused?: unknown }).paused !== "boolean") {
    res.status(400).json({ error: "invalid_pause", fields: { paused: "boolean", reason: "optional string" } });
    return;
  }
  const { paused, reason } = body as { paused: boolean; reason?: unknown };

  try {
    await setPause(dirs, paused, typeof reason === "string" ? reason : undefined);
    res.json(await getAutopilotView(dirs));
  } catch (err) {
    console.error("[api] PUT /api/autopilot/pause failed:", err);
    res.status(500).json({ error: "failed_to_set_pause" });
  }
});

app.get("/api/jobs/:id", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const detail = await getJobDetail(dirs, req.params.id);
    if (!detail) {
      res.status(404).json({ error: "job_not_found", id: req.params.id });
      return;
    }
    res.json(detail);
  } catch (err) {
    console.error("[api] GET /api/jobs/:id failed:", err);
    res.status(500).json({ error: "failed_to_read_job" });
  }
});

/**
 * What Glassdoor's job alerts said about this role's employer: its rating, and
 * the pay an alert printed for this same role. For the role page only, and
 * deliberately not on the role's record, which the board, the MCP tools and
 * the apply bundle all carry; see employer-ratings.ts.
 */
app.get("/api/jobs/:id/employer-rating", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const job = await getDashboardJob(dirs, req.params.id);
    if (!job) {
      res.status(404).json({ error: "job_not_found", id: req.params.id });
      return;
    }
    res.json(employerRatingFor(await readEmployerRatings(dirs), job.company, job.job_title));
  } catch (err) {
    console.error("[api] GET /api/jobs/:id/employer-rating failed:", err);
    res.status(500).json({ error: "failed_to_read_employer_ratings" });
  }
});

/**
 * Validate a posted message.
 *
 * `at` is parsed rather than trusted so a bad date cannot land in the log and
 * then sort the timeline into nonsense.
 */
function coerceCorrespondence(body: unknown): NewCorrespondence | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.direction !== "sent" && b.direction !== "received") return null;
  if (typeof b.subject !== "string" || b.subject.trim() === "") return null;
  const at = typeof b.at === "string" && b.at.trim() !== "" ? b.at : new Date().toISOString();
  if (Number.isNaN(Date.parse(at))) return null;
  return {
    direction: b.direction,
    at: new Date(at).toISOString(),
    subject: b.subject.trim(),
    from: typeof b.from === "string" && b.from.trim() !== "" ? b.from.trim() : undefined,
    body: typeof b.body === "string" && b.body.trim() !== "" ? b.body : undefined,
  };
}

app.post("/api/jobs/:id/correspondence", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const input = coerceCorrespondence(req.body);
  if (!input) {
    res.status(400).json({
      error: "invalid_correspondence",
      required: { direction: "sent | received", subject: "non-empty string" },
    });
    return;
  }
  try {
    // Only against a job that exists, for the same reason status overrides are.
    const detail = await getJobDetail(dirs, req.params.id);
    if (!detail) {
      res.status(404).json({ error: "job_not_found", id: req.params.id });
      return;
    }
    await addCorrespondence(dirs, req.params.id, input);
    res.json(await getJobDetail(dirs, req.params.id));
  } catch (err) {
    console.error("[api] POST correspondence failed:", err);
    res.status(500).json({ error: "failed_to_log_correspondence" });
  }
});

app.delete("/api/jobs/:id/correspondence/:entryId", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const removed = await removeCorrespondence(dirs, req.params.id, req.params.entryId);
    if (!removed) {
      res.status(404).json({ error: "correspondence_not_found", id: req.params.entryId });
      return;
    }
    const detail = await getJobDetail(dirs, req.params.id);
    if (!detail) {
      res.status(404).json({ error: "job_not_found", id: req.params.id });
      return;
    }
    res.json(detail);
  } catch (err) {
    console.error("[api] DELETE correspondence failed:", err);
    res.status(500).json({ error: "failed_to_remove_correspondence" });
  }
});

// Only the operator's own record is stored; the recommendation itself is derived
// on every read, so there is nothing here to keep in sync with a status change.
app.put("/api/jobs/:id/actions/:actionId", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const actionId = req.params.actionId;
  if (!isActionId(actionId)) {
    res.status(400).json({ error: "unknown_action", actionId });
    return;
  }
  const body = req.body as { state?: unknown };
  const state = body?.state;
  if (state !== "done" && state !== "dismissed" && state !== "open") {
    res.status(400).json({ error: "invalid_action_state", allowed: ["done", "dismissed", "open"] });
    return;
  }
  try {
    const detail = await getJobDetail(dirs, req.params.id);
    if (!detail) {
      res.status(404).json({ error: "job_not_found", id: req.params.id });
      return;
    }
    await setActionRecord(dirs, req.params.id, actionId, state);
    res.json(await getJobDetail(dirs, req.params.id));
  } catch (err) {
    console.error("[api] PUT action failed:", err);
    res.status(500).json({ error: "failed_to_record_action" });
  }
});

app.patch("/api/jobs/:id/meta", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const patch = coerceMetaPatch(req.body);
  if (!patch) {
    res.status(400).json({
      error: "invalid_meta",
      fields: {
        priority: "High | Medium | Low | null",
        deadline: "YYYY-MM-DD | null",
        notes: "string | null",
        rejection_reason: "string | null",
      },
    });
    return;
  }
  try {
    const detail = await getJobDetail(dirs, req.params.id);
    if (!detail) {
      res.status(404).json({ error: "job_not_found", id: req.params.id });
      return;
    }
    await updateMeta(dirs, req.params.id, patch);
    res.json(await getJobDetail(dirs, req.params.id));
  } catch (err) {
    console.error("[api] PATCH meta failed:", err);
    res.status(500).json({ error: "failed_to_update_meta" });
  }
});

app.patch("/api/jobs/:id/status", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const id = req.params.id;
  const body = req.body as { status?: unknown; at?: unknown };
  const status = body?.status;
  if (!isJobStatus(status)) {
    res.status(400).json({ error: "invalid_status", allowed: JOB_STATUSES });
    return;
  }

  // Optional, and only ever backwards. The operator supplies it when they are
  // recording something that already happened somewhere this dashboard cannot
  // see — an application sent on the employer's own site. A future date is
  // refused rather than clamped, because a status dated after today is a typo
  // every time and silently correcting it hides the typo.
  let at: string | undefined;
  if (body?.at !== undefined) {
    if (typeof body.at !== "string") {
      res.status(400).json({ error: "invalid_at", detail: "must be an ISO 8601 string" });
      return;
    }
    const parsed = Date.parse(body.at);
    if (Number.isNaN(parsed)) {
      res.status(400).json({ error: "invalid_at", detail: "not a parseable date" });
      return;
    }
    if (parsed > Date.now()) {
      res.status(400).json({ error: "invalid_at", detail: "is in the future" });
      return;
    }
    at = new Date(parsed).toISOString();
  }

  try {
    const updated = await setStatus(dirs, id, status, at);
    if (!updated) {
      res.status(404).json({ error: "job_not_found", id });
      return;
    }
    res.json(updated);
  } catch (err) {
    console.error("[api] PATCH status failed:", err);
    res.status(500).json({ error: "failed_to_update_status" });
  }
});

// The dashboard needs the threshold to explain WHY a role has no tailored resume.
// Hardcoding 60 in the client would defeat having the config file at all.
app.get("/api/config", (_req, res) => {
  res.json({
    tailorThreshold: CONFIG.tailorThreshold,
    coverLetterThreshold: CONFIG.coverLetterThreshold,
    letterTemplates: LETTER_TEMPLATE_NAMES,
    // Reported so the contacts panel can explain what a run will actually do.
    // An empty result means something quite different when no provider is
    // configured and the SMTP probe is off, and the panel should say which.
    contacts: CONFIG.contacts,
  });
});

/**
 * The employers whose own job boards this profile reads.
 *
 * They matter more than the count suggests: of every board in this pipeline,
 * an employer's own applicant tracking system is the only one that publishes an
 * application form which can be read and filled in. A profile with none of them
 * can be scored and can never be applied for.
 */
/**
 * Every application form that has been read and answered for this profile.
 *
 * For the desktop app, which fills one in on the person's own computer — the
 * last step for an employer board, because those forms carry a check that only
 * a person satisfies. Reading, not writing: it hands back the plans that exist
 * and creates none.
 */
app.get("/api/apply-plans", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const dir = join(dirs.syncRoot, "apply-plans");
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f: string) => f.endsWith(".json"));
  } catch {
    // No directory is a profile that has never had a form read, which is the
    // ordinary state of a new account and not a fault.
    res.json({ plans: [] });
    return;
  }
  const plans: unknown[] = [];
  for (const file of files) {
    try {
      plans.push(JSON.parse(await readFile(join(dir, file), "utf8")));
    } catch {
      // A plan that cannot be read is left out rather than failing the list:
      // it can only remove a row, never add a wrong one.
    }
  }
  res.json({ plans });
});

/**
 * The applications this person has to send themselves. See handovers.ts.
 *
 * Reads only. A role leaves the list when its status moves, and that move is the
 * person's own click through PATCH /api/jobs/:id/status.
 */
/**
 * "I sent it": the person sent this one themselves. Writes a ledger entry
 * marked operator, then sets the status to Applied. See handovers.ts.
 */
app.post("/api/handovers/:id/sent", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await markSentByHand(dirs, req.params.id));
  } catch (err) {
    if (err instanceof NotOnHandoverList) {
      res.status(404).json({ error: "not_on_list", detail: err.message });
      return;
    }
    if (err instanceof LedgerUnavailable) {
      // Nothing changed: the status is only set after the ledger is written.
      console.error(`[handovers] ${err.message}`);
      res.status(503).json({ error: "ledger_unavailable", detail: err.message });
      return;
    }
    // Another writer held the ledger for the whole ten-second wait. Nothing
    // changed here either, and pressing again shortly will work: 503, which
    // until 4 October 2026 fell through to the 500 below.
    const busy = lockBusy(err);
    if (busy !== null) {
      res.setHeader("Retry-After", busy.retryAfter);
      res.status(busy.status).json(busy.body);
      return;
    }
    console.error("[api] POST handovers sent failed:", err);
    res.status(500).json({ error: "failed_to_record", detail: String(err) });
  }
});

/**
 * The hand-send queue: at most five hand-overs in his first four fields,
 * early career, first seen in the last week. See hand-send-queue.ts. Reads
 * only. A skip file that will not read is an error naming it, never an empty
 * queue's worth of skips.
 */
app.get("/api/handovers/queue", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await buildHandSendQueue(dirs));
  } catch (err) {
    if (err instanceof HandSendSkipsUnreadable) {
      console.error(`[hand-send-queue] ${err.message}`);
      res.status(500).json({ error: "hand_send_skips_unreadable", detail: err.message });
      return;
    }
    console.error("[api] GET handovers queue failed:", err);
    res.status(500).json({ error: "failed_to_build_hand_send_queue", detail: String(err) });
  }
});

/**
 * "Not sending": the person will not send this queued role. Recorded in
 * hand-send-skips.json, which this is the only writer of, by id and by the
 * employer and role. Writes no status and settles no pack's hold.
 */
app.post("/api/handovers/queue/:id/skip", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await skipQueuedRole(dirs, req.params.id));
  } catch (err) {
    if (err instanceof NotInHandSendQueue) {
      res.status(404).json({ error: "not_in_queue", detail: err.message });
      return;
    }
    if (err instanceof HandSendSkipsUnreadable) {
      console.error(`[hand-send-queue] ${err.message}`);
      res.status(500).json({ error: "hand_send_skips_unreadable", detail: err.message });
      return;
    }
    if (err instanceof LockHeldError) {
      res.setHeader("Retry-After", "5");
      res.status(503).json({ error: "hand_send_skips_busy", detail: "Another tab is recording a skip. Try again shortly." });
      return;
    }
    // A ledger that will not read stops the hand-over list, and so this.
    if (err instanceof LedgerUnavailable) {
      res.status(503).json({ error: "ledger_unavailable", detail: err.message });
      return;
    }
    console.error("[api] POST handovers queue skip failed:", err);
    res.status(500).json({ error: "failed_to_record_skip", detail: String(err) });
  }
});

app.get("/api/handovers", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await listHandovers(dirs));
  } catch (err) {
    // A corrupt ledger lands here rather than reading as empty, which would
    // offer roles that were already sent.
    console.error("[api] GET handovers failed:", err);
    res.status(500).json({ error: "failed_to_list_handovers", detail: String(err) });
  }
});

/**
 * The person's own LinkedIn connections, from their own export. See network.ts.
 *
 * The CSV arrives as text, under its own limit: the global JSON parser stops at
 * 100 KB, and a few thousand connections is more than that.
 */
app.post(
  "/api/network",
  express.text({ type: ["text/csv", "text/plain", "application/octet-stream"], limit: "4mb" }),
  async (req: AuthedRequest, res) => {
    const dirs = await resolveDirs(req, res);
    if (!dirs) return;
    const csv = typeof req.body === "string" ? req.body : "";
    if (csv.trim() === "") {
      res.status(400).json({ error: "empty", detail: "Send the contents of Connections.csv." });
      return;
    }
    try {
      res.json(await importNetwork(dirs, csv));
    } catch (err) {
      if (err instanceof NetworkImportError) {
        res.status(422).json({ error: "not_a_connections_file", detail: err.message });
        return;
      }
      console.error("[api] POST network failed:", err);
      res.status(500).json({ error: "failed_to_import", detail: String(err) });
    }
  },
);

app.get("/api/network", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(summariseNetwork(await readNetwork(dirs)));
  } catch (err) {
    res.status(500).json({ error: "failed_to_read_network", detail: String(err) });
  }
});

app.get("/api/network/matches", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json({ matches: await networkMatches(dirs) });
  } catch (err) {
    res.status(500).json({ error: "failed_to_match_network", detail: String(err) });
  }
});

/**
 * The employers to ask somebody about: in-field roles at a company a person in
 * the operator's own export lists. Read-only. See referral-targets.ts.
 *
 * Its own route on purpose, and never a field of /api/todo: the evening email
 * is built from buildTodo, and this list is other people's names.
 */
app.get("/api/referral-targets", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await listReferralTargets(dirs));
  } catch (err) {
    if (err instanceof NetworkUnreadable) {
      // Not "not uploaded": the file is there and is not a network.
      res.status(500).json({ error: "network_unreadable", detail: err.message });
      return;
    }
    console.error("[api] GET referral-targets failed:", err);
    res.status(500).json({ error: "failed_to_list_referral_targets", detail: String(err) });
  }
});

app.delete("/api/network", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  await deleteNetwork(dirs);
  res.json({ ok: true });
});

// Special requests: searches the boards do not cover, typed here and done by a
// Claude session later. docs/special-requests.md has the design; the request
// file is the person's own record and only these routes write it.
app.get("/api/special-requests", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await listRequests(dirs));
  } catch (err) {
    console.error("[api] GET /api/special-requests failed:", err);
    res.status(500).json({ error: "failed_to_read_requests", detail: String(err) });
  }
});

app.post("/api/special-requests", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const body = req.body as { text?: unknown } | null;
    res.status(201).json({ request: await createRequest(dirs, body?.text) });
  } catch (err) {
    if (err instanceof BadRequestText) {
      res.status(400).json({ error: "bad_request_text", detail: err.message });
      return;
    }
    console.error("[api] POST /api/special-requests failed:", err);
    res.status(500).json({ error: "failed_to_save_request", detail: String(err) });
  }
});

app.delete("/api/special-requests/:id", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json({ request: await withdrawRequest(dirs, req.params.id) });
  } catch (err) {
    if (err instanceof RequestNotFound) {
      res.status(404).json({ error: "no_such_request" });
      return;
    }
    if (err instanceof RequestAlreadyDone) {
      res.status(409).json({ error: "request_done", detail: "This request has results, so it can no longer be withdrawn." });
      return;
    }
    console.error("[api] DELETE /api/special-requests failed:", err);
    res.status(500).json({ error: "failed_to_withdraw_request", detail: String(err) });
  }
});

/** Record a request's result through the pipeline's own door and its refusals. */
app.post("/api/special-requests/:id/result", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeRequestId(req.params.id)) {
    res.status(404).json({ error: "no_such_request" });
    return;
  }
  const run = await recordSpecialRequest(dirs.slug, req.params.id, req.body);
  if (!run.ok) {
    // 422 as POST /api/evaluations answers: understood and refused on its
    // merits, with the reasons verbatim, and nothing written.
    res.status(422).json({ error: "result_refused", detail: run.output.slice(0, 4000) });
    return;
  }
  res.json({ ok: true, output: run.output.slice(0, 4000) });
});

app.get("/api/employers", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  res.json(await listEmployers(dirs.slug));
});

/**
 * What boards a company runs, from their own website.
 *
 * Reports; writes nothing. The two kinds of answer are returned as separate
 * keys rather than one list with a flag, so a caller cannot fail to notice
 * which it is holding.
 */
app.post("/api/employers/discover", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const domain = typeof body.domain === "string" ? body.domain.trim() : "";
  // A hostname, not a url and not a search term. The discovery step builds urls
  // from this and asks a stranger's server for them, so it is checked here
  // rather than trusted.
  const cleaned = domain.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]{1,120}\.[a-z]{2,}$/.test(cleaned)) {
    res.status(400).json({
      error: "bad_domain",
      detail:
        "That does not look like a company website. Type the address of their site, " +
        "like example.com.",
    });
    return;
  }
  const result = await discoverEmployerBoards(cleaned);
  if (!result.ok) {
    res.status(502).json({
      error: "discovery_failed",
      detail:
        "Their website could not be read just now. That is usually temporary — try again " +
        "in a minute.",
    });
    return;
  }
  try {
    const line = result.output.trim().split(/\r?\n/).filter((l) => l.startsWith("{")).pop();
    const parsed = JSON.parse(line ?? "{}") as { results?: unknown[] };
    res.json((parsed.results ?? [])[0] ?? { domain: cleaned, linked: [], guessed: [] });
  } catch {
    res.status(502).json({
      error: "discovery_unreadable",
      detail: "Their website was read but the answer could not be understood. Try again.",
    });
  }
});

/**
 * Add one board a person chose, to their own list.
 *
 * Discovery is re-run here rather than trusting what the client sends back, so
 * an arbitrary slug cannot be written into a profile by a hand-rolled request.
 * `server/src/employers-edit.ts` records why this endpoint exists at all,
 * against the rule in CLAUDE.md that nothing writes this file.
 */
app.post("/api/employers", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const domain = typeof body.domain === "string" ? body.domain.trim().toLowerCase() : "";
  const entry = (body.entry ?? {}) as { company: string; ats: string; slug: string };
  if (domain === "") {
    res.status(400).json({ error: "no_domain", detail: "Which company this board belongs to." });
    return;
  }
  const run = await discoverEmployerBoards(domain);
  if (!run.ok) {
    res.status(502).json({
      error: "discovery_failed",
      detail: "Their website could not be read just now, so nothing was added. Try again.",
    });
    return;
  }
  let discovered = { linked: [], guessed: [] } as {
    linked: Array<{ company: string; ats: string; slug: string }>;
    guessed: Array<{ company: string; ats: string; slug: string }>;
  };
  try {
    const line = run.output.trim().split(/\r?\n/).filter((l) => l.startsWith("{")).pop();
    const parsed = JSON.parse(line ?? "{}") as { results?: Array<typeof discovered> };
    discovered = parsed.results?.[0] ?? discovered;
  } catch {
    res.status(502).json({ error: "discovery_unreadable", detail: "Nothing was added." });
    return;
  }
  const who = req.principal?.kind === "user" ? req.principal.user.username : "service";
  const result = await addEmployer(
    dirs.slug,
    entry,
    discovered,
    who,
    new Date().toISOString(),
  );
  if (!result.ok) {
    res.status(result.problem === "unreadable" ? 503 : 400).json({
      error: result.problem,
      detail: result.detail,
    });
    return;
  }
  console.log(`[employers] ${dirs.slug} added ${result.entry?.ats}/${result.entry?.slug} by ${who}`);
  res.status(201).json(result.entry);
});

app.get("/api/variants", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await listVariants(dirs));
  } catch (err) {
    console.error("[api] GET /api/variants failed:", err);
    res.status(500).json({ error: "failed_to_list_variants" });
  }
});

/**
 * Attach a pre-written variant to a role, or detach with `{ "variant": null }`.
 *
 * Detaching removes the copy the variant left behind, because the alternative is
 * a role reporting a tailored resume over text that was never written for its ad.
 * A role with no recorded variant is untouched — that body is bespoke and nothing
 * could reproduce it.
 */
app.put("/api/jobs/:id/resume-variant", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const id = req.params.id;
  if (!isSafeJobId(id)) {
    res.status(400).json({ error: "invalid_job_id", id });
    return;
  }

  const body = req.body as { variant?: unknown };
  const variant = body?.variant;
  if (variant !== null && typeof variant !== "string") {
    res.status(400).json({ error: "invalid_variant", expected: "string | null" });
    return;
  }

  try {
    const detail = await getJobDetail(dirs, id);
    if (!detail) {
      res.status(404).json({ error: "job_not_found", id });
      return;
    }

    if (variant === null) {
      await detachVariant(dirs, id);
    } else {
      const result = await attachVariant(dirs, id, variant);
      if (!result.ok) {
        const status = result.error === "unknown_variant" ? 400 : 500;
        res.status(status).json({ error: result.error, detail: result.detail });
        return;
      }
    }
    res.json(await getJobDetail(dirs, id));
  } catch (err) {
    console.error("[api] PUT resume-variant failed:", err);
    res.status(500).json({ error: "failed_to_set_variant" });
  }
});

app.get("/api/jobs/:id/cover-letter", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const letter = await getCoverLetter(dirs, req.params.id);
    if (!letter) {
      res.status(404).json({ error: "cover_letter_not_found", id: req.params.id });
      return;
    }
    res.json(letter);
  } catch (err) {
    console.error("[api] GET cover-letter failed:", err);
    res.status(500).json({ error: "failed_to_read_cover_letter" });
  }
});

app.patch("/api/jobs/:id/cover-letter", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const patch = coerceEditPatch(req.body);
  if (!patch) {
    res.status(400).json({
      error: "invalid_cover_letter_edit",
      fields: {
        recipient: "string",
        company: "string",
        job_title: "string",
        date: "string",
        greeting: "string",
        paragraphs: "string[]",
        sign_off: "string",
        template: LETTER_TEMPLATE_NAMES.join(" | "),
      },
    });
    return;
  }

  try {
    // Only against a letter that exists — an edit with nothing to merge over is
    // stranded text nothing will ever render.
    if ((await getCoverLetter(dirs, req.params.id)) === null) {
      res.status(404).json({ error: "cover_letter_not_found", id: req.params.id });
      return;
    }
    await saveCoverLetterEdit(dirs, req.params.id, patch);
    res.json(await getCoverLetter(dirs, req.params.id));
  } catch (err) {
    console.error("[api] PATCH cover-letter failed:", err);
    res.status(500).json({ error: "failed_to_save_cover_letter" });
  }
});

app.delete("/api/jobs/:id/cover-letter/edits", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    if ((await getCoverLetter(dirs, req.params.id)) === null) {
      res.status(404).json({ error: "cover_letter_not_found", id: req.params.id });
      return;
    }
    await clearCoverLetterEdit(dirs, req.params.id);
    res.json(await getCoverLetter(dirs, req.params.id));
  } catch (err) {
    console.error("[api] DELETE cover-letter edits failed:", err);
    res.status(500).json({ error: "failed_to_clear_cover_letter_edits" });
  }
});

/**
 * Re-render the letter PDF through the pipeline's renderer.
 *
 * pdflatex's exit code and log are reported rather than swallowed. A 200 with a
 * stale PDF behind it is the failure the renderer itself already guards against,
 * and it would be pointless to reintroduce it one layer up.
 */
app.post("/api/jobs/:id/cover-letter/render", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const id = req.params.id;
  if (!isSafeJobId(id)) {
    res.status(400).json({ error: "invalid_job_id", id });
    return;
  }
  try {
    if ((await getCoverLetter(dirs, id)) === null) {
      res.status(404).json({ error: "cover_letter_not_found", id });
      return;
    }
    const result = await renderCoverLetter(dirs.slug, id);
    if (!result.ok) {
      res.status(500).json({ error: "render_failed", detail: result.output });
      return;
    }
    res.json(await getCoverLetter(dirs, id));
  } catch (err) {
    console.error("[api] POST cover-letter render failed:", err);
    res.status(500).json({ error: "failed_to_render_cover_letter" });
  }
});

/**
 * Why this role cannot have a generated letter, or null when it can.
 *
 * The rule is `wantsLetter` in pipeline/src/ai-score.ts, restated because the
 * server does not import the pipeline at run time, and the door behind it
 * (`land/cover-letters.ts`) refuses the same things again. Said here first so
 * the role page explains instead of drawing a button that is then refused:
 * a role below the threshold, an estimate, a reserved role, or one with no
 * cited evidence has no letter to write, and pressing anything will not
 * change that.
 */
function letterBlocker(job: DashboardJob, serverCanJudge: boolean): { code: string; detail: string } | null {
  if (!serverCanJudge) {
    return {
      code: "no_model_route",
      detail: "This server has no AI it can use for writing, so letters are written by your own Claude instead.",
    };
  }
  if (job.restricted !== undefined) {
    return { code: "restricted", detail: "The ad reserves this role, so Seeker does not write a letter for it." };
  }
  if (job.scored_by === undefined || job.scored_by.trim() === "" || job.scored_by.startsWith("deterministic")) {
    return {
      code: "estimate",
      detail: "This score is an estimate. Letters are written only for roles an AI has scored.",
    };
  }
  if (job.fitness_score < CONFIG.coverLetterThreshold) {
    return {
      code: "below_threshold",
      detail: `Letters are written for roles scoring ${CONFIG.coverLetterThreshold} or more; this one scored ${job.fitness_score}.`,
    };
  }
  if (job.source_of_truth_blocks.length === 0) {
    return { code: "no_evidence", detail: "The evaluation cites no part of your profile, so there is nothing to write from." };
  }
  return null;
}

/** What the role page needs to know about writing this role's letter. */
interface LetterWriteState {
  /** Whether a letter may be written for this role at all. */
  eligible: boolean;
  /** Why not, said to a person, when it may not. */
  blocker: { code: string; detail: string } | null;
  /** A generated letter exists on disk. */
  written: boolean;
  running: boolean;
  finished_at: string | null;
  ok: boolean | null;
  /** When the last run finished without a letter, the writer's own reason. */
  reason: string | null;
}

async function letterWriteState(dirs: ProfileDirs, job: DashboardJob): Promise<LetterWriteState> {
  const judgement = await readJudgement();
  // The letter is written by `ai-score --letters-only`, which asks the CLI first
  // where `claudeCli.write` covers this profile.
  const cliWrites = (await claudeCliCoverage(dirs.slug)).write;
  const blocker = letterBlocker(job, judgement.in_force === "api-key" || judgement.in_force === "local-router" || cliWrites);
  const run = stepRuns.get(runKey(dirs.slug, letterRunName(job.id)));
  const written = existsSync(join(dirs.coverLettersDir, `${job.id}.json`));
  return {
    eligible: blocker === null,
    blocker,
    written,
    running: run !== undefined && run.finishedAt === null,
    finished_at: run?.finishedAt ? new Date(run.finishedAt).toISOString() : null,
    ok: run?.ok ?? null,
    // The writer's own reason when it wrote nothing: "skipped <id>: ..." is
    // what ai-score prints for a letter it refused or could not get.
    reason:
      run !== undefined && run.finishedAt !== null && !written
        ? (run.output.split(/\r?\n/).find((l) => l.includes(`skipped ${job.id}:`))?.split(`${job.id}:`)[1]?.trim() ??
          (run.ok ? "the writer had nothing to write for this role. It may already have been sent." : stepSummary(false, run.output)))
        : null,
  };
}

app.get("/api/jobs/:id/cover-letter/write", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const job = await getDashboardJob(dirs, req.params.id);
  if (job === null) {
    res.status(404).json({ error: "job_not_found", id: req.params.id });
    return;
  }
  res.json(await letterWriteState(dirs, job));
});

/**
 * Write this role's cover letter now, and render it.
 *
 * Answers 202 and runs in the background, like every other step a button
 * starts: a letter on gpt-5.5 takes a minute or more, and a request held open
 * that long is one a proxy or a laptop lid closes. The page polls the GET
 * above. One model-spending run per profile at a time, the same check the
 * step routes make, and the same lock the timers take.
 */
app.post("/api/jobs/:id/cover-letter/write", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const job = await getDashboardJob(dirs, req.params.id);
  if (job === null) {
    res.status(404).json({ error: "job_not_found", id: req.params.id });
    return;
  }
  const state = await letterWriteState(dirs, job);
  if (state.blocker !== null) {
    res.status(422).json({ error: state.blocker.code, detail: state.blocker.detail });
    return;
  }
  if (state.written) {
    res.status(409).json({ error: "letter_exists", detail: "This role already has a letter." });
    return;
  }

  const name = letterRunName(job.id);
  const key = runKey(dirs.slug, name);
  if (state.running) {
    res.status(409).json({ error: "already_running", detail: "This letter is already being written." });
    return;
  }
  const busy = [...stepRuns.values()].find((r) => r.slug === dirs.slug && r.finishedAt === null && usesModel(r.step));
  if (busy !== undefined) {
    res.status(409).json({
      error: "model_busy",
      detail: `Something that uses the AI is already running for you (${busy.step}). Wait for it to finish.`,
    });
    return;
  }
  const held = await modelRunBusy(dirs.syncRoot);
  if (held !== null) {
    res.setHeader("Retry-After", held.retryAfter);
    res.status(held.status).json(held.body);
    return;
  }

  const record: StepRun = {
    step: name,
    slug: dirs.slug,
    startedAt: Date.now(),
    finishedAt: null,
    ok: null,
    output: "",
  };
  stepRuns.set(key, record);
  console.log(`[run] ${name} started for ${dirs.slug}`);
  void writeLetterFor(dirs.slug, job.id)
    .then((result) => {
      record.ok = result.ok;
      record.output = result.output;
      if (!result.ok) console.error(`[run] ${name} FAILED for ${dirs.slug}:\n${result.output.trim().slice(-2000)}`);
    })
    .catch((err: unknown) => {
      record.ok = false;
      record.output = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      record.finishedAt = Date.now();
    });
  res.status(202).json(await letterWriteState(dirs, job));
});

// ---------------------------------------------------------------------------
// Make my application
//
// One button on a role's page runs `make-application.ts` for that role:
// research, resume, letter, the form's answers, the PDFs, and the folder he
// checks and sends himself. The run takes minutes, so the POST answers 202 and
// the page polls the GET, which reads the step off the run's output as it
// arrives. The files it made are served from the pack record's own list.
//
// Everything is behind `resolveDirs`, ids come from the route and become their
// own argv entry, and a run is one model-spending run per profile like every
// other (the in-memory check, then the model-run lock every other process
// takes). Nothing here forwards a prompt to the key.
// ---------------------------------------------------------------------------

/** The run for this role's application, if this server has started one. */
function applicationRun(slug: string, id: string): StepRun | undefined {
  return stepRuns.get(runKey(slug, applicationRunName(id)));
}

/** A raw ad is on disk for the id: the role exists even before it has an evaluation. */
function rawAdExists(dirs: ProfileDirs, id: string): boolean {
  return isSafeJobId(id) && existsSync(join(dirs.rawDir, `${id}.json`));
}

/** The employer and title a raw ad names, "" for what cannot be read. For a role with no evaluation yet. */
async function rawAdIdentity(dirs: ProfileDirs, id: string): Promise<{ company: string; title: string }> {
  try {
    const ad = JSON.parse(await readFile(join(dirs.rawDir, `${id}.json`), "utf8")) as { company?: unknown; job_title?: unknown };
    return { company: typeof ad.company === "string" ? ad.company : "", title: typeof ad.job_title === "string" ? ad.job_title : "" };
  } catch {
    return { company: "", title: "" };
  }
}

/**
 * Why a run cannot start now because of another in this server's memory, or
 * null. Synchronous, so it can be asked again after an await with nothing able
 * to start in between. This run first (its own message is better than a
 * general one), then any run that spends the model for the profile.
 */
function applicationConflict(slug: string, id: string): { error: string; detail: string } | null {
  const mine = applicationRun(slug, id);
  if (mine !== undefined && mine.finishedAt === null) {
    return { error: "already_running", detail: "This application is already being made." };
  }
  const busy = [...stepRuns.values()].find((r) => r.slug === slug && r.finishedAt === null && usesModel(r.step));
  if (busy !== undefined) {
    return { error: "model_busy", detail: `Something that uses the AI is already running for you (${busy.step}). Wait for it to finish.` };
  }
  return null;
}

async function applicationState(dirs: ProfileDirs, id: string, job: DashboardJob | null, now: Date = new Date()): Promise<ApplicationState> {
  const kind = providerRouteKind(await readJudgement(), await claudeCliCoverage(dirs.slug));
  const reading = await readBudget(dirname(dirs.syncRoot), dirs.slug, now);
  const who = job !== null ? { company: job.company, title: job.job_title } : await rawAdIdentity(dirs, id);
  // What the run would refuse for reasons outside the evaluation: the ledger already
  // records the role, or scoring is left to the session and this role needs a score.
  const context: RoleContext = {
    scoringLeftToSession: await scoringLeftToSession(dirs.syncRoot, now),
    ledger: await ledgerBlocker(dirs, id, who.company, who.title),
  };
  const blocker = blockerFor(job, kind, reading, context);

  let pack: ApplicationState["pack"] = null;
  let packProblem: string | null = null;
  try {
    pack = await readPackOnServer(dirs, id);
  } catch (err: unknown) {
    console.error(`[application] ${dirs.slug}/${id}:`, err instanceof Error ? err.message : err);
    packProblem = "The application made for this role could not be read. Make it again to replace it.";
  }

  const run = applicationRun(dirs.slug, id);
  return {
    eligible: blocker === null,
    blocker,
    running: run !== undefined && run.finishedAt === null,
    step: run === undefined ? null : (run.lastStep ?? lastStep(run.output)),
    finished_at: run === undefined || run.finishedAt === null ? null : new Date(run.finishedAt).toISOString(),
    ok: run?.ok ?? null,
    // The reason `make-application` printed, found by its prefix on stderr when the
    // run ended; a run that never got as far as printing one (it could not start, it
    // was stopped) is described by the first readable line of what it did print,
    // with no path in it.
    reason:
      run !== undefined && run.finishedAt !== null && run.ok === false
        ? (run.reason ?? runReason(run.stderr ?? "") ?? reasonFromOutput(run.output))
        : null,
    pack,
    pack_problem: packProblem,
    budget: reading.budget,
    same_employer: await sameEmployer(dirs, who.company, now, id),
  };
}

/** Start the run and keep its record up to date as it prints. The checks are the caller's. */
function startApplicationRun(dirs: ProfileDirs, id: string): void {
  const name = applicationRunName(id);
  const record: StepRun = {
    step: name,
    slug: dirs.slug,
    startedAt: Date.now(),
    finishedAt: null,
    ok: null,
    output: "",
    stderr: "",
  };
  // Finished records of earlier applications are dropped as a new one starts, so the table
  // does not gain one for every role anyone ever made an application for.
  evictFinishedRuns(stepRuns, Date.now());
  stepRuns.set(runKey(dirs.slug, name), record);
  console.log(`[run] ${name} started for ${dirs.slug}`);
  void makeApplicationFor(dirs.slug, id, (chunk, stream) => {
    record.output = keepTail(record.output + chunk);
    const seen = lastStep(record.output);
    if (seen !== null) record.lastStep = seen;
    if (stream === "stderr") record.stderr = keepTail((record.stderr ?? "") + chunk);
  })
    .then((result) => {
      record.ok = result.ok;
      // A child that never started printed nothing; its result says why.
      if (record.output === "") record.output = keepTail(result.output);
      if (!result.ok) console.error(`[run] ${name} FAILED for ${dirs.slug}:\n${result.output.trim().slice(-2000)}`);
    })
    .catch((err: unknown) => {
      record.ok = false;
      record.output = keepTail(`${record.output}\n${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => {
      // The reason is taken from stderr now, and stderr is not kept: nothing reads it again.
      record.reason = runReason(record.stderr ?? "");
      record.stderr = "";
      record.finishedAt = Date.now();
    });
}

app.get("/api/jobs/:id/application", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const id = req.params.id;
  try {
    const job = await getDashboardJob(dirs, id);
    // A role that was just pasted in has its ad and no evaluation until the
    // run scores it; the page polls this meanwhile.
    if (job === null && !rawAdExists(dirs, id)) {
      res.status(404).json({ error: "job_not_found", id });
      return;
    }
    res.json(await applicationState(dirs, id, job));
  } catch (err) {
    console.error("[api] GET application failed:", err);
    res.status(500).json({ error: "failed_to_read_application" });
  }
});

/**
 * Make this role's application now.
 *
 * 202 and a run in the background, like every other step a button starts. The
 * refusals, in the order a person would want them: already going; a blocker
 * (no key, a reserved role, under the threshold, the day's limit used) as 422,
 * before they are asked to confirm anything; an application already made, which
 * needs `{ "again": true }`; then another run that spends the AI, in this
 * server's memory (409) or in any other process holding the lock (503 with
 * Retry-After). The day's spending is read fresh here, before anything is
 * spawned.
 */
app.post("/api/jobs/:id/application", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const id = req.params.id;
  try {
    const job = await getDashboardJob(dirs, id);
    if (job === null && !rawAdExists(dirs, id)) {
      res.status(404).json({ error: "job_not_found", id });
      return;
    }
    const asked = parseStartBody(req.body);
    if (!asked.ok) {
      res.status(400).json({ error: "bad_request", detail: asked.detail });
      return;
    }
    const again = asked.again;

    const going = applicationConflict(dirs.slug, id);
    if (going !== null) {
      res.status(409).json(going);
      return;
    }
    const state = await applicationState(dirs, id, job);
    if (state.blocker !== null) {
      res.status(422).json({ error: state.blocker.code, detail: state.blocker.detail });
      return;
    }
    if ((state.pack !== null || state.pack_problem !== null) && !again) {
      res.status(409).json({
        error: "pack_exists",
        detail: "An application has already been made for this role. Make it again to replace it.",
      });
      return;
    }
    const held = await modelRunBusy(dirs.syncRoot);
    if (held !== null) {
      res.setHeader("Retry-After", held.retryAfter);
      res.status(held.status).json(held.body);
      return;
    }
    // Asked again, with nothing awaited before the run is recorded: another
    // request may have started one while the budget and the lock were read.
    const after = applicationConflict(dirs.slug, id);
    if (after !== null) {
      res.status(409).json(after);
      return;
    }

    startApplicationRun(dirs, id);
    res.status(202).json(await applicationState(dirs, id, job));
  } catch (err) {
    console.error("[api] POST application failed:", err);
    res.status(500).json({ error: "failed_to_start_application" });
  }
});

/**
 * One file of the pack, as a download.
 *
 * Only a name the pack's own record lists is served (`packFileAllowed`), read
 * from that pack's directory; anything else is 404, a traversal and the pack's
 * own record included. The documents are his and are not to be cached or
 * sniffed into something else.
 */
app.get("/api/jobs/:id/application/files/:name", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const { id, name } = req.params;
  try {
    let pack: PackManifest | null = null;
    try {
      pack = await readPackOnServer(dirs, id);
    } catch (err: unknown) {
      // As the state route does: a pack that will not read is refused as no file, and said in the log.
      console.error(`[application] ${dirs.slug}/${id}:`, err instanceof Error ? err.message : err);
    }
    if (pack === null || !packFileAllowed(pack, name)) {
      res.status(404).json({ error: "no_such_file" });
      return;
    }
    let data: Buffer;
    try {
      data = await readFile(join(dirs.syncRoot, "applications", id, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        res.status(404).json({ error: "no_such_file" });
        return;
      }
      throw err;
    }
    res.attachment(name);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.send(data);
  } catch (err) {
    console.error("[api] GET application file failed:", err);
    res.status(500).json({ error: "failed_to_read_application_file" });
  }
});

/** The applications made for this profile, newest first, for the workstation to pull into its folders. */
app.get("/api/applications", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await listPacksOnServer(dirs));
  } catch (err) {
    console.error("[api] GET applications failed:", err);
    res.status(500).json({ error: "failed_to_list_applications" });
  }
});

/**
 * Make an application for an ad that is not on the board: a link, or the ad's
 * text pasted in.
 *
 * The server fetches nothing for a link. `ingest-url.ts` does, through the guard
 * every page nobody chose goes through, and a page it will not read is answered
 * with a request to paste the text. The checks that stop a run come BEFORE the
 * ad is taken (no key, the day's limit used, another run going, the lock held),
 * so a refused request leaves no stray role behind; the ad is then taken, which
 * takes seconds, and the same run as the button above starts for its id. Rate
 * limited per profile, because each paste starts a process that may fetch a page.
 */
/** Profiles with an ad being taken right now: one at a time each, so a profile cannot start a dozen children at once. */
const ingestingFor = new Set<string>();

app.post("/api/applications/from-ad", async (req: AuthedRequest, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  const parsed = parseFromAd(req.body, Number(req.headers["content-length"] ?? 0));
  if (!parsed.ok) {
    res.status(parsed.status).json({ error: parsed.code, detail: parsed.detail });
    return;
  }
  try {
    const kind = providerRouteKind(await readJudgement(), await claudeCliCoverage(dirs.slug));
    const early = blockerFor(null, kind, await readBudget(dirname(dirs.syncRoot), dirs.slug));
    if (early !== null) {
      res.status(422).json({ error: early.code, detail: early.detail });
      return;
    }
    const busy = [...stepRuns.values()].find((r) => r.slug === dirs.slug && r.finishedAt === null && usesModel(r.step));
    if (busy !== undefined) {
      res.status(409).json({
        error: "model_busy",
        detail: `Something that uses the AI is already running for you (${busy.step}). Wait for it to finish.`,
      });
      return;
    }
    const held = await modelRunBusy(dirs.syncRoot);
    if (held !== null) {
      res.setHeader("Retry-After", held.retryAfter);
      res.status(held.status).json(held.body);
      return;
    }
    // Claimed with nothing awaited since the check, and given back whichever way the ingest ends.
    if (ingestingFor.has(dirs.slug)) {
      res.status(409).json({ error: "paste_in_progress", detail: "An ad is already being taken for you. Wait for it to finish." });
      return;
    }
    ingestingFor.add(dirs.slug);
    let ingested: Awaited<ReturnType<typeof ingestAd>>;
    try {
      const turn = pasteLimiter.take(`from-ad:${dirs.slug}`);
      if (!turn.allowed) {
        res.setHeader("Retry-After", String(turn.retryAfterSeconds));
        res.status(429).json({
          error: "too_many_ads",
          detail: `That is a lot of ads at once. Try again in ${String(Math.ceil(turn.retryAfterSeconds / 60))} minute(s).`,
        });
        return;
      }
      ingested = await ingestAd(dirs.slug, parsed.input);
    } finally {
      ingestingFor.delete(dirs.slug);
    }
    if (!ingested.ok || ingested.id === null) {
      const shown = ingestMessage(ingested.output);
      // What the person sees is the ingest's own sentence or nothing; the rest
      // of what the child printed stays here.
      if (shown === "") console.error(`[from-ad] ${dirs.slug}: the ad was not taken: ${stepSummary(false, ingested.output)}`);
      res.status(422).json({ error: "ad_not_taken", detail: shown });
      return;
    }
    const id = ingested.id;

    // Seconds have passed. The ad is taken either way, so what is refused from
    // here names the role, and the page can open it.
    const job = await getDashboardJob(dirs, id);
    const state = await applicationState(dirs, id, job);
    // The ad is taken and waits for a score from the session. No run is started: it would be
    // refused at once, and the page should say what the role is waiting for.
    if (state.blocker !== null && state.blocker.code === "scoring_left_to_session") {
      res.status(200).json({ id, started: false, waiting: state.blocker.code, detail: state.blocker.detail, state });
      return;
    }
    if (state.blocker !== null) {
      res.status(422).json({ error: state.blocker.code, detail: state.blocker.detail, id });
      return;
    }
    if (state.pack !== null || state.pack_problem !== null) {
      res.status(409).json({ error: "pack_exists", detail: "An application has already been made for this role.", id });
      return;
    }
    const afterHeld = await modelRunBusy(dirs.syncRoot);
    if (afterHeld !== null) {
      res.setHeader("Retry-After", afterHeld.retryAfter);
      res.status(afterHeld.status).json({ ...afterHeld.body, id });
      return;
    }
    const conflict = applicationConflict(dirs.slug, id);
    if (conflict !== null) {
      res.status(409).json({ ...conflict, id });
      return;
    }

    startApplicationRun(dirs, id);
    res.status(202).json({ id, started: true, state: await applicationState(dirs, id, job) });
  } catch (err) {
    console.error("[api] POST from-ad failed:", err);
    res.status(500).json({ error: "failed_to_start_application" });
  }
});

app.get("/api/jobs/:id/contacts", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    // No 404 when discovery has never run: "nothing found yet" is a normal
    // state with its own panel, not a missing resource.
    res.json(await getContacts(dirs, req.params.id));
  } catch (err) {
    console.error("[api] GET contacts failed:", err);
    res.status(500).json({ error: "failed_to_read_contacts" });
  }
});

/**
 * Run discovery for one role.
 *
 * Synchronous from the client's point of view — the step is DNS lookups and a
 * regex pass over an ad already on disk, so it finishes in seconds. It gets
 * slower only when a provider is configured, and a provider call the operator
 * asked for is one they should be able to watch finish.
 */
app.post("/api/jobs/:id/contacts/discover", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const id = req.params.id;
  if (!isSafeJobId(id)) {
    res.status(400).json({ error: "invalid_job_id", id });
    return;
  }
  try {
    if (!(await getJobDetail(dirs, id))) {
      res.status(404).json({ error: "job_not_found", id });
      return;
    }
    const result = await discoverContacts(dirs.slug, id);
    if (!result.ok) {
      // Reported rather than swallowed, matching the render endpoint: a 200 over
      // a step that did not run leaves the operator waiting for results that are
      // never coming.
      res.status(500).json({ error: "discovery_failed", detail: result.output });
      return;
    }
    res.json(await getContacts(dirs, id));
  } catch (err) {
    console.error("[api] POST contacts/discover failed:", err);
    res.status(500).json({ error: "failed_to_discover_contacts" });
  }
});

function coerceNewContact(body: unknown): NewContact | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (!isEmail(typeof b.email === "string" ? b.email.trim() : b.email)) return null;
  return {
    email: (b.email as string).trim(),
    name: typeof b.name === "string" && b.name.trim() !== "" ? b.name.trim() : undefined,
    role_title:
      typeof b.role_title === "string" && b.role_title.trim() !== ""
        ? b.role_title.trim()
        : undefined,
    note: typeof b.note === "string" && b.note.trim() !== "" ? b.note.trim() : undefined,
  };
}

app.post("/api/jobs/:id/contacts", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const input = coerceNewContact(req.body);
  if (!input) {
    res.status(400).json({
      error: "invalid_contact",
      fields: { email: "a valid address", name: "optional", role_title: "optional", note: "optional" },
    });
    return;
  }
  try {
    if (!(await getJobDetail(dirs, req.params.id))) {
      res.status(404).json({ error: "job_not_found", id: req.params.id });
      return;
    }
    await addManualContact(dirs, req.params.id, input);
    res.json(await getContacts(dirs, req.params.id));
  } catch (err) {
    console.error("[api] POST contact failed:", err);
    res.status(500).json({ error: "failed_to_add_contact" });
  }
});

/**
 * Re-check one address.
 *
 * Runs the pipeline's verifier rather than a second copy of it here. What comes
 * back is a verdict about deliverability only — it never promotes a constructed
 * address to an established one, because a mail server accepting a recipient is
 * not the employer saying who to write to.
 */
app.post("/api/jobs/:id/contacts/:contactId/verify", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const view = await getContacts(dirs, req.params.id);
    const contact = view.contacts.find((c) => c.id === req.params.contactId);
    if (!contact) {
      res.status(404).json({ error: "contact_not_found", id: req.params.contactId });
      return;
    }
    if (!isSafeEmail(contact.email)) {
      res.status(400).json({ error: "unsafe_address", email: contact.email });
      return;
    }

    const result = await verifyContact(contact.email);
    if (!result.ok) {
      res.status(500).json({ error: "verify_failed", detail: result.output });
      return;
    }
    // The script prints one JSON line, possibly after other output on a slow
    // start, so the last parseable line wins rather than the whole buffer.
    const line = result.output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("{"))
      .pop();
    let verification: unknown = null;
    if (line) {
      try {
        verification = (JSON.parse(line) as { verification?: unknown }).verification;
      } catch {
        verification = null;
      }
    }
    if (!isVerification(verification)) {
      res.status(500).json({ error: "verify_unreadable", detail: result.output.slice(0, 500) });
      return;
    }

    await recordVerification(dirs, req.params.id, req.params.contactId, verification);
    res.json(await getContacts(dirs, req.params.id));
  } catch (err) {
    console.error("[api] POST contact verify failed:", err);
    res.status(500).json({ error: "failed_to_verify_contact" });
  }
});

app.put("/api/jobs/:id/contacts/:contactId", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const body = req.body as { state?: unknown; note?: unknown };
  const state = body?.state;
  if (state !== "confirmed" && state !== "rejected" && state !== "open") {
    res.status(400).json({
      error: "invalid_contact_state",
      allowed: ["confirmed", "rejected", "open"],
    });
    return;
  }
  try {
    const updated = await setDecision(
      dirs,
      req.params.id,
      req.params.contactId,
      state,
      typeof body.note === "string" ? body.note : undefined,
    );
    if (!updated) {
      res.status(404).json({ error: "contact_not_found", id: req.params.contactId });
      return;
    }
    res.json(await getContacts(dirs, req.params.id));
  } catch (err) {
    console.error("[api] PUT contact failed:", err);
    res.status(500).json({ error: "failed_to_record_contact_decision" });
  }
});

app.delete("/api/jobs/:id/contacts/:contactId", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    const removed = await removeManualContact(dirs, req.params.id, req.params.contactId);
    if (!removed) {
      // Only hand-added rows can be deleted. A discovered one is rejected
      // instead, so the verdict survives the next discovery run.
      res.status(404).json({ error: "not_a_manual_contact", id: req.params.contactId });
      return;
    }
    res.json(await getContacts(dirs, req.params.id));
  } catch (err) {
    console.error("[api] DELETE contact failed:", err);
    res.status(500).json({ error: "failed_to_remove_contact" });
  }
});

/**
 * A follow-up draft for one role.
 *
 * Assembled on read rather than stored: it is built entirely from the
 * evaluation's talking points and the current best contact, both of which can
 * change, and a stale draft addressed to a contact the operator has since
 * rejected is exactly the email nobody wants sent.
 */
app.get("/api/jobs/:id/outreach", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const contact = req.query.contact;
  try {
    const draft = await buildOutreachDraft(
      dirs,
      req.params.id,
      typeof contact === "string" && contact !== "" ? contact : undefined,
    );
    if (!draft) {
      res.status(404).json({ error: "job_not_found", id: req.params.id });
      return;
    }
    res.json(draft);
  } catch (err) {
    console.error("[api] GET outreach failed:", err);
    res.status(500).json({ error: "failed_to_build_outreach_draft" });
  }
});

// --------------------------------------------------------------- auto-apply
//
// The panel that fills an application form. Read docs/auto-apply.md before
// changing any of these: the ordering of "build a plan", "review it", and
// "authorise it" is the safety property, not a workflow preference.

/** The answer bank for the whole profile, not one role. */
app.get("/api/apply/answers", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  try {
    res.json(await readBank(dirs));
  } catch (err) {
    console.error("[api] GET apply/answers failed:", err);
    res.status(500).json({ error: "failed_to_read_answers", detail: String(err) });
  }
});

/**
 * Set or clear one operator answer.
 *
 * Refuses any key USER.md is responsible for, with a 403 rather than a 400: the
 * request is well formed and the operator is not permitted to answer it here.
 * The message names where the answer belongs, because "forbidden" on its own
 * reads as a bug rather than as the design.
 */
app.put("/api/apply/answers", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const body: unknown = req.body;
  if (!body || typeof body !== "object") {
    res.status(400).json({ error: "invalid_answer" });
    return;
  }
  const record = body as Record<string, unknown>;
  const key = typeof record.key === "string" ? record.key : "";
  const value = typeof record.value === "string" ? record.value : "";
  if (key === "") {
    res.status(400).json({ error: "invalid_answer", fields: { key: "required", value: "string" } });
    return;
  }
  if (!isOperatorAnswerKey(key)) {
    res.status(403).json({
      error: "answered_by_source_of_truth",
      key,
      detail:
        `${key} is read from profiles/${dirs.slug}/USER.md. Editing it here would create a ` +
        "second record of the same fact. Change it in USER.md instead.",
    });
    return;
  }

  try {
    await setAnswer(dirs, { key, value });
    res.json(await readBank(dirs));
  } catch (err) {
    console.error("[api] PUT apply/answers failed:", err);
    res.status(500).json({ error: "failed_to_set_answer" });
  }
});

app.get("/api/jobs/:id/apply", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id", id: req.params.id });
    return;
  }
  try {
    res.json(await getApplyView(dirs, req.params.id));
  } catch (err) {
    console.error("[api] GET apply failed:", err);
    res.status(500).json({ error: "failed_to_read_apply_view" });
  }
});

/**
 * Build or rebuild the fill plan.
 *
 * Synchronous from the client's point of view. It is one HTTP request to a board
 * API and a table lookup, and the operator asked for it, so they should be able
 * to watch it finish rather than be told it will appear eventually.
 */
app.post("/api/jobs/:id/apply/plan", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const id = req.params.id;
  if (!isSafeJobId(id)) {
    res.status(400).json({ error: "invalid_job_id", id });
    return;
  }
  try {
    if (!(await getJobDetail(dirs, id))) {
      res.status(404).json({ error: "job_not_found", id });
      return;
    }
    const { note } = await refreshPlan(dirs, id);
    const view = await getApplyView(dirs, id);
    res.json({ ...view, plan_note: view.plan ? undefined : note });
  } catch (err) {
    console.error("[api] POST apply/plan failed:", err);
    res.status(500).json({ error: "failed_to_build_plan" });
  }
});

function coerceResolutionRequest(body: unknown): AuthorisationRequest | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const raw = record.resolutions;
  if (!Array.isArray(raw)) return null;

  const resolutions: FieldResolution[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const r = entry as Record<string, unknown>;
    const fieldId = typeof r.field_id === "string" ? r.field_id.trim() : "";
    const disposition = typeof r.disposition === "string" ? r.disposition : "";
    if (fieldId === "") return null;
    if (disposition !== "supplied" && disposition !== "deferred" && disposition !== "skip") {
      return null;
    }
    const resolution: FieldResolution = { field_id: fieldId, disposition };
    if (disposition === "supplied") {
      const value = typeof r.value === "string" ? r.value.trim() : "";
      // Rejected rather than dropped. A "supplied" with nothing in it means the
      // operator believes they answered something, and silently converting that
      // into an unaccounted field would refuse the authorisation for a reason
      // that made no sense on screen.
      if (value === "") return null;
      resolution.value = value;
    }
    resolutions.push(resolution);
  }

  const note = typeof record.note === "string" ? record.note : undefined;

  // Only an explicit "policy" is a policy. Anything else — including a missing
  // field, which is every request the dashboard sends — is the operator, because
  // a record that guessed wrong here would misattribute a decision about somebody's
  // career to the wrong party.
  const authorisedBy = record.authorised_by === "policy" ? "policy" : "operator";
  const policyHash =
    authorisedBy === "policy" && typeof record.policy_hash === "string"
      ? record.policy_hash.trim()
      : undefined;

  const planHash = typeof record.plan_hash === "string" ? record.plan_hash.trim() : undefined;
  return { resolutions, note, authorised_by: authorisedBy, policy_hash: policyHash, plan_hash: planHash };
}

/**
 * Record the operator authorising this application.
 *
 * Refuses with a 409 when the plan still has questions they have not accounted
 * for, and names them. That refusal is the point of the endpoint: an
 * authorisation is a claim that somebody looked at what would be submitted, and
 * one given over eleven unanswered questions is not that claim.
 */
app.post("/api/jobs/:id/apply/authorise", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const id = req.params.id;
  if (!isSafeJobId(id)) {
    res.status(400).json({ error: "invalid_job_id", id });
    return;
  }
  const request = coerceResolutionRequest(req.body);
  if (!request) {
    res.status(400).json({
      error: "invalid_authorisation",
      fields: {
        resolutions: "array of { field_id, disposition: supplied|deferred|skip, value? }",
        note: "optional",
      },
    });
    return;
  }

  try {
    // The plan on its own, not the whole view. The view derives the answer bank,
    // which spawns the pipeline — work an authorisation does not need, and a
    // dependency that made this endpoint 500 wherever the pipeline is not
    // installed beside the server. That is exactly where an unattended run posts.
    const plan = await readPlan(dirs, id);
    if (!plan) {
      res.status(409).json({
        error: "no_plan",
        detail: "Build a plan before authorising. There is nothing yet to approve.",
      });
      return;
    }
    const authorisation = await authorise(dirs, id, plan, request);

    // The full view is what the dashboard wants back, and it is worth having. A
    // caller that cannot build one — the autopilot, on a host without the
    // pipeline — still gets the authorisation it just created rather than a 500
    // over an application that was, in fact, authorised.
    try {
      res.json(await getApplyView(dirs, id));
    } catch {
      res.json({ job_id: id, authorisation, authorisation_stale: false });
    }
  } catch (err) {
    if (err instanceof AuthorisationRefused) {
      res.status(409).json({ error: "authorisation_refused", detail: err.message, missing: err.missing });
      return;
    }
    console.error("[api] POST apply/authorise failed:", err);
    res.status(500).json({ error: "failed_to_authorise" });
  }
});

app.delete("/api/jobs/:id/apply/authorise", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id", id: req.params.id });
    return;
  }
  try {
    await revokeAuthorisation(dirs, req.params.id);
    res.json(await getApplyView(dirs, req.params.id));
  } catch (err) {
    console.error("[api] DELETE apply/authorise failed:", err);
    res.status(500).json({ error: "failed_to_revoke_authorisation" });
  }
});

/**
 * Record an account that now exists on some ATS.
 *
 * There is no password field and adding one would be a mistake. The panel shows
 * a generated password once and the operator files it in their own password
 * manager; what is stored here is which site and which username, which is what
 * answers "do I already have a login for this ATS?" without Seeker becoming a
 * place where credentials live. See docs/auto-apply.md.
 */
app.post("/api/jobs/:id/apply/accounts", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id", id: req.params.id });
    return;
  }

  const body: unknown = req.body;
  if (!body || typeof body !== "object") {
    res.status(400).json({ error: "invalid_account" });
    return;
  }
  const record = body as Record<string, unknown>;
  const host = typeof record.host === "string" ? record.host.trim() : "";
  const username = typeof record.username === "string" ? record.username.trim() : "";
  if (host === "" || username === "") {
    res.status(400).json({
      error: "invalid_account",
      fields: { host: "required", username: "required", password_location: "optional", note: "optional" },
    });
    return;
  }
  // Refused loudly rather than ignored. A client that sends a password should
  // find out that this endpoint will not take one, not have it quietly dropped
  // and assume it was saved.
  if ("password" in record) {
    res.status(400).json({
      error: "password_not_accepted",
      detail:
        "Seeker does not store credentials. Put the password in your password manager and " +
        "record where it went in password_location.",
    });
    return;
  }

  try {
    await addAccount(dirs, req.params.id, {
      host,
      username,
      password_location:
        typeof record.password_location === "string" ? record.password_location : undefined,
      note: typeof record.note === "string" ? record.note : undefined,
    });
    res.json(await getApplyView(dirs, req.params.id));
  } catch (err) {
    console.error("[api] POST apply/accounts failed:", err);
    res.status(500).json({ error: "failed_to_add_account" });
  }
});

app.delete("/api/jobs/:id/apply/accounts/:index", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;
  if (!isSafeJobId(req.params.id)) {
    res.status(400).json({ error: "invalid_job_id", id: req.params.id });
    return;
  }
  const index = Number(req.params.index);
  if (!Number.isInteger(index) || index < 0) {
    res.status(400).json({ error: "invalid_index", index: req.params.index });
    return;
  }
  try {
    await deleteAccount(dirs, req.params.id, index);
    res.json(await getApplyView(dirs, req.params.id));
  } catch (err) {
    console.error("[api] DELETE apply/accounts failed:", err);
    res.status(500).json({ error: "failed_to_delete_account" });
  }
});

app.get("/api/cover-letters/:name", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const resolved = await resolveCoverLetterPdf(dirs, req.params.name);
  if (!resolved) {
    res.status(400).json({ error: "invalid_cover_letter_path" });
    return;
  }
  if (!resolved.exists) {
    res.status(404).json({ error: "cover_letter_not_rendered" });
    return;
  }
  try {
    const data = await readFile(resolved.path);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${encodeURIComponent(req.params.name)}"`
    );
    res.send(data);
  } catch (err) {
    console.error("[api] cover letter read failed:", err);
    res.status(500).json({ error: "failed_to_read_cover_letter_pdf" });
  }
});

app.get("/api/resumes/:name", async (req, res) => {
  const dirs = await resolveDirs(req, res);
  if (!dirs) return;

  const resolved = await resolveResume(dirs, req.params.name);
  if (!resolved) {
    res.status(400).json({ error: "invalid_resume_path" });
    return;
  }
  if (!resolved.exists) {
    res.status(404).json({ error: "resume_not_ready" });
    return;
  }
  try {
    const data = await readFile(resolved.path);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${encodeURIComponent(req.params.name)}"`
    );
    res.send(data);
  } catch (err) {
    console.error("[api] resume read failed:", err);
    res.status(500).json({ error: "failed_to_read_resume" });
  }
});

// Serve the built dashboard from the same origin as the API, so a deployment is
// one container rather than a static host plus a reverse proxy. In dev this
// block is inert: Vite serves the UI on 5173 and proxies /api here, and
// dashboard/dist does not exist until `npm run build` has run.
//
// A missing build is a deploy that skipped its build step, not a reason to
// refuse to start — the API still answers, and the log line says which it is.
// REPO_ROOT for the same reason as the MCP file above: a built asset, not data.
const DASHBOARD_DIST = join(REPO_ROOT, "dashboard", "dist");
const hasDashboardBuild = existsSync(DASHBOARD_DIST);

// The two documents a new person is handed, served from the checkout.
//
// Registered before the SPA fallback so `/docs/getting-started.md` is the file
// rather than index.html. The person who most needs these is somebody who was
// handed an account on this machine and has no checkout, no GitHub login, and no
// reason to have either - so linking to a repository would be sending them
// somewhere they cannot go.
//
// **Named files, not the directory.** This began as
// `express.static(REPO_ROOT/docs)`, which was two links' worth of need answered
// by publishing every file in `docs/` to anyone who reaches the port -
// `requireAuth` lets every non-`/api/` path through, so there is no session
// behind this. What that exposed was not a leak of anybody's Source of Truth, it
// was operational description: how the Pi signs in unattended, that x11vnc runs
// with `-nopw` behind a tunnel, what `SEEKER_ADMIN_TOKEN` does and does not gate.
//
// The failure mode is the one this repository keeps arguing against, in its
// quietest form. The mount was correct on the day it was written, and stays
// correct-looking forever, while its scope is decided by whatever anybody later
// drops into `docs/` for their own reasons. An allow-list is wrong immediately
// and visibly when a third document is meant to be public, which is the
// direction to be wrong in. Add the filename here and say why.
const PUBLIC_DOCS: Record<string, string> = {
  "getting-started.md": join(REPO_ROOT, "docs", "getting-started.md"),
  "example-profile/USER.md": join(REPO_ROOT, "docs", "example-profile", "USER.md"),
  // Added 22 August 2026, which is the third document and therefore the case
  // the comment above anticipated. The AI page is where somebody connects their
  // own Claude, and the person doing it has no checkout by definition -- the
  // whole point of that page is that they were handed an account on somebody
  // else's machine. Linking to a repository would send them where they cannot
  // go, and the guide is the only place the append-to-USER.md guarantees are
  // written down.
  //
  // Checked before adding rather than assumed: it names no host, no token, no
  // credential and nothing about how this install is administered. The example
  // address in it is `seeker.example` and resolves nowhere, which is why the
  // real one had to come out first.
  "mcp.md": join(REPO_ROOT, "docs", "mcp.md"),
};

app.use("/docs", async (req: Request, res: Response) => {
  // The key is looked up, never joined onto a root, so there is no path for
  // traversal to be defended against rather than merely absent. `req.path` here
  // is the remainder after the mount, leading slash included.
  const wanted = decodeURIComponent(req.path.replace(/^\/+/, ""));
  const file = PUBLIC_DOCS[wanted];
  if (file === undefined || !existsSync(file)) {
    res.status(404).type("text/plain; charset=utf-8").send("Not found.\n");
    return;
  }
  // Markdown rather than a download prompt, so it opens in the browser.
  res.type("text/plain; charset=utf-8").send(await readFile(file, "utf8"));
});

if (hasDashboardBuild) {
  // Vite names every built script and stylesheet after its content, so a file
  // under assets/ never changes and the browser may keep it for good. Without
  // this every page load asked the Pi about the 594 KB bundle again. index.html
  // is left to revalidate, since it is what names the current bundle.
  app.use(
    express.static(DASHBOARD_DIST, {
      setHeaders: (res, path) => {
        if (/[\\/]assets[\\/]/.test(path)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      },
    }),
  );

  // SPA fallback, registered after every /api route. The /api guard matters:
  // without it an unknown API path would return index.html with status 200, and
  // the client would fail on `JSON.parse("<!doctype html>")` rather than on a
  // 404 it knows how to report.
  app.get("*", (req: Request, res: Response, next: () => void) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(join(DASHBOARD_DIST, "index.html"));
  });
}

/**
 * Last resort, registered after every route.
 *
 * Most handlers catch their own errors and answer usefully. This exists for the
 * ones that do not, and specifically so that a `StorageUnavailableError` which
 * escapes anywhere still becomes a 503 with its reason attached rather than
 * Express's default 500 with an HTML stack trace.
 *
 * The reason that matters is the one storage.ts exists for: a store that cannot
 * be read must never be reported in a way that reads as "there is nothing
 * there". A generic 500 is at least visibly wrong, but it does not say which of
 * the two it is, and on a machine where the answer is usually "the bind mount
 * came loose" that distinction is the whole diagnosis.
 *
 * Four parameters, including the unused `next`. Express identifies error
 * middleware by arity, so removing it silently turns this back into an ordinary
 * handler that never runs.
 */
app.use((err: unknown, _req: Request, res: Response, _next: (e?: unknown) => void) => {
  if (res.headersSent) return;
  if (err instanceof StorageUnavailableError) {
    console.error(`[api] unhandled storage failure: ${err.message}`);
    res.status(503).json({
      error: "storage_unavailable",
      detail: err.message,
      backend: err.backend,
    });
    return;
  }
  // A body the parser could not read is the caller's mistake, not this
  // server's. body-parser tags both cases; before this they fell through to
  // the 500 below, which is the answer for something that broke here.
  const parse = err as { type?: string; status?: number } | null;
  if (parse && typeof parse === "object" && typeof parse.type === "string") {
    if (parse.type === "entity.parse.failed") {
      res.status(400).json({ error: "bad_json", detail: "The request body is not valid JSON." });
      return;
    }
    if (parse.type === "entity.too.large") {
      res.status(413).json({ error: "body_too_large", detail: "The request body is too large." });
      return;
    }
  }
  console.error("[api] unhandled error:", err);
  res.status(500).json({ error: "internal_error" });
});

/**
 * Read every profile's evaluations and ads once, at startup, in the
 * background.
 *
 * The board holds them parsed (dir-index.ts), so only the first request after
 * a start pays for reading them: about 1.4 seconds for the jobs and 3 for the
 * ads on the Pi with 13,000 and 19,000 files. A deploy restarts the server, and
 * that first request is somebody opening the board to see if it worked. One
 * profile at a time, so a start never competes with itself for the SD card;
 * a request that arrives meanwhile shares the read in progress.
 */
async function warmIndexes(): Promise<void> {
  let profiles: Awaited<ReturnType<typeof listProfiles>>;
  try {
    profiles = await listProfiles();
  } catch {
    return;
  }
  for (const p of profiles) {
    const dirs = profileDirs(p.slug);
    if (dirs === null) continue;
    const started = Date.now();
    try {
      await listDashboardJobs(dirs);
      await listScrapedAds(dirs, "counts");
      console.log(`[index] ${p.slug}: read in ${Date.now() - started}ms`);
    } catch (err) {
      console.warn(`[index] ${p.slug}: not read at startup: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

app.listen(PORT, async () => {
  console.log(`Seeker backend listening on http://localhost:${PORT}`);
  console.log(
    hasDashboardBuild
      ? `  dashboard served from ${DASHBOARD_DIST}`
      : `  no dashboard build at ${DASHBOARD_DIST} — API only`,
  );

  // Said out loud at startup because it is the difference between the pipeline
  // container being able to record an authorisation and it silently failing to.
  // `apply-authorisations.json` is the operator's record of what they approved,
  // and a 401 on that POST is the worst class of failure in this repository.
  // Says which source supplied it, not merely that it is set. On a host with
  // three ways to set a variable — a shell export, a systemd unit, the
  // repository .env that Compose also reads — "set" alone does not answer the
  // question somebody has when the autopilot is refusing authorisations.
  console.log(
    serviceTokenConfigured()
      ? `  SEEKER_SERVICE_TOKEN ${describeSource("SEEKER_SERVICE_TOKEN")} — the pipeline container can post authorisations`
      : `  SEEKER_SERVICE_TOKEN is NOT set — autopilot authorisation POSTs will be refused`,
  );
  console.log(`  cache: ${cache().describe()}`);
  void warmIndexes();

  await logBootstrapNotice();
  console.log(`  GET    /api/profiles`);
  console.log(`  GET    /api/jobs?profile=<slug>`);
  console.log(`  GET    /api/raw?profile=<slug>`);
  console.log(`  GET    /api/jobs/:id?profile=<slug>`);
  console.log(`  PATCH  /api/jobs/:id/status?profile=<slug>`);
  console.log(`  POST   /api/jobs/:id/correspondence?profile=<slug>`);
  console.log(`  PUT    /api/jobs/:id/actions/:actionId?profile=<slug>`);
  console.log(`  GET    /api/resumes/:name.pdf?profile=<slug>`);
  console.log(`  GET    /api/config`);
  console.log(`  GET    /api/variants?profile=<slug>`);
  console.log(`  PUT    /api/jobs/:id/resume-variant?profile=<slug>`);
  console.log(`  GET    /api/jobs/:id/cover-letter?profile=<slug>`);
  console.log(`  GET    /api/apply/answers?profile=<slug>`);
  console.log(`  PUT    /api/apply/answers?profile=<slug>`);
  console.log(`  GET    /api/jobs/:id/apply?profile=<slug>`);
  console.log(`  POST   /api/jobs/:id/apply/plan?profile=<slug>`);
  console.log(`  POST   /api/jobs/:id/apply/authorise?profile=<slug>`);
  console.log(`  GET    /api/cover-letters/:name.pdf?profile=<slug>`);
  console.log(`  GET    /api/jobs/:id/contacts?profile=<slug>`);
  console.log(`  POST   /api/jobs/:id/contacts/discover?profile=<slug>`);
  console.log(`  GET    /api/jobs/:id/outreach?profile=<slug>`);
});
