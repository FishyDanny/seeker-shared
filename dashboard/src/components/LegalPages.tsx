// Terms of use and the privacy notice.
//
// ## Why these are components rather than files in docs/
//
// `docs/getting-started.md` is served raw and renders in a browser as plain
// text, which is fine for a guide somebody reads once while setting up. These
// two are linked from the signup form, which is exactly where a wall of
// unstyled monospace reads as "this is not a real product". They are also
// reachable signed out, before `AuthGate` asks for a session, because a person
// deciding whether to sign up has no account yet.
//
// ## Every claim here has to be true of the code
//
// A privacy notice that overstates what a system does is worse than none: it is
// the same failure mode as the settings page that said "this dashboard has no
// login" for a week after it grew one, and CLAUDE.md already records why that is
// worse than silence -- it teaches people to disbelieve the accurate parts.
//
// So each statement below is one that can be checked against a file, and the
// file is named in a comment beside it. If any of these stops being true, this
// page is wrong and has to change in the same commit.
//
// The tone follows `CONSENT_TEXT` in server/src/invites.ts deliberately: short
// sentences, specific nouns, no defined terms, and it says where the machine
// physically is. The two documents are read by the same people minutes apart
// and must not sound like they came from different places.

import { hrefFor } from "../router";

export const LEGAL_VERSION = "1 October 2026";

/**
 * The two documents are one destination.
 *
 * The rail has a single Legal tab rather than two, because "terms of use" and
 * "privacy notice" are one question to somebody deciding whether to trust this
 * -- and a rail entry per legal document reads as a site with more paperwork
 * than product. The strip below is what makes one tab honest: whichever half
 * you land on, the other is named and one click away.
 */
function LegalTabs({ which }: { which: "terms" | "privacy" }) {
  const tabs = [
    { name: "terms" as const, label: "Terms of use" },
    { name: "privacy" as const, label: "Privacy notice" },
  ];
  return (
    <div className="mt-4 flex gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
      {tabs.map((t) => (
        <a
          key={t.name}
          href={hrefFor({ name: t.name })}
          aria-current={t.name === which ? "page" : undefined}
          className={
            t.name === which
              ? "flex-1 rounded-lg bg-brand-50 px-3 py-2 text-center text-sm font-semibold text-brand-800"
              : "flex-1 rounded-lg px-3 py-2 text-center text-sm font-medium text-slate-500 transition hover:bg-slate-50 hover:text-slate-800"
          }
        >
          {t.label}
        </a>
      ))}
    </div>
  );
}

/**
 * Two ways to render, because there are two ways to arrive.
 *
 * Signed out, this is the whole window: somebody reading the privacy notice
 * before deciding to sign up has no dashboard to sit inside, so the page
 * paints its own background and offers a way back.
 *
 * Signed in, it is a page in the application like any other. It used to be
 * returned above the session check unconditionally, so opening Legal from the
 * rail replaced the entire app with a bare document -- rail gone, and the only
 * way back a "Back" link that dropped them on the board. `inShell` is what the
 * caller uses to say which of the two situations this is.
 */
function Page({
  title,
  which,
  inShell = false,
  children,
}: {
  title: string;
  which: "terms" | "privacy";
  inShell?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={inShell ? "" : "min-h-full bg-slate-50 px-4 py-10"}>
      <div className={inShell ? "w-full" : "mx-auto w-full max-w-3xl"}>
        {/* Only when this page IS the window. Inside the app the rail is the
            way back, and a second one is a control that duplicates a control. */}
        {!inShell && (
          <a
            href={hrefFor({ name: "board" })}
            className="text-sm font-medium text-brand-700 hover:underline"
          >
            &larr; Back
          </a>
        )}
        <LegalTabs which={which} />
        <div className="mt-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
          <p className="mt-1 text-sm text-slate-500">
            Version {LEGAL_VERSION}. This is the whole of it — there is no other document.
          </p>
          <div className="mt-8 space-y-8">{children}</div>
        </div>
        {!inShell && (
        <p className="mt-6 text-center text-xs text-slate-500">
          Seeker · seeker.example.com ·{" "}
          <a className="hover:underline" href="mailto:contact@example.com">
            contact@example.com
          </a>
        </p>
        )}
      </div>
    </div>
  );
}

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="text-base font-semibold text-slate-900">{children}</h2>;
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="mt-2 text-sm leading-relaxed text-slate-700">{children}</p>;
}

function List({ children }: { children: React.ReactNode }) {
  return (
    <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-slate-700">
      {children}
    </ul>
  );
}

// ---------------------------------------------------------------------------

export function TermsPage({ inShell }: { inShell?: boolean } = {}): JSX.Element {
  return (
    <Page title="Terms of use" which="terms" inShell={inShell}>
      <section>
        <H>What Seeker is</H>
        <P>
          Seeker is a personal project run by the person who invited you. It searches job boards, scores what it
          finds against the record of your experience that you write yourself, drafts resumes and
          cover letters from that record, and keeps track of what happened to each application.
        </P>
        <P>
          It runs on the operator's own server. It is not a company, there is no fee, and
          there is nobody on call. Treat it as a useful tool a friend built and is letting you use,
          because that is exactly what it is.
        </P>
      </section>

      <section>
        <H>Your account</H>
        <List>
          <li>
            Use it yourself. An account is for one person and the record inside it is about that
            person.
          </li>
          <li>
            Choose a password you do not use anywhere else, and do not share it. The operator cannot read
            it — passwords are stored hashed and nothing shows one back.
          </li>
          <li>
            You can ask for your account and everything in it to be deleted at any time, and it
            will be.
          </li>
        </List>
      </section>

      <section>
        <H>What you write is yours, and it has to be true</H>
        <P>
          Everything Seeker says about you is built from the file you fill in yourself. It is
          deliberately incapable of inventing experience: a number that is not in your own record
          is rejected before a document is written, and a claim with no evidence behind it does not
          appear. That protection only works if what you put in is accurate.
        </P>
        <P>
          You are responsible for what goes to an employer over your name. Read a resume or a
          letter before it is sent. Nothing here is a judgement about whether a job is right for
          you.
        </P>
      </section>

      <section>
        <H>Applying to jobs</H>
        <P>
          Seeker can fill in an application form and, if you switch it on, send one without asking
          each time. That is off by default, it stays off until you turn it on and type a phrase to
          confirm, and every setting in it can only ever stop an application — there is no setting
          that causes one to be sent that would not otherwise have been.
        </P>
        <P>
          Job boards have their own terms, and some of them prohibit automated applications. SEEK
          and LinkedIn both do. Deciding what to switch on for which board is yours, and so is
          whatever follows from it.
        </P>
        <P>
          An application that has been sent cannot be unsent. Seeker keeps a record of every one so
          you do not apply to the same employer twice, and that record is the only copy.
        </P>
      </section>

      <section>
        <H>Job boards and other people's sites</H>
        <P>
          Seeker reads job advertisements from SEEK, Jora, Workforce Australia, employers' own
          application systems, and the Adzuna API. Those are other people's services, governed by
          their own terms, and they can change or stop answering at any time. When that happens the
          honest outcome is fewer jobs on your board, and there is nothing here that can fix it.
        </P>
      </section>

      <section>
        <H>No warranty</H>
        <P>
          Seeker is provided as it is, with no guarantee that it works, that it keeps working, that
          the machine stays online, or that anything it writes is correct. To the extent the law
          allows, the operator is not liable for anything that follows from using it — a missed
          application, a mistake in a document, a job you did not get, or data lost because a
          small home server had a bad day.
        </P>
        <P>
          Nothing here takes away rights you have under the Australian Consumer Law that cannot be
          excluded.
        </P>
      </section>

      <section>
        <H>Ending it</H>
        <P>
          Stop using it whenever you like and ask for your account to be removed. The operator can close an
          account that is being used to misrepresent somebody or to do something the job boards
          prohibit. Either way your profile directory is only deleted when you ask for it, or when
          you ask for the account to go with it.
        </P>
      </section>

      <section>
        <H>The rest</H>
        <P>
          These terms are governed by the law of New South Wales, Australia. If they change, the
          version date at the top changes with them and you will be told.
        </P>
        <P>
          Questions:{" "}
          <a className="text-brand-700 hover:underline" href="mailto:contact@example.com">
            contact@example.com
          </a>
          . See also the{" "}
          <a className="text-brand-700 hover:underline" href={hrefFor({ name: "privacy" })}>
            privacy notice
          </a>
          .
        </P>
      </section>
    </Page>
  );
}

// ---------------------------------------------------------------------------

export function PrivacyPage({ inShell }: { inShell?: boolean } = {}): JSX.Element {
  return (
    <Page title="Privacy" which="privacy" inShell={inShell}>
      <section>
        <H>Where it lives</H>
        <P>
          On the operator's own server. Not a cloud service and not a company. The
          site reaches you through Cloudflare, which carries the traffic between your browser and
          that machine.
        </P>
      </section>

      <section>
        {/* profiles/<slug>/USER.md, profiles/<slug>/search.json, and the
            sync/<slug>/ tree. Listed here in the order somebody would recognise
            them rather than the order they appear on disk. */}
        <H>What is held about you</H>
        <List>
          <li>
            <strong>The record you write.</strong> Your name, contact details, work rights,
            education and the account of your own experience that every document is built from.
            You type it and you can edit or clear any of it.
          </li>
          <li>
            <strong>What you are looking for.</strong> Job titles, location, which boards to read.
          </li>
          <li>
            <strong>What the search found.</strong> Job advertisements, the score each one got, the
            resumes and cover letters written for them, and the PDFs.
          </li>
          <li>
            <strong>Your own notes.</strong> Statuses, priorities, closing dates, contacts you
            confirmed, answers you gave to application questions, and which applications you
            authorised.
          </li>
          <li>
            <strong>Documents you upload.</strong> A resume, a transcript, a reference letter, kept
            under your profile so entries for your record can be drafted from them. Nothing Seeker
            writes ever quotes one; they are transcribed from, never generated from. A Word file is
            kept as its text, a Google Drive or Google Docs link is fetched once and kept like an
            upload, and a note you type is kept the same way.
          </li>
          <li>
            {/* server/src/network.ts reads it; the email column is dropped on import. */}
            <strong>LinkedIn connections you import, if you do.</strong> The Connections.csv from
            your own LinkedIn data export: each connection&apos;s name, employer, position, profile
            link and the date you connected. Their email addresses are dropped on import and never
            kept. It is used only to show you roles at companies where somebody you know works;
            nobody in it is ever contacted, and Remove deletes the file.
          </li>
          <li>
            {/* pipeline/src/ai/usage.ts writes it; server/src/usage.ts adds it up. */}
            <strong>How much of the AI your profile used.</strong> For each request the AI answered
            on your behalf: the day, which step asked (scoring, a letter, drafting from a document),
            which model, and how many tokens it used. It exists so the cost of the AI this install
            pays for can be settled up. It records how much, never what was said.
          </li>
          <li>
            <strong>Your account.</strong> Username, display name, a hash of your password, which
            profile you own, whether you asked for email notifications and at which address, and
            whether you agreed to mailbox reading.
          </li>
          <li>
            <strong>Sign-in attempts.</strong> Counts against a username and an IP address, so a
            stranger cannot guess at passwords indefinitely.
          </li>
          <li>
            {/* scripts/pi-daily.sh runs scripts/backup.sh each night. */}
            <strong>A nightly backup.</strong> An archive of every profile on the machine is taken
            each night, so a failed disk does not lose your record. It is kept on the same machine
            and it holds the same things listed above, nothing more.
          </li>
        </List>
        <P>
          Passwords are stored hashed and never in the clear. No password for a job board account is
          stored at all — Seeker records that a login exists and where you filed the password
          yourself, and there is no field for the password.
        </P>
      </section>

      <section>
        <H>Who can see it</H>
        <List>
          <li>
            <strong>You.</strong> An account sees only the profile listed against it. Asking for
            somebody else's answers 404 rather than a refusal, because a refusal confirms it exists.
          </li>
          <li>
            <strong>The pipeline itself</strong>, which runs overnight and reads every profile to do
            the searching. Every request it makes is written to the log.
          </li>
          <li>
            {/* server/src/auth.ts -- impersonationRefusal, one hour, re-checked
                each request, method-gated to reads. */}
            <strong>The operator, as administrator.</strong> They can open your dashboard as you for up to an
            hour. It is read-only, a banner names both of you the whole time, every request is
            logged with both usernames, and it cannot reach your password or your access tokens.
            This exists so that "it says nothing here yet" can be looked at rather than guessed at
            over a message.
          </li>
        </List>
        <P>
          {/* server/src/auth-routes.ts -- listUsers, the only shape carrying
              notify_email. Stated because it is a real disclosure and a notice
              that omits it is the overstatement this page is written against. */}
          The administrator's screen lists each account's username and the email address it
          supplied, so that somebody can be helped or written to, and each profile's use of the
          AI as totals for the month and overall, so its cost can be settled. It carries nothing else: no
          signup dates, no last-seen, nothing about who has been using Seeker or when. Seeker
          records no sign-in times at all, and the signup date it does record is not sent to that
          screen — an earlier version of this page said the screen simply did not display it,
          which was true of the page and not of what the browser received. Reading what is{" "}
          <em>inside</em> an account is the separate, announced act above.
        </P>
        <P>
          Nothing is sold, and nothing is shared with anybody else. There is no analytics, no
          advertising and no tracking on this site.
        </P>
      </section>

      <section>
        <H>Your email, only if you say so</H>
        <P>
          Seeker can read the mailbox you point it at, to find out what employers said about
          applications you already sent. It is off unless you turn it on, the permission asked for
          is read-only, and no record of consent means no — there is no way to end up with this
          switched on by default or by accident.
        </P>
        <P>
          For each message it might be about an application, one small model call classifies it. It
          records what kind of reply it is, the employer's own sentence word for word, and which
          application it appears to be about. It never changes the status of an application on its
          own, and nothing is ever concluded from an absence of replies.
        </P>
        <P>
          Turn it off in Settings and no mailbox of yours is read again. What was already recorded
          stays until you ask for it to go.
        </P>
      </section>

      <section>
        <H>Where information goes outside this machine</H>
        <List>
          <li>
            <strong>Job boards</strong> — SEEK, Jora, Workforce Australia, employers' own
            application systems and the Adzuna API are read to find advertisements. Nothing about
            you is sent to them by the search itself.
          </li>
          <li>
            <strong>Employers</strong> — when you apply, the resume, letter and form answers you
            authorised go to them. That is the point, and it cannot be undone afterwards.
          </li>
          <li>
            {/* Three routes for judgement: CLAUDE.md "Judgement arrives by one of
                three routes". Which one is in force is shown on the AI page. */}
            <strong>A model, to score a job and write for it.</strong> Scoring an advertisement
            against your record, writing the resume and letter for it, and drafting entries for your
            record from a document you uploaded all need a model. Which one depends on how this
            install is set up, and the AI page says which is in force:
            <List>
              <li>
                <strong>Anthropic</strong>, when your own Claude does the work. The advertisement
                and the parts of your record being cited are what it sees.
              </li>
              <li>
                <strong>OpenAI</strong>, when this install is set up with an API key. The same
                advertisement and the same parts of your record go there instead, for the score,
                the resume and the letter; an uploaded resume goes there to be drafted from; and,
                if you turned mailbox reading on, each candidate message goes there to be classified.
              </li>
              <li>
                <strong>A model on this machine</strong>, when neither of the above is set up. Nothing
                leaves the machine on that route. It is only ever asked to choose between sentences
                already in your record, never to write one.
              </li>
            </List>
          </li>
          <li>
            {/* pipeline/src/contact-provider.ts (HUNTER_API_KEY), pipeline/src/adzuna.ts */}
            <strong>Hunter and Adzuna</strong> — Hunter is asked for a contact address at an
            employer's domain when you run contact discovery, and Adzuna is asked for job
            listings. Both receive the employer's name or domain and the search terms. Neither
            receives anything about you.
          </li>
          <li>
            {/* server/src/intake.ts -- fetchGoogleDocument, Google's hosts only. */}
            <strong>Google</strong> — when you add a document by its Google Drive or Google Docs
            link, it is fetched from Google once, at that moment. Google sees a request for that
            document and nothing else about you.
          </li>
          <li>
            {/* server/src/mail.ts */}
            <strong>Resend</strong> — sends the confirmation, reset and digest emails this site
            sends you, when the install is set up with it. It sees your address and the message.
          </li>
          <li>
            <strong>Cloudflare</strong> — carries the connection between your browser and the Pi.
          </li>
        </List>
        <P>
          If you never apply, nothing of yours ever reaches an employer. Which model route is in
          force is not a secret: the AI page names it, and the record of every score and letter
          names the instrument that produced it.
        </P>
      </section>

      <section>
        <H>Cookies</H>
        <P>
          One cookie, which keeps you signed in. It cannot be read by scripts on the page, it is not
          used to track you, and there is no third-party cookie on this site. A second, short-lived
          one exists only while an administrator is viewing an account, and the banner is on screen
          the whole time it does.
        </P>
      </section>

      <section>
        <H>Getting a copy, and getting rid of it</H>
        <P>
          Setup has an export that downloads everything Seeker holds about you as one zip file: your
          record, the documents you uploaded, every evaluation, every resume and letter, and your
          own notes. You can take it whenever you like without asking. It does not include your
          account entry (your address, password hash and consent record), which is a record of an
          installation rather than of a career.
        </P>
        <P>
          Ask, and your account, your profile directory, your uploads and the nightly backups that
          hold them are deleted. That is done by hand, by the operator, and confirmed to you when it is
          done. What has already gone to an employer is gone from your side only — Seeker cannot
          unsend anything. Removing an account on its own never deletes the profile, deliberately,
          so that losing a login is not the same as losing your career record.
        </P>
        <P>
          Nothing is deleted on a schedule. Your record, and the backups of it, stay until you ask
          for them to go.
        </P>
      </section>

      <section>
        <H>Asking</H>
        <P>
          Everything above is a description of what the software actually does, and you are welcome
          to ask how any of it works. Write to{" "}
          <a className="text-brand-700 hover:underline" href="mailto:contact@example.com">
            contact@example.com
          </a>
          . See also the{" "}
          <a className="text-brand-700 hover:underline" href={hrefFor({ name: "terms" })}>
            terms of use
          </a>
          .
        </P>
      </section>
    </Page>
  );
}
