// Redeeming an invitation: the whole signup, on one screen.
//
// The person opening this has never seen Seeker, has no account, and was sent a
// link. Everything they need to decide is on this page — including the thing
// most products bury, which is what the system will do with their email.
//
// Three properties are deliberate and should survive any redesign:
//
//   1. **The consent wording is served by the server, not written here.** What
//      is recorded against the account is a digest of the server's text, so a
//      page that composed its own would record agreement to something nobody can
//      produce later. It is rendered verbatim, in a scrollable box, unstyled
//      enough that it reads as terms rather than as marketing.
//
//   2. **Consent is optional and off.** Somebody may want the dashboard and not
//      want their mail read. Making the two inseparable would make the agreement
//      meaningless, which is the opposite of the point.
//
//   3. **The password is theirs.** Nobody else sees it, nothing forces a change
//      afterwards, and the administrator who sent the link learns neither it nor
//      the username until the account exists.

import { useEffect, useState, type FormEvent, type ReactNode } from "react";

interface InviteView {
  profiles: string[];
  expires_at: string;
  consent: { version: string; text: string; sha: string };
}

function Shell({ title, blurb, children }: { title: string; blurb: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-slate-100 px-4 py-12">
      <div className="w-full max-w-lg">
        <div className="mb-6 text-center">
          <div className="text-2xl font-semibold tracking-tight text-slate-900">Seeker</div>
          <div className="mt-1 text-sm text-slate-500">Job search, with the receipts kept.</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
          <p className="mt-1 text-sm leading-relaxed text-slate-600">{blurb}</p>
          <div className="mt-5">{children}</div>
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  type,
  value,
  onChange,
  hint,
  autoComplete,
}: {
  label: string;
  type: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  autoComplete?: string;
}) {
  return (
    <label className="mt-4 block first:mt-0">
      <span className="block text-sm font-medium text-slate-700">{label}</span>
      <input
        type={type}
        value={value}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
      />
      {hint !== undefined && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export default function JoinForm({ token, onDone }: { token: string; onDone: () => void }) {
  const [invite, setInvite] = useState<InviteView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch(`/api/auth/invite/${encodeURIComponent(token)}`);
        const body = (await res.json().catch(() => ({}))) as Partial<InviteView> & {
          detail?: string;
        };
        if (!live) return;
        if (!res.ok) {
          setLoadError(body.detail ?? "That invitation link is not usable.");
          return;
        }
        setInvite(body as InviteView);
      } catch (err) {
        if (live) setLoadError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      live = false;
    };
  }, [token]);

  if (loadError !== null) {
    return (
      <Shell
        title="That link will not work"
        blurb="Invitations are single use and expire. This one has been used, has run out, or was never one."
      >
        <p className="text-sm text-slate-700">{loadError}</p>
        <p className="mt-3 text-sm text-slate-500">
          Ask whoever sent it for a new one. Nothing has been created and nothing has been
          recorded.
        </p>
      </Shell>
    );
  }

  if (invite === null) {
    return (
      <div className="flex min-h-full items-center justify-center text-sm text-slate-500">
        Checking that invitation…
      </div>
    );
  }

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch("/api/auth/invite/redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          username,
          display_name: displayName,
          password,
          notify_email: email,
          consent,
          // The digest of the wording actually on screen. If the server has moved
          // on it refuses rather than recording agreement to text nobody saw.
          consent_sha: invite.consent.sha,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { detail?: string; error?: string };
      if (!res.ok) {
        setProblem(body.detail ?? body.error ?? `The server refused (${res.status}).`);
        return;
      }
      onDone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell
      title="Set up your account"
      blurb={
        invite.profiles.length > 0
          ? `This invitation gives you the "${invite.profiles.join(", ")}" job search.`
          : "This invitation creates your account. A job search will be added for you afterwards."
      }
    >
      <form onSubmit={(e) => void submit(e)}>
        <Field
          label="Username"
          type="text"
          value={username}
          onChange={setUsername}
          autoComplete="username"
          hint="Lowercase, no spaces. This is what you sign in with."
        />
        <Field label="Your name" type="text" value={displayName} onChange={setDisplayName} />
        <Field
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          hint="At least 12 characters. Nobody else ever sees it, including whoever sent you this link."
        />
        <Field
          label="Email for notifications"
          type="email"
          value={email}
          onChange={setEmail}
          autoComplete="email"
          hint="Where a daily summary of replies goes. Leave it blank for none."
        />

        {/* The wording is the server's, rendered verbatim. See the file header. */}
        <div className="mt-6">
          <span className="block text-sm font-medium text-slate-700">
            Reading your application email
          </span>
          <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
            {invite.consent.text}
          </pre>
          <label className="mt-3 flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span className="text-sm text-slate-700">
              I have read this and agree to Seeker reading my application email.
              <span className="mt-1 block text-slate-500">
                Optional. Leave it unticked and no mailbox of yours is read; everything else
                works. You can change it later in Settings.
              </span>
            </span>
          </label>
        </div>

        {problem !== null && <p className="mt-4 text-sm text-rose-700">{problem}</p>}

        <button
          type="submit"
          disabled={busy}
          className="mt-6 w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
        >
          {busy ? "Creating your account…" : "Create my account"}
        </button>

        {/* Somebody arriving on a link has no idea what this is. The guide is
            served without a session for exactly this reason, so it can be read
            before deciding rather than after signing up. */}
        <p className="mt-4 text-center text-xs text-slate-500">
          Not sure what this is?{" "}
          <a
            className="underline underline-offset-2 hover:text-slate-700"
            href="/docs/getting-started.md"
            target="_blank"
            rel="noreferrer"
          >
            Read the guide first
          </a>
          . It opens in a new tab and this page will still be here.
        </p>
      </form>
    </Shell>
  );
}
