// Running the installation, as opposed to using it.
//
// Accounts and the audit log used to sit at the bottom of Setup, behind a
// `user.admin` check, below six sections about filling in your own record. That
// worked while there was one administrator who also wrote the thing. It reads
// badly the moment there are several people on the install: the screen that
// says "here is what you still have to write about yourself" is not the screen
// that says "here is everybody's email address".
//
// ## What is deliberately not here
//
// No signup dates. No last-seen. No who-is-online. Nothing anywhere in Seeker
// records a last-seen time, so this is not a screen choosing to hide one -- the
// data does not exist, and the reason it does not is that an administrator
// needing to help somebody needs their address and their username, and needs
// nothing at all about when they were last here.
//
// Sign-in failures ARE shown, and that is not a contradiction. A run of failed
// attempts against a real username is somebody trying to get into an account
// that is not theirs; it is a fact about an attack rather than about a person
// using the product, and nobody can react to attempts nobody can see.
//
// ## Being an administrator still grants no profile
//
// The flag means "may manage accounts". It does not mean "may read everyone",
// and this screen does not change that: reading somebody's record is still the
// separate, announced, logged, hour-long act that View as makes it. The server
// enforces every line of that, and hiding or showing a control here has never
// been a permission.

import { useEffect, useState } from "react";
import { AccountsSection, AuditSection } from "./SetupView";
import { fetchAdminHealth, fetchAdminUsage, type AdminHealth, type AdminUsageRow } from "../api";

function relative(iso: string | null): string {
  if (iso === null) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const hours = (Date.now() - t) / 3_600_000;
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min ago`;
  if (hours < 48) return `${Math.round(hours)}h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function Fact({ ok, label, detail }: { ok: boolean; label: string; detail: string }): JSX.Element {
  return (
    <li className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm ${ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"}`}>
      <span className="mt-0.5 text-xs font-semibold">{ok ? "ok" : "fix"}</span>
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-xs opacity-80">{detail}</span>
      </span>
    </li>
  );
}

/**
 * Faults that belong to whoever runs the install. They used to be shown to
 * every user on their own Settings page as if the user could fix them.
 */
function InstallHealth(): JSX.Element {
  const [health, setHealth] = useState<AdminHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchAdminHealth()
      .then(setHealth)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);
  if (error !== null) return <p className="text-sm text-red-700">{error}</p>;
  if (health === null) return <p className="text-sm text-slate-500">Checking the install\u2026</p>;
  const stale = (iso: string | null): boolean => iso === null || Date.now() - Date.parse(iso) > 30 * 3_600_000;
  return (
    <section>
      <h2 className="text-base font-semibold text-slate-900">Install health</h2>
      <p className="mt-1 text-sm text-slate-600">
        What this host ({health.host}) can and cannot do right now, and each profile's last night.
      </p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        <Fact
          ok={health.service_token_configured}
          label="Unattended runs can authorise applications"
          detail={
            health.service_token_configured
              ? "SEEKER_SERVICE_TOKEN is set on both compose services."
              : "SEEKER_SERVICE_TOKEN is not set on both services. Every night reads forms and sends nothing."
          }
        />
        <Fact
          ok={health.mail_configured}
          label="This host can send mail"
          detail={health.mail_configured ? "Confirmations, resets and the nightly digest go out." : "No transport: no signups can complete, no digest is sent."}
        />
        <Fact
          ok={!health.judgement.needs_key}
          label={`Judgement: ${health.judgement.mode}`}
          detail={
            health.judgement.needs_key
              ? "The mode expects a provider key and none is stored, so scoring falls back to keyword estimates."
              : health.judgement.router_configured
                ? "A route is available for scoring and letters."
                : "No built-in router is configured; the mode's own route is used."
          }
        />
      </ul>
      <table className="mt-4 w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th scope="col" className="py-1 pr-3">Profile</th>
            <th scope="col" className="py-1 pr-3">Last run</th>
            <th scope="col" className="py-1 pr-3">Exit</th>
            <th scope="col" className="py-1 pr-3">Sent</th>
            <th scope="col" className="py-1">Why nothing was sent</th>
          </tr>
        </thead>
        <tbody>
          {health.profiles.map((p) => (
            <tr key={p.slug} className="border-t border-slate-100">
              <td className="py-1.5 pr-3 font-medium text-slate-800">{p.label}</td>
              <td className={`py-1.5 pr-3 ${stale(p.finished_at) ? "text-red-700" : "text-slate-700"}`}>{relative(p.finished_at)}</td>
              <td className={`py-1.5 pr-3 tabular-nums ${p.status === 0 ? "text-emerald-700" : "text-red-700"}`}>
                {p.status === null ? "\u2014" : p.status}
                {p.failed_step ? ` (${p.failed_step})` : ""}
              </td>
              <td className="py-1.5 pr-3 tabular-nums">{p.sent === null ? "\u2014" : p.sent}</td>
              <td className="py-1.5 text-xs text-slate-600">{p.nothing_sent_because ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * How much of the install's AI each profile has used, for settling up.
 *
 * Totals only: the month and all time, per profile, with the owners beside it.
 * Per profile rather than per account because two accounts can share one, and
 * summing per account would bill that profile twice. No dates: the log is kept
 * by day so a month can be totalled, and this screen does not show when anybody
 * used anything -- see the paragraph at the foot of the page.
 */
function AiUsage(): JSX.Element {
  const [rows, setRows] = useState<AdminUsageRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchAdminUsage()
      .then(setRows)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);
  if (error !== null) return <p className="text-sm text-red-700">{error}</p>;
  if (rows === null) return <p className="text-sm text-slate-500">Adding up AI usage…</p>;
  const usd = (n: number): string => `$${n.toFixed(2)}`;
  const priceSource = rows[0]?.price_source ?? "built-in estimate";
  return (
    <section>
      <h2 className="text-base font-semibold text-slate-900">AI usage by profile</h2>
      <p className="mt-1 text-sm text-slate-600">
        What each profile's scoring, letters, drafting and mail sorting cost on this install's AI.
        Tokens are what the provider reported; dollars are an estimate from the {priceSource}. A
        request that could not be priced is counted separately rather than as free.
      </p>
      <table className="mt-3 w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th scope="col" className="py-1 pr-3">Profile</th>
            <th scope="col" className="py-1 pr-3">Owners</th>
            <th scope="col" className="py-1 pr-3 text-right">This month</th>
            <th scope="col" className="py-1 pr-3 text-right">Requests</th>
            <th scope="col" className="py-1 pr-3 text-right">Unpriced</th>
            <th scope="col" className="py-1 text-right">All time</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.profile} className="border-t border-slate-100">
              <td className="py-1.5 pr-3 font-medium text-slate-800">{r.profile}</td>
              <td className="py-1.5 pr-3 text-slate-600">{r.owners.length === 0 ? "nobody" : r.owners.join(", ")}</td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{usd(r.this_month.estimated_usd)}</td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{r.this_month.calls}</td>
              <td className={`py-1.5 pr-3 text-right tabular-nums ${r.this_month.unpriced_calls > 0 ? "text-amber-800" : ""}`}>
                {r.this_month.unpriced_calls}
              </td>
              <td className="py-1.5 text-right tabular-nums">{usd(r.all_time.estimated_usd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default function AdminView({ selfId }: { selfId: string }): JSX.Element {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Admin</h1>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600">
          Everything here is about the installation rather than about your own job search. Only
          administrators see this page.
        </p>
      </div>

      <InstallHealth />

      <div className="border-t border-slate-200 pt-8">
        <AiUsage />
      </div>

      <div className="border-t border-slate-200 pt-8">
        <AccountsSection selfId={selfId} />
      </div>

      <div className="border-t border-slate-200 pt-8">
        <AuditSection />
      </div>

      {/* Said on the screen, not only in a comment, because it is the thing an
          administrator is most likely to assume the opposite of. */}
      <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-500">
        Seeker records no sign-in times and no activity, so there is nothing here about who has
        been using it or when. AI usage is counted per profile by the day, so the shared AI can be
        settled up, and is shown here only as totals. Being an administrator lets you manage accounts; reading somebody's
        record is the separate act above, which shows them a banner for the whole hour and writes a
        line to the log for every request.
      </p>
    </div>
  );
}
