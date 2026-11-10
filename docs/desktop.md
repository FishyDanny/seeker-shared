# The desktop app

`desktop/` is an Electron app somebody downloads from the website and runs on
their own computer. It searches job boards and hands what it finds back to the
dashboard.

It exists because of two things that do not fit on one small server: scraping
needs a real browser per person, and a Raspberry Pi running Playwright for five
people does not stay a Raspberry Pi running Playwright for twenty.

---

## The one decision everything else follows from

**The server owns the record. The app is a worker.**

The app holds no board, no statuses, no notes, no ledger. It pulls what it needs
at the start of every run and pushes results at the end, and nothing ever syncs
back the other way.

That is what answers "sync the dashboards between the app and the website":
there is one dashboard, and both the browser and the app window point at it. The
window is not a copy of the site, it *is* the site, in a `WebContentsView`.

Two-way sync is refused rather than not-yet-built.
`sync/<slug>/submission-ledger.json` is append-only and irreplaceable, and
CLAUDE.md is exact about the cost: overwriting one host's copy with another's
"does not lose a file, it re-applies to an employer". `sync-pi.mjs` already needs
three categories of file to move artefacts safely between **two** hosts. An
arbitrary number of laptops multiplies that, and the failure is invisible until
somebody applies to the same employer twice where they can see it.

---

## What it can and cannot do

**It gathers ads, and it applies.** `build.mjs` compiles six pipeline steps into
the app: the five board sweeps and `apply.ts`. Filtering, scoring and rendering
stay on the server, where the record is and where the guardrails already run.

**It can apply, and this reverses what this document first said.** The original
rule was: `apply.ts` is not in the bundle, because an application needs a
standing policy, an authorisation recorded against a specific plan, and that
plan's hash, and a laptop has none of the three.

That was a statement about what the app *had*, not about what it could have. All
three are now real:

- **The policy** is pulled from the server each run, in the shape
  `loadPolicy` parses, and cannot be edited here. A worker that could rewrite its
  own limits would not be bound by them.
- **The authorisation** goes through `POST /api/jobs/:id/apply/authorise` with
  the plan's hash, exactly as on the Pi — using a *personal* token, never
  `SEEKER_SERVICE_TOKEN`. That is the one principal which bypasses ownership, and
  a copy of it on a friend's laptop would let that machine read everybody's
  record.
- **The submission ledger** is pulled before the run and each entry pushed the
  moment it is written. This is the one that made the original rule right at the
  time: without it a laptop's duplicate check cannot see what the server already
  sent, and would write to those employers again where they can see it.

`autopilot.ts` refuses to consider anything if it cannot read the shared record.
An empty ledger and an unreachable one look identical to a duplicate check, and
only one of them is safe to act on.

**Nothing in the app decides to apply.** The policy decides, it is off until
somebody types a phrase on the website to turn it on, and every field in it can
only ever *stop* an application. The confirmation dialog in the app is not a
second authorisation and must never become one — it stops somebody pressing a
button by accident, and that is all.

**Before it applies, it pulls what it is applying with.** The autopilot reads
evaluations, ads, resumes and letters from local disk, and until 29 September
2026 nothing ever put them there, so the app's Apply button always found nothing
eligible. `pullApplyBundle` now fetches `GET /api/worker/apply-bundle` and
replaces the app's working copies whole before every apply. It is a copy, never
a record, and nothing flows back.

**The dashboard's launchpad can start the same work.** When the site is shown
inside the app, `site-preload.ts` lets its buttons run a search, an application
run, or the whole workflow on this machine. Every call is one the strip already
offered, applying still goes through the native dialog, and `main.ts` refuses
any invoke whose frame is not the configured server. `docs/launchpad.md`
records the rest.

**Signing in to SEEK happens here, interactively.** The Pi uses `--auto-code`
because nobody is sitting at it, which needs a mailbox. A laptop has a person and
a screen, so it uses `captureSession`: SEEK opens, they sign in themselves, the
session is saved. Seeker never sees the password — SEEK's candidate login does
not have one.

**It earns no privileges.** Everything it pushes goes through `POST /api/raw`,
which hands the batch to `write-raw.ts` — the body floor, the truncation checks,
the recomputed hash, the stamped timestamp. A worker cannot write a file the
server would not have written itself.

**It never sees a password.** Sign-in happens on the real site inside the view.
Afterwards `mintToken` asks that signed-in session for a personal access token,
named after the machine so it can be told apart from others and revoked on the
AI page.

---

## How a step runs, and why that was the hard part

`pipeline/src/worker.ts` spawns `npx tsx src/scrape.ts`. That is right on a
machine with a checkout and impossible on one without — and a machine without
one is the entire point of this app.

So `build.mjs` compiles the scrapers to CommonJS with esbuild at build time, and
the app forks those under Electron's own Node.

**The pipeline source is the input, never a copy.** There is still one
implementation of a board sweep in this repository. If a scraper changes, the
next build picks it up; if it stops compiling, the build fails rather than the
app shipping last week's version.

Three traps, all closed, all of which would have been silent:

- **`import.meta.url` is empty under CJS.** `pipeline/src/paths.ts` derives
  `REPO_ROOT` from it, and `ROOT` falls back to `REPO_ROOT` whenever
  `SEEKER_ROOT` is unset — so a scraper would have read and written under the
  filesystem root without failing at all. `build.mjs` defines it.
- **A step removed from the list stays on disk.** `dist/steps/` is cleared
  before each build, because the app forks whatever is there, so a step
  deliberately removed would go on running.
- **`app.asar` is not a filesystem.** Playwright reads its own browser registry
  off disk and the compiled steps are forked as real files, so both are in
  `asarUnpack` and `unpackedRoot()` resolves them. In development there is no
  archive and both paths are identical — this breaks only in the packaged build,
  which is the one nobody runs until it is in front of somebody else.

---

## Chromium

Downloaded on first run into the app's own data directory, not shipped.

150 MB in an installer is what makes people abandon one, and it would be 150 MB
again on every update. The wizard says how big it is before asking, and shows the
installer's own output while it runs.

`chromiumPresent()` checks for a directory Playwright would have created rather
than a flag the app set. A flag survives the directory being deleted, and then
the app reports itself ready and every scrape fails to launch.

---

## Building it

```
cd desktop
npm install          # PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD is set in .npmrc
npm run build        # esbuild: the app, and the six pipeline steps
npm start            # run it
node test/shell.mjs  # walk the wizard in a real browser, with the bridge stubbed
npm run dist:win     # a portable zip, signed if a certificate is set
```

Put the resulting installer in `downloads/` on the host. `server/src/downloads.ts`
lists what is there; the page offers what exists and says plainly when nothing
does.

### Signing

Wired, not bought. `docs/signing.md` says what to buy and what to set; when a
certificate exists in the environment the same build command signs, and with none
it produces the unsigned zip it produces today. **Nothing needs changing in the
project when you buy one.**

That is decided in `electron-builder.js` rather than fixed, because hardcoding
either answer breaks the other case: with a certificate `signAndEditExecutable`
must be on or nothing is signed, and without one, on a Windows machine that
refuses symlinks, turning it on makes the build fail while extracting the
`winCodeSign` cache — so an unsigned build becomes impossible for a reason that
has nothing to do with signing.

The config lives in `build-config.json` and **not** in package.json's `build`
field, which is not a style choice: electron-builder prefers that field over the
config file, so leaving it there means a bare `electron-builder` silently uses the
fixed config and the conditional never happens.

---

## What is not built

- **Auto-update.** Nothing checks for a new version. It is its own subsystem and
  it wants signing first, because an update channel that ships unsigned binaries
  is a worse idea than no update channel.
- **A tray icon and running with the window closed.** The schedule only fires
  while the app is open, and the wizard says so.
- **macOS and Linux builds.** Configured in `package.json`, never produced —
  each needs building on its own platform.
