// Everything a new person needs to do before Seeker can write anything for them.
//
// Three sections, in the order somebody actually needs them:
//
//   1. The guided checklist, computed from their profile rather than ticked off.
//   2. Connecting a model, which is where the access token and the MCP config
//      live — this is the step with the most moving parts and the one most
//      likely to be abandoned halfway.
//   3. Accounts, for whoever administers the installation.
//
// ## Why the checklist has no checkboxes
//
// Every step's state comes from `readiness.ts` and from what is on disk. There is
// no way to mark a step done, which means a step cannot be dismissed while still
// producing thin documents, and cannot linger after it has been fixed by editing
// the file directly. A checklist somebody can tick is a checklist that tells them
// what they want to hear.

import { useCallback, useEffect, useState } from "react";
import { hrefFor } from "../router";
import { confirmDialog, promptDialog } from "../ui/dialog";
import BlockMirror from "./BlockMirror";
import { fetchProfileHealth } from "../api";
import type { ProfileHealth } from "../types";
import SetupAsk from "./SetupAsk";
import SearchPanel from "./SearchPanel";
import {
  createAccessToken,
  createResetCode,
  exportUrl,
  fetchExportPlan,
  createUser,
  deleteAccessToken,
  deleteUser,
  fetchSetupGuide,
  fetchTokens,
  fetchUsers,
  fetchAudit,
  fetchViewedMe,
  resetUserPassword,
  startImpersonation,
  updateUser,
  type AccessToken,
  type ExportPlan,
  type AdminUsersView,
  type AuditEntry,
  type SessionUser,
  type SetupGuide,
  type SetupState,
  type SetupStep,
  type ViewingSession,
} from "../api";

interface SetupViewProps {
  profile: string;
  user: SessionUser;
}

const STATE_STYLE: Record<SetupState, { chip: string; word: string; box: string }> = {
  done: { chip: "bg-emerald-100 text-emerald-800", word: "Done", box: "border-emerald-200" },
  todo: { chip: "bg-amber-100 text-amber-900", word: "To do", box: "border-amber-200" },
  blocked: { chip: "bg-red-100 text-red-800", word: "Blocked", box: "border-red-200" },
  optional: { chip: "bg-slate-100 text-slate-600", word: "Optional", box: "border-slate-200" },
};

/**
 * Render `backticked` spans as code, and nothing else.
 *
 * The guide's prose names files, headings and field labels constantly —
 * `USER.md`, `block:work-*`, `Metrics (VERIFIED):` — and the difference between
 * a literal string to type and a word in a sentence is exactly what somebody
 * following instructions needs to see. A markdown library would be a third
 * runtime dependency for one feature; splitting on backticks is the whole of
 * what is needed and cannot mangle anything else.
 */
function Prose({ text }: { text: string }) {
  const parts = text.split("`");
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <code key={i} className="rounded bg-slate-100 px-1 font-mono text-xs text-slate-800">
            {part}
          </code>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

function Section({ title, blurb, children }: { title: string; blurb?: string; children: React.ReactNode }) {
  return (
    <section className="mb-10">
      <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
      {blurb ? <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600">{blurb}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function StepCard({ step, index, current }: { step: SetupStep; index: number; current: boolean }) {
  // Only the step a person is on opens. Every to-do step used to open at
  // once, which made the page 1,700 words on a new account.
  const [open, setOpen] = useState(current);
  const style = STATE_STYLE[step.state];

  return (
    <div
      className={`mb-3 rounded-lg border ${style.box} ${
        step.state === "done" ? "bg-white" : "bg-amber-50/60"
      }`}
    >
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        {/* A tick for a finished step and its number otherwise. The number is
            the position in the order somebody can act on them, which is the
            information; a tick replaces it only once that order no longer
            matters for this one. */}
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
            step.state === "done"
              ? "bg-emerald-100 text-emerald-700"
              : "bg-amber-200 text-amber-900"
          }`}
          aria-hidden="true"
        >
          {step.state === "done" ? "✓" : index + 1}
        </span>
        <span className="flex-1 text-sm font-medium text-slate-900">{step.title}</span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style.chip}`}>
          {style.word}
        </span>
        <span className="text-slate-500">{open ? "−" : "+"}</span>
      </button>

      {open ? (
        <div className="border-t border-slate-100 px-4 py-4">
          <p className="text-sm leading-relaxed text-slate-700">
            <Prose text={step.why} />
          </p>

          <ol className="mt-3 space-y-2">
            {step.how.map((line, i) => (
              <li key={i} className="flex gap-2 text-sm leading-relaxed text-slate-700">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                <span>
                  <Prose text={line} />
                </span>
              </li>
            ))}
          </ol>

          {step.findings.length > 0 ? (
            <div className="mt-3 rounded-md bg-slate-50 px-3 py-2">
              <div className="mb-1 text-xs font-semibold text-slate-700">
                Right now
              </div>
              <ul className="space-y-1">
                {step.findings.map((f, i) => (
                  <li key={i} className="text-sm text-slate-700">
                    <Prose text={f} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {step.links.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-3">
              {step.links.map((link, i) =>
                link.href.startsWith("#") ? (
                  <a key={i} href={link.href} className="text-sm font-medium text-blue-700 hover:underline">
                    {link.label}
                  </a>
                ) : (
                  <span key={i} className="rounded bg-slate-100 px-2 py-1 font-mono text-xs text-slate-700">
                    {link.href}
                  </span>
                ),
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Copyable({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700">{label}</span>
        <button
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="text-xs font-medium text-blue-700 hover:underline"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto rounded-md border border-slate-200 bg-slate-900 px-3 py-2 text-xs leading-relaxed text-slate-100">
        {value}
      </pre>
    </div>
  );
}

function ExportSection({ profile }: { profile: string }) {
  const [plan, setPlan] = useState<ExportPlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setPlan(null);
    fetchExportPlan(profile)
      .then((p) => {
        if (live) setPlan(p);
      })
      .catch((e: unknown) => {
        if (live) setProblem(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [profile]);

  const megabytes = plan === null ? null : Math.max(1, Math.round(plan.bytes / 1_048_576));

  return (
    <Section
      title="Take your record with you"
      blurb="Download everything Seeker holds about you as one zip: your record, every evaluation, resume and letter, and your own notes."
    >
      {problem ? (
        <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {problem}
        </div>
      ) : null}

      {plan === null && problem === null ? (
        <p className="text-sm text-slate-500">Working out how large that would be…</p>
      ) : null}

      {plan !== null ? (
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={exportUrl(profile)}
            className="rounded-md bg-slate-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700"
          >
            Download {plan.files} files{megabytes === null ? "" : ` (about ${megabytes} MB)`}
          </a>
          <span className="text-xs text-slate-500">
            Compressed as it downloads, so the file will be smaller than that.
          </span>
        </div>
      ) : null}

      {plan !== null && plan.unreadable.length > 0 ? (
        // Named rather than counted, and shown before the download rather than
        // discovered afterwards. An archive quietly missing something is worse
        // than one that says what it could not read.
        <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
          {plan.unreadable.length} file{plan.unreadable.length === 1 ? "" : "s"} could not be read
          and will be missing, listed in the archive's README:{" "}
          <span className="font-mono">{plan.unreadable.slice(0, 5).join(", ")}</span>
          {plan.unreadable.length > 5 ? ", and more" : ""}.
        </p>
      ) : null}

      <p className="mt-3 text-xs leading-relaxed text-slate-500">
        Nothing about any account is in it, including yours — this is a record of a career, not a
        copy of an installation. An administrator viewing as you cannot download it; it is yours to
        take rather than theirs to fetch.
      </p>
    </Section>
  );
}

export function AccountsSection({ selfId }: { selfId: string }) {
  const [view, setView] = useState<AdminUsersView | null>(null);
  // Shown once, right after minting. Never fetched back — the server has no
  // endpoint that returns it, the same posture as an access token and the API
  // key.
  const [resetCode, setResetCode] = useState<{
    username: string;
    code: string;
    expires_in_minutes: number;
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    username: "",
    display_name: "",
    password: "",
    slug: "",
    discipline: "",
  });

  const load = useCallback(async () => {
    try {
      setView(await fetchUsers());
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await createUser({
        username: form.username,
        display_name: form.display_name,
        password: form.password,
        create_profile:
          form.slug.trim() === ""
            ? undefined
            : {
                slug: form.slug.trim(),
                name: form.display_name || form.username,
                discipline: form.discipline || "general",
              },
      });
      setForm({ username: "", display_name: "", password: "", slug: "", discipline: "" });
      await load();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title="Accounts"
      blurb="Each account sees only the profiles listed against it. View as opens somebody else's dashboard read-only for an hour, shows them a banner, and is logged."
    >
      {problem ? (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {problem}
        </div>
      ) : null}

      {resetCode ? (
        <div className="mb-4 rounded-md border border-emerald-300 bg-emerald-50 p-3">
          <div className="text-xs font-medium text-emerald-900">
            Reset code for {resetCode.username}
          </div>
          <div className="mt-1 font-mono text-lg tracking-wider text-emerald-950">
            {resetCode.code}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-emerald-900">
            Send this to them however you normally would. It works once, and expires in{" "}
            {resetCode.expires_in_minutes} minutes. They enter it on the sign-in page and choose
            their own password &mdash; you will not see it. This is the only time this code is
            shown.
          </p>
          <button
            onClick={() => setResetCode(null)}
            className="mt-2 text-xs font-medium text-emerald-800 hover:underline"
          >
            Done
          </button>
        </div>
      ) : null}

      <div className="mb-4 overflow-hidden rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500">
            <tr>
              <th className="px-4 py-2 text-left font-medium">Account</th>
              <th className="px-4 py-2 text-left font-medium">Email</th>
              <th className="px-4 py-2 text-left font-medium">Profiles</th>
              <th className="px-4 py-2 text-left font-medium">State</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(view?.users ?? []).map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-2">
                  <div className="font-medium text-slate-900">{u.display_name}</div>
                  <div className="text-xs text-slate-500">{u.username}</div>
                </td>
                <td className="px-4 py-2">
                  {/* Absent is its own state and is said so rather than left
                      blank: an account with no address cannot be sent a reset
                      code, so this is the column that explains why somebody had
                      to be given one by hand. */}
                  {u.notify_email === null ? (
                    <span className="text-xs text-slate-500">none given</span>
                  ) : (
                    <a
                      href={`mailto:${u.notify_email}`}
                      className="text-sm text-brand-700 hover:underline"
                    >
                      {u.notify_email}
                    </a>
                  )}
                </td>
                <td className="px-4 py-2 text-slate-700">{u.profiles.join(", ") || "—"}</td>
                <td className="px-4 py-2">
                  <div className="flex flex-wrap gap-1">
                    {u.admin ? (
                      <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-700">
                        admin
                      </span>
                    ) : null}
                    {u.must_change_password ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">
                        must change password
                      </span>
                    ) : null}
                    {u.token_count > 0 ? (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                        {u.token_count} token(s)
                      </span>
                    ) : null}
                  </div>
                </td>
                <td className="px-4 py-2 text-right">
                  {u.id === selfId ? null : (
                    <button
                      onClick={async () => {
                        if (
                          !(await confirmDialog({
                            title: `View the dashboard as ${u.display_name}?`,
                            body:
                              `You will see their profile, their matches and their documents — ` +
                              `their profile is their whole employment history. It is ` +
                              `read-only, it is written to the server log, and it ends within the hour.`,
                            confirmLabel: "View as them",
                          }))
                        ) {
                          return;
                        }
                        void startImpersonation(u.username)
                          .then(() => {
                            // A full reload rather than a state update: every
                            // panel currently mounted belongs to the previous
                            // account, and the board is where somebody wants to
                            // land when the question is "what do they see".
                            window.location.hash = "#/";
                            window.location.reload();
                          })
                          .catch((e) => setProblem(String(e)));
                      }}
                      className="mr-3 text-xs font-medium text-amber-800 hover:underline"
                    >
                      View as
                    </button>
                  )}
                  {/*
                    The preferred way back in, which is why it sits before the
                    direct reset. What is left in the chat log afterwards is a
                    string that stopped working the moment it was used, and the
                    password is one only they ever knew.
                  */}
                  <button
                    onClick={() => {
                      void createResetCode(u.id)
                        .then((r) => {
                          setProblem(null);
                          setResetCode(r);
                        })
                        .catch((e) => setProblem(String(e)));
                    }}
                    className="mr-3 text-xs font-medium text-blue-700 hover:underline"
                  >
                    Send a code
                  </button>
                  {/*
                    Kept for the case where somebody cannot receive a code — a
                    person sitting next to you, an account being handed over.
                    Second, because it is the one where you end up knowing their
                    password.
                  */}
                  <button
                    onClick={async () => {
                      const next = await promptDialog({
                        title: `Set a password for ${u.username}`,
                        body: "They will be asked to change it the first time they sign in. Twelve characters or more.",
                        label: "New password",
                        password: true,
                        confirmLabel: "Set password",
                      });
                      if (next) void resetUserPassword(u.id, next).then(load).catch((e) => setProblem(String(e)));
                    }}
                    className="mr-3 text-xs font-medium text-slate-600 hover:underline"
                  >
                    Set a password
                  </button>
                  <button
                    onClick={async () => {
                      const slug = await promptDialog({
                        title: `Profiles ${u.username} may see`,
                        body: "Profile slugs, comma separated. Granting a profile is a deliberate act recorded in the accounts file.",
                        label: "Profile slugs",
                        initial: u.profiles.join(","),
                        confirmLabel: "Save profiles",
                      });
                      if (slug === null) return;
                      const profiles = slug.split(",").map((s) => s.trim()).filter((s) => s !== "");
                      void updateUser(u.id, { profiles }).then(load).catch((e) => setProblem(String(e)));
                    }}
                    className="mr-3 text-xs font-medium text-blue-700 hover:underline"
                  >
                    Profiles
                  </button>
                  <button
                    onClick={async () => {
                      if (!(await confirmDialog({ title: `Remove the account ${u.username}?`, body: "Their profile files stay on disk. Their nightly run stops, because no account owns the profile any more.", confirmLabel: "Remove account", destructive: true }))) return;
                      void deleteUser(u.id).then(load).catch((e) => setProblem(String(e)));
                    }}
                    className="text-xs font-medium text-red-700 hover:underline"
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-900">Add somebody</h3>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          Give them the password out of band. They will be made to replace it before anything else
          loads, because a password two people know is not a password.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {(
            [
              ["username", "Username", "lowercase, no spaces"],
              ["display_name", "Their name", ""],
              ["password", "Temporary password", "12+ characters"],
              ["slug", "New profile slug (optional)", "leave blank to grant one later"],
              ["discipline", "Their field", "e.g. graphic design"],
            ] as const
          ).map(([key, label, hint]) => (
            <label key={key} className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-700">
                {label}
              </span>
              <input
                value={form[key]}
                type={key === "password" ? "password" : "text"}
                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-500"
              />
              {hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
            </label>
          ))}
        </div>
        <button
          onClick={() => void add()}
          disabled={busy}
          className="mt-4 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:bg-slate-400"
        >
          Create account
        </button>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------

/**
 * When this account was viewed by an administrator.
 *
 * Shown to the account holder on their own page, not gated on being an admin.
 * The person being viewed is the one entitled to know, and having to ask the
 * person who looked is not a mechanism.
 *
 * Silent when it has never happened. An empty panel saying "nobody has viewed
 * your account" every day would train somebody to stop reading it, and this is
 * the one thing here that must be noticed on the day it changes.
 */
function ViewedMeSection() {
  const [sessions, setSessions] = useState<ViewingSession[]>([]);

  useEffect(() => {
    let cancelled = false;
    void fetchViewedMe()
      .then((next) => {
        if (!cancelled) setSessions(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (sessions.length === 0) return null;

  return (
    <Section
      title="Your account has been viewed"
      blurb="When an administrator opens your dashboard to help, it appears here. Read-only, and they never see your password."
    >
      <div className="overflow-hidden rounded-lg border border-amber-200">
        <table className="min-w-full text-sm">
          <thead className="bg-amber-50 text-left text-xs text-amber-900">
            <tr>
              <th className="px-4 py-2">By</th>
              <th className="px-4 py-2">Started</th>
              <th className="px-4 py-2">Until</th>
              <th className="px-4 py-2">Pages read</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-amber-100 bg-white">
            {sessions.map((s, i) => (
              <tr key={i}>
                <td className="px-4 py-2 font-medium text-slate-900">{s.actor}</td>
                <td className="px-4 py-2 text-slate-700">{new Date(s.from).toLocaleString()}</td>
                <td className="px-4 py-2 text-slate-700">{new Date(s.to).toLocaleTimeString()}</td>
                <td className="px-4 py-2 text-slate-600">{s.requests}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

/**
 * Every request by a principal that read a profile its account does not own.
 *
 * Two of them exist and only two: the service token the pipeline container uses,
 * and an administrator viewing somebody else's account. This used to be a line
 * on stdout, which on the Pi is a Docker log nobody reads.
 */
export function AuditSection() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    let cancelled = false;
    void fetchAudit()
      .then((next) => {
        if (!cancelled) setEntries(next);
      })
      .catch((err) => {
        if (!cancelled) setProblem(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const shown = entries.filter((e) => {
    if (filter === "") return true;
    const hay = `${e.actor ?? ""} ${e.subject ?? ""} ${e.path}`.toLowerCase();
    return hay.includes(filter.toLowerCase());
  });

  return (
    <Section
      title="Audit"
      blurb="Every time something read a profile its own account does not own. There are only two: the pipeline, and an administrator using View as."
    >
      {problem ? (
        <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {problem}
        </div>
      ) : null}

      <input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter by who, whom, or path…"
        className="mb-3 w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-500"
      />

      {entries.length === 0 ? (
        <p className="text-sm text-slate-500">
          Nothing recorded. No service token request and no impersonation has happened on this host.
        </p>
      ) : (
        <div className="max-h-96 overflow-y-auto rounded-lg border border-slate-200">
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">When</th>
                <th className="px-3 py-2">Who</th>
                <th className="px-3 py-2">Read</th>
                <th className="px-3 py-2">Request</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {shown.map((e, i) => (
                <tr key={i}>
                  <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-500">
                    {new Date(e.at).toLocaleString()}
                  </td>
                  <td className="px-3 py-1.5">
                    {e.kind === "service" ? (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">
                        service token
                      </span>
                    ) : (
                      <span className="font-medium text-amber-800">{e.actor}</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-slate-700">{e.subject ?? "—"}</td>
                  <td className="px-3 py-1.5 font-mono text-xs text-slate-500">
                    {e.method} {e.path}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

export default function SetupView({ profile, user }: SetupViewProps) {
  const [guide, setGuide] = useState<SetupGuide | null>(null);
  const [health, setHealth] = useState<ProfileHealth | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await fetchSetupGuide(profile);
        if (!cancelled) setGuide(next);
        // Separately, and allowed to fail on its own: the guide is still worth
        // reading when the record could not be counted, and one request
        // failing must not blank the page.
        const h = await fetchProfileHealth(profile).catch(() => null);
        if (!cancelled) setHealth(h);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [profile]);

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Setting up</h1>
      <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-600">
        Seeker can only write things your record already holds. Hand it your documents and fill
        in what is left.
      </p>

      {/* The ask first, the reasoning after.

          The explanation below is worth every word when something has gone
          wrong, and it is the wrong thing to meet first: somebody who has just
          made an account wants to know what to hand over, and two thousand
          words about guardrails before that is how a good explanation becomes a
          wall. Nothing is removed — it is ordered. */}
      <SetupAsk profile={profile} health={health} />

      {/*
        Served by the server rather than linked to GitHub, because the person who
        needs these has an account on this machine and may well not have a
        checkout, a login there, or any reason to have either. Two links rather
        than one: the guide is the walk-through, and the worked profile is the
        thing people actually copy from — burying the second inside the first is
        how it goes unread.
      */}
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <a
          href="/docs/getting-started.md"
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-blue-700 hover:underline"
        >
          Read the getting-started guide &rarr;
        </a>
        <a
          href="/docs/example-profile/USER.md"
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-blue-700 hover:underline"
        >
          See a filled-in example &rarr;
        </a>
      </p>

      {guide ? (
        <div className="mt-6">
          <div className="mb-4 flex items-center gap-3">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all"
                style={{
                  width: `${guide.progress.total === 0 ? 0 : (guide.progress.done / guide.progress.total) * 100}%`,
                }}
              />
            </div>
            <span className="text-sm text-slate-600">
              {guide.progress.done} of {guide.progress.total}
            </span>
          </div>

          {guide.error ? (
            <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              The readiness check could not run, so these steps show what is on disk only:{" "}
              {guide.error}
            </div>
          ) : null}

          {/* The first step that is not done is the one to open. */}

          {guide.steps.map((step, i) => (
            <StepCard key={step.id} step={step} index={i} current={guide.steps.findIndex((x) => x.state !== "done") === i} />
          ))}
        </div>
      ) : error ? (
        <div className="mt-6 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </div>
      ) : (
        <div className="mt-6 text-sm text-slate-500">Reading your profile…</div>
      )}

      <div className="mt-12 border-t border-slate-200 pt-8">
        <Section
          title="What your blocks do not say"
          blurb="Nothing else here can see what your file never recorded. A resume built from a thin block is not wrong, it is just less than you."
        >
          <BlockMirror profile={profile} />
        </Section>
      </div>

      <div className="border-t border-slate-200 pt-8">
        <ExportSection profile={profile} />
      </div>

      <div className="border-t border-slate-200 pt-8">
        <ViewedMeSection />
      </div>

      <div className="border-t border-slate-200 pt-8">
        <Section
          title="What you are looking for"
          blurb="Which jobs Seeker brings you. Change these any time."
        >
          <SearchPanel profile={profile} />
        </Section>
      </div>

      {/* One place to connect an AI, and it is the AI page.
          This used to render ModelSection: a second, older set of instructions
          telling somebody to download seeker-mcp.mjs and write an absolute path
          to it into a config file. The AI page has since replaced that with a
          URL and a header, and demoted the file version to a disclosure for
          machines that cannot reach this address.
          Two sets of steps for one job, disagreeing, on two pages a newcomer
          visits in the same sitting. The step list above already says which
          route is in force and links to the page that sets it up. */}
      <div className="border-t border-slate-200 pt-8">
        <Section
          title="Connect an AI"
          blurb="Scoring a role against your experience and writing a cover letter are the two things here that need judgement."
        >
          <p className="text-sm leading-relaxed text-slate-600">
            The AI page has the three ways to supply it — your own Claude, a key, or the model this
            installation runs itself — and says which one is answering right now.
          </p>
          <a
            href={hrefFor({ name: "ai", profile })}
            className="mt-3 inline-block rounded-md bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700"
          >
            Open the AI page
          </a>
        </Section>
      </div>

      {/* Accounts and the audit log moved to #/admin.
          They were the last two sections of a page about writing your own
          record, which is the wrong place for everybody's email address -- see
          the header of AdminView.tsx. They are still exported from here because
          this is where the Section helper and the rest of their neighbours
          live; moving the code as well would be churn for its own sake. */}
    </div>
  );
}
