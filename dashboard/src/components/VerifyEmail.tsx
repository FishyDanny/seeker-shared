// Confirming an address, from the link in the signup mail.
//
// Almost always automatic: the link carries the token, so this page confirms on
// arrival and moves on. It exists as a page rather than a redirect because the
// three ways it can go need three different things said, and a redirect can only
// say one.
//
// A confirmation that has expired is not a failure to explain in the abstract —
// it is somebody who signed up a week ago, and the useful thing is the way back
// in, not the reason.

import { useEffect, useRef, useState } from "react";
import { verifyEmail } from "../api";

interface VerifyEmailProps {
  token: string;
  username: string;
  /** Called once the address is confirmed and a session exists. */
  onDone: () => void;
}

type State =
  | { kind: "working" }
  /** No token in the link at all — somebody opened the page by hand. */
  | { kind: "nothing_to_do" }
  | { kind: "failed"; detail: string };

export default function VerifyEmail({ token, username, onDone }: VerifyEmailProps): JSX.Element {
  const [state, setState] = useState<State>(
    token === "" || username === "" ? { kind: "nothing_to_do" } : { kind: "working" },
  );
  // Attempted once. The token is single-use, so a re-run from a re-render would
  // fail against a confirmation that had just succeeded.
  const tried = useRef(false);

  useEffect(() => {
    if (tried.current) return;
    if (token === "" || username === "") return;
    tried.current = true;
    void verifyEmail(username, token)
      .then(() => onDone())
      .catch((err: unknown) =>
        setState({
          kind: "failed",
          detail: err instanceof Error ? err.message : "That link did not work.",
        }),
      );
  }, [token, username, onDone]);

  return (
    <div className="mx-auto max-w-md px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
        {state.kind === "working" ? "Confirming your address…" : "Confirm your address"}
      </h1>

      {state.kind === "working" && (
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          One moment. You will be signed in as soon as this finishes.
        </p>
      )}

      {state.kind === "nothing_to_do" && (
        // Distinguished from a failure. Somebody who typed the address of this
        // page has nothing broken to fix, and telling them a link expired would
        // send them looking for a problem that is not there.
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          Open the link in the email we sent when you signed up. If it never arrived, sign in and
          we will send another.
        </p>
      )}

      {state.kind === "failed" && (
        <>
          <p className="mt-3 text-sm leading-relaxed text-slate-700">{state.detail}</p>
          <p className="mt-3 text-sm leading-relaxed text-slate-600">
            Signing in with your username and password will offer to send a new one.
          </p>
        </>
      )}

      <a
        href="#/"
        className="mt-6 inline-block rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
      >
        Go to sign in
      </a>
    </div>
  );
}
