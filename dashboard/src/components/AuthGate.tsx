// The screen in front of everything else.
//
// Four states, and which one renders is decided by the server rather than by
// anything held here:
//
//   - **first run**  the install has no accounts. Shows the bootstrap form,
//                    which needs the one-time code printed in the server log.
//   - **signed out** the ordinary sign-in form.
//   - **must change** signed in with a password an administrator chose. Nothing
//                    else loads until it is replaced, because a password two
//                    people know is not a password.
//   - **signed in**  renders the app.
//
// ## Why the state comes from the server every time
//
// There is no "remember I was signed in" flag in localStorage. The session is an
// HttpOnly cookie the page cannot read, which is the point — a token the page can
// read is a token a script on the page can steal. So the app asks
// `/api/auth/session` on load and believes the answer. The cost is one request
// before the first render; the benefit is that a revoked or expired session shows
// the sign-in screen rather than a dashboard full of failed panels.

import ResetPassword from "./ResetPassword";
import VerifyEmail from "./VerifyEmail";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import JoinForm from "./JoinForm";
import { PrivacyPage, TermsPage } from "./LegalPages";
import DownloadView from "./DownloadView";
import { hrefFor, useRoute } from "../router";
import {
  bootstrap,
  bootstrapProfiles,
  changePassword,
  fetchConsentText,
  fetchSession,
  login,
  NeedsCode,
  logout,
  redeemResetCode,
  register,
  requestPasswordReset,
  setUnauthorisedHandler,
  stopImpersonation,
  type ConsentText,
  type ProfileSummary,
  type SessionUser,
  type SessionView,
  resendVerification,
} from "../api";

interface AuthGateProps {
  /** Rendered once there is a usable session. */
  children: (user: SessionUser, signOut: () => void, refresh: () => void, viewingAsOther: boolean) => ReactNode;
}

/** Shared chrome, so the three forms cannot drift apart visually. */
function Shell({ title, blurb, children }: { title: string; blurb: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-slate-100 px-4 py-12">
      <div className="w-full max-w-md">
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
  autoFocus,
  autoComplete,
}: {
  label: string;
  type: string;
  value: string;
  onChange: (next: string) => void;
  hint?: string;
  autoFocus?: boolean;
  autoComplete?: string;
}) {
  return (
    <label className="mb-4 block">
      <span className="mb-1 block text-xs font-semibold text-slate-700">
        {label}
      </span>
      <input
        className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 focus:ring-1 focus:ring-slate-500"
        type={type}
        value={value}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
    </label>
  );
}

function Problem({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      {message}
    </div>
  );
}

function Submit({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-400"
    >
      {busy ? "Working…" : children}
    </button>
  );
}

export default function AuthGate({ children }: AuthGateProps) {
  const [session, setSession] = useState<SessionView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Subscribed, not sampled.
  //
  // This was `parseHash(window.location.hash)` read further down, which is a
  // snapshot with no listener: a hash change re-rendered nothing. Harmless while
  // the only public route was `join`, which is always an initial page load, and
  // broken the moment Terms and Privacy linked to each other and back.
  //
  // At the top because it is a hook, so it cannot live where the value is used
  // -- everything below it is an early return.
  const route = useRoute();

  const reload = async (): Promise<void> => {
    try {
      setSession(await fetchSession());
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void reload();
    // Any call anywhere in the app that comes back 401 lands here, so a session
    // that expires while somebody is reading a job drops them to the sign-in
    // screen instead of filling every panel with the same error.
    setUnauthorisedHandler(() => {
      setSession((current) =>
        current && current.authenticated
          ? { ...current, authenticated: false, user: null }
          : current,
      );
    });
    return () => setUnauthorisedHandler(() => undefined);
  }, []);

  // The three pages a person can read without an account.
  //
  // The two legal ones are linked from the signup form, so whoever is reading
  // them has no account by definition, and a privacy notice that requires
  // signing in first is a privacy notice nobody can read before deciding. The
  // download page is the same, with one more reason: it has to be readable
  // before somebody installs a thing that runs on their own computer, because
  // deciding that is exactly what the page is for.
  //
  // Ahead of the "cannot reach the server" screen too. The legal pages are
  // static text in the bundle, so there is nothing for a backend to fail at.
  //
  // **Only while signed out.** They used to be returned here unconditionally,
  // which meant that opening Legal or Get the app from the rail replaced the
  // whole application with a bare page -- rail gone, no way back except a
  // "Back" link that reloaded the board. Somebody signed in has a shell to
  // render them inside, and App.tsx does, so the interception is now the
  // exception rather than the rule: it exists for people who have nowhere
  // else to put them.
  const signedOut = session === null || !session.authenticated;
  if (signedOut) {
    if (route.name === "terms") return <TermsPage />;
    if (route.name === "privacy") return <PrivacyPage />;
    if (route.name === "download") return <DownloadView />;
  }

  if (loadError !== null) {
    return (
      <Shell
        title="Cannot reach the server"
        blurb="The dashboard loaded but the backend did not answer. It may be starting, or the address may be wrong."
      >
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700">
          {loadError}
        </div>
        <button
          onClick={() => void reload()}
          className="mt-4 w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
        >
          Try again
        </button>
      </Shell>
    );
  }

  if (session === null) {
    return (
      <div className="flex min-h-full items-center justify-center text-sm text-slate-500">
        Checking your session…
      </div>
    );
  }

  // Redeeming an invitation, before anything asks for a session.
  //
  // Ahead of the bootstrap check as well as the login one, and deliberately: an
  // install with no accounts serves the first-run page, and somebody arriving
  // with a genuine invite on a machine whose accounts were wiped should be told
  // their link is not usable rather than handed first-run account creation. The
  // server refuses the invite in that case, which is the correct answer, and it
  // gets to give it.
  if (route.name === "join" && route.id !== undefined && !session.authenticated) {
    return (
      <JoinForm
        token={route.id}
        onDone={() => {
          // Back to the front door with the token out of the URL. It is spent,
          // and a link in somebody's history that looks live is a small trap.
          window.location.hash = "#/";
          void reload();
        }}
      />
    );
  }

  // Both arrive from a link in an email, held by somebody who cannot sign in --
  // one has forgotten their password, the other has not confirmed their address
  // yet. So they sit ahead of the sign-in screen, like `join`, and each clears
  // its secret out of the URL afterwards: a spent link in somebody's history
  // that still looks live is a small trap.
  if (route.name === "reset" && !session.authenticated) {
    return (
      <ResetPassword
        token={route.token ?? ""}
        username={route.username ?? ""}
        onDone={() => {
          window.location.hash = "#/";
          void reload();
        }}
      />
    );
  }

  if (route.name === "verify" && !session.authenticated) {
    return (
      <VerifyEmail
        token={route.token ?? ""}
        username={route.username ?? ""}
        onDone={() => {
          window.location.hash = "#/";
          void reload();
        }}
      />
    );
  }

  if (session.bootstrap_required) return <BootstrapForm onDone={() => void reload()} />;
  if (!session.authenticated || session.user === null) {
    return (
      <LoginForm
        onDone={() => void reload()}
        // Absent means no, in both cases. A server that predates these fields
        // shows neither control rather than showing both -- the direction that
        // fails towards a locked door instead of an open one.
        canRegister={session.registration_open === true}
        canMail={session.mail_configured === true}
      />
    );
  }
  // Only the account holder is asked to set their own password. An administrator
  // looking at an account that has not signed in yet must see what that account
  // sees; handing them its password form would be both useless and the one thing
  // impersonation is not allowed to do.
  if (session.user.must_change_password && session.impersonator === null) {
    return <ForcedPasswordChange onDone={() => void reload()} />;
  }

  const signOut = async (): Promise<void> => {
    await logout();
    await reload();
  };

  const stopViewing = async (): Promise<void> => {
    await stopImpersonation();
    await reload();
  };

  return (
    <>
      {session.impersonator ? (
        <ViewingAsBanner
          viewing={session.user}
          actual={session.impersonator}
          onStop={() => void stopViewing()}
        />
      ) : null}
      {children(session.user, () => void signOut(), () => void reload(), session.impersonator !== null)}
    </>
  );
}

/**
 * The bar that makes impersonation impossible to forget you are in.
 *
 * Sticky rather than placed once at the top of the document, because the reason
 * it exists is somebody scrolling a long job list and losing track of whose it
 * is. It names both accounts: "viewing as Alex" alone does not say who you are,
 * and on a shared install that is the half that matters.
 */
function ViewingAsBanner({
  viewing,
  actual,
  onStop,
}: {
  viewing: SessionUser;
  actual: SessionUser;
  onStop: () => void;
}) {
  return (
    // Violet, not amber. Amber is what "paused" and "closing soon" use on the
    // board underneath, and a banner in the same colour reads as one more of
    // those rather than as the one thing on screen that changes whose record
    // you are looking at.
    <div className="sticky top-0 z-50 border-b border-violet-300 bg-violet-100">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm text-violet-900">
        <span className="font-semibold">
          You are viewing as {viewing.display_name} ({viewing.username}).
        </span>
        <span className="text-violet-800">
          Signed in as {actual.username}. Everything on screen is their record and nothing on it
          can be changed from here. This ends by itself within the hour, or now.
        </span>
        <button
          onClick={onStop}
          className="ml-auto rounded-md bg-violet-700 px-3 py-1 text-xs font-medium text-white hover:bg-violet-800"
        >
          Stop viewing
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

/**
 * Everything somebody can do at the front door.
 *
 * Four modes on one screen rather than four routes, because they are one act
 * from the person's side -- getting in -- and a link that navigates away from a
 * half-filled sign-in form loses what they typed.
 *
 * ## Two of them are offered only when they can work
 *
 * `registration_open` and `mail_configured` come from the server. Rendering a
 * Register link on an install that refuses signups, or a Forgot-password link on
 * a host with no way to send mail, is a control that does nothing -- and the
 * failure it produces reads as the product being broken rather than as a setting
 * being unset. Absent means no, so a server predating these fields shows neither
 * rather than showing both.
 *
 * The reset-code path stays reachable either way, because it always works: an
 * administrator can mint one from Setup and send it however they like.
 */
/**
 * `sent` is where a signup ends now.
 *
 * It used to end signed in. Confirming the address is what a session waits on,
 * so finishing by reloading would drop somebody back on the sign-in screen with
 * no idea whether their account was made.
 */
type Mode = "signin" | "register" | "forgot" | "code" | "sent";

function LoginForm({
  onDone,
  canRegister,
  canMail,
}: {
  onDone: () => void;
  canRegister: boolean;
  canMail: boolean;
}) {
  const [mode, setMode] = useState<Mode>("signin");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [repeat, setRepeat] = useState("");

  // Registration only.
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [discipline, setDiscipline] = useState("");
  const [consent, setConsent] = useState(false);
  // The six digits, and whether they have been asked for yet. Both reset when
  // the mode changes, because a code typed against one account means nothing
  // against another.
  const [twoStep, setTwoStep] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
  const [consentText, setConsentText] = useState<ConsentText | null>(null);

  // What the forgot-password form was told. Not an error and not a success --
  // the server deliberately cannot tell those apart, so neither can this.
  const [notice, setNotice] = useState<string | null>(null);
  const [canResend, setCanResend] = useState(false);

  const go = (next: Mode): void => {
    setMode(next);
    setProblem(null);
    setNotice(null);
  };

  // Fetched when the register form opens rather than on mount, so an install
  // that never shows it never asks. It is also the presence check: no wording
  // means no consent box and no submit, because a signup that silently skipped
  // the question would record agreement nobody was asked for.
  useEffect(() => {
    if (mode !== "register" || consentText !== null) return;
    let live = true;
    void fetchConsentText()
      .then((c) => {
        if (live) setConsentText(c);
      })
      .catch(() => {
        if (live) setProblem("The consent wording could not be loaded, so signup is not available.");
      });
    return () => {
      live = false;
    };
  }, [mode, consentText]);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      if (mode === "code") {
        if (password !== repeat) {
          setProblem("Those two passwords do not match.");
          setBusy(false);
          return;
        }
        await redeemResetCode(username, code, password);
      } else if (mode === "forgot") {
        // Stays on the form, and the answer is a notice rather than a success.
        // The server cannot tell a real username from an absent one without
        // becoming an oracle, so there is nothing here to navigate onwards to.
        setNotice(await requestPasswordReset(username));
        setBusy(false);
        return;
      } else if (mode === "register") {
        if (password !== repeat) {
          setProblem("Those two passwords do not match.");
          setBusy(false);
          return;
        }
        if (consentText === null) {
          setProblem("The consent wording has not loaded yet. Give it a moment.");
          setBusy(false);
          return;
        }
        const outcome = await register({
          displayName,
          password,
          email,
          discipline,
          consent,
          consentSha: consentText.sha,
        });
        // Told plainly, including when it did not go. They typed this address
        // one line ago, so saying "we could not send to it" reveals nothing —
        // and hiding it would leave them refreshing a mailbox forever.
        setNotice(
          outcome.verification_sent
            ? ""
            : outcome.verification_problem ?? "The confirmation could not be sent.",
        );
        setMode("sent");
        setBusy(false);
        return;
      } else {
        // The code is sent only once there is one. An empty field on the
        // first attempt is the ordinary case: most accounts have no second
        // step, and asking everybody for a code up front would be a box that
        // means nothing to nearly everyone who sees it.
        await login(username, password, twoStep === "" ? undefined : twoStep);
      }
      onDone();
    } catch (err) {
      // A second step, not a failure. The password was right, so the screen
      // asks for the code rather than reporting that something went wrong --
      // and it keeps what they typed, because making somebody retype a
      // password to answer a question about their phone is its own small
      // cruelty.
      if (err instanceof NeedsCode) {
        setNeedsCode(true);
        setProblem(twoStep === "" ? null : err.message);
        setTwoStep("");
        setBusy(false);
        return;
      }
      const said = err instanceof Error ? err.message : String(err);
      // A password that is right, against an address nobody has confirmed. It
      // is the one refusal with a next step the person can take here, so the
      // screen has to offer it -- otherwise a confirmation that never arrived
      // is permanent, and the account holds their username forever.
      setCanResend(/confirmation email|confirm your/i.test(said));
      setProblem(said);
      setBusy(false);
    }
  };

  // Rendered wherever the sign-in problem is, and only after the server has
  // said this is why. Offering it unprompted would be a button that answers
  // "that username and password do not match" to everybody who mistypes.
  const resendOffer = canResend ? (
    <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p>Did the confirmation email not arrive?</p>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          resendVerification(username, password)
            .then((out) => {
              setCanResend(false);
              setProblem(null);
              setNotice(
                out.already_confirmed === true
                  ? "That address is already confirmed — try signing in again."
                  : "Sent. Open the link in it to finish setting up your account.",
              );
            })
            .catch((e: unknown) => setProblem(e instanceof Error ? e.message : "could not send it"))
            .finally(() => setBusy(false));
        }}
        className="mt-1 font-medium underline hover:no-underline disabled:opacity-50"
      >
        Send it again
      </button>
    </div>
  ) : null;

  const back = (
    <button
      onClick={() => go("signin")}
      className="mt-4 text-xs font-medium text-brand-700 hover:underline"
    >
      Back to signing in
    </button>
  );

  if (mode === "register") {
    return (
      <Shell
        title="Create your account"
        blurb="Seeker searches job boards for you, scores what it finds against your own experience, and drafts the applications. Setting up who you are takes about ten minutes."
      >
        <form onSubmit={(e) => void submit(e)}>
          <Problem message={problem} />
          <Field
            label="Your name"
            type="text"
            value={displayName}
            onChange={setDisplayName}
            autoFocus
            autoComplete="name"
            hint="What goes at the top of your resume. You can change it later."
          />
          {/* No username field.

              Signing in is by address, so a username here was a second thing to
              invent and then remember, on the screen where somebody is deciding
              whether this is worth the trouble. The server derives an internal
              handle from the address for the profile directory -- that still
              exists, because it is a folder holding a career record and a
              submission ledger, and it is simply not something anybody types. */}
          {/* Required, and the server refuses without it. Not a claim about
              their experience -- it is the search term, which is why asking for
              it is allowed at all -- and it is theirs to change from Profile the
              moment they are in. */}
          <Field
            label="What kind of work"
            type="text"
            value={discipline}
            onChange={setDiscipline}
            hint="A few words, such as software engineering, or marketing and content. This is what gets searched for, and you can change it after."
          />
          <Field
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            autoComplete="email"
            hint="Where replies and password resets go. Without one, only an administrator can get you back in."
          />
          <Field
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            hint="At least 12 characters. A phrase you can remember beats a short scramble."
          />
          <Field
            label="Repeat password"
            type="password"
            value={repeat}
            onChange={setRepeat}
            autoComplete="new-password"
          />

          {/* The wording verbatim, and the box unticked. Consent is recorded
              against the exact text shown, so it has to BE the text rather than
              a summary of it -- and a pre-ticked box records agreement to
              something nobody read. */}
          {consentText !== null && (
            <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-slate-600">
                {consentText.text}
              </div>
              <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                <span>
                  Read my application email, as described above. Optional — everything else works
                  without it, and you can withdraw it at any time.
                </span>
              </label>
            </div>
          )}

          <Submit busy={busy}>Create my account</Submit>
        </form>
        {/* Said above the fold of the person's attention rather than buried in a
            footer, and linked rather than summarised: a one-line paraphrase of a
            privacy notice is a claim about it, and the notice is short enough to
            read. Not a second required checkbox -- the consent box above is for
            the one thing that genuinely needs an explicit yes, and burying it
            among ticks is how it stops being read. */}
        <p className="mt-4 text-xs leading-relaxed text-slate-500">
          Creating an account means you accept the{" "}
          <a href={hrefFor({ name: "terms" })} className="text-brand-700 hover:underline">
            terms of use
          </a>{" "}
          and the{" "}
          <a href={hrefFor({ name: "privacy" })} className="text-brand-700 hover:underline">
            privacy notice
          </a>
          . Both are short and both say what actually happens.
        </p>
        {back}
      </Shell>
    );
  }

  if (mode === "sent") {
    return (
      <Shell
        title="Confirm your email"
        blurb={`Your account is made. Open the link we sent to ${email} and you will be signed in.`}
      >
        {/* A delivery failure is shown, not swallowed. Everywhere else here
            answers identically whatever happened, because those endpoints take a
            username and a different answer would say whether it exists. This one
            is about an address they just typed. */}
        {notice !== null && notice !== "" && (
          <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <p className="font-medium">We could not send it.</p>
            <p className="mt-1">{notice}</p>
            <p className="mt-1">
              Your account exists and your password works. Whoever runs this install has to fix
              sending before you can confirm — signing in will offer to try again.
            </p>
          </div>
        )}
        {/* Spam is named, rather than gestured at.

            This read "check anywhere your mail app files things it is unsure
            about", avoiding the word on the no-jargon rule. But "spam" is not
            jargon, it is the name of the folder, and the first confirmation
            this install ever sent to a real address landed there -- Gmail
            files a brand-new domain that way for a while whatever else is
            right. Somebody who cannot find the mail cannot sign in at all,
            because an unconfirmed account is refused, so this is the sentence
            standing between them and a locked account.

            Asking them to mark it "not spam" is the one thing a person can do
            that makes the next one arrive properly, for them and for everyone
            after them. */}
        <p className="text-sm leading-relaxed text-slate-600">
          The link lasts a day. <strong className="font-semibold">Check your spam folder</strong> —
          new senders often land there. If you find it there, mark it as not spam, and the next one
          will come straight through.
        </p>
        {back}
      </Shell>
    );
  }

  if (mode === "forgot") {
    return (
      <Shell
        title="Reset your password"
        blurb="Type the email address on your account and we will send you a link to choose a new password."
      >
        <form onSubmit={(e) => void submit(e)}>
          <Problem message={problem} />
          {notice !== null && (
            <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              {notice}
            </div>
          )}
          {/* Either, and the server takes either.

              It asked for a username, which is a second thing to remember at the
              moment somebody has just failed to remember the first. The address
              is what they typed at signup and where the mail is going anyway. */}
          <Field
            label="Email address, or your username"
            type="text"
            value={username}
            onChange={setUsername}
            autoFocus
            autoComplete="username"
          />
          <Submit busy={busy}>Email me a link</Submit>
        </form>
        <button
          onClick={() => go("code")}
          className="mt-4 block text-xs font-medium text-brand-700 hover:underline"
        >
          I already have a code
        </button>
        {back}
      </Shell>
    );
  }

  if (mode === "code") {
    return (
      <Shell
        title="Use a reset code"
        blurb="Enter the code and choose your own password. Nobody else ever sees it."
      >
        {/* `noValidate` for the same reason as the sign-in form: the address
            field takes a legacy username, and the browser's own email check
            would refuse to submit one. */}
        <form noValidate onSubmit={(e) => void submit(e)}>
          <Problem message={problem} />
          <Field
            label="Email address"
            type="email"
            value={username}
            onChange={setUsername}
            autoFocus
            autoComplete="email"
            hint="Whatever you sign in with. A link from your email fills this in for you."
          />
          <Field
            label="Reset code"
            type="text"
            value={code}
            onChange={setCode}
            hint="Three groups of four. It works once and lasts thirty minutes."
          />
          <Field
            label="New password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            hint="At least 12 characters. A phrase you can remember beats a short scramble."
          />
          <Field
            label="Repeat password"
            type="password"
            value={repeat}
            onChange={setRepeat}
            autoComplete="new-password"
          />
          <Submit busy={busy}>Set my password</Submit>
        </form>
        {back}
      </Shell>
    );
  }

  return (
    <Shell title="Sign in" blurb="Your profile is private to your account.">
      {/* `noValidate`, because the field below is typed as an email and the
          browser would otherwise refuse to submit a legacy username -- which
          is exactly what the hint under it promises still works. The server
          validates; the browser must not. */}
      <form noValidate onSubmit={(e) => void submit(e)}>
        <Problem message={problem} />
        {resendOffer}
        {notice !== null && (
          <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {notice}
          </div>
        )}
        {/* `email`, not `username`, so a password manager offers the right thing.

            The server takes either: accounts made before this change know
            themselves by a name, and one of them has no address at all, so a
            field that refused a username would lock those people out for no
            gain. The label says the ordinary case; the hint says the other. */}
        <Field
          label="Email address, or your username"
          type="email"
          value={username}
          onChange={setUsername}
          autoFocus
          autoComplete="email"
          hint="Accounts made before addresses were used still sign in by their username."
        />
        <Field
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
        />
        {/* Drawn only once the server has asked for it.

            Most accounts have no second step, so a code box on every sign-in
            would be a field that means nothing to nearly everybody who sees
            it -- and one that reads as "something is wrong" to somebody who
            has no idea what to put in it. The password stays filled in, so
            this is one more thing to type rather than a form to redo. */}
        {needsCode && (
          <>
            <Field
              label="Code from your app"
              type="text"
              value={twoStep}
              onChange={setTwoStep}
              autoFocus
              autoComplete="one-time-code"
            />
            <p className="-mt-2 mb-3 text-xs text-slate-500">
              Six digits, from the authenticator app on your phone. They change every 30
              seconds. If you have lost your phone, one of your recovery codes works here too.
            </p>
          </>
        )}
        <Submit busy={busy}>Sign in</Submit>
      </form>

      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 pt-4 text-sm">
        {/* One label, two destinations. Somebody who has forgotten their
            password does not know or care whether this install can send mail,
            so the question they would ask is the label either way; what changes
            is where it lands. */}
        <button
          onClick={() => go(canMail ? "forgot" : "code")}
          className="font-medium text-brand-700 hover:underline"
        >
          Forgot your password?
        </button>
        {canRegister && (
          <>
            <span className="text-slate-300">|</span>
            <span className="text-slate-500">
              New here?{" "}
              <button
                onClick={() => go("register")}
                className="font-medium text-brand-700 hover:underline"
              >
                Create an account
              </button>
            </span>
          </>
        )}
      </div>

      {/* Linked from the front door rather than only from the signup form, so
          somebody can read them before deciding to start at all. */}
      <p className="mt-4 text-xs text-slate-500">
        <a href={hrefFor({ name: "terms" })} className="hover:underline">
          Terms of use
        </a>
        {" · "}
        <a href={hrefFor({ name: "privacy" })} className="hover:underline">
          Privacy
        </a>
        {" · "}
        {/* On the front door, because somebody who was just invited arrives here
            and the app is a thing they may want before they have signed in
            anywhere. The page itself says plainly what it does on their machine
            and that they do not need it. */}
        <a href={hrefFor({ name: "download" })} className="hover:underline">
          Get the app
        </a>
      </p>

      {!canMail && (
        // Said once, plainly, before they click rather than after. The link
        // above still goes somewhere that works -- an administrator can mint a
        // code from Setup -- so this explains the route rather than apologising
        // for a missing one.
        <p className="mt-3 text-xs leading-relaxed text-slate-500">
          This install cannot send email, so there is no reset link. Ask whoever set it up for a
          reset code: they generate one, you choose the password, and they never learn it.
        </p>
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------------------

/**
 * The first-run form.
 *
 * Two steps, and the split is not decoration. Step one takes the one-time code
 * and asks the server which profile directories already exist; step two creates
 * the account and says which of them it should own.
 *
 * The listing has to be gated, because a profile slug is a person's name and the
 * login page is reachable by anything on the LAN. Gating it means it cannot be
 * fetched until the code is entered, which means the code has to be its own
 * step.
 *
 * ## Why adoption is offered at all
 *
 * The first account used to be created owning nothing, and landed on a board
 * saying "Nothing here yet" with 1340 scored roles sitting on the disk beside
 * it. The fix was a CLI command nobody new would know to run.
 *
 * Offering the profiles here closes that without reintroducing what the empty
 * default was protecting against: nothing is ticked, each is ticked separately,
 * and the consequence is written beside them. Silently granting every profile on
 * disk to whoever runs bootstrap would mean an install already holding two
 * people's records hands both to the first person to reach the page.
 */
function BootstrapForm({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<"code" | "account">("code");
  const [code, setCode] = useState("");
  const [existing, setExisting] = useState<ProfileSummary[]>([]);
  const [adopt, setAdopt] = useState<string[]>([]);
  const [newSlug, setNewSlug] = useState("");
  const [newDiscipline, setNewDiscipline] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const checkCode = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      setExisting(await bootstrapProfiles(code));
      setStep("account");
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (password !== repeat) {
      setProblem("Those two passwords do not match.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await bootstrap({
        code,
        username,
        displayName,
        password,
        adopt,
        createProfile:
          newSlug.trim() === ""
            ? undefined
            : {
                slug: newSlug.trim().toLowerCase(),
                name: displayName || username,
                discipline: newDiscipline.trim(),
              },
      });
      onDone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  if (step === "code") {
    return (
      <Shell
        title="First run"
        blurb="This installation has no accounts yet. Create the first one - it will be the administrator."
      >
        <form onSubmit={(e) => void checkCode(e)}>
          <Problem message={problem} />
          <Field
            label="First-run code"
            type="text"
            value={code}
            onChange={setCode}
            autoFocus
            hint="Printed in the server log at startup - docker compose logs seeker. It changes every restart."
          />
          <Submit busy={busy}>Continue</Submit>
        </form>
        <p className="mt-4 text-xs leading-relaxed text-slate-500">
          The code exists so that whoever reaches this page first does not simply own the
          installation. If you would rather not have it travel over the network at all, create the
          account on the host instead with{" "}
          <code className="rounded bg-slate-100 px-1">npm run user -- add</code>.
        </p>
      </Shell>
    );
  }

  return (
    <Shell
      title="Create the administrator"
      blurb="This account can manage other accounts. Being an administrator does not by itself give you anybody's profile."
    >
      <form onSubmit={(e) => void submit(e)}>
        <Problem message={problem} />
        <Field
          label="Username"
          type="text"
          value={username}
          onChange={setUsername}
          autoFocus
          autoComplete="username"
        />
        <Field label="Your name" type="text" value={displayName} onChange={setDisplayName} />
        <Field
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          hint="At least 12 characters. A phrase you can remember beats a short scramble."
        />
        <Field
          label="Repeat password"
          type="password"
          value={repeat}
          onChange={setRepeat}
          autoComplete="new-password"
        />

        {existing.length > 0 ? (
          <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3">
            <div className="text-xs font-medium text-amber-900">
              Profiles already on this machine
            </div>
            <p className="mt-1 text-xs leading-relaxed text-amber-900">
              Tick one only if it is yours. A profile is somebody&apos;s whole employment history,
              and opening it means reading theirs. Leaving them unticked is normal - they can be
              granted to their own accounts afterwards.
            </p>
            <div className="mt-2 space-y-1">
              {existing.map((p) => (
                <label key={p.slug} className="flex items-center gap-2 text-sm text-amber-900">
                  <input
                    type="checkbox"
                    checked={adopt.includes(p.slug)}
                    onChange={(e) =>
                      setAdopt((prev) =>
                        e.target.checked ? [...prev, p.slug] : prev.filter((s) => s !== p.slug),
                      )
                    }
                  />
                  <span className="font-mono text-xs">{p.slug}</span>
                  {p.name !== p.slug ? <span className="text-xs">- {p.name}</span> : null}
                </label>
              ))}
            </div>
          </div>
        ) : null}

        <div className="mb-4 rounded-md border border-slate-200 bg-slate-50 p-3">
          <div className="text-xs font-semibold text-slate-700">
            Or start a new profile
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            A blank profile for you to fill in. Leave it empty to do this later.
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <input
              className="rounded-md border border-slate-300 px-2 py-1 text-sm outline-none focus:border-slate-500"
              placeholder="slug, e.g. alex"
              value={newSlug}
              onChange={(e) => setNewSlug(e.target.value)}
            />
            <input
              className="rounded-md border border-slate-300 px-2 py-1 text-sm outline-none focus:border-slate-500"
              placeholder="field, e.g. data analysis"
              value={newDiscipline}
              onChange={(e) => setNewDiscipline(e.target.value)}
            />
          </div>
        </div>

        <Submit busy={busy}>Create the administrator account</Submit>
      </form>
    </Shell>
  );
}

// ---------------------------------------------------------------------------

function ForcedPasswordChange({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (password !== repeat) {
      setProblem("Those two passwords do not match.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      // The current password is not asked for. The account is flagged precisely
      // because somebody else chose it, so proving it proves nothing.
      await changePassword("", password);
      onDone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <Shell
      title="Choose your own password"
      blurb="The password you signed in with was set by whoever created your account, so they know it too. Nothing else loads until you replace it."
    >
      <form onSubmit={(e) => void submit(e)}>
        <Problem message={problem} />
        <Field
          label="New password"
          type="password"
          value={password}
          onChange={setPassword}
          autoFocus
          autoComplete="new-password"
          hint="At least 12 characters."
        />
        <Field
          label="Repeat it"
          type="password"
          value={repeat}
          onChange={setRepeat}
          autoComplete="new-password"
        />
        <Submit busy={busy}>Set my password</Submit>
      </form>
    </Shell>
  );
}
