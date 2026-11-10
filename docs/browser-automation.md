# Applying with Claude in Chrome

Seeker stops at a rendered PDF. Getting that PDF into an employer's hands is a
separate problem, and it is the one this document is about: driving real job
applications through a browser with the Claude in Chrome extension.

This is deliberately **not** part of the pipeline. The pipeline is
reproducible — re-run a step and you get the same artefact. Submitting an
application is the opposite: it happens once, it cannot be undone, and it is
visible to a stranger who is deciding whether to employ you. So it stays a
supervised, human-authorised activity rather than a script, and what follows is
the operating knowledge for doing it, not an automation to run unattended.

## What the pipeline hands over

| Artefact | Used for |
|---|---|
| `sync/<slug>/resumes/<id>.pdf` | the tailored resume, for roles scoring 60+ |
| `profiles/<slug>/resume-variants/*.pdf` | `full-stack`, `backend-systems`, `data-ml` — attach one to a role that did not earn a bespoke resume |
| `sync/<slug>/cover-letters/<id>.json` | the letter body, to paste into a "cover note" field |
| `sync/<slug>/jobs/<id>.json` | `talking_points` and `gap_analysis`, which answer most free-text screening questions |

## Boards, and how they differ

The distinction that matters is whether an ad is **applied for on the board** or
**handed off to the employer's own ATS**. On-platform applications can be
completed in a few minutes; a hand-off means a fresh account, a fresh form, and
often a verification email.

| Board | On-platform apply | How to tell |
|---|---|---|
| SEEK | Quick Apply | `"isLinkOut": false` in the page JSON — see `pipeline/src/applyability.ts` |
| Workforce Australia | 4-step form | employer business-profile anchor present; see below |
| Jora | never | always redirects to the source board |

`applyability.ts` resolves this for SEEK across the whole corpus without opening
a browser. On a sweep of 620 SEEK ads: 326 Quick Apply, 286 link-out, 8 unknown.

### Workforce Australia has the same split, undocumented

The federal board mixes its own listings with syndicated ones, and gives no flag
for it. `pipeline/src/workforce.ts` detects it structurally:

| | On-platform | Link-out |
|---|---|---|
| Apply control | 4-step form at `/individuals/jobs/apply/<id>` | "View more detail / apply" to `redirect.jobsurf.com.au` |
| Employer name | present, links to a business profile | **absent** |
| Description | full | truncated teaser ending in `...` |

On a NSW sweep, **77 of 126 ads were link-outs**, and "missing employer name ⇔
link-out" held for all 126. They are dropped by default (`includeLinkOuts`)
because a teaser body yields a gap analysis derived from an ad nobody has read,
and they are syndicated from boards Seeker already scrapes directly.

Two things only this board publishes before you open the form, both captured on
`RawAd`: `application_questions` and `closes_at`. The questions are the more
valuable of the two — see "Screen before you score".

Applications submitted here count toward the mutual-obligation points target for
the reporting period, which is worth knowing but is not a reason to prefer the
board over a better-matched role elsewhere.

## Mechanics that cost real time to learn

**Click by accessibility ref, never by screen coordinate.** Forms built on
Knockout or Oracle JET insert dependent fields as you go — choosing a Country
adds a State field and pushes everything below it down. A coordinate captured
from an earlier screenshot then lands on the wrong control, and the click
succeeds silently. On the Westpac form twelve declarations appeared answered and
none were; only the submit-time validator caught it. Use `find` or `read_page`
to get a `ref`, click that, and re-verify against the form's own error count.

**Upload dropzones frequently have no `input[type=file]` until activated.** Both
Workforce Australia and Oracle CX insert it on click. A *synthetic* `.click()`
runs the app's handler and materialises the input without opening the OS file
picker; `file_upload` can then target it. A real click opens a native dialog that
blocks the extension entirely.

**Verify every upload landed.** `file_upload` reporting success means the input
accepted the file, not that the page ingested it. Check the filename appears in
the attachment list before continuing. One SEEK application went out carrying the
previous employer's resume because the tool reported success, the page had not
updated, and the stale selection persisted.

**Some boards reject scripted input by design.** CAPTCHAs and Google's OAuth
account chooser check `event.isTrusted`, so synthetic events do nothing. The
extension's real input events clear the OAuth chooser. CAPTCHAs are not to be
worked around at all.

**Watch for honeypots.** Oracle CX renders a hidden field named `honeypot`
beside the real email input. Fill only the labelled field.

**Oracle CX needs no account** — an email address plus a one-time code, which can
be read from the inbox with Himalaya (`himalaya message read -a work <id>`).

## Screen before you score

`application_questions` is the cheapest filter available, because it states the
employer's own gate in their own words before any scoring effort is spent.

Two shapes are worth skipping outright:

- **No honest option exists.** A Kablamo role asked "Are you currently working as
  a mid or senior level Engineer?" and offered only *Mid level* and *Senior
  level*. With three months of professional experience either answer is a false
  seniority claim, so nothing was submitted.
- **The ad's stated must-haves are absent from `USER.md`.** Performid required
  hands-on experience with "all of" a stack including Django, Gatsby, BigQuery
  and GCP, none of which appear in the Source of Truth.

Applying anyway is legitimate as long as the answers are honest — the Performid
application was submitted with three straight *No*s and a free-text answer that
names the gap. But knowing the gate in advance is what makes that a decision
rather than a surprise.

## Guardrails carry over

Everything in `CLAUDE.md` binds what gets typed into a form exactly as it binds a
generated resume. A screening answer is generated prose about a real person's
real experience, and `validate.ts` cannot see it, so this one is on the operator:

- Answer skills questions against `USER.md`, not against the ad. If Django is not
  in a block, the answer is *No*, whatever it costs.
- Name the gap rather than dodging it. The strongest free-text answers written so
  far state the shortfall in the first paragraph.
- Do not let a "years of experience" question become a claim of years of
  *employment*. `profiles/danny/USER.md` records exactly how to answer that one.
- Never let a form's default stand unexamined. SEEK pre-fills experience and
  notice-period values from an old profile; every field gets set explicitly.

## Things only the operator can decide

Some fields are not the assistant's to fill, and work should stop and ask:

- Legal declarations — conflicts of interest, Public Official status, criminal
  convictions, dismissal history, background-check consent.
- Personal data not in the Source of Truth — date of birth, other names held.
- Anything that accepts terms or grants consent.
- Account creation and password entry.
- Career-shaping choices, such as ranking a graduate program's streams.

Batch them. One interruption answering six questions is far better than six
interruptions, and a form left half-filled while waiting is a form that times out.

## Keep a record outside the repo

`sync/` is gitignored and `status-overrides.json` is dashboard-owned, so
submissions are recorded in a plain markdown file outside the repository —
company, role, date, which resume went, how each screening question was answered,
and anything left outstanding. Without it there is no way to answer "did I
already apply here?", and a duplicate application is visible to the employer.

---

# The Pi's SEEK session

The Pi is the host that matters — it runs whether or not the laptop is awake —
and it is the host nobody looks at. Its SEEK sign-in existed in one person's head
and in a note. This is that note, written down.

## Why `seek-login-pi.sh` never worked

The script drove a headless Chromium at SEEK's sign-in page. SEEK does not
accept a password alone: it emails a code, and the page waits for it. A headless
script has nowhere to read the mail from and nowhere to type, so every run ended
at the same prompt.

The failure was quiet, which is the part worth remembering. A dead session does
not produce an error page — the cookies still render a signed-in-looking page,
the apply form loads with **zero fields**, and a completeness check over zero
fields passes vacuously. `docs/checks.md` records that as one of the four
instances of the same bug.

## What runs now

`pi-daily.sh` starts an Xvfb display, runs the apply script with
`--seek-login --auto-code`, and the script:

1. opens SEEK's sign-in page on `:99`,
2. submits the address and asks for a code,
3. reads the code out of the job-search mailbox through the Himalaya CLI —
   the same CLI and the same read-only `~/.config/himalaya` bind mount that
   step 9 uses,
4. types it, and saves the storage state to `sync/<slug>/seek-session.json`.

Then it **re-checks the session with a heartbeat rather than trusting the file**.
A saved file is not evidence of a usable session; that mistake is why
`seek-session.ts` has been rewritten twice.

VNC is not part of the automated path. It is how a person does step 1 to 4 by
hand when the automated one fails, on a machine with no screen:

```
# on the Pi
x11vnc -display :99 -localhost -nopw &
# from the workstation, tunnel and connect a viewer to localhost:5900
ssh -L 5900:localhost:5900 pi@seeker-host.local
```

## When it fails, and what that looks like

It is failing right now, and the shape is worth recording because it is the
shape it will take again:

```
[seek-login] the mailbox is not readable: Command failed:
             /usr/local/bin/himalaya -a work envelope list --page-size 1
[seek-login] no code was requested. Sign in interactively instead.
ABORTING: the automated sign-in did not produce a session. Nothing was sent.
```

The mailbox credential inside the pipeline container has stopped working, so the
code cannot be read, so the sign-in cannot complete. Nothing is sent, which is
the correct behaviour — the wrong behaviour would be applying with a session
that renders empty forms.

**The remedy needs a person**, and it is the same one either way: sign in
interactively, on a machine with a screen or through the VNC route above.

```
npm run apply -- --profile danny --seek-login
```

## Expiry produces a signal now, and this is the part that was missing

Every abort in `pi-daily.sh` used to be `log ...; exit 2`, which exits well
before the line that records the run. So a morning where the timer fired, the
sign-in failed and nothing was sent left **no trace on the dashboard at all** —
and "no completed run has ever been recorded" is also what a switched-off
machine looks like.

Aborts now go through `abort()`, which writes the reason into
`sync/run-status.json` in the words the run used, and the board shows it in red
above everything else. It is shown whether or not the run is *stale*, because a
run that gave up this morning is not stale: it ran, on time, and did nothing.

The Settings page's SEEK connection panel is the other half — it reads the saved
session's Auth0 expiry and distinguishes *expired* from *cannot tell*, never
reporting the second as the first.
