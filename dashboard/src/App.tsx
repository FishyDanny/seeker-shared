import { emptyBoardAdvice } from "./board-empty";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Analytics,
  AutopilotView,
  BoardJob,
  DashboardJob,
  ProfileHealth,
  ProfileSummary,
  RemindersView,
  ScrapeSummary,
  AutoApplicationsView,
} from "./types";
import {
  fetchAnalytics,
  fetchAutoApplications,
  fetchAutopilot,
  fetchJobs,
  fetchHealth,
  fetchSetupGuide,
  fetchGmail,
  markWelcomed,
  fetchProfileHealth,
  fetchProfiles,
  fetchRunStatus,
  fetchReminders,
  fetchScrapedAds,
  fetchTodo,
  type RunStatusView,
} from "./api";
import { ProfileContext } from "./profile-context";
import {
  hrefFor,
  navigate,
  rememberedProfile,
  rememberProfile,
  replaceProfileInUrl,
  useRoute,
} from "./router";
import JobTable from "./components/JobTable";
import StatusTabs, { jobsInView, STATUS_VIEWS } from "./components/StatusTabs";
import ScrapedAds from "./components/ScrapedAds";
import JobDetail from "./components/JobDetail";
import AnalyticsView from "./components/AnalyticsView";
import OutcomesView from "./components/OutcomesView";
import RunsView from "./components/RunsView";
import SearchView from "./components/SearchView";
import TodayView from "./components/TodayView";
import NightStrip from "./components/NightStrip";
import AutoApplied from "./components/AutoApplied";
import SettingsView from "./components/SettingsView";
import SetupView from "./components/SetupView";
import AuthGate from "./components/AuthGate";
import SideNav from "./components/SideNav";
import AdminView from "./components/AdminView";
import FirstRun from "./components/FirstRun";
import AiView from "./components/AiView";
import RunStepButton from "./components/RunStepButton";
import type { SessionUser } from "./api";
import AccountView from "./components/AccountView";
import { PrivacyPage, TermsPage } from "./components/LegalPages";
import DownloadView from "./components/DownloadView";
import LaunchpadView from "./components/LaunchpadView";
import SpecialRequestsView from "./components/SpecialRequestsView";
import TodoView from "./components/TodoView";
import ProfileInfoBanner from "./components/ProfileInfoBanner";
import { BOARD_LABELS, boardOf, type BoardKey } from "./role-filters";
import { matchesQuery, parseRoleQuery } from "./role-query";
import FilterLegend from "./components/FilterLegend";
import { Button, Icon, Notice, Why, buttonClass, fieldClass } from "./ui";

// A full board load is `/api/jobs` plus the whole raw-ad file, several
// megabytes on a profile with a few thousand ads. Every fifteen seconds that
// was most of what a Pi behind Cloudflare spent its time serving. Sixty is
// still faster than any pipeline step finishes.
const POLL_MS = 60000;

/**
 * The tabs are named after what the operator is doing, not after what is stored.
 *
 * `roles` is the default since 14 October 2026, when the rail's Today and Jobs
 * entries became one: Jobs opens on the scored roles with last night
 * summarised in one line above them, and `today` is the full overnight report,
 * labelled Overnight. The key stays `today` so `?tab=today` links still work.
 * `applied` is reached from the rail's Applications entry and has no tab here.
 *
 * Settings is deliberately NOT one of these. It is a route of its own
 * (`#/settings`) rather than a tab, because it is not a view of the job search —
 * it is where the Source of Truth, the API key and the standing policy are
 * edited, and those survive being linked to and returned to.
 */
type View = "today" | "applied" | "roles" | "scraped" | "analytics" | "outcomes" | "runs" | "search";

const VIEWS: readonly View[] = ["today", "applied", "roles", "scraped", "analytics", "outcomes", "runs", "search"];

function tabFromHash(hash: string): View {
  const query = hash.replace(/^#/, "").split("?")[1] ?? "";
  const tab = new URLSearchParams(query).get("tab");
  return tab !== null && (VIEWS as readonly string[]).includes(tab) ? (tab as View) : "roles";
}

/**
 * Says when the pipeline last ran, if it has been too long.
 *
 * The single most important thing on this page when it appears, and the reason
 * is that everything else on the page looks fine without it. A host that has
 * silently stopped produces no new matches, no new signals and nothing sent —
 * which is also exactly what a quiet week produces. An empty board cannot tell
 * you which of those it is; this can.
 *
 * Renders nothing while every host is recent, on purpose. A panel that says
 * "everything is fine" every day is a panel people stop reading, and this has to
 * be noticed on the one day it changes.
 *
 * Two distinct states, and collapsing them would lose the more alarming one:
 *
 *   - **no host has ever reported** — which includes a host that has been broken
 *     since the day it was installed, and is not the same as a quiet week
 *   - **a host reported, and it was too long ago**
 */
function StaleRunBanner({ status, rolesOnFile }: { status: RunStatusView | null; rolesOnFile: number }) {
  if (status === null) return null;

  if (status.runs.length === 0) {
    // No run record and roles on file are two different situations. Until 29
    // August 2026 both said "nothing has run yet" -- over a board of 1,340
    // scored roles, because run records were only kept from late August and
    // the Pi's report step had been failing (see a private validation note).
    if (rolesOnFile > 0) {
      return (
        <Notice tone="warning">
          <p>
            <strong className="font-semibold">No run has been recorded.</strong> {rolesOnFile} roles are on file, but no
            completed run has written a report.
          </p>
          <Why className="mt-1">
            <p>
              Either the roles predate run records, or the report step is failing. How recent the roles are is the only
              clue to how current this board is.
            </p>
          </Why>
        </Notice>
      );
    }
    return (
      <Notice tone="warning">
        <strong className="font-semibold">Nothing has run yet.</strong> An empty board does not mean there are no jobs:
        nothing has looked for them yet.
      </Notice>
    );
  }

  // An abort is reported whether or not the run is stale, and before staleness
  // is considered. A run that gave up this morning is not stale -- it ran, on
  // time, and did nothing -- so the staleness check below would let it through
  // silently.
  const aborted = status.runs.filter((r) => typeof r.aborted === "string" && r.aborted !== "");
  if (aborted.length > 0) {
    return (
      <Notice tone="danger">
        <p>
          <strong className="font-semibold">{aborted.length === 1 ? "The last run gave up." : `${aborted.length} runs gave up.`}</strong>{" "}
          Nothing was applied for. The roles below are from the last search that finished.
        </p>
        <ul className="mt-1.5 space-y-0.5 text-sm">
          {aborted.map((r) => (
            <li key={`${r.host}/${r.slug}`}>
              <span className="font-semibold">{r.slug}:</span> {r.aborted} ({new Date(r.finished_at).toLocaleString("en-AU")})
            </li>
          ))}
        </ul>
      </Notice>
    );
  }

  const stale = status.runs.filter((r) => r.stale);
  if (stale.length === 0) return null;

  return (
    <Notice tone="warning">
      <p>
        <strong className="font-semibold">No search has finished in over {status.stale_after_hours} hours.</strong> An
        empty board now means nothing has looked recently, not that there are no jobs.
      </p>
      <ul className="mt-1.5 space-y-0.5 text-sm">
        {stale.map((r) => (
          <li key={`${r.host}/${r.slug}`}>
            {r.host}/{r.slug}: last finished {new Date(r.finished_at).toLocaleString("en-AU")} (exit {r.status})
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/**
 * The application, once there is a session.
 *
 * Split from the default export so that nothing here has to consider the
 * signed-out case. `AuthGate` decides whether this renders at all, which means
 * every fetch below can assume a principal — and a panel added later cannot
 * accidentally be the one that renders for a signed-out visitor.
 */
function Dashboard({
  user,
  onSignOut,
  viewingAsOther,
}: {
  user: SessionUser;
  onSignOut: () => void;
  /** An administrator looking at this account read-only. Their view, not the person's first visit. */
  viewingAsOther: boolean;
}) {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [profile, setProfile] = useState<string | null>(null);
  const [jobs, setJobs] = useState<BoardJob[]>([]);
  const [scraped, setScraped] = useState<ScrapeSummary | null>(null);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [autopilot, setAutopilot] = useState<AutopilotView | null>(null);
  const [applied, setApplied] = useState<AutoApplicationsView | null>(null);
  const [reminders, setReminders] = useState<RemindersView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Which machine answered. Rendered in the header for as long as the page is
  // open, because two dev servers pointed at two hosts render identically and
  // every write lands on whichever one this instance is talking to.
  const [servedBy, setServedBy] = useState<string | null>(null);
  // How many setup steps are still outstanding, for the badge on the rail.
  //
  // Null until the answer arrives, and null again if it cannot be read. Both
  // hide the badge, which is the right failure: a 0 rendered while the request
  // is in flight says "nothing left to do" to somebody whose profile is empty,
  // and that is the exact wrong first impression to give.
  const [outstanding, setOutstanding] = useState<number | null>(null);
  // How many things need the person, for the To do badge. Null hides it, for
  // the same reason as `outstanding`.
  const [needsYou, setNeedsYou] = useState<number | null>(null);
  // The welcome, for an account that has not seen it.
  //
  // Seeded from the session rather than from a local flag, so setting up on a
  // laptop and then signing in on a phone does not make somebody new again.
  // Absent is read as "not yet": the cost of that being wrong is one extra
  // greeting, and the cost the other way is somebody new getting no orientation
  // at all.
  // Not while an administrator is viewing as this person: the greeting is for
  // their first visit, the view is read-only so dismissing it cannot persist,
  // and until 29 August 2026 it re-opened over every page for the whole hour.
  const [showWelcome, setShowWelcome] = useState(user.welcomed !== true && !viewingAsOther);
  // Whether this host can read a mailbox, so the welcome does not describe a
  // control that is not there. Null until known, and null renders as "not
  // available", which is the honest reading of "nobody has said yet".
  const [mailbox, setMailbox] = useState<{ available: boolean; consented: boolean } | null>(null);
  // When the pipeline last ran. Separate from `lastRefreshed`, which is when
  // this page last asked the server — the two look alike and mean opposite
  // things when something is wrong.
  const [runStatus, setRunStatus] = useState<RunStatusView | null>(null);
  // undefined = not asked yet, null = asked and could not answer. Collapsing
  // those two either hides the search forever when a status call fails, or
  // offers a doomed one for the second or two before the answer arrives.
  const [health, setHealth] = useState<ProfileHealth | null | undefined>(undefined);
  const [lastRefreshed, setLastRefreshed] = useState<string>("");
  // The filter box, remembered per profile in this browser so a query typed
  // once is there on the next visit. It stays visible in the box, so a
  // remembered filter can never hide roles without saying so.
  const [filter, setFilterState] = useState("");
  const setFilter = (next: string): void => {
    setFilterState(next);
    try {
      if (profile !== null) window.localStorage.setItem(`seeker:filter:${profile}`, next);
    } catch {
      // Storage blocked or full: the filter still works for this visit.
    }
  };
  // On by default: a role the ad confines to a group, or to current students
  // when the profile records a finished degree, is not one to act on. Never
  // hidden silently -- the count and the switch sit beside the search box.
  const [openOnly, setOpenOnly] = useState(true);
  const [board, setBoard] = useState<BoardKey | "all">("all");
  // The board tab lives in the URL (`#/?tab=roles`), so a refresh keeps it
  // and a tab can be linked. It was React state, and every refresh landed on
  // Today.
  const [view, setViewState] = useState<View>(() => tabFromHash(window.location.hash));
  const setView = (next: View): void => {
    setViewState(next);
    const [path, query] = window.location.hash.replace(/^#/, "").split("?");
    const params = new URLSearchParams(query ?? "");
    params.set("tab", next);
    window.history.replaceState(null, "", `#${path || "/"}?${params.toString()}`);
  };
  const [statusView, setStatusView] = useState("all");
  const route = useRoute();
  const timerRef = useRef<number | null>(null);

  // First landing: straight to Get started rather than a tour over an empty
  // board. Marked welcomed so it happens once.
  useEffect(() => {
    if (!showWelcome) return;
    setShowWelcome(false);
    void markWelcomed().catch(() => undefined);
    if (route.name === "board") {
      window.location.hash = `#/setup${profile ? `?profile=${encodeURIComponent(profile)}` : ""}`;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWelcome]);

  // Discover profiles once, then settle on one. Doing this before any data call
  // avoids a flash of the wrong person's pipeline.
  //
  // The order of preference is the whole fix for "refreshing puts me on
  // somebody else's search": the URL first, then the last profile deliberately chosen,
  // and only then the server's default. Whatever wins is written back into the
  // URL, so the next refresh has an answer that does not depend on any of this
  // running again.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchProfiles();
        if (cancelled) return;
        setProfiles(res.profiles);

        const known = new Set(res.profiles.map((p) => p.slug));
        // A slug from the URL or from storage is checked against the server's
        // list before it is used. A profile that has been renamed or removed
        // would otherwise 400 every call with nothing on screen to say why.
        const remembered = rememberedProfile();
        const chosen =
          route.profile !== undefined && known.has(route.profile)
            ? route.profile
            : remembered !== null && known.has(remembered)
              ? remembered
              : res.default;

        // An account with no profile yet. Not an error, and the first screen
        // a new person sees: leaving `profile` null here would sit on
        // "Loading profile..." forever, which reads as broken rather than as
        // unfinished. The render below says so and points at Setup.
        if (chosen === null) {
          setLoading(false);
          return;
        }

        setProfile(chosen);
        replaceProfileInUrl(route, chosen);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "fetch_failed");
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Deliberately once, on mount. `route` is read for its initial value only:
    // re-running this on every navigation would re-resolve the profile while the
    // reader was using the selector, and fight them for the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Asked once, on mount. The answer does not change while the page is open, and
  // a failure leaves the chip absent rather than putting an error where a piece
  // of context belongs.
  useEffect(() => {
    let cancelled = false;
    void fetchHealth()
      .then((h) => {
        if (!cancelled) setServedBy(typeof h.host === "string" ? h.host : null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Re-asked whenever the profile changes, and whenever the reader leaves Setup
  // — that is where the steps get fixed, so a badge that only refreshed on mount
  // would keep claiming work that is already done.
  // Asked only when the welcome is about to be shown. An account that has seen
  // it has no use for this and should not pay a request for it on every load.
  useEffect(() => {
    if (!showWelcome) return;
    let live = true;
    void fetchGmail()
      .then((g) => {
        if (live) setMailbox({ available: g.configured, consented: g.consent });
      })
      .catch(() => {
        if (live) setMailbox({ available: false, consented: false });
      });
    return () => {
      live = false;
    };
  }, [showWelcome]);

  const onSetup = route.name === "setup";
  // The board header -- "Your job search", the counts, the run banner -- is
  // about the board and a role on it. Until 29 August 2026 it sat above the
  // Admin accounts table and every other page too.
  const onBoard = route.name === "board" || route.name === "job";
  useEffect(() => {
    if (profile === null) return;
    let cancelled = false;
    void fetchSetupGuide(profile)
      .then((guide) => {
        if (cancelled) return;
        // A guide that could not read readiness answers 200 with `error` set
        // and no steps, so `.catch` never sees it and the filter returns 0 —
        // which hides the badge, which says "nothing left to do" to the one
        // person whose profile could not be read at all. That is the shape
        // docs/checks.md names: an absence satisfied by nothing at all, and
        // nothing at all is what a broken upstream step produces.
        if (guide.error !== null) {
          setOutstanding(null);
          return;
        }
        // Blocked counts as outstanding; optional deliberately does not. The
        // badge is meant to read as "this many things are stopping you", and
        // padding it with things nobody has to do makes it ignorable.
        setOutstanding(guide.steps.filter((s) => s.state === "todo" || s.state === "blocked").length);
      })
      .catch(() => {
        if (!cancelled) setOutstanding(null);
      });
    return () => {
      cancelled = true;
    };
    // `onSetup` rather than `route.name`: every readiness call is a full USER.md
    // scan, and keying on the raw name meant board -> job -> board fired three
    // of them for a badge that cannot have changed. Leaving Setup still
    // refreshes it, which is the case that matters — that is where the steps
    // get fixed, and a badge still claiming work already done is worse than a
    // slightly stale one.
  }, [profile, onSetup]);

  // The To do count. Read again on leaving a role's page, because a status set
  // there or a date added to its diary changes it, and a badge that keeps
  // counting a reply already dealt with teaches people to ignore it. The To do
  // page pushes its own count up through `onCount`.
  //
  // Not on every navigation: the list joins every evaluation and every
  // reminder, and on 7 October 2026 a cold build over 6,409 evaluations took 44
  // seconds and a warm one 250 ms, with nothing sharing a cold read between two
  // callers. Board -> Settings -> Requests cannot have changed it, and neither
  // can arriving on a role's page: it was asked for there too, competing with
  // the page's own requests, until 14 October 2026. A first load straight onto
  // a role still asks, so the badge is there.
  const onJob = route.name === "job";
  const todoAsked = useRef<string | null>(null);
  useEffect(() => {
    if (profile === null) return;
    if (onJob && todoAsked.current === profile) return;
    todoAsked.current = profile;
    let cancelled = false;
    void fetchTodo(profile)
      .then((todo) => {
        if (!cancelled) setNeedsYou(todo.needs_you);
      })
      .catch(() => {
        if (!cancelled) setNeedsYou(null);
      });
    return () => {
      cancelled = true;
    };
  }, [profile, onJob]);

  // A profile arriving from a later navigation — a link, the Back button, a
  // pasted URL. Distinct from the mount case above, which has to wait for the
  // profile list before it can validate anything.
  useEffect(() => {
    if (route.profile === undefined || route.profile === profile) return;
    if (!profiles.some((p) => p.slug === route.profile)) return;
    setProfile(route.profile);
  }, [route.profile, profile, profiles]);

  const chooseProfile = useCallback(
    (slug: string) => {
      setProfile(slug);
      rememberProfile(slug);
      // Back to the board rather than staying on the current job: a job id
      // belongs to one profile, and carrying it across would ask the other
      // profile for a role it has never heard of.
      navigate({ name: route.name === "job" ? "board" : route.name, profile: slug });
    },
    [route.name],
  );

  // Both halves of the pipeline load together. They are small reads off the same
  // sync directory, and fetching them as a pair keeps the header counts honest
  // no matter which view is open.
  // Which tab is showing, readable from inside `load` without making the tab a
  // dependency of it (which would restart the polling timer on every switch).
  const viewRef = useRef<View>("roles");
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  // The ad rows, and their bodies, fetched when the Scraped ads tab is opened.
  // The board polls for the counts alone (`rows_omitted`), and text search on
  // that tab reads the bodies.
  useEffect(() => {
    if (view !== "scraped" || profile === null || scraped === null) return;
    const bodiless = scraped.rows_omitted === true || scraped.ads.some((ad) => ad.body === "" && ad.body_chars > 0);
    if (!bodiless) return;
    void fetchScrapedAds(profile, "full").then(setScraped).catch(() => undefined);
  }, [view, profile, scraped]);

  // Whether the counts request is still out. `scraped` is null both while it
  // is in flight and after it failed, and the empty-board advice must not read
  // the first as the second; `loading` used to say this, when every request
  // settled together.
  const [scrapedPending, setScrapedPending] = useState(true);
  // When the board last loaded, so coming back from a role's page within a
  // poll does not fetch it all again.
  const loadedAt = useRef(0);

  const load = useCallback(async () => {
    if (profile === null) return;
    loadedAt.current = Date.now();
    // Each part of the board lands as it arrives. They were one `Promise.all`,
    // so the table waited on the slowest of six -- the scraped-ad summary, at
    // 6.4 seconds on the Pi (14 October 2026) -- before drawing a row.
    //
    // Only the jobs decide whether the board is in error. Every other part
    // tolerates its own failure independently, as the three of them always
    // did: a profile with no ledger yet is a normal profile, not a broken
    // fetch, and an analytics failure must not blank the roles.
    // Resolves with how many roles came back, or null when none could be read.
    const jobsDone: Promise<number | null> = fetchJobs(profile)
      .then((fresh) => {
        setJobs(fresh);
        setError(null);
        setLastRefreshed(new Date().toLocaleTimeString());
        return fresh.length;
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "fetch_failed");
        return null;
      });
    // The line about last night sits above the table, so the skeleton waits
    // for it as well as for the jobs: arriving after them, it pushed every row
    // down the page. It is one small file read, tens of milliseconds.
    const nightDone = fetchAutopilot(profile)
      .then(setAutopilot)
      .catch(() => setAutopilot(null));
    void Promise.allSettled([jobsDone, nightDone]).then(() => setLoading(false));

    // Rows and bodies only when the Scraped ads tab is what is on screen; see
    // the effect above that fetches them when the tab is opened.
    void fetchScrapedAds(profile, viewRef.current === "scraped" ? "full" : "counts")
      .then(setScraped)
      .catch(() => setScraped(null))
      .finally(() => setScrapedPending(false));
    void fetchAnalytics(profile)
      .then(setAnalytics)
      .catch(() => setAnalytics(null));
    void fetchAutoApplications(profile)
      .then(setApplied)
      .catch(() => setApplied(null));
    void fetchReminders(profile)
      .then(setReminders)
      .catch(() => setReminders(null));

    // Asked separately and allowed to fail on its own. A stale run is exactly
    // the situation where other calls may also be failing, and this is the one
    // that explains why — it must not be taken down with them.
    void fetchRunStatus(profile)
      .then(setRunStatus)
      .catch(() => undefined);

    // Also separate, and also allowed to fail on its own. It is read for one
    // question -- whether this profile has anything that can be scored yet --
    // and a failure to answer that must leave the board working. Left null,
    // the empty state offers the search rather than hiding it, which is the
    // right way round: a search that stops at scoring wastes minutes, and a
    // button withheld because a status call failed wastes the whole feature.
    //
    // Asked only while the board is empty, which is the only time its answer
    // is shown. It runs readiness and the staleness check as child processes,
    // about four seconds of the Pi's CPU, and it ran on every poll of a board
    // with thirteen thousand roles on it (14 October 2026).
    if ((await jobsDone) === 0) {
      void fetchProfileHealth(profile)
        .then(setHealth)
        .catch(() => setHealth(null));
    }
  }, [profile]);

  // That profile's remembered filter, or none.
  useEffect(() => {
    if (profile === null) return;
    let saved = "";
    try {
      saved = window.localStorage.getItem(`seeker:filter:${profile}`) ?? "";
    } catch {
      saved = "";
    }
    setFilterState(saved);
  }, [profile]);

  // A new profile starts from nothing, so the previous one's roles never show
  // under the new name while its own are on the way.
  useEffect(() => {
    if (profile === null) return;
    setLoading(true);
    setJobs([]);
    setScraped(null);
    setScrapedPending(true);
    setAnalytics(null);
    setAutopilot(null);
    setReminders(null);
    loadedAt.current = 0;
  }, [profile]);

  // Loaded and polled only while the board is on screen and the tab is
  // visible. A role's page fetches its own data, and the board loading behind
  // it was the role page's competition for the Pi: opening a role from a deep
  // link started the whole board too. Status changes made on a role's page
  // come back through `handleStatusChanged`, so returning within a poll needs
  // no refetch.
  const boardShown = route.name === "board";
  useEffect(() => {
    if (profile === null || !boardShown) return;
    if (Date.now() - loadedAt.current > POLL_MS) void load();
    const tick = (): void => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - loadedAt.current < POLL_MS / 2) return;
      void load();
    };
    timerRef.current = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load, profile, boardShown]);

  // Follow the URL's tab when it changes underneath (a rail link, back/forward).
  useEffect(() => {
    const onHash = (): void => setViewState(tabFromHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const handleStatusChanged = useCallback((updated: DashboardJob) => {
    setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
  }, []);

  // Plain words search title, employer and location as the box always did;
  // `field:value` clauses narrow (role-query.ts). A clause that cannot be read
  // is named under the box and left out, never matched against nothing.
  const query = useMemo(() => parseRoleQuery(filter), [filter]);
  const filtered = useMemo(() => {
    if (query.clauses.length === 0 && query.words.length === 0) return jobs;
    const now = Date.now();
    return jobs.filter((j) => matchesQuery(j, query, now));
  }, [jobs, query]);

  // Search narrows first, then the board, then whether the role is open to this
  // person, then the status view. Doing it in this order is what lets the tab
  // counts describe what is on screen rather than the whole board.
  const boardCounts = new Map<BoardKey, number>();
  for (const j of filtered) {
    const key = boardOf(j.url);
    boardCounts.set(key, (boardCounts.get(key) ?? 0) + 1);
  }
  const fromBoard = board === "all" ? filtered : filtered.filter((j) => boardOf(j.url) === board);
  const notOpenCount = fromBoard.filter((j) => j.restricted !== undefined).length;
  const narrowed = openOnly ? fromBoard.filter((j) => j.restricted === undefined) : fromBoard;
  const activeView = STATUS_VIEWS.find((v) => v.key === statusView) ?? STATUS_VIEWS[0];
  const visible = jobsInView(narrowed, activeView);

  const total = jobs.length;
  // `health === undefined` means the report has not arrived; `null` inside it
  // means it arrived and said nothing. Only the first is 'still checking'.
  // Neither argument may be collapsed into a settled value while it is still
  // in flight. `scraped` undefined once meant `found === 0`, which rendered
  // "Nothing has searched for you yet" over a profile with 64 ads on disk for
  // as long as that request took -- a sentence that is not merely unhelpful
  // but false, on the screen written to stop exactly that.
  const advice = emptyBoardAdvice(
    health === undefined ? undefined : (health?.readiness?.blocks_available ?? null),
    // `scraped` is null both while the request is in flight and after it
    // failed, so `scrapedPending` is what tells those apart. Without it a
    // settled failure is indistinguishable from a slow one.
    scrapedPending ? undefined : scraped,
  );
  const avgScore =
    total === 0
      ? 0
      : Math.round(jobs.reduce((sum, j) => sum + j.fitness_score, 0) / total);

  // Arriving from the block mirror's "read the documents built from it" link.
  // It lands on the board because that is where the tabs are; this puts it on
  // the tab it meant. SearchView reads and clears the key itself.
  useEffect(() => {
    if (route.name !== "board") return;
    if (window.sessionStorage.getItem("seeker:search-block") === null) return;
    setView("search");
  }, [route.name]);

  const tabs: { key: View; label: string; count: number }[] = [
    { key: "roles", label: "Roles", count: total },
    // The full overnight report. Keyed `today` so links from before Today and
    // Jobs were merged still land here. No count: the line above the roles
    // already says what was sent.
    { key: "today", label: "Overnight", count: -1 },
    // -1 hides the count while it is on the way: the table now draws before the
    // scraped-ad totals land, and 0 there read as "nothing was found".
    { key: "scraped", label: "Scraped ads", count: scraped?.unique ?? -1 },
    // Outcomes sits beside Analytics rather than inside it. Analytics describes
    // the pipeline; Outcomes asks whether the number it turns on predicts
    // anything. Neither has a count that is a queue.
    { key: "analytics", label: "Analytics", count: -1 },
    { key: "outcomes", label: "Outcomes", count: -1 },
    // Every recorded run, with its steps. A zero here would read as "nothing
    // has ever run".
    { key: "runs", label: "Runs", count: -1 },
    { key: "search", label: "Find in documents", count: -1 },
  ];

  const activeLabel =
    profiles.find((p) => p.slug === profile)?.label ?? profile ?? "";

  // Applications is its own rail entry, reached by `?tab=applied`. It is a
  // board view underneath, but it is not one of the Jobs tabs, so it gets its
  // own heading and no tab row.
  const onApplications = route.name === "board" && view === "applied";

  // No profile on this account. Rendered before everything else because the
  // header, the tabs and every panel below assume there is one to read.
  //
  // Except on Setup, and that exception is the whole point of the screen: it
  // is where an administrator creates a profile, and without the route check
  // its "Open Setup" button re-rendered this page and looked inert.
  if (
    !loading &&
    profile === null &&
    profiles.length === 0 &&
    error === null &&
    route.name !== "setup"
  ) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-16">
        <h1 className="text-2xl font-bold tracking-tight text-slate-950">Nothing here yet</h1>
        <p className="mt-3 text-base leading-relaxed text-slate-700">
          Your account, <strong>{user.display_name}</strong>, does not have a profile yet. A profile is your own record
          of your experience: everything Seeker writes comes out of it.
        </p>
        <p className="mt-3 text-base leading-relaxed text-slate-700">
          {user.admin
            ? "You are an administrator, so you can create one for yourself from Setup."
            : "Ask whoever set this up to create one for you. It takes them about a minute."}
        </p>
        <div className="mt-6 flex gap-3">
          <a href={hrefFor({ name: "setup" })} className={buttonClass("primary")}>
            Open Setup
          </a>
          <Button variant="secondary" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
      </div>
    );
  }

  // One line under the heading, saying what this view holds.
  const subtitle = onApplications
    ? `${applied?.total ?? 0} sent through Seeker${applied !== null && applied.pending_signals > 0 ? ` · ${applied.pending_signals} replies to look at` : ""}`
    : view === "today"
      ? `${autopilot?.sent_today ?? 0} sent today · ${autopilot?.sent_total ?? 0} all time`
      : view === "scraped"
        ? `${scraped?.unique ?? 0} ads · ${scraped?.passed ?? 0} kept for scoring`
        : view === "analytics" || view === "outcomes"
          ? `${analytics?.total_applied ?? 0} applied · response ${
              analytics === null || analytics.response_rate === null ? "not measured" : `${analytics.response_rate}%`
            }`
          : `${total} scored${total > 0 ? ` · average fit ${avgScore}` : ""}${activeLabel !== "" ? ` · ${activeLabel}` : ""}`;

  return (
    <ProfileContext.Provider value={profile ?? "danny"}>
    {/* The welcome tour is gone: a tutorial over a page of zeros is read once
        and forgotten (NN/g). A first landing goes to Get started instead, via
        the effect above, and the account is marked welcomed. */}
    {false && showWelcome && (
      <FirstRun
        user={user}
        profile={profile}
        mailboxAvailable={mailbox?.available ?? false}
        mailboxConsented={mailbox?.consented ?? false}
        blocksAvailable={health === undefined ? null : (health?.readiness?.blocks_available ?? null)}
        onClose={() => {
          setShowWelcome(false);
          void markWelcomed().catch(() => undefined);
        }}
      />
    )}
    {/* The rail and the page, side by side above `md` and stacked below it.
        `min-w-0` on the page column is load-bearing: without it a wide table
        pushes the flex item past its container and takes the rail with it. */}
    <div className="flex min-h-full w-full min-w-0 flex-col md:flex-row">
      <SideNav
        tab={view}
        current={route.name}
        profile={profile}
        outstanding={outstanding}
        needsYou={needsYou}
        isAdmin={user.admin}
        user={user}
        onSignOut={onSignOut}
      />
      <main className="mx-auto flex w-full min-w-0 max-w-[90rem] flex-1 flex-col gap-5 px-4 py-6 md:px-8 md:py-8">
      {(route.name === "board" || profiles.length > 1 || (servedBy !== null && user.admin)) && (
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          {onBoard && route.name === "board" && (
            <>
              <h1 className="text-2xl font-bold tracking-tight text-slate-950">{onApplications ? "Applications" : "Jobs"}</h1>
              <p className="mt-1 text-sm text-slate-600">{subtitle}</p>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-600">
          {profiles.length > 1 && (
            <label className="flex items-center gap-2 font-semibold text-slate-800">
              Profile
              <select
                value={profile ?? ""}
                onChange={(e) => chooseProfile(e.target.value)}
                className={`${fieldClass} w-auto py-1.5 font-normal`}
              >
                {profiles.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {/* Administrators only: two dashboards pointed at two hosts look
              identical, and every change lands on one of them. Nobody else
              has two hosts. */}
          {servedBy && user.admin ? (
            <span
              className="rounded-sm bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700"
              title="The machine serving this API. Two dashboards pointed at two hosts look identical, and every change you make lands on this one."
            >
              {servedBy}
            </span>
          ) : null}
          {route.name === "board" && (
            <>
              <span className="tabular-nums">Updated {lastRefreshed || "–"}</span>
              <Button variant="secondary" size="sm" onClick={() => void load()}>
                <Icon name="refresh" size={15} />
                Refresh
              </Button>
            </>
          )}
        </div>
      </header>
      )}

      {route.name === "board" && !onApplications && (
        // Scrolls itself on a narrow screen instead of widening the page.
        // `shrink-0` on the buttons is the load-bearing half: without it
        // flexbox squeezes them and the labels wrap to three lines each.
        <nav aria-label="Jobs views" className="-mx-4 flex gap-1 overflow-x-auto border-b border-slate-200 px-4 [scrollbar-width:none] md:-mx-0 md:px-0 [&::-webkit-scrollbar]:hidden">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-current={view === tab.key ? "page" : undefined}
              onClick={() => setView(tab.key)}
              className={`-mb-px shrink-0 whitespace-nowrap border-b-[3px] px-3 py-2.5 text-sm transition-colors ${
                view === tab.key
                  ? "border-slate-950 font-semibold text-slate-950"
                  : "border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900"
              }`}
            >
              {tab.label}
              {/* A negative count means the tab has no meaningful one. A 0
                  there would say something false about the corpus. */}
              {tab.count >= 0 && <span className="ml-1.5 tabular-nums text-slate-500">{tab.count.toLocaleString("en-AU")}</span>}
            </button>
          ))}
        </nav>
      )}

      {error && (
        <Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => void load()}>Try again</Button>}>
          <p>
            <strong className="font-semibold">Seeker&rsquo;s server did not answer,</strong> so what is on this page may be out of date.
          </p>
          <Why label="Details" className="mt-1">
            <p>
              The request failed with <code>{error}</code>. On a workstation, check the server is running (port 4321 by
              default, or the host named in <code>SEEKER_API_TARGET</code>); see the README.
            </p>
          </Why>
        </Notice>
      )}

      {route.name === "board" && <StaleRunBanner status={runStatus} rolesOnFile={jobs.length} />}

      {/* Not enough known about this person for the AI to do good work. Shown on
          the board as well as the launchpad, because the board is where thin
          documents are read. It cannot be dismissed. */}
      {onBoard && profile !== null && <ProfileInfoBanner profile={profile} />}

      {/* Two states that follow you onto every other view, because both are
          silent and both last until somebody acts. Suppressed where the
          overnight line or report already says the same thing: the identical
          warning twice on one screen is the first step to reading it zero
          times. */}
      {autopilot?.pause.paused === true && view !== "today" && view !== "roles" && (
        <Notice
          tone="warning"
          action={
            <Button variant="secondary" size="sm" onClick={() => setView("today")}>
              Resume on Overnight
            </Button>
          }
        >
          <strong className="font-semibold">Applications are paused.</strong>{" "}
          {autopilot.pause.reason ?? "Nothing is being sent automatically."}
        </Notice>
      )}
      {/* Only for somebody who has switched applying on: a SEEK sign-in is
          needed to send applications and for nothing else, so telling a new
          account it is "not signed in" is telling it something is broken when
          nothing is. */}
      {autopilot !== null && autopilot.policy_enabled && !autopilot.session.exists && view !== "today" && view !== "roles" && (
        <Notice tone="danger">
          <strong className="font-semibold">Not signed in to SEEK.</strong> Applying is switched on, but nothing can be
          sent until Seeker is signed in, so runs finish having applied to nothing.
        </Notice>
      )}

      {route.name === "launchpad" ? (
        profile === null ? (
          <div className="p-12 text-center text-slate-600">Loading profile…</div>
        ) : (
          <LaunchpadView profile={profile} />
        )
      ) : route.name === "requests" ? (
        profile === null ? (
          <div className="p-12 text-center text-slate-600">Loading profile…</div>
        ) : (
          <SpecialRequestsView profile={profile} />
        )
      ) : route.name === "todo" ? (
        profile === null ? (
          <div className="p-12 text-center text-slate-600">Loading profile…</div>
        ) : (
          <TodoView profile={profile} onCount={setNeedsYou} />
        )
      ) : route.name === "setup" ? (
        profile === null ? (
          // Setup is where an administrator creates a profile, so an account
          // with none still gets it rather than "loading" forever.
          <SetupView profile="" user={user} />
        ) : (
          <SetupView profile={profile} user={user} />
        )
      ) : route.name === "ai" ? (
        profile === null ? (
          <div className="p-12 text-center text-slate-600">Loading profile…</div>
        ) : (
          <AiView profile={profile} isAdmin={user.admin} />
        )
      ) : route.name === "admin" ? (
        // Drawn only for an administrator, and refused by the server for
        // everybody else regardless.
        user.admin ? (
          <AdminView selfId={user.id} />
        ) : (
          <div className="rounded-lg border border-slate-200 bg-white p-12 text-center text-sm text-slate-600">
            This page is for administrators.
          </div>
        )
      ) : route.name === "terms" || route.name === "privacy" ? (
        // Inside the shell, with the rail still there. Signed out, AuthGate
        // renders these bare.
        route.name === "terms" ? <TermsPage inShell /> : <PrivacyPage inShell />
      ) : route.name === "download" ? (
        <DownloadView />
      ) : route.name === "account" ? (
        // No profile needed: an account owns its login whether or not it owns
        // a job search.
        <AccountView />
      ) : route.name === "profile" ? (
        profile === null ? (
          <div className="p-12 text-center text-slate-600">Loading profile…</div>
        ) : (
          <>
            <ProfileInfoBanner profile={profile} onProfilePage />
            <SettingsView profile={profile} isAdmin={user.admin} section="profile" />
          </>
        )
      ) : route.name === "settings" ? (
        profile === null ? (
          <div className="p-12 text-center text-slate-600">Loading profile…</div>
        ) : (
          <SettingsView profile={profile} isAdmin={user.admin} section="install" />
        )
      ) : route.name === "job" && route.id !== undefined ? (
        // The role page fetches its own data, so it renders as soon as the
        // profile is known. It does wait for the profile: a deep link resolved
        // against the wrong one would report the role as missing.
        profile === null ? (
          <div className="p-12 text-center text-slate-600">Loading profile…</div>
        ) : (
          <JobDetail profile={profile} jobId={route.id} onStatusChanged={handleStatusChanged} />
        )
      ) : loading ? (
        <BoardSkeleton />
      ) : view === "today" ? (
        autopilot === null ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center text-slate-600">
            Couldn&rsquo;t read the overnight state. The rest of the dashboard is unaffected; this view reads{" "}
            <code>sync/{profile}/</code> directly.
          </div>
        ) : (
          <TodayView
            profile={profile ?? ""}
            view={autopilot}
            onChanged={setAutopilot}
            reminders={reminders}
            runStatus={runStatus}
          />
        )
      ) : view === "applied" ? (
        applied === null ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center text-slate-600">
            Couldn&rsquo;t read the submission record. Nothing else is affected; this view reads{" "}
            <code>sync/{profile}/submission-ledger.json</code> directly.
          </div>
        ) : (
          <AutoApplied
            profile={profile ?? ""}
            view={applied}
            // Refetches rather than patching in place: confirming a signal
            // writes the operator's status file, and the count is only right
            // after the server has been asked again.
            onChanged={() => {
              void fetchAutoApplications(profile ?? "").then(setApplied).catch(() => undefined);
            }}
          />
        )
      ) : view === "scraped" ? (
        scraped === null ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center text-slate-600">
            No scrape data available.
          </div>
        ) : (
          <ScrapedAds summary={scraped} profile={profile ?? ""} onReload={() => void load()} />
        )
      ) : view === "analytics" ? (
        analytics === null ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center text-slate-600">
            No analytics available.
          </div>
        ) : (
          <AnalyticsView analytics={analytics} />
        )
      ) : view === "outcomes" ? (
        <OutcomesView />
      ) : view === "runs" ? (
        <RunsView />
      ) : view === "search" ? (
        <SearchView />
      ) : (
        <>
          {/* Last night, in one line. The full report is the Overnight tab. */}
          {autopilot !== null && profile !== null && (
            <NightStrip
              compact
              profile={profile}
              applying={autopilot.policy_enabled && !autopilot.policy_consent_missing}
              paused={autopilot.pause.paused}
              sentToday={autopilot.sent_today}
              cap={autopilot.policy?.daily_cap ?? null}
              sessionMissing={autopilot.policy_enabled && !autopilot.policy_consent_missing && !autopilot.session.exists}
              needsYou={needsYou}
              onDetails={() => setView("today")}
            />
          )}

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
              <div className="flex min-w-[16rem] max-w-xl flex-1 flex-col gap-1">
                <label className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  Filter
                  <input
                    type="search"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="A word, or fit:>60, found:<1w, location:<20km|remote"
                    aria-describedby={query.problems.length > 0 ? "filter-problems" : undefined}
                    spellCheck={false}
                    className={`${fieldClass} font-normal`}
                  />
                </label>
                {query.problems.length > 0 && (
                  <p id="filter-problems" role="status" className="text-sm text-red-700">
                    Left out: {query.problems.join("; ")}.
                  </p>
                )}
              </div>
              {/* Counts follow the search box, so a filtered view still reads
                  honestly rather than showing the unfiltered totals. */}
              <StatusTabs jobs={narrowed} active={statusView} onChange={setStatusView} />
            </div>

            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 text-sm text-slate-800">
              <label className="flex items-center gap-2 whitespace-nowrap font-semibold" htmlFor="board-filter">
                Found on
                <select
                  id="board-filter"
                  value={board}
                  onChange={(e) => setBoard(e.target.value as BoardKey | "all")}
                  className={`${fieldClass} w-auto py-1.5 font-normal`}
                >
                  <option value="all">All boards ({filtered.length})</option>
                  {(Object.keys(BOARD_LABELS) as BoardKey[])
                    .filter((key) => (boardCounts.get(key) ?? 0) > 0 || key === board)
                    .map((key) => (
                      <option key={key} value={key}>
                        {BOARD_LABELS[key]} ({boardCounts.get(key) ?? 0})
                      </option>
                    ))}
                </select>
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} className="h-4 w-4" />
                Only roles open to me
              </label>
              {openOnly && notOpenCount > 0 ? (
                <span className="text-slate-600">{notOpenCount.toLocaleString("en-AU")} hidden</span>
              ) : null}
              <FilterLegend onExample={(example) => setFilter(filter.trim() === "" ? example : `${filter.trim().replace(/,$/, "")}, ${example}`)} />
              <Why label="What these filters hide">
                <p>
                  <strong>Only roles open to me</strong> hides roles whose ad is for current students (your record says
                  your degree is finished) or reserves the role for a group. Each one still shows the sentence that says
                  so on its own page; untick the box to see them.
                </p>
                <p>
                  <strong>Found on</strong> is the board of the listing that was scored. A role advertised on several
                  boards is filed under that one.
                </p>
                <p>
                  <strong>Closed</strong> also holds roles whose ad was taken down before you did anything with them.
                  Roles found more than 30 days ago are checked each morning, and they move there by themselves.
                  Their status is not changed; give one a status and it comes back.
                </p>
              </Why>
            </div>
          </div>

          {/* One decision, made in board-empty.ts so it can be run over a real
              profile in a test rather than only by looking at the screen. */}
          {total === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-12 text-center text-sm text-slate-700">
              <div className="mx-auto max-w-md">
                <p className="text-base font-semibold text-slate-900">No jobs scored yet.</p>
                {advice.kind === "checking" ? (
                  <p className="mt-1">Checking your profile…</p>
                ) : advice.kind === "counts_unavailable" ? (
                  <p className="mt-1">
                    We could not read what has been found for you, so this page cannot say whether anything has. Reload
                    to try again; nothing is lost either way.
                  </p>
                ) : advice.kind === "profile_empty" ? (
                  <>
                    <p className="mt-1">
                      Your profile has nothing in it to match jobs against yet, so a search would stop before scoring.
                    </p>
                    <a href={hrefFor({ name: "profile", profile: profile ?? undefined })} className={`${buttonClass("primary")} mt-4`}>
                      Finish your profile first
                    </a>
                  </>
                ) : advice.kind === "all_rejected" ? (
                  // Everything found was set aside as the wrong kind of work.
                  // Offering "score them" here would run the same pre-filter
                  // over the same ads and reject them again. The words being
                  // searched for are the problem, and the profile page is the
                  // screen that changes them.
                  <>
                    <p className="mt-1">
                      {advice.found} job{advice.found === 1 ? " was" : "s were"} found, and none looked like the work
                      you are after. Widen what counts as your field and the next search will keep more.
                    </p>
                    <a href={hrefFor({ name: "profile", profile: profile ?? undefined })} className={`${buttonClass("primary")} mt-4`}>
                      Change what you are looking for
                    </a>
                  </>
                ) : advice.kind === "found_unscored" ? (
                  // Found, and the last steps never ran over them. `score_found`
                  // rather than `find_jobs`: the ads are already on disk.
                  <>
                    <p className="mt-1">
                      {advice.found} job{advice.found === 1 ? " was" : "s were"} found but none have been scored. This
                      picks up from there without searching again.
                    </p>
                    <div className="mt-4 flex justify-center">
                      <RunStepButton
                        profile={profile ?? ""}
                        step="score_found"
                        sequence
                        label="Score them"
                        hint="A minute or two. You can leave this page."
                        onFinished={() => void load()}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-1">
                      Nothing has searched for you yet. This looks at the job boards, keeps what is worth reading, and
                      scores each one against your profile.
                    </p>
                    <div className="mt-4 flex justify-center">
                      <RunStepButton
                        profile={profile ?? ""}
                        step="find_jobs"
                        sequence
                        label="Find jobs for me"
                        hint="It takes a few minutes. You can leave this page."
                        onFinished={() => void load()}
                      />
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <JobTable
              jobs={visible}
              onStatusChanged={handleStatusChanged}
              emptyMessage={filter.trim() !== "" && filtered.length === 0 ? "No roles match that filter." : "Nothing in this view."}
            />
          )}
        </>
      )}

      <footer className="mt-auto pt-4 text-xs text-slate-600">
        Everything here is kept for you on the server: the jobs found, how each was scored, the documents written for
        them, and every status you set. Nothing is stored in this browser.
      </footer>
      </main>
    </div>
    </ProfileContext.Provider>
  );
}

/** The board's shape while it loads, so nothing jumps when the rows arrive. */
function BoardSkeleton(): JSX.Element {
  return (
    <div className="rounded-lg border border-slate-200 bg-white" aria-busy="true" aria-label="Loading roles">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 border-b border-slate-100 px-4 py-4 last:border-0">
          <div className="h-7 w-10 animate-pulse rounded bg-slate-200" />
          <div className="h-4 flex-1 animate-pulse rounded bg-slate-100" />
          <div className="hidden h-4 w-40 animate-pulse rounded bg-slate-100 md:block" />
          <div className="hidden h-4 w-32 animate-pulse rounded bg-slate-100 lg:block" />
        </div>
      ))}
    </div>
  );
}

/**
 * The default export is the auth wall, not the dashboard.
 *
 * Everything the app can do is behind it, including reading which profiles
 * exist — so there is no arrangement of URLs or state that renders a job table
 * before the server has said who is asking.
 */
export default function App() {
  return (
    <AuthGate>
      {(user, signOut, _refresh, viewingAsOther) => (
        <Dashboard user={user} onSignOut={signOut} viewingAsOther={viewingAsOther} />
      )}
    </AuthGate>
  );
}
