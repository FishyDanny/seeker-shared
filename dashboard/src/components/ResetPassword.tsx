// Choosing a new password, from the link in the mail.
//
// Reached without a session, because somebody who cannot sign in is exactly who
// arrives here. The link carries the code and the username, so in the ordinary
// case there is nothing to type but the password — and both fields are still
// editable, because a mail client that mangles a URL is common and leaving
// somebody stuck at a broken link with the working code in front of them would
// be a dead end of our own making.
//
// Twice, and compared here before anything is sent. A password nobody can
// retype is a lockout somebody just built for themselves, and the server cannot
// catch that: both halves look identical to it.

import { useEffect, useState } from "react";
import { redeemResetCode } from "../api";

interface ResetPasswordProps {
  /** From the link. Empty when somebody opened the page by hand. */
  token: string;
  username: string;
  /** Called once the password is set and a session exists. */
  onDone: () => void;
}

export default function ResetPassword({ token, username, onDone }: ResetPasswordProps): JSX.Element {
  const [code, setCode] = useState(token);
  const [who, setWho] = useState(username);
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The link can arrive after the first render — the hash is parsed on load, but
  // a paste into an already-open tab changes it underneath.
  useEffect(() => {
    if (token !== "") setCode(token);
    if (username !== "") setWho(username);
  }, [token, username]);

  const mismatch = second !== "" && first !== second;
  const ready = code.trim() !== "" && who.trim() !== "" && first !== "" && first === second;

  const submit = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await redeemResetCode(who.trim(), code.trim(), first);
      onDone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-md px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Choose a new password</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">
        This link works once. Once you have set a password you will be signed in.
      </p>

      <div className="mt-6 flex flex-col gap-3">
        {/* Shown, not hidden, even when the link filled them in. Somebody whose
            mail client broke the URL needs to be able to correct it, and a form
            with invisible state is one nobody can debug from their side. */}
        <label className="text-sm text-slate-700">
          Your username
          <input
            type="text"
            value={who}
            disabled={busy}
            onChange={(e) => setWho(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="text-sm text-slate-700">
          Code from the email
          <input
            type="text"
            value={code}
            disabled={busy}
            onChange={(e) => setCode(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
          />
        </label>

        <label className="text-sm text-slate-700">
          New password
          <input
            type="password"
            value={first}
            disabled={busy}
            autoComplete="new-password"
            onChange={(e) => setFirst(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="text-sm text-slate-700">
          And again
          <input
            type="password"
            value={second}
            disabled={busy}
            autoComplete="new-password"
            onKeyDown={(e) => {
              if (e.key === "Enter" && ready) void submit();
            }}
            onChange={(e) => setSecond(e.target.value)}
            className={`mt-1 w-full rounded-md border px-3 py-2 text-sm ${
              mismatch ? "border-rose-400" : "border-slate-300"
            }`}
          />
        </label>

        {/* Said as it is typed rather than after pressing the button. The point
            of asking twice is to catch a typo, and catching it a request later
            is most of a round trip too late. */}
        {mismatch && <p className="text-sm text-rose-700">Those two do not match.</p>}
        {problem !== null && <p className="text-sm text-rose-700">{problem}</p>}

        <button
          type="button"
          disabled={busy || !ready}
          onClick={() => void submit()}
          className="mt-1 rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40"
        >
          {busy ? "Setting it…" : "Set my password"}
        </button>

        <a href="#/" className="text-center text-xs text-slate-500 hover:underline">
          Back to signing in
        </a>
      </div>
    </div>
  );
}
