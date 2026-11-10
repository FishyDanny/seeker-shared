// Where somebody gets the app.
//
// Reachable signed out, because the person who most needs it has just been
// invited and has not signed in anywhere yet. It says what the app does, what it
// needs, and — plainly — what it will and will not do on their machine, because
// installing something that runs unattended is a decision and they should be
// making it with the facts.
//
// The download links are read from the server rather than hardcoded, so a page
// that offers a build is a page where that build exists. An installer link that
// 404s is the same defect as a Register link on an install that refuses signups.

import { platformAvailability } from "../download-platform";
import { useEffect, useState } from "react";
import { fetchDownloads, type DesktopBuild } from "../api";

function platformLabel(id: string): string {
  if (id === "win") return "Windows";
  if (id === "win-zip") return "Windows (no installer)";
  if (id === "mac") return "macOS";
  if (id === "linux") return "Linux";
  return id;
}

/** Extra words for the formats that need them. */
function platformNote(id: string): string | null {
  if (id === "win-zip") {
    return "A folder in a zip. Unzip it wherever you like and open Seeker.";
  }
  return null;
}

/** Which build to put first, guessed from the browser and never insisted on. */
function likelyPlatform(): string {
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return "win";
  if (/Mac OS X|Macintosh/i.test(ua)) return "mac";
  if (/Linux|X11/i.test(ua)) return "linux";
  return "";
}

export default function DownloadView(): JSX.Element {
  const [builds, setBuilds] = useState<DesktopBuild[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetchDownloads()
      .then(setBuilds)
      .catch((err: unknown) =>
        setProblem(err instanceof Error ? err.message : "could not check for downloads"),
      );
  }, []);

  const mine = likelyPlatform();
  // "win-zip" is a Windows build too. Without this, a Windows visitor is offered
  // the zip and told it is not theirs.
  const isMine = (platform: string): boolean => platform === mine || platform === `${mine}-zip`;
  const availability = platformAvailability(builds ?? [], mine);
  // Whatever this page was actually reached on, trailing slash removed to match
  // what the app stores.
  const origin = window.location.origin.replace(/\/+$/, "");
  const ordered = (builds ?? [])
    .slice()
    .sort((a, b) => (isMine(a.platform) ? -1 : isMine(b.platform) ? 1 : 0));

  return (
    <div className="mx-auto max-w-2xl px-6 py-12">
      <h1 className="text-2xl font-semibold text-slate-900">Seeker for your computer</h1>
      <p className="mt-2 text-slate-600">
        The app searches job boards from your own machine and puts what it finds on your dashboard
        — the same dashboard you see here. You do not need it: everything works in this browser.
        It exists because searching properly means opening job sites like a person does, and that
        works better on a computer that is yours.
      </p>

      <section className="mt-8 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">Download</h2>
        {builds === null && problem === null && (
          <p className="mt-2 text-sm text-slate-500">Checking…</p>
        )}
        {problem !== null && <p className="mt-2 text-sm text-rose-700">{problem}</p>}

        {builds !== null && ordered.length === 0 && (
          // Said as a fact rather than shown as an empty area. A page with no
          // buttons on it reads as broken; "not built yet" is a different thing
          // and somebody can ask about it.
          <p className="mt-2 text-sm text-slate-600">
            No installer has been published for this site yet. Ask whoever invited you — everything
            here works in your browser in the meantime.
          </p>
        )}

        {/* Builds exist, and none of them runs on the machine this is being
            read on. Said above the list rather than instead of it: the list is
            still useful to somebody who has another computer, and hiding it
            would answer a smaller question than they asked. */}
        {availability.kind === "none_for_yours" && (
          <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            There is no {platformLabel(availability.theirs)} version yet — what is below will not
            open on this computer. Everything works in this browser without it, and you can come
            back to this page from another machine.
          </p>
        )}

        {ordered.length > 0 && (
          <ul className="mt-3 space-y-2">
            {ordered.map((build) => (
              <li key={build.platform}>
                <a
                  href={build.url}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-4 py-3 hover:border-brand-400 hover:bg-brand-50"
                >
                  <span className="font-medium text-slate-800">
                    {platformLabel(build.platform)}
                    {isMine(build.platform) && (
                      <span className="ml-2 rounded-full bg-brand-100 px-2 py-0.5 text-xs font-medium text-brand-800">
                        yours
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-slate-500">{build.size}</span>
                </a>
                {platformNote(build.platform) !== null && (
                  <p className="mt-1 px-1 text-xs text-slate-500">{platformNote(build.platform)}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/*
        The address, on the page that is being served from it.

        The app opens on "Where is your dashboard?" and said "whoever invited you
        will have sent you the address" -- which is the product telling somebody
        to go and ask a person, for a fact this page already knows. It is the
        address that just worked for them: they are reading it over that origin.

        Read from the browser rather than from anything configured, because a
        configured value can be wrong and this one cannot: if it were, this page
        would not have loaded.
      */}
      <section className="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">After you open it</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-700">
          It asks where your dashboard is. It is this address — the one you are reading this
          on:
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="rounded-md bg-slate-100 px-3 py-2 font-mono text-sm text-slate-800">
            {origin}
          </code>
          <button
            type="button"
            onClick={() => {
              // Swallowed: a browser that refuses the clipboard is not a reason to
              // break the page, and the address is on screen to be typed either way.
              void navigator.clipboard?.writeText(origin).then(
                () => setCopied(true),
                () => undefined,
              );
            }}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Then it asks you to sign in, on this same site, inside the app. It never sees your
          password.
        </p>
      </section>

      <section className="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">What it does on your computer</h2>
        <ul className="mt-3 space-y-2 text-sm leading-relaxed text-slate-700">
          <li>
            <strong className="font-semibold">It searches.</strong> It opens job boards, reads the
            ads, and sends them to your dashboard, where they are scored against what you have
            actually done.
          </li>
          <li>
            {/*
              Scoped to SEEK, because that is the only board it can send to.

              This said "It can apply" flatly. True of a SEEK role driven through
              a session the person signed in to themselves, and false of every
              employer’s own board — which are the ones a newly registered account
              is most likely to have added. Those forms are behind a captcha, so
              nothing may submit them; Seeker fills the answers in and the person
              presses send. CLAUDE.md records the measurements.
            */}
            <strong className="font-semibold">
              It can send applications on SEEK, and only if you switch that on here.
            </strong>{" "}
            Applying is off for every account until you turn it on in Settings, which asks you to
            type a phrase on purpose. You set how many a day and how good a match a job has to be,
            and the app cannot change either of those — it reads them from here every time. It will
            never apply to the same job twice, and it stops rather than continuing if it cannot
            check what has already been sent.
          </li>
          <li>
            <strong className="font-semibold">Everywhere else, it fills the form in and you send it.</strong>{" "}
            Employers who run their own job board put a “prove you are human” check on the
            application, so nothing can submit one for you. Seeker reads the form, answers every
            question it can from your profile, and shows you the rest — you open the page and
            press send yourself.
          </li>
          <li>
            <strong className="font-semibold">It never sees your password.</strong> You sign in on
            this same site, inside the app, exactly as you would here. Afterwards it asks your
            account for a key of its own, which you can remove from the AI page whenever you like.
          </li>
          <li>
            <strong className="font-semibold">Your record stays here.</strong> The app keeps no
            copy of your profile, your saved jobs or your notes. It reads what it needs at the
            start of each search and hands the results back.
          </li>
          <li>
            <strong className="font-semibold">It downloads a browser on first run.</strong> About
            150 MB, kept with the app, separate from the browser you use. Job boards have to be
            opened properly to be read properly.
          </li>
          <li>
            <strong className="font-semibold">It runs once a day, while it is open.</strong> You
            choose the time. If your computer is asleep then, it runs when you next open it.
          </li>
        </ul>

        {/* The same facts as a glance. The paragraphs above are the honest
            version and the list is the one somebody actually scans, with the
            three refusals given the same weight as the five abilities. */}
        <ul className="mt-4 grid gap-1.5 border-t border-slate-100 pt-4 text-sm text-slate-600 sm:grid-cols-2">
          <li className="flex gap-2"><span className="text-emerald-600" aria-hidden="true">✓</span><span>Searches SEEK, Jora and employers&rsquo; own boards from a real browser here</span></li>
          <li className="flex gap-2"><span className="text-emerald-600" aria-hidden="true">✓</span><span>Signs you in to SEEK on the real site, in a window you drive</span></li>
          <li className="flex gap-2"><span className="text-emerald-600" aria-hidden="true">✓</span><span>Sends applications on SEEK, under the policy you set on the website</span></li>
          <li className="flex gap-2"><span className="text-emerald-600" aria-hidden="true">✓</span><span>Opens an employer&rsquo;s own application form for you to finish</span></li>
          <li className="flex gap-2"><span className="text-slate-500" aria-hidden="true">✕</span><span className="text-slate-500">Scores, writes or renders anything — that stays on the server, where the record is</span></li>
          <li className="flex gap-2"><span className="text-slate-500" aria-hidden="true">✕</span><span className="text-slate-500">Keeps a copy of your board, your statuses or your notes</span></li>
          <li className="flex gap-2"><span className="text-slate-500" aria-hidden="true">✕</span><span className="text-slate-500">Decides to apply to anything. The policy does, and it is off until you turn it on</span></li>
          <li className="flex gap-2"><span className="text-slate-500" aria-hidden="true">✕</span><span className="text-slate-500">Sees your password, or submits an employer&rsquo;s own form</span></li>
        </ul>
      </section>

      <p className="mt-6 text-xs leading-relaxed text-slate-500">
        Your computer may warn you about opening an app downloaded from the internet. That warning
        appears for anything not signed with a paid developer certificate, and it is telling you
        the truth: it does not know who made this. Only continue if you trust whoever sent you
        here.
      </p>
    </div>
  );
}
