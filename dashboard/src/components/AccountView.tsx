// Your account: the name on it, the password, and the addresses employers use.
//
// ## Why this is not the Profile page
//
// `#/profile` is the career record — the Source of Truth, what you are looking
// for, the documents you have uploaded. Everything there is a claim about
// somebody's history and is bound by guardrails 1-8. Nothing here is a claim
// about anything. Putting them on one page meant the two sets of rules sat side
// by side with nothing marking the join, and the practical symptom was that
// "change my password" lived under a heading about your career.
//
// It is reached by clicking your own name, which is where people look for it.
//
// ## Tracking an address is a request, not a report
//
// The tick asks for an address to be watched for replies. Whether anything is
// watching is a property of a machine, and the server answers that separately
// in `reading`. Both are shown, and the second is shown even when every tick is
// on, because an empty list of replies looks the same whether nobody wrote back
// or nothing was reading.
//
// ## No password for a mailbox is ever typed here
//
// Reading mail needs a credential, and it stays on whichever computer does the
// reading. For somebody who registered here, that is their own laptop running
// the Seeker app. `server/src/account.ts` records why that does not break the
// rule in `gmail.ts` against collecting other people's app passwords: the rule
// is about storing them on a machine somebody else administers.

import { useCallback, useEffect, useState } from "react";
import { toast } from "../ui/toast";
import { promptDialog } from "../ui/dialog";
import { Button } from "../ui";
import {
  beginTwoFactor,
  changePassword,
  disableTwoFactor,
  enableTwoFactor,
  fetchAccount,
  saveAddresses,
  saveDisplayName, deleteOwnAccount } from "../api";
import { hrefFor } from "../router";
import type { AccountAddress, AccountView as Account } from "../types";

function Card({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      {subtitle !== undefined && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** One editable row in the address list. */
interface Row {
  address: string;
  track: boolean;
  primary: boolean;
  confirmed: boolean | null;
}

function rowsFrom(addresses: AccountAddress[]): Row[] {
  return addresses.map((a) => ({
    address: a.address,
    track: a.track,
    primary: a.primary,
    confirmed: a.confirmed,
  }));
}

export default function AccountView(): JSX.Element {
  const [account, setAccount] = useState<Account | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [newAddress, setNewAddress] = useState("");

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");

  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [twoFactorPassword, setTwoFactorPassword] = useState("");
  // Held until the page is left. The server keeps only digests of these, so
  // the moment they leave this screen the strings are gone for good.
  const [recovery, setRecovery] = useState<string[] | null>(null);

  const adopt = useCallback((a: Account): void => {
    setAccount(a);
    setName(a.display_name);
    setRows(rowsFrom(a.addresses));
  }, []);

  const load = useCallback(async (): Promise<void> => {
    try {
      adopt(await fetchAccount());
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [adopt]);

  useEffect(() => {
    void load();
  }, [load]);

  if (account === null) {
    return (
      <div className="p-12 text-center text-sm text-slate-500">
        {problem ?? "Loading your account…"}
      </div>
    );
  }

  // Every control is disabled while an administrator is viewing as this account.
  // The server refuses these writes by method anyway; this is so the page does
  // not offer something that will be refused.
  const locked = account.viewing_as;

  const run = (work: () => Promise<Account>, done: string) => {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    work()
      .then((a) => {
        adopt(a);
        setNotice(done);
      })
      .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  const secondary = rows.filter((r) => !r.primary);
  const primaryRow = rows.find((r) => r.primary) ?? null;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Your account</h1>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600">
          The login itself. What you are looking for and the record of your experience live on{" "}
          <a href={hrefFor({ name: "profile" })} className="text-brand-700 hover:underline">
            your profile
          </a>
          .
        </p>
      </div>

      {locked && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          You are viewing this account as an administrator. Everything here is read-only.
        </p>
      )}
      {problem !== null && (
        <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {problem}
        </p>
      )}
      {notice !== null && (
        <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {/* ----------------------------------------------------------- name */}
      <Card
        title="Your name"
        subtitle="Shown on this dashboard. It is not used on anything sent to an employer."
      >
        <div className="flex flex-wrap gap-2">
          <input
            value={name}
            disabled={busy || locked}
            onChange={(e) => setName(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          />
          <button
            type="button"
            disabled={busy || locked || name.trim() === "" || name === account.display_name}
            onClick={() => run(() => saveDisplayName(name.trim()), "Name saved.")}
            className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            Save
          </button>
        </div>
        {/* Said rather than left to be discovered by trying. The username is
            what a reset link, every log line and every ownership check keys on,
            and renaming it would strand somebody mid-recovery. */}
        <p className="mt-2 text-xs text-slate-500">
          You sign in as <strong className="font-medium text-slate-500">{account.username}</strong>,
          which cannot be changed — password resets and everything else are keyed to it.
        </p>
      </Card>

      {/* ------------------------------------------------------- addresses */}
      <Card
        title="Your email addresses"
        subtitle="Where employers write back. Tick the ones you want read for replies about your applications."
      >
        {/* What is actually happening, above the ticks.

            A tick is a request. Whether anything reads it is a property of a
            machine, and saying so here is what stops an empty list of replies
            being read as "nobody wrote back". */}
        <p
          className={
            account.reading.here
              ? "mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
              : "mb-4 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700"
          }
        >
          {account.reading.detail}
          {!account.reading.here && (
            <>
              {" "}
              <a href={hrefFor({ name: "download" })} className="font-medium text-brand-700 hover:underline">
                Get the app
              </a>
            </>
          )}
        </p>

        <ul className="divide-y divide-slate-100">
          {primaryRow !== null && (
            <li className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm text-slate-800">
                {primaryRow.address}
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                sign-in address
              </span>
              {/* Only rendered when there is something to say. `null` means the
                  account predates confirmation and was never asked, which is
                  not the same as unconfirmed and must not draw a warning. */}
              {primaryRow.confirmed === false && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                  not confirmed
                </span>
              )}
              <label className="flex items-center gap-1.5 text-sm text-slate-600">
                <input
                  type="checkbox"
                  disabled={busy || locked}
                  checked={primaryRow.track}
                  onChange={(e) =>
                    setRows((rs) =>
                      rs.map((r) => (r.primary ? { ...r, track: e.target.checked } : r)),
                    )
                  }
                />
                Track
              </label>
            </li>
          )}

          {secondary.map((row) => (
            <li key={row.address} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm text-slate-800">{row.address}</span>
              <label className="flex items-center gap-1.5 text-sm text-slate-600">
                <input
                  type="checkbox"
                  disabled={busy || locked}
                  checked={row.track}
                  onChange={(e) =>
                    setRows((rs) =>
                      rs.map((r) =>
                        r.address === row.address ? { ...r, track: e.target.checked } : r,
                      ),
                    )
                  }
                />
                Track
              </label>
              <button
                type="button"
                disabled={busy || locked}
                onClick={() => setRows((rs) => rs.filter((r) => r.address !== row.address))}
                className="text-sm font-medium text-slate-500 hover:text-red-700 disabled:opacity-50"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>

        <div className="mt-3 flex flex-wrap gap-2">
          <input
            value={newAddress}
            disabled={busy || locked}
            placeholder="another address you apply from"
            onChange={(e) => setNewAddress(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          />
          <button
            type="button"
            disabled={busy || locked || newAddress.trim() === ""}
            onClick={() => {
              const address = newAddress.trim();
              // Added untracked. Ticking it is a separate act, because the tick
              // is what asks for somebody's mail to be read.
              setRows((rs) =>
                rs.some((r) => r.address.toLowerCase() === address.toLowerCase())
                  ? rs
                  : [...rs, { address, track: false, primary: false, confirmed: null }],
              );
              setNewAddress("");
            }}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Add
          </button>
          <button
            type="button"
            disabled={busy || locked}
            onClick={() =>
              run(
                () =>
                  saveAddresses({
                    primary_track: primaryRow?.track === true,
                    secondary: secondary.map((r) => ({ address: r.address, track: r.track })),
                  }),
                "Addresses saved.",
              )
            }
            className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            Save addresses
          </button>
        </div>
      </Card>

      {/* -------------------------------------------------------- password */}
      <Card title="Your password" subtitle="Changing it signs out everywhere else.">
        <div className="grid gap-2 sm:max-w-md">
          <input
            type="password"
            value={current}
            disabled={busy || locked}
            placeholder="current password"
            autoComplete="current-password"
            onChange={(e) => setCurrent(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          />
          <input
            type="password"
            value={next}
            disabled={busy || locked}
            placeholder="new password"
            autoComplete="new-password"
            onChange={(e) => setNext(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          />
          <input
            type="password"
            value={again}
            disabled={busy || locked}
            placeholder="new password again"
            autoComplete="new-password"
            onChange={(e) => setAgain(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          />
          {/* Compared as they type rather than on submit, which is where the
              reset page already ended up. A mismatch found after the round trip
              means retyping both. */}
          {next !== "" && again !== "" && next !== again && (
            <p className="text-xs text-amber-800">Those two do not match yet.</p>
          )}
          <div>
            <button
              type="button"
              disabled={busy || locked || current === "" || next === "" || next !== again}
              onClick={() => {
                setBusy(true);
                setProblem(null);
                setNotice(null);
                changePassword(current, next)
                  .then(() => {
                    setCurrent("");
                    setNext("");
                    setAgain("");
                    setNotice("Password changed.");
                  })
                  .catch((err: unknown) =>
                    setProblem(err instanceof Error ? err.message : String(err)),
                  )
                  .finally(() => setBusy(false));
              }}
              className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              Change password
            </button>
          </div>
        </div>
      </Card>

      {/* ------------------------------------------------------------- 2FA */}
      <Card
        title="Two-step sign-in"
        subtitle="A code from an app on your phone, as well as your password."
      >
        {/* Recovery codes, shown once.

            Rendered above everything else, because this is the only time they
            exist -- the server keeps digests, the same posture the access
            tokens take. Somebody who closes this without copying them has no
            way back if they lose their phone except asking whoever runs the
            install. */}
        {recovery !== null && (
          <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-900">
              Save these somewhere safe. They are shown once.
            </p>
            <p className="mt-1 text-xs text-amber-800">
              Each one signs you in if you lose your phone. This is the only time you will see
              them.
            </p>
            <ul className="mt-2 grid gap-1 font-mono text-sm text-amber-900 sm:grid-cols-2">
              {recovery.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        )}

        {account.two_factor.enabled ? (
          <>
            <p className="text-sm text-slate-700">
              On. You are asked for a code from your app when you sign in.
            </p>
            <div className="mt-3 flex flex-wrap gap-2 sm:max-w-md">
              <input
                type="password"
                value={twoFactorPassword}
                disabled={busy || locked}
                placeholder="your password, to turn it off"
                autoComplete="current-password"
                onChange={(e) => setTwoFactorPassword(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              />
              <button
                type="button"
                disabled={busy || locked || twoFactorPassword === ""}
                onClick={() =>
                  run(() => {
                    const typed = twoFactorPassword;
                    setTwoFactorPassword("");
                    setRecovery(null);
                    return disableTwoFactor(typed);
                  }, "Two-step sign-in is off.")
                }
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Turn off
              </button>
            </div>
          </>
        ) : setup === null ? (
          <>
            <p className="text-sm text-slate-600">Off. Your password alone signs you in.</p>
            <button
              type="button"
              disabled={busy || locked}
              onClick={() => {
                setBusy(true);
                setProblem(null);
                setRecovery(null);
                beginTwoFactor()
                  .then(setSetup)
                  .catch((err: unknown) =>
                    setProblem(err instanceof Error ? err.message : String(err)),
                  )
                  .finally(() => setBusy(false));
              }}
              className="mt-3 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              Set it up
            </button>
          </>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-slate-700">
              In your authenticator app &mdash; Google Authenticator, 1Password, Authy, whichever
              you use &mdash; add an account and type this key in:
            </p>
            {/* In groups of four. A 32-character run of letters is error-prone
                to copy by eye, and this is a step somebody does once and
                cannot check until the very end. */}
            <p className="mt-2 select-all break-all rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm tracking-wide text-slate-800">
              {(setup.secret.match(/.{1,4}/g) ?? [setup.secret]).join(" ")}
            </p>
            <p className="mt-2 text-xs text-slate-500">
              On a phone you can open{" "}
              <a href={setup.uri} className="text-brand-700 hover:underline">
                this link
              </a>{" "}
              instead and it will fill itself in.
            </p>
            <p className="mt-4 text-sm text-slate-700">
              Then type the six digits it shows, to prove it worked:
            </p>
            <div className="mt-2 flex flex-wrap gap-2 sm:max-w-md">
              <input
                value={code}
                disabled={busy}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                onChange={(e) => setCode(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-1.5 font-mono text-sm"
              />
              <button
                type="button"
                disabled={busy || code.replace(/\s/g, "").length !== 6}
                onClick={() => {
                  setBusy(true);
                  setProblem(null);
                  enableTwoFactor(code)
                    .then((out) => {
                      setRecovery(out.recovery);
                      setSetup(null);
                      setCode("");
                      adopt(out.account);
                      setNotice("Two-step sign-in is on.");
                    })
                    .catch((err: unknown) =>
                      setProblem(err instanceof Error ? err.message : String(err)),
                    )
                    .finally(() => setBusy(false));
                }}
                className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                Turn it on
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setSetup(null);
                  setCode("");
                }}
                className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-500 hover:text-slate-800 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
            {/* Said before they commit, not after. Nothing about signing in
                has changed yet, so somebody who walks away here is not locked
                out of anything. */}
            <p className="mt-2 text-xs text-slate-500">
              Nothing changes until that code is accepted.
            </p>
          </>
        )}
      </Card>

      {/* The person's own act, and the one place "removing an account never
          deletes a profile" is reversed: this deletes the profile, every
          document written from it and the uploads. Typed, not clicked. */}
      <Card
        title="Delete my account"
        subtitle="Deletes your account, your record, your uploads and every document Seeker wrote for you. A profile another account also owns stays. Applications already sent cannot be unsent. The nightly backup that holds your record is removed by hand within the week, and you will be told when it is."
      >
        <div className="mt-3">
          <Button
            variant="danger"
            onClick={async () => {
              const typed = await promptDialog({
                title: "Delete your account?",
                body: "Type delete my account to confirm. This cannot be undone.",
                label: "Confirmation",
                confirmLabel: "Delete everything",
              });
              if (typed === null) return;
              const password = await promptDialog({
                title: "Your current password",
                body: "Needed once more, so an open session on a shared machine is not enough.",
                label: "Password",
                password: true,
                confirmLabel: "Delete everything",
              });
              if (password === null) return;
              try {
                await deleteOwnAccount(typed.trim(), password);
                window.location.hash = "#/";
                window.location.reload();
              } catch (err) {
                toast(err instanceof Error ? err.message : "Could not delete the account", "error");
              }
            }}
          >
            Delete my account
          </Button>
        </div>
      </Card>
    </div>
  );
}
