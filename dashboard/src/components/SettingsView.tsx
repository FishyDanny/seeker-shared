// Everything about the setup rather than about a role: who you are, whether
// Seeker can reach SEEK, how hard it is allowed to try, and whose API key it
// spends.
//
// ## Your details are edited in USER.md, not stored here
//
// CLAUDE.md: a second place to record a fact is a second Source of Truth, and
// the copy edited last wins silently. That rule is usually read as "the
// dashboard must not hold these" — and it is — but it also says what the
// dashboard MAY do, which is edit the one copy. So saving a field here writes
// `profiles/<slug>/USER.md` itself. There is no settings store behind this page.
//
// Two consequences the page states rather than hides. Notes attached to an
// answer are shown beside it and cannot be edited: they are cautions about how
// to answer a form, and losing one costs an honest answer. And an empty value is
// refused, because a blank bullet reads to the form filler as an established
// answer of nothing — a bracketed placeholder is how this file says "not settled
// yet".
//
// ## Nothing here can make the system less careful
//
// The pacing controls only ever stop an application. Turning applications on is
// the one setting that does something rather than prevents something, so it asks
// for a typed phrase — the same shape of deliberate act as authorising a single
// application, applied to authorising a standing rule.
//
// ## The key is written and never shown
//
// The page can say a key is present and print a fingerprint. It cannot show the
// key, because no endpoint returns one. Compare `apply-accounts.json`, which
// records that a login exists and has no password field at all.

import { useCallback, useEffect, useState } from "react";
import { confirmDialog } from "../ui/dialog";
import type {
  Judgement,
  KeyStatus,
  ModelAccess,
  OperatorEntry,
  PolicySettings,
  PolicyPatch,
  ProfileHealth,
  SettingsView as SettingsViewData,
  SotSections,
} from "../types";
import {
  clearApiKey,
  fetchSession,
  disconnectGmail,
  fetchGmail,
  fetchNotifications,
  fetchProfileHealth,
  fetchSettings,
  fetchSotSections,
  saveNotifications,
  startGmailConnect,
  hasAdminToken,
  saveApiKey,
  saveModelAccess,
  saveOperatorEntry,
  savePolicy,
  saveSotSection,
  setAdminToken,
} from "../api";
import type { GmailSettings, NotifySettings } from "../api";
import ProfileHealthPanels from "./ProfileHealthPanels";
import { connectSeek, seekConnectState } from "../api";
import ResumeUploadPanel from "./ResumeUploadPanel";
import { hrefFor } from "../router";
import { desktopBridge } from "../desktop-bridge";
import { earlyCareerChanges, moveFamily, ROLE_FAMILY_CHOICES, selectionChanges, setFamilyChosen } from "../policyDraft";
import { Button } from "../ui";
import SearchPanel from "./SearchPanel";
import EmployersPanel from "./EmployersPanel";

interface SettingsViewProps {
  profile: string;
  /**
   * Which half to render.
   *
   * `profile` is about the person: their details as USER.md records them, their
   * mailbox consent, whether they want a digest, and whether their own record is
   * complete enough to write from.
   *
   * `install` is about the machine: the SEEK session, the applying limits, where
   * judgement comes from, the API key. One of each per host, shared by everybody
   * with an account.
   */
  section: "profile" | "install" | "ai";
  /**
   * Whether this account administers the installation.
   *
   * Four of the cards below are not per-account settings at all: the SEEK
   * session, the applying policy, where judgement comes from, and the API key
   * are properties of the machine, shared by everybody on it. Showing them to
   * somebody who was handed an account is both confusing and wrong — they are
   * install controls wearing the same clothes as "your email address".
   */
  isAdmin: boolean;
}

interface ModeChoice {
  id: ModelAccess;
  title: string;
  detail: string;
}

/**
 * The two routes judgement can arrive by, described in terms of what changes.
 *
 * Written to say what each one can and cannot do unattended, because that is the
 * only difference and the word "key" invites the assumption that it is the thing
 * making the system work.
 */
const MODE_CHOICES: ModeChoice[] = [
  {
    id: "claude-code",
    title: "Claude Code (no key)",
    detail:
      "Scoring and letters come from a Claude Code session. Nightly runs do everything else on their own and wait for a model where they need one.",
  },
  {
    id: "api-key",
    title: "API key",
    detail:
      "The same, plus this machine can sort mailbox replies on its own. That is the only thing the key is used for.",
  },
];

function Card({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      {subtitle && <p className="mt-1 max-w-3xl text-sm text-slate-500">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** One editable Operator Profile bullet. */
function EntryRow({
  entry,
  busy,
  onSave,
}: {
  entry: OperatorEntry;
  busy: boolean;
  onSave: (label: string, value: string) => Promise<void>;
}): JSX.Element {
  const [value, setValue] = useState(entry.value);
  const [error, setError] = useState<string | null>(null);
  const dirty = value !== entry.value;

  // A save elsewhere on the page re-reads the file, and an untouched field must
  // follow it. A field being edited must not — overwriting somebody mid-sentence
  // is worse than briefly showing a stale value.
  useEffect(() => {
    if (!dirty) setValue(entry.value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.value]);

  const unfilled = /\[[A-Z][A-Z0-9_]*\]/.test(entry.value);

  const submit = async (): Promise<void> => {
    setError(null);
    try {
      await onSave(entry.label, value);
    } catch (err) {
      setError(err instanceof Error ? err.message : "save_failed");
    }
  };

  return (
    <div className="border-b border-slate-100 py-3 last:border-0">
      <div className="flex flex-wrap items-baseline gap-2">
        <label className="text-sm font-medium text-slate-700" htmlFor={`entry-${entry.line}`}>
          {entry.label}
        </label>
        {unfilled && (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900">
            not filled in
          </span>
        )}
      </div>
      <div className="mt-1 flex flex-wrap gap-2">
        <input
          id={`entry-${entry.line}`}
          type="text"
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:opacity-60"
        />
        <button
          type="button"
          disabled={busy || !dirty}
          onClick={() => void submit()}
          className="rounded-md bg-slate-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-40"
        >
          Save
        </button>
      </div>
      {entry.continuations.length > 0 && (
        // Read-only, and labelled as to why. See the header.
        <div className="mt-1.5 rounded-md bg-slate-50 px-2 py-1.5">
          <p className="text-xs font-semibold text-slate-700">
            Notes on this answer — shown when a form asks, never edited here
          </p>
          {entry.continuations.map((note, i) => (
            <p key={i} className="mt-0.5 text-xs text-slate-600">
              {note}
            </p>
          ))}
        </div>
      )}
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
    </div>
  );
}

/** Named pacing presets. Each writes explicit numbers, and the numbers are shown. */
const PRESETS: Array<{ id: string; label: string; detail: string; values: PolicyPatch }> = [
  {
    id: "cautious",
    label: "Cautious",
    detail: "2 a day, only strong matches, long gaps between them.",
    values: {
      dailyCap: 2,
      minScore: 80,
      maxFormReadsPerRun: 8,
      betweenApplicationsSeconds: { min: 600, max: 2400 },
    },
  },
  {
    id: "steady",
    label: "Steady",
    detail: "5 a day at 70+. The shipped default.",
    values: {
      dailyCap: 5,
      minScore: 70,
      maxFormReadsPerRun: 15,
      betweenApplicationsSeconds: { min: 240, max: 1500 },
    },
  },
  {
    id: "pushing",
    label: "Pushing it",
    detail: "10 a day at 65+. More forms read, shorter gaps.",
    values: {
      dailyCap: 10,
      minScore: 65,
      maxFormReadsPerRun: 30,
      betweenApplicationsSeconds: { min: 180, max: 900 },
    },
  },
];

function NumberField({
  label,
  hint,
  value,
  min,
  max,
  busy,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  busy: boolean;
  onChange: (next: number) => void;
}): JSX.Element {
  return (
    <div>
      <label className="text-sm font-medium text-slate-700">
        {label}
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          disabled={busy}
          onChange={(e) => onChange(Number(e.target.value))}
          className="ml-2 w-24 rounded-md border border-slate-300 px-2 py-1 text-sm tabular-nums focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:opacity-60"
        />
      </label>
      <p className="mt-0.5 max-w-2xl text-xs text-slate-500">{hint}</p>
    </div>
  );
}

/**
 * Connecting a mailbox, and being plain about what is and is not true.
 *
 * Three states this has to tell apart, and collapsing any two of them would be
 * the failure the rest of this design is built to avoid:
 *
 *   - **this host cannot do it at all** (no OAuth client configured)
 *   - **Google has not been asked** (no connection)
 *   - **Google was asked and this system is still not permitted** (no consent)
 *
 * The third is the interesting one. A connected mailbox that is not being read
 * looks identical to a working one unless the page says otherwise, and a person
 * who revoked their consent and still sees "connected" has been told something
 * false about their own mail.
 */
function GmailPanel(): JSX.Element {
  const [state, setState] = useState<GmailSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setState(await fetchGmail());
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "could not be read");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (state === null) {
    return <p className="text-sm text-slate-500">{problem ?? "Checking..."}</p>;
  }

  if (!state.configured) {
    return (
      <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
        This machine has no Google connection set up, so no mailbox can be connected here yet.
        Whoever runs it needs to add an OAuth client. Nothing is wrong with your account.
      </p>
    );
  }

  const connect = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const { url } = await startGmailConnect();
      // Same tab. A popup would be blocked as often as not, and this is a
      // one-way trip to Google that comes back to a page saying to close it.
      window.location.href = url;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "could not start");
      setBusy(false);
    }
  };

  const disconnect = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await disconnectGmail();
      setNote(res.detail);
      await load();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "could not disconnect");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {state.connected ? (
        <p className="text-sm text-slate-700">
          Connected to <strong>{state.address || "an address Google did not name"}</strong>
          {state.connected_at !== null && (
            <span className="text-slate-500"> since {state.connected_at.slice(0, 10)}</span>
          )}
          .
        </p>
      ) : (
        <p className="text-sm text-slate-700">No mailbox is connected, so none is being read.</p>
      )}

      {/* Connected and not permitted is a real state and the one worth naming. */}
      {state.connected && !state.consent && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Connected, and <strong>not being read</strong>. You have not agreed to your application
          mail being read, or you withdrew it. Nothing is read until you do.
        </p>
      )}
      {!state.connected && state.consent && (
        <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
          You have agreed to your application mail being read, and there is no mailbox connected
          to read. Connecting one is the remaining step.
        </p>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          disabled={busy}
          onClick={() => void connect()}
        >
          {state.connected ? "Reconnect" : "Connect Gmail"}
        </button>
        {state.connected && (
          <button
            type="button"
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 disabled:opacity-50"
            disabled={busy}
            onClick={() => void disconnect()}
          >
            Disconnect
          </button>
        )}
      </div>

      {problem !== null && <p className="text-sm text-rose-700">{problem}</p>}
      {note !== null && <p className="text-sm text-slate-600">{note}</p>}

      <p className="text-xs text-slate-500">
        Seeker asks Google for read-only access to Gmail and nothing else. It cannot send, delete
        or change anything. You can withdraw it here, and separately remove Seeker from your
        Google account's connected apps, which is what actually revokes the access.
      </p>
    </div>
  );
}

/**
 * The mailbox digest opt-in.
 *
 * Its own component and its own request, because it is the only thing on this
 * page that is about the person signed in rather than about the profile in the
 * URL. Everything else here edits `profiles/<slug>/` or `config/`; this edits
 * the account.
 *
 * What it deliberately does not offer is any way to act on a signal. A digest
 * carries the employer's own sentence and a link to the dashboard, and the
 * decision about what a message means stays where the full message is.
 */
function NotificationsPanel(): JSX.Element {
  const [state, setState] = useState<NotifySettings | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    void fetchNotifications()
      .then((next) => {
        if (!live) return;
        setState(next);
        setEmail(next.email ?? "");
      })
      .catch((err: unknown) => {
        if (live) setProblem(err instanceof Error ? err.message : "could not be read");
      });
    return () => {
      live = false;
    };
  }, []);

  const commit = async (signals: boolean, address: string): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaved(false);
    try {
      const next = await saveNotifications(signals, address);
      setState(next);
      setEmail(next.email ?? "");
      setSaved(true);
    } catch (err: unknown) {
      setProblem(err instanceof Error ? err.message : "could not be saved");
    } finally {
      setBusy(false);
    }
  };

  if (state === null) {
    return <p className="text-sm text-slate-500">{problem ?? "Reading your preferences..."}</p>;
  }

  return (
    <div className="space-y-4">
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-1 h-4 w-4"
          checked={state.signals}
          disabled={busy}
          onChange={(e) => void commit(e.target.checked, email)}
        />
        <span className="text-sm text-slate-700">
          Email me at 6pm each day.
          <span className="mt-1 block text-slate-500">
            What needs you today, what is in your diary or closing tomorrow, and the replies that
            came in, quoting what each employer actually wrote. One email a day, even when nothing
            is waiting. It never changes a status — that stays a decision you make beside the full
            message.
          </span>
        </span>
      </label>

      <div>
        <label className="block text-sm font-medium text-slate-700" htmlFor="digest-email">
          Send it to
        </label>
        <div className="mt-1 flex gap-2">
          <input
            id="digest-email"
            type="email"
            className="w-full max-w-sm rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            placeholder="you@example.com"
            value={email}
            disabled={busy}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button
            type="button"
            className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            disabled={busy}
            onClick={() => void commit(state.signals, email)}
          >
            Save
          </button>
        </div>
      </div>

      {problem !== null && <p className="text-sm text-rose-700">{problem}</p>}
      {saved && problem === null && <p className="text-sm text-emerald-700">Saved.</p>}

      {/* Whether this host can actually send, said out loud. An opt-in that
          silently does nothing is worse than one that says it is waiting. */}
      {state.signals && !state.transport_configured && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          This machine cannot send email yet, so nothing will arrive. Your preference is saved
          and will start working once whoever runs this installation sets email up.
        </p>
      )}
      {state.last_notified !== null && (
        <p className="text-xs text-slate-500">
          Last digest covered replies up to {state.last_notified}.
        </p>
      )}
    </div>
  );
}

export default function SettingsView({
  profile,
  isAdmin,
  section,
}: SettingsViewProps): JSX.Element {
  const [data, setData] = useState<SettingsViewData | null>(null);
  const [health, setHealth] = useState<ProfileHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [draft, setDraft] = useState<PolicySettings | null>(null);
  const [confirmText, setConfirmText] = useState("");
  // Closed until asked for, on every state. An unconsented profile gets a card
  // that says what is missing and a button that opens the text, rather than the
  // whole paragraph unrolled on a settings page somebody opened to change a
  // daily cap.
  const [showConsent, setShowConsent] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  // Whether this machine can authorise an unattended application at all.
  // Undefined until asked; absent means no, which is the direction that
  // reports a limit rather than hiding one.
  const [canAuthorise, setCanAuthorise] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void fetchSession()
      .then((s) => {
        if (live) setCanAuthorise(s.service_token_configured);
      })
      // Swallowed deliberately: failing to learn this must not break the
      // settings page. It stays undefined, and the notice below is not drawn.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const [keyInput, setKeyInput] = useState("");
  const [keyStatus, setKeyStatus] = useState<KeyStatus | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [judgement, setJudgement] = useState<Judgement | null>(null);

  // The SEEK sign-in, which runs on the server and takes as long as an email
  // takes to arrive. Polled rather than awaited: the request answers 202 and
  // the page has to keep saying something in the meantime, or it looks stuck.
  const [connecting, setConnecting] = useState(false);
  const [connectNote, setConnectNote] = useState<string | null>(null);
  // Null until asked. Undefined-as-unknown rather than defaulting to "fine",
  // so a failed read draws nothing rather than drawing a working button.
  const [seekBlocked, setSeekBlocked] = useState<string | null | undefined>(undefined);

  // Poll while it runs, then reload and let the session state say what happened.
  //
  // The run's exit code is deliberately not the answer. `seek-session.ts` exits
  // cleanly when it signs in but no token survives into the saved state, and
  // treats that as a failure that leaves any existing session untouched -- so
  // the only thing that proves a sign-in worked is a session with a token in it,
  // which is exactly what this card already renders.
  // Asked once, up front. The polling effect below only runs while a sign-in is
  // in flight, which is exactly when it is too late for this to be useful.
  useEffect(() => {
    let live = true;
    void seekConnectState(profile)
      .then((state) => {
        if (live) setSeekBlocked(state.blocked ?? null);
      })
      .catch(() => {
        // Left unknown. The card then says nothing either way rather than
        // asserting the button works.
      });
    return () => {
      live = false;
    };
  }, [profile]);

  useEffect(() => {
    if (!connecting) return;
    let live = true;
    const timer = window.setInterval(() => {
      void seekConnectState(profile)
        .then((state) => {
          if (!live || state.running) return;
          window.clearInterval(timer);
          setConnecting(false);
          setConnectNote("Finished. The state above says whether it worked.");
          void load();
        })
        .catch(() => {
          // A failed poll is not a failed sign-in. Left running; the next tick
          // tries again, and the state above is the authority either way.
        });
    }, 5000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [connecting, profile]);

  const [token, setToken] = useState("");
  const [sotSections, setSotSections] = useState<SotSections | null>(null);
  const [eduInput, setEduInput] = useState("");
  const [skillsInput, setSkillsInput] = useState("");
  const [summaryInput, setSummaryInput] = useState("");
  const [contactInput, setContactInput] = useState("");
  const [contactSaved, setContactSaved] = useState(false);
  const [eduSaved, setEduSaved] = useState(false);
  const [skillsSaved, setSkillsSaved] = useState(false);
  const [summarySaved, setSummarySaved] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const settings = await fetchSettings(profile);
      setData(settings);
      setDraft(settings.policy);
      setKeyStatus(settings.key);
      setJudgement(settings.judgement);
      fetchSotSections(profile).then((s) => {
        setSotSections(s);
        setEduInput(s.education);
        setSkillsInput(s.skills);
        setSummaryInput(s.resumeSummary);
        setContactInput(s.resumeContactLine);
      }).catch(() => null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "fetch_failed");
    } finally {
      setLoading(false);
    }
    // The readiness sweep is slower and independent — a failure there must not
    // take the settings form down with it.
    fetchProfileHealth(profile).then(setHealth).catch(() => setHealth(null));
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveEducation = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await saveSotSection(profile, "education", eduInput);
      setSotSections(res);
      setEduInput(res.education);
      setEduSaved(true);
      setTimeout(() => setEduSaved(false), 2500);
      fetchProfileHealth(profile).then(setHealth).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const saveSkills = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await saveSotSection(profile, "skills", skillsInput);
      setSotSections(res);
      setSkillsInput(res.skills);
      setSkillsSaved(true);
      setTimeout(() => setSkillsSaved(false), 2500);
      fetchProfileHealth(profile).then(setHealth).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const saveSummary = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await saveSotSection(profile, "resumeSummary", summaryInput);
      setSotSections(res);
      setSummaryInput(res.resumeSummary);
      setSummarySaved(true);
      setTimeout(() => setSummarySaved(false), 2500);
      fetchProfileHealth(profile).then(setHealth).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const saveContactLine = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await saveSotSection(profile, "resumeContactLine", contactInput);
      setSotSections(res);
      setContactInput(res.resumeContactLine);
      setContactSaved(true);
      setTimeout(() => setContactSaved(false), 2500);
      fetchProfileHealth(profile).then(setHealth).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const saveEntry = async (label: string, value: string): Promise<void> => {
    setBusy(true);
    try {
      const result = await saveOperatorEntry(profile, label, value);
      setData((prev) => (prev === null ? prev : { ...prev, entries: result.entries }));
      // Re-run readiness: filling a field can clear a blocker, and a page that
      // still showed it would train the reader to ignore the section.
      fetchProfileHealth(profile).then(setHealth).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  /**
   * Send one change to the standing policy.
   *
   * `consent` is a verb here and a record in `PolicySettings`, which is why the
   * field is omitted from the spread rather than widened -- "grant" is an
   * instruction to the server, not a value the client may write. The server
   * sets `granted_at` and the digest itself; a client that could post them
   * could post an agreement to wording nobody displayed.
   */
  const applyPolicy = async (patch: PolicyPatch): Promise<void> => {
    setBusy(true);
    setPolicyError(null);
    try {
      const next = await savePolicy(profile, patch);
      setDraft(next);
      setData((prev) => (prev === null ? prev : { ...prev, policy: next }));
      setConfirmText("");
    } catch (err) {
      setPolicyError(err instanceof Error ? err.message : "save_failed");
    } finally {
      setBusy(false);
    }
  };

  if (loading && data === null) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center text-slate-500">
        Reading your details…
      </div>
    );
  }
  if (data === null || draft === null) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        Couldn’t read your settings ({error ?? "unknown"}).
      </div>
    );
  }

  // Consent is on file when there is a record and it has not been withdrawn --
  // the same rule as `mayAutoApply` on both servers. Written out rather than
  // reading `draft.applying`, which also requires `enabled` and would collapse
  // "not agreed" into "agreed but switched off".
  const consentOnFile = draft.consent !== null && draft.consent.withdrawn_at === undefined;
  // The early-career fields that changed since the last save, and whether they
  // can be saved. See policyDraft.ts.
  const earlyCareer = earlyCareerChanges(data.policy, draft);
  // The fields that choose which roles are sent, likewise.
  const selection = selectionChanges(data.policy, draft);
  const policyProblem = earlyCareer.problem ?? selection.problem;
  // The chosen families in their saved order, then the rest. A name in the
  // saved list that this page does not know is kept and shown by its id, so a
  // hand-edited list does not lose an entry the first time somebody reorders it.
  const chosenFamilies = (draft.onlyFamilies ?? []).map(
    (id) => ROLE_FAMILY_CHOICES.find((f) => f.id === id) ?? { id, label: id, detail: "" },
  );
  const otherFamilies = ROLE_FAMILY_CHOICES.filter((f) => !(draft.onlyFamilies ?? []).includes(f.id));
  const agreedOn = draft.consent === null ? "" : draft.consent.granted_at.slice(0, 10);
  const withdrawnOn =
    draft.consent?.withdrawn_at === undefined ? null : draft.consent.withdrawn_at.slice(0, 10);

  const seek = data.seek;
  const unfilled = data.entries.filter((e) => /\[[A-Z][A-Z0-9_]*\]/.test(e.value));

  // One component, two screens.
  //
  // The division is not "advanced" and "basic". It is whose the setting is: a
  // Profile card states a fact about the person reading it, and a Settings card
  // states how this machine behaves for everybody on it. Mixing the two is what
  // let somebody handed an account read the daily application cap as theirs to
  // reason about, when it belongs to whoever runs the install.
  //
  // Splitting the file instead would mean two copies of the loader, the busy
  // flag and the error handling, and the next card added would land in one of
  // them arbitrarily. The prop keeps one answer to "where does a new card go".
  // Which of the three pages is asking.
  //
  // Every card used to be gated on `mine`, so `#/settings` rendered a notice
  // and nothing else — the page was empty for its whole life while the things
  // it is named for sat on the profile page. The split is now by whose setting
  // it is: the person's own details and searches on Profile, the machine's
  // behaviour on Settings, and everything about the model on AI.
  const mine = section === "profile";
  const inst = section === "install";
  const ai = section === "ai";

  return (
    <div className="flex flex-col gap-4">
      {/* --------------------------------------------------------- who can edit */}

      {inst && data.token_required && !hasAdminToken() && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="text-sm font-semibold text-amber-900">This installation asks for a token</h2>
          <p className="mt-1 max-w-3xl text-sm text-amber-900">
            This installation asks for an extra passphrase before settings can be changed.
            Whoever runs it has it. What you type is kept for this tab only and saved nowhere.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Token"
              className="w-64 rounded-md border border-amber-300 px-2 py-1.5 text-sm"
            />
            <button
              type="button"
              onClick={() => setAdminToken(token)}
              className="rounded-md bg-amber-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-900"
            >
              Use it
            </button>
          </div>
        </section>
      )}

      {inst && !data.token_required && (
        // Stated once, plainly, and not styled as an emergency.
        //
        // This used to read "anyone who can reach this dashboard can change
        // these settings — it has no login", which stopped being true the day
        // the server grew accounts and was still on screen a week later. A
        // security notice that is out of date is worse than none: it teaches
        // people to disbelieve the accurate ones.
        //
        // What is actually true now is narrower and still worth saying. Reaching
        // this page requires an account, so the exposure is to the people who
        // have one — and `SEEKER_ADMIN_TOKEN`, when set, is a second lock on
        // these four mutations specifically rather than the only one.
        <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
          The settings on this page that belong to the whole machine — the shared key, and how it
          gets its judgement — can only be changed by an administrator. The ones about your own
          job search are yours, and changing them affects nobody else.
        </p>
      )}

      {/* -------------------------------------------------------- your resume */}

      {/* Above the fields rather than below them, because it is the thing that
          fills them in. Somebody arriving with a resume in hand should not have
          to scroll past twenty empty bullets to find the panel that offers to
          save them the typing. */}
      {mine && (
        <ResumeUploadPanel profile={profile} canDraft={data.key?.present === true} />
      )}

      {/* ------------------------------------------------------- your details */}

      {mine && (
      <Card
        title="Your information"
        subtitle={
          `Saved straight into your profile, which is the one place these facts ` +
          `live. Everything Seeker writes about you — resumes, letters, application forms — is ` +
          `built from this file, so there is deliberately no second copy to fall out of step.`
        }
      >
        {unfilled.length > 0 && (
          <p className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {unfilled.length} field{unfilled.length === 1 ? " is" : "s are"} still a placeholder.
            An application that needs one is paused rather than sent with a guess — which is the
            intended behaviour, and it is why these are worth filling.
          </p>
        )}
        {data.entries.length === 0 ? (
          <p className="text-sm text-slate-500">
            Your details have not been set up yet, so there is nothing to fill in here. The{" "}
            <a href={hrefFor({ name: "setup", profile })} className="font-medium underline hover:no-underline">
              Setup
            </a>{" "}
            page walks through what to do first.
          </p>
        ) : (
          <div>
            {data.entries.map((entry) => (
              <EntryRow key={entry.line} entry={entry} busy={busy} onSave={saveEntry} />
            ))}
          </div>
        )}
        <p className="mt-3 text-xs text-slate-500">
          To unset something, put it in square brackets — for example{" "}
          <code>[WORK_RIGHTS]</code>. Leaving a box empty would read as an answer of "nothing",
          and an application form would be filled in with it.
        </p>
      </Card>
      )}

      {mine && (
      <Card
        title="Education & Qualifications"
        subtitle="Copied into the EDUCATION section of every generated resume. Write degrees, institutions, years, and results."
      >
        <div className="flex flex-col gap-3">
          <textarea
            rows={4}
            value={eduInput}
            onChange={(e) => setEduInput(e.target.value)}
            placeholder="- Bachelor of Science (Computer Science), University of Sydney, 2021–2024"
            disabled={busy}
            className="w-full rounded-md border border-slate-300 p-2.5 font-mono text-sm leading-relaxed text-slate-800 placeholder:text-slate-500 focus:border-slate-800"
          />
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveEducation()}
              className="rounded-md bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
            >
              Save Education
            </button>
            {eduSaved && <span className="text-xs font-medium text-emerald-600">Saved!</span>}
          </div>
        </div>
      </Card>
      )}

      {mine && (
      <Card
        title="Core Skills & Tags"
        subtitle="Your own list, for your own reference. The SKILLS section of a resume is built from the tags on each entry below, not from this — so changing this does not change a document."
      >
        <div className="flex flex-col gap-3">
          <textarea
            rows={3}
            value={skillsInput}
            onChange={(e) => setSkillsInput(e.target.value)}
            placeholder="python, typescript, react, sql, postgresql, node.js, aws, docker"
            disabled={busy}
            className="w-full rounded-md border border-slate-300 p-2.5 font-mono text-sm leading-relaxed text-slate-800 placeholder:text-slate-500 focus:border-slate-800"
          />
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveSkills()}
              className="rounded-md bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
            >
              Save Skills & Tags
            </button>
            {skillsSaved && <span className="text-xs font-medium text-emerald-600">Saved!</span>}
          </div>
        </div>
      </Card>
      )}

      {mine && (
      <Card
        title="The contact line on your resume"
        subtitle="Line 3 of every resume and every variant, printed exactly as you type it. Until this is filled in, one is assembled from your details above — which is this pipeline making a formatting choice on your behalf."
      >
        <div className="flex flex-col gap-3">
          <input
            type="text"
            value={contactInput}
            onChange={(e) => setContactInput(e.target.value)}
            placeholder="Your Name | you@example.com | 04XX XXX XXX | Sydney, NSW"
            disabled={busy}
            className="w-full rounded-md border border-slate-300 p-2.5 font-mono text-sm text-slate-800 placeholder:text-slate-500 focus:border-slate-800"
          />
          {/* Said here because this is a verbatim path: whatever is in the box
              is what an employer reads. A bracketed token left in one is a
              blocker on the Setup page and prints on the PDF regardless. */}
          {/\[[A-Z][A-Z0-9_]*\]/.test(contactInput) && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
              This still has a placeholder in it. It is printed on the resume word for word, so
              fill it in or take that part out.
            </p>
          )}
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveContactLine()}
              className="rounded-md bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
            >
              Save contact line
            </button>
            {contactSaved && <span className="text-xs font-medium text-emerald-600">Saved!</span>}
          </div>
        </div>
      </Card>
      )}

      {mine && (
      <Card
        title="Professional Summary"
        subtitle="Optional short summary statement for the top of tailored resumes."
      >
        <div className="flex flex-col gap-3">
          <textarea
            rows={3}
            value={summaryInput}
            onChange={(e) => setSummaryInput(e.target.value)}
            placeholder="Software engineer with experience building web applications and APIs in TypeScript and Python."
            disabled={busy}
            className="w-full rounded-md border border-slate-300 p-2.5 text-sm leading-relaxed text-slate-800 placeholder:text-slate-500 focus:border-slate-800"
          />
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveSummary()}
              className="rounded-md bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
            >
              Save Summary
            </button>
            {summarySaved && <span className="text-xs font-medium text-emerald-600">Saved!</span>}
          </div>
        </div>
      </Card>
      )}

      {/* ===================================================================
          The machine's settings, as opposed to the person's.

          This whole block was gated on `isAdmin`, which made `#/settings` an
          empty page for everybody who is not one — a notice and nothing else,
          for the entire life of the page. The reasoning was that a daily cap is
          the installation's business rather than theirs.

          Two of these are not. **The applying policy is keyed per profile**:
          it is that person's own standing instruction, the server accepts their
          edit, and it is off until they turn it on. Hiding it meant a friend
          could never switch applying on at all, which is the one thing this
          system asks them to do deliberately. And the SEEK session decides
          whether anything of theirs can be sent, so they need to see it even
          though it belongs to the machine.

          What genuinely is install-wide — where judgement comes from, the API
          key — stays behind `isAdmin` inside. That is still presentation only;
          the server decides what may be changed, and hiding a control has never
          been a permission.
          =================================================================== */}
      {inst && (
        <>
          {/* The SEEK session is per profile (sync/<slug>/seek-session.json) and is
              this person's own to see. Until 29 August 2026 it sat under a heading
              that said only administrators see it, which a non-admin read while
              looking at it. */}
          <div className="pt-2">
            <h2 className="text-sm font-semibold text-slate-700">
              Your SEEK sign-in
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Yours alone. It is what lets applications be sent on SEEK under your name.
            </p>
          </div>

      {/* -------------------------------------------------------- SEEK session */}

      <Card
        title="SEEK connection"
        subtitle="Whether the saved SEEK sign-in still works."
      >
        {/* The consequence first, in one line.

            Every state here used to open with a paragraph about sessions and
            tokens. What somebody needs to know is whether applications can be
            sent, and the button that changes it — the rest is available below
            for the day it matters. */}
        {!seek.exists ? (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            Not signed in to SEEK, so applications there cannot be sent for you.
          </p>
        ) : seek.expired === true ? (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            <strong className="font-semibold">The access token expired</strong>{" "}
            {new Date(seek.token_expires_at ?? "").toLocaleString()}. This does not log you out —
            the cookies still draw a signed-in page, so the apply form loads with no fields at all
            and a run reports success having read nothing. Sign in again.
          </p>
        ) : seek.expired === false ? (
          <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
            Signed in. The access token is good until{" "}
            {new Date(seek.token_expires_at ?? "").toLocaleString()}.
          </p>
        ) : (
          <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
            A session is saved{seek.age_hours === null ? "" : `, written ${Math.round(seek.age_hours)}h ago`},
            but no expiry could be read from it. That is “cannot tell”, not “expired”.
          </p>
        )}
        {/* What this actually does, before the button that does it.
            It used to print `npm run apply -- --profile <slug> --seek-login` to
            somebody who had signed up through a web form on a website. The
            mechanism behind that command has been passwordless and automatic
            for weeks -- SEEK emails a code and Seeker reads it out of the
            mailbox -- and none of that was ever on screen. */}
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
          {/* Folded away rather than deleted. It answers a real question — how
              can it sign in with no password — and it is the wrong thing to
              read first, three paragraphs deep, before finding the button. */}
          <details>
            <summary className="cursor-pointer text-sm font-medium text-slate-700">
              How signing in works, and what it lets this machine do
            </summary>
          <p className="mt-2 text-sm text-slate-700">
            <strong className="font-semibold">SEEK has no password.</strong> It emails you a
            six-digit code instead. Seeker asks SEEK for one, reads it out of your application
            mailbox, and finishes signing in — you do not have to be here.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-slate-600">
            <li>
              It needs your mailbox connected, because that is where the code arrives. Nothing
              else in the message is used and nothing is sent from your address.
            </li>
            <li>
              Only a code that arrives <em>after</em> Seeker asks for one is ever used. A code
              somebody else triggered is ignored rather than typed in.
            </li>
            <li>
              <strong className="font-semibold">Once signed in, treat it like a password.</strong>{" "}
              The saved session means this machine can read SEEK as you, and — if you switch
              applying on — apply as you. It expires and has to be renewed.
            </li>
          </ul>
          </details>
          {/* Inside the app, the machine that can sign in is this one, and the
              button does it here. Telling somebody already sitting in the app
              to go and get the app was the defect this branch closes. */}
          {seekBlocked != null && desktopBridge() !== null && (
            <div className="mt-3 rounded-md border border-brand-200 bg-brand-50 px-3 py-2 text-xs leading-relaxed text-slate-800">
              <p>
                <strong className="font-semibold">This app can sign in for you.</strong> A SEEK
                window opens on this computer; sign in there as you normally would, and the
                session is saved to the website for the nightly run to use.
              </p>
              <button
                type="button"
                disabled={connecting}
                onClick={() => {
                  const bridge = desktopBridge();
                  if (bridge === null) return;
                  setConnecting(true);
                  setConnectNote("A SEEK window is opening on this computer…");
                  bridge
                    .connectSeek()
                    .then((result) => {
                      setConnectNote(
                        result.ok
                          ? "Signed in. Reload this page to see the new session."
                          : result.detail ?? "That did not finish.",
                      );
                    })
                    .catch((err: unknown) =>
                      setConnectNote(err instanceof Error ? err.message : "could not start"),
                    )
                    .finally(() => setConnecting(false));
                }}
                className="mt-2 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {seek.exists ? "Sign in to SEEK again from this app" : "Sign in to SEEK from this app"}
              </button>
              {connectNote !== null && <p className="mt-2 text-slate-600">{connectNote}</p>}
            </div>
          )}
          {seekBlocked != null && desktopBridge() === null && (
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
              <p>
                <strong className="font-semibold">Not from this website.</strong> {seekBlocked}
              </p>
              {/* A message that names the answer has to reach it. Saying "the app
                  does it" and leaving somebody to find the app is the same defect
                  as telling them to run a command. */}
              <a
                href={hrefFor({ name: "download", profile })}
                className="mt-2 inline-block font-medium underline hover:no-underline"
              >
                Get the app
              </a>
            </div>
          )}
          <div className={`mt-3 flex flex-wrap items-center gap-3 ${seekBlocked != null && desktopBridge() !== null ? "hidden" : ""}`}>
            <button
              type="button"
              disabled={connecting || seekBlocked != null}
              onClick={async () => {
                if (
                  !(await confirmDialog({
                    title: "Sign in to SEEK?",
                    body:
                      "Seeker will ask SEEK to email you a code, read that code from your " +
                      "application mailbox, and complete the sign-in. The saved session lets " +
                      "this machine act as you on SEEK until it expires.",
                    confirmLabel: "Sign in to SEEK",
                  }))
                ) {
                  return;
                }
                setConnecting(true);
                setConnectNote("Asking SEEK for a code and waiting for the email…");
                connectSeek(profile)
                  .catch((err: unknown) =>
                    setConnectNote(err instanceof Error ? err.message : "could not start"),
                  );
              }}
              className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {seek.exists ? "Sign in to SEEK again" : "Set up SEEK sign-in"}
            </button>
            {connectNote !== null && <span className="text-xs text-slate-600">{connectNote}</span>}
          </div>
        </div>

        {/* Kept, and demoted. Somebody with a checkout still wants it, and
            deleting the command would make this page less useful to the one
            person who can read the logs when it goes wrong. */}
        <details className="mt-3">
          <summary className="cursor-pointer text-xs text-slate-500 hover:text-slate-600">
            Doing it from a terminal instead
          </summary>
          <code className="mt-1 block rounded bg-slate-100 px-2 py-1 text-xs">
            {seek.login_command} --auto-code
          </code>
        </details>
      </Card>

      {/* ------------------------------------------------------------ applying */}

      <Card
        title="Applying"
        subtitle="Limits for unattended runs. Every setting here can only stop an application, never cause one."
      >
        {/*
          Two gates, and they check different things.

          The typed phrase proves the act was deliberate. It does not prove
          anybody was told what it does -- four words can be typed by somebody
          who read exactly those four words. So the wording comes first, is
          shown in full, and the agreement is recorded against its digest and
          the date. Only then is the box offered.

          Order matters on screen for the same reason it matters in
          `writePolicySettings`: agreeing to text you have not been shown is
          not agreement.
        */}
        <div
          className={`rounded-lg border p-3 ${
            draft.applying ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-slate-50"
          }`}
        >
          <p className="text-sm font-medium text-slate-900">
            {draft.applying
              ? "Unattended applications are ON."
              : "Unattended applications are off. Nothing is sent automatically."}
          </p>

          {/* The one state where the file and the effect disagree. It cannot be
              reached through this page -- withdrawing turns applying off in the
              same write -- but a policy file edited by hand can be in it, and a
              panel that rendered it as a plain "off" would be hiding the only
              thing worth saying about it. */}
          {draft.enabled && !draft.applying ? (
            <p className="mt-1 rounded-md bg-amber-50 p-2 text-sm text-amber-900">
              The policy file says this is on, but the agreement behind it is
              {draft.consent === null ? " missing" : " withdrawn"}. Nothing will be sent
              until somebody agrees again.
            </p>
          ) : null}

          {draft.applying ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void applyPolicy({ enabled: false })}
                className="mt-2 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                Turn off
              </button>
              <p className="mt-2 text-xs text-slate-500">
                Turning off stops applications and keeps your agreement on file, so you can
                turn it back on without reading it again.
              </p>
              {/* Shown while on as well. A grant writes a fresh record and
                  leaves `enabled` alone, and until 23 October 2026 this notice
                  was drawn only while off, so agreeing to new wording meant
                  turning applying off first, and nothing on the page said so. */}
              {draft.consent !== null && !draft.consent.current ? (
                <p className="mt-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900">
                  The wording has changed since you agreed on{" "}
                  <strong className="font-semibold">{agreedOn}</strong>.{" "}
                  <button
                    type="button"
                    onClick={() => setShowConsent(true)}
                    className="font-semibold underline"
                  >
                    Read what it says now
                  </button>{" "}
                  and agree again. Applying stays on while you do.
                </p>
              ) : null}
            </>
          ) : consentOnFile ? (
            <>
              <p className="mt-1 text-sm text-slate-600">
                You agreed to this on{" "}
                <strong className="font-semibold">{agreedOn}</strong>. To turn applying on,
                type <strong className="font-semibold">{data.enable_confirmation}</strong>.
              </p>
              {draft.consent !== null && !draft.consent.current ? (
                <p className="mt-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900">
                  The wording has changed since you agreed.{" "}
                  <button
                    type="button"
                    onClick={() => setShowConsent(true)}
                    className="font-semibold underline"
                  >
                    Read what it says now
                  </button>{" "}
                  and agree again if you still want this.
                </p>
              ) : null}
              {/* Amber, and a box of its own. This is the one control on the
                  page that causes rather than prevents, and it should not look
                  like the field beside it. */}
              <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
                <div className="text-sm font-medium text-amber-900">To switch applying on, type the phrase</div>
                <div className="mt-1 font-mono text-xs text-amber-800">{data.enable_confirmation}</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={confirmText}
                    disabled={busy}
                    onChange={(e) => setConfirmText(e.target.value)}
                    placeholder="type it here"
                    className="w-80 rounded-md border border-amber-300 bg-white px-2 py-1.5 text-sm"
                  />
                  <button
                    type="button"
                    disabled={busy || confirmText !== data.enable_confirmation}
                    onClick={() => void applyPolicy({ enabled: true, confirm: confirmText })}
                    className="rounded-md bg-amber-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-800 disabled:opacity-40"
                  >
                    Switch it on
                  </button>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-2">
                <button
                  type="button"
                  onClick={() => setShowConsent((v) => !v)}
                  className="text-xs font-medium text-slate-600 underline hover:text-slate-900"
                >
                  {showConsent ? "Hide what you agreed to" : "Read what you agreed to"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void applyPolicy({ consent: "withdraw" })}
                  className="text-xs font-medium text-red-700 underline hover:text-red-900 disabled:opacity-50"
                >
                  Withdraw my agreement
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-slate-600">
                {withdrawnOn === null
                  ? "Before this can be turned on, read what it means and agree to it."
                  : `You withdrew your agreement on ${withdrawnOn}. Read it again to turn this back on.`}
              </p>
              <button
                type="button"
                onClick={() => setShowConsent((v) => !v)}
                className="mt-2 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
              >
                {showConsent ? "Hide it" : "Read what it means"}
              </button>
            </>
          )}

          {/* The wording, from the server. Scrollable rather than truncated: a
              "read more" that hides the paragraph about SEEK's terms would be
              hiding the part somebody is worst served by not seeing. */}
          {showConsent ? (
            <div className="mt-3">
              <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-700">
                {data.apply_consent.text}
              </pre>
              {!consentOnFile || (draft.consent !== null && !draft.consent.current) ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void applyPolicy({ consent: "grant" }).then(() => setShowConsent(false));
                  }}
                  className="mt-2 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  I have read this and I agree
                </button>
              ) : null}
              <p className="mt-1 text-xs text-slate-500">
                Version {data.apply_consent.version}. Agreeing records which wording you agreed
                to and when. It does not turn applying on by itself.
              </p>
            </div>
          ) : null}
        </div>

        {/*
          The install cannot authorise an application, whatever this policy says.

          The autopilot posts each authorisation back to this server as the one
          principal allowed to act across profiles, and without that credential
          the post is refused -- which is the correct refusal and is invisible.
          A night spent reading every form and sending nothing looks exactly
          like a night when nothing cleared the bar, and until now the only
          place the difference existed was a line in a startup log.

          Drawn whether the policy is on or off, and it matters more when it is
          on: that is the state in which somebody believes it is working.
        */}
        {canAuthorise === false && !isAdmin && (
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Applying is unavailable on this server right now. Whoever runs it has been shown why on
            the Admin page; these limits are saved and take effect once it is fixed.
          </p>
        )}
        {canAuthorise === false && isAdmin && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-900">
              This machine cannot send applications yet, whatever these limits say.
            </p>
            <p className="mt-1 text-sm text-amber-800">
              Unattended runs have to check back with this server before anything goes to an
              employer, and the two are not introduced to each other on this install. Runs will
              keep reading job ads and scoring them; they will stop before sending, without
              saying so anywhere you can see. Whoever set this up can connect them — it is one
              shared secret, set the same on both halves.
            </p>
          </div>
        )}

        <div className="mt-4">
          <h3 className="text-sm font-semibold text-slate-800">How aggressive</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={busy}
                onClick={() => void applyPolicy(preset.values)}
                className="rounded-md border border-slate-300 bg-white px-3 py-2 text-left text-sm hover:bg-slate-50 disabled:opacity-50"
              >
                <span className="block font-medium text-slate-800">{preset.label}</span>
                <span className="block text-xs text-slate-500">{preset.detail}</span>
              </button>
            ))}
          </div>
          {/* The preset writes these and then they are shown. A slider whose
              effect you cannot read is a setting nobody can reason about later. */}
          <p className="mt-2 text-xs text-slate-500">
            A preset is a shortcut for the four numbers below, not a separate mode. Whatever you
            pick, the values it wrote are what you see.
          </p>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <NumberField
            label="Applications a day"
            hint="Counted from the submission ledger rather than from the run, so a crashed run cannot let the next one send a second batch."
            value={draft.dailyCap}
            min={0}
            max={100}
            busy={busy}
            onChange={(v) => setDraft({ ...draft, dailyCap: v })}
          />
          <NumberField
            label="Minimum score"
            hint="Higher than the tailoring threshold on purpose: 60 is worth writing a resume for, this is worth spending one of the day's slots on unread."
            value={draft.minScore}
            min={0}
            max={100}
            busy={busy}
            onChange={(v) => setDraft({ ...draft, minScore: v })}
          />
          <NumberField
            label="Forms read per run"
            hint="The cap that actually binds. A role skipped after its form was read still cost a full walk through somebody's apply wizard and consumed no daily slot."
            value={draft.maxFormReadsPerRun}
            min={1}
            max={200}
            busy={busy}
            onChange={(v) => setDraft({ ...draft, maxFormReadsPerRun: v })}
          />
          <NumberField
            label="Days before re-applying"
            hint="How long before the same employer and role may be applied to again."
            value={draft.duplicateCooldownDays}
            min={0}
            max={3650}
            busy={busy}
            onChange={(v) => setDraft({ ...draft, duplicateCooldownDays: v })}
          />
        </div>

        <div className="mt-4">
          <p className="text-sm font-medium text-slate-700">
            Pause between applications: {draft.betweenApplicationsSeconds.min}–
            {draft.betweenApplicationsSeconds.max} seconds
          </p>
          <p className="mt-0.5 max-w-2xl text-xs text-slate-500">
            Randomised inside the range rather than fixed. A fixed interval is a signature: five
            applications at exactly three-minute spacing is a pattern no person produces.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="number"
              min={0}
              max={86400}
              value={draft.betweenApplicationsSeconds.min}
              disabled={busy}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  betweenApplicationsSeconds: {
                    ...draft.betweenApplicationsSeconds,
                    min: Number(e.target.value),
                  },
                })
              }
              className="w-28 rounded-md border border-slate-300 px-2 py-1 text-sm tabular-nums"
            />
            <span className="text-slate-500">to</span>
            <input
              type="number"
              min={0}
              max={86400}
              value={draft.betweenApplicationsSeconds.max}
              disabled={busy}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  betweenApplicationsSeconds: {
                    ...draft.betweenApplicationsSeconds,
                    max: Number(e.target.value),
                  },
                })
              }
              className="w-28 rounded-md border border-slate-300 px-2 py-1 text-sm tabular-nums"
            />
          </div>
        </div>

        <div className="mt-4 border-t border-slate-100 pt-4">
          <label className="text-xs font-semibold text-slate-700">
            Authorized Job Boards
          </label>
          <p className="mt-0.5 text-xs text-slate-500">
            Select the boards where automatic applications are allowed to be sent.
          </p>
          <div className="mt-2 flex flex-col gap-2">
            {[
              { id: "seek", label: "SEEK (seek.com.au)" },
              { id: "workforce", label: "Workforce Australia (workforceaustralia.gov.au)" },
              { id: "employer", label: "Direct Employer ATS Boards" },
            ].map((b) => {
              const checked = draft.boards.includes(b.id);
              return (
                <label key={b.id} className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...draft.boards, b.id]
                        : draft.boards.filter((x) => x !== b.id);
                      setDraft({ ...draft, boards: next.length === 0 ? ["seek"] : next });
                    }}
                    className="rounded border-slate-300 text-slate-800 focus:ring-slate-800"
                  />
                  <span>{b.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        {/* A stop, like every field here. An ad that sets its own test (a word
            to include, a repository link in the letter field, selection
            criteria) gets the same form fill as every other ad from the
            autopilot, which is a rejection the employer has already announced. */}
        <div className="mt-4 border-t border-slate-100 pt-4">
          <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={draft.holdAdsWithInstructions === true}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, holdAdsWithInstructions: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 text-slate-800 focus:ring-slate-800"
            />
            <span>
              <span className="block font-medium">Hold ads that set their own application test</span>
              <span className="mt-0.5 block text-xs text-slate-500">
                When an ad says to include a particular word, put a link in the cover letter, or
                address selection criteria, the autopilot does not send it the same answers as every
                other ad. It skips the ad, names it in the run log, and leaves it on your board as a
                New Match for you to apply to by hand.
              </span>
            </span>
          </label>
        </div>

        {/* What the autopilot aims at. Every reply that moved forward was for a
            graduate, junior, trainee or recruiter role, and ads asking for 3+
            years went 0 for 15 (1 October 2026); these three are how a person
            says so without a hand edit of the policy file. Saved with the
            limits above, and only the ones that changed are sent -- see
            policyDraft.ts. */}
        <div className="mt-4 border-t border-slate-100 pt-4">
          <p className="text-xs font-semibold text-slate-700">
            Which roles come first
          </p>
          <label className="mt-2 flex cursor-pointer items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={draft.preferEarlyCareer === true}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, preferEarlyCareer: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 text-slate-800 focus:ring-slate-800"
            />
            <span>
              <span className="block font-medium">Consider graduate, junior and intern roles first</span>
              <span className="mt-0.5 block text-xs text-slate-500">
                Ordering only. Each run looks at early-career roles first, then ads placed by a
                recruitment agency, then the rest, so the roles that have replied get the day&apos;s
                applications first. Nothing is skipped because of this.
              </span>
            </span>
          </label>

          <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={draft.minScoreOtherLevels !== null && draft.minScoreOtherLevels !== undefined}
              disabled={busy}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  minScoreOtherLevels: e.target.checked
                    ? Math.min(100, (data.policy.minScoreOtherLevels ?? draft.minScore + 5))
                    : null,
                })
              }
              className="mt-0.5 rounded border-slate-300 text-slate-800 focus:ring-slate-800"
            />
            <span>
              <span className="block font-medium">Ask more of roles that are not early-career</span>
              <span className="mt-0.5 block text-xs text-slate-500">
                A mid-level or senior role is applied to only at this score or above. Early-career
                roles keep the minimum score. It has to be above the minimum score to change
                anything.
              </span>
            </span>
          </label>
          {draft.minScoreOtherLevels !== null && draft.minScoreOtherLevels !== undefined ? (
            <div className="ml-6 mt-2">
              <NumberField
                label="Minimum score for other levels"
                hint={`Above ${String(draft.minScore)}, the minimum score for every role.`}
                value={draft.minScoreOtherLevels}
                min={0}
                max={100}
                busy={busy}
                onChange={(v) => setDraft({ ...draft, minScoreOtherLevels: v })}
              />
            </div>
          ) : null}

          <div className="mt-3">
            <NumberField
              label="Years an ad may ask for beyond your record"
              hint="An ad asking for more experience than your record plus this many years is skipped before its form is read. 0 turns the check off."
              value={draft.maxYearsGateBeyondRecord}
              min={0}
              max={50}
              busy={busy}
              onChange={(v) => setDraft({ ...draft, maxYearsGateBeyondRecord: v })}
            />
          </div>
          {earlyCareer.problem !== null ? (
            <p className="mt-2 text-sm text-red-700">{earlyCareer.problem}</p>
          ) : null}
        </div>

        {/* Which roles are sent at all. Each of these only ever stops an
            application: a role left out here stays on the board for you to apply
            to by hand. The order of the fields is the order they are read, so a
            run that runs out of time has spent it on the first ones. */}
        <div className="mt-4 border-t border-slate-100 pt-4">
          <fieldset>
            <legend className="text-xs font-semibold text-slate-700">Which fields of work are sent</legend>
            <p className="mt-0.5 max-w-2xl text-xs text-slate-500">
              Tick the fields you want applications sent for. The first one listed is read first
              each run. Tick none to send every field.
            </p>
            {chosenFamilies.length > 0 ? (
              <ol className="mt-2 flex flex-col gap-1">
                {chosenFamilies.map((family, index) => (
                  <li key={family.id} className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked
                        disabled={busy}
                        onChange={() =>
                          setDraft({ ...draft, onlyFamilies: setFamilyChosen(draft.onlyFamilies ?? [], family.id, false) })
                        }
                        className="rounded border-slate-300 text-slate-800 focus:ring-slate-800"
                      />
                      <span className="tabular-nums text-slate-500">{index + 1}.</span>
                      <span className="font-medium">{family.label}</span>
                    </label>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy || index === 0}
                      aria-label={`Read ${family.label} earlier`}
                      onClick={() => setDraft({ ...draft, onlyFamilies: moveFamily(draft.onlyFamilies ?? [], family.id, -1) })}
                    >
                      Earlier
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy || index === chosenFamilies.length - 1}
                      aria-label={`Read ${family.label} later`}
                      onClick={() => setDraft({ ...draft, onlyFamilies: moveFamily(draft.onlyFamilies ?? [], family.id, 1) })}
                    >
                      Later
                    </Button>
                  </li>
                ))}
              </ol>
            ) : null}
            <div className="mt-2 flex flex-col gap-1">
              {otherFamilies.map((family) => (
                <label key={family.id} className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={false}
                    disabled={busy}
                    onChange={() =>
                      setDraft({ ...draft, onlyFamilies: setFamilyChosen(draft.onlyFamilies ?? [], family.id, true) })
                    }
                    className="mt-0.5 rounded border-slate-300 text-slate-800 focus:ring-slate-800"
                  />
                  <span>
                    <span className="font-medium">{family.label}</span>
                    <span className="ml-2 text-xs text-slate-500">{family.detail}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={draft.skipOtherDisciplines === true}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, skipOtherDisciplines: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 text-slate-800 focus:ring-slate-800"
            />
            <span>
              <span className="block font-medium">Skip roles in other professions</span>
              <span className="mt-0.5 block text-xs text-slate-500">
                A role whose title names another profession, such as accounting, nursing or civil
                engineering, is skipped unless the ad is clearly technical and does not ask for
                that degree. It stays on your board.
              </span>
            </span>
          </label>

          <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={draft.skipSalesTitles === true}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, skipSalesTitles: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 text-slate-800 focus:ring-slate-800"
            />
            <span>
              <span className="block font-medium">Skip sales roles</span>
              <span className="mt-0.5 block text-xs text-slate-500">
                A role whose title names sales, business development or account management gets
                no documents and is not sent. Customer service, sales operations and shop-floor
                sales assistant roles are not skipped. It stays on your board.
              </span>
            </span>
          </label>

          <div className="mt-3">
            <NumberField
              label="Days before another role at the same employer"
              hint="After an application to an employer, Seeker waits this many days before applying to another of its roles. It stops one agency being applied to ten times in a row. 0 turns it off."
              value={draft.employerCooldownDays}
              min={0}
              max={3650}
              busy={busy}
              onChange={(v) => setDraft({ ...draft, employerCooldownDays: v })}
            />
          </div>
          <div className="mt-3">
            <NumberField
              label="Days after an ad is first seen that it can still be sent"
              hint="An older ad gets no documents and is not sent, even if it is still open. It stays on your board. 0 turns it off."
              value={draft.maxDaysSinceFirstSeen}
              min={0}
              max={3650}
              busy={busy}
              onChange={(v) => setDraft({ ...draft, maxDaysSinceFirstSeen: v })}
            />
          </div>
          {selection.problem !== null ? (
            <p className="mt-2 text-sm text-red-700">{selection.problem}</p>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy || policyProblem !== null}
            onClick={() =>
              void applyPolicy({
                boards: draft.boards.length === 0 ? ["seek"] : draft.boards,
                dailyCap: draft.dailyCap,
                minScore: draft.minScore,
                maxFormReadsPerRun: draft.maxFormReadsPerRun,
                duplicateCooldownDays: draft.duplicateCooldownDays,
                betweenApplicationsSeconds: draft.betweenApplicationsSeconds,
                holdAdsWithInstructions: draft.holdAdsWithInstructions === true,
                ...earlyCareer.patch,
                ...selection.patch,
              })
            }
            className="rounded-md bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
          >
            Save these limits
          </button>
          <span className="text-xs text-slate-500">
            Active: {draft.boards.length === 0 ? "none" : draft.boards.join(", ")}
          </span>
        </div>
        {policyError && <p className="mt-2 text-sm text-red-700">{policyError}</p>}
      </Card>

      {/* ------------------------------------------- where judgement comes from */}

      {/* Genuinely one per machine: which route supplies judgement, and the key
          that route uses. Everyone on the install shares them, so this one stays
          where it was. */}
      {isAdmin && (
        <div className="pt-2">
          <h2 className="text-sm font-semibold text-slate-700">
            This installation
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Shared by everyone with an account here. Only administrators see this.
          </p>
        </div>
      )}
      {isAdmin && (
      <Card
        title="Where judgement comes from"
        subtitle="Who writes the scores and letters. A key is only needed for sorting mailbox replies unattended."
      >
        <div className="flex flex-col gap-2">
          {MODE_CHOICES.map((choice) => (
            <label
              key={choice.id}
              className={`flex cursor-pointer gap-3 rounded-md border p-3 ${
                judgement?.mode === choice.id
                  ? "border-slate-800 bg-slate-50"
                  : "border-slate-200 bg-white hover:bg-slate-50"
              }`}
            >
              <input
                type="radio"
                name="model-access"
                className="mt-1"
                checked={judgement?.mode === choice.id}
                disabled={busy || judgement === null}
                onChange={() => {
                  setBusy(true);
                  setKeyError(null);
                  saveModelAccess(choice.id)
                    .then((next) => {
                      setJudgement(next);
                      setKeyStatus(next.key);
                    })
                    .catch((err: unknown) =>
                      setKeyError(err instanceof Error ? err.message : "mode_failed"),
                    )
                    .finally(() => setBusy(false));
                }}
              />
              <span>
                <span className="block text-sm font-medium text-slate-800">{choice.title}</span>
                <span className="mt-0.5 block text-xs text-slate-600">{choice.detail}</span>
              </span>
            </label>
          ))}
        </div>

        {judgement?.needs_key && (
          <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
            This mode expects a key and none is stored. The mailbox scan will stop with a message
            saying so; nothing else is affected, and no evaluation, resume or letter depends on it.
          </p>
        )}
        {judgement?.mode === "claude-code" && judgement.key.present && (
          <p className="mt-3 text-xs text-slate-500">
            A key is still stored ({judgement.key.fingerprint}) and is not being used. Switching
            modes does not delete it — removing it is the separate action below.
          </p>
        )}

        <p className="mt-3 text-xs text-slate-500">
          Neither mode changes what is allowed. Every guardrail is enforced by code that runs the
          same way in both, and a model only ever fills judgement into a fixed contract —{" "}
          <code>write-evaluations</code> and <code>write-cover-letters</code> refuse a batch that
          does not meet it. There is no mode in which a model writes a claim unchecked.
        </p>
      </Card>
      )}

        </>
      )}

      {mine && (
      <>
      {/* ------------------------------------------------------ what to look for */}

      {/* Also on Setup, and deliberately.
          Setup is the guided pass somebody makes once; Profile is where they
          come back six weeks later having decided they would move to Melbourne
          after all, and hunting for that through an onboarding wizard is how a
          setting goes unchanged. Both mount the same component over the same
          endpoint, so there is still one record of the answer — the thing
          CLAUDE.md forbids is a second place it is STORED, not a second door
          onto the same file. */}
      <Card
        title="What you are looking for"
        subtitle="Which roles get brought to you. Change these any time."
      >
        <SearchPanel profile={profile} />
      </Card>

      {/* Beside the search settings, because it is the same question — which
          roles reach you — and because this is the only one of the two that
          decides whether an application can ever be prepared. */}
      <Card
        title="Employers you would like to work for"
        subtitle="The only roles an application can be prepared for. Everywhere else you apply on their own site."
      >
        <EmployersPanel profile={profile} />
      </Card>

      {/* ------------------------------------------------------- mailbox access */}

      <Card
        title="Your application mail"
        subtitle="Read-only, and only if you have agreed to it."
      >
        <GmailPanel />
      </Card>

      {/* ----------------------------------------------- mailbox notifications */}

      <Card
        title="Email me my day"
        subtitle="Today's to-dos, tomorrow's dates and new replies, at 6pm. Off by default."
      >
        <NotificationsPanel />
      </Card>
      </>
      )}

      {/* ----------------------------------------------------------- API key */}

      {isAdmin && inst && (
      <Card
        title="API key"
        subtitle="Only used for sorting mailbox replies."
      >
        {keyStatus?.present ? (
          <p className="text-sm text-slate-700">
            A key is set ({keyStatus.fingerprint}), read from{" "}
            {keyStatus.source === "environment" ? (
              <>
                the <strong>environment</strong>. A key written here would have no effect while
                that variable is set — the real environment wins over the file, deliberately.
              </>
            ) : (
              <>
                the <code>.env</code> file.
              </>
            )}
          </p>
        ) : (
          <p className="text-sm text-slate-600">
            No key set.{" "}
            {judgement?.mode === "claude-code"
              ? "Expected in this mode. Replies are sorted on the next run with a model."
              : "Mailbox replies will not be sorted. Everything else works."}
          </p>
        )}

        <div className="mt-3 flex flex-wrap gap-2">
          <input
            type="password"
            value={keyInput}
            disabled={busy}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder="sk-…"
            autoComplete="off"
            className="w-96 max-w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
          <button
            type="button"
            disabled={busy || keyInput.trim() === ""}
            onClick={() => {
              setBusy(true);
              setKeyError(null);
              saveApiKey(keyInput.trim())
                .then((status) => {
                  setKeyStatus(status);
                  setKeyInput("");
                })
                .catch((err: unknown) =>
                  setKeyError(err instanceof Error ? err.message : "save_failed"),
                )
                .finally(() => setBusy(false));
            }}
            className="rounded-md bg-slate-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-40"
          >
            Save key
          </button>
          {keyStatus?.present && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                clearApiKey()
                  .then(setKeyStatus)
                  .catch((err: unknown) =>
                    setKeyError(err instanceof Error ? err.message : "clear_failed"),
                  )
                  .finally(() => setBusy(false));
              }}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Remove
            </button>
          )}
        </div>
        {keyError && <p className="mt-2 text-sm text-red-700">{keyError}</p>}
        <p className="mt-2 text-xs text-slate-500">
          Stored in the gitignored <code>.env</code> at the repository root. Nothing ever returns
          it — this page can say a key is present and show a fingerprint, and that is all it can
          do.
        </p>
      </Card>
      )}

      {/* ------------------------------------------- is the profile complete? */}

      {mine && (
        <ProfileHealthPanels profile={profile} health={health} onReload={() => void load()} />
      )}
    </div>
  );
}
