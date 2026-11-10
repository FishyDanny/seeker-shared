# Seeker master plan

24 September 2026. **This document supersedes `2026-09-23-improvement-plan.md`.**
That file is still the detailed reference for the mechanics of each fix (it
holds file:line, change and check for the phase 0–7 items). This document is
the single place to start. It adds the new-user UX review, the design
direction, output quality, multi-user and privacy work, operations, and the
decisions only the owner can make.

## Contents

1. What this is based on
2. Urgent: confirmed this session
3. What Seeker should be, in one paragraph
4. A new user's walk through the app (screenshot critique)
5. Design direction: professional, minimalist, straightforward
6. The work, by phase
7. Decisions only you can make
8. How we will know it worked
9. Risks
10. Sources

---

## 1. What this is based on

- **Six code audits.**
  - Dashboard UI and UX.
  - The nightly pipeline and autonomy.
  - Server API design.
  - Onboarding, multi-user use and privacy.
  - Scoring and document quality.
  - Operations, the desktop app, MCP, cost and docs.
- **A live walkthrough in a real browser.** It ran against an isolated copy of
  the data (`SEEKER_ROOT` pointed at a scratch directory) with two accounts:
  - **Alex**, a brand-new user with a freshly scaffolded profile.
  - **Demo**, a copy of danny's real board.

  Nothing touched the Pi, the live site or real accounts.
- **Measurements taken in that browser:** words on each page, page height,
  buttons, Save buttons, distinct font sizes, and low-contrast text.
- **Re-checks of the most serious claims** against the running server
  (section 2).
- **A cited research brief** on UX practice and competitors:
  `2026-09-24-ux-review/ux-research.md`.

Screenshots are in `docs/plans/2026-09-24-ux-review/`.
- The new-user shots (`01-*` to `17-*`, `c12b`, `c13a`) can be committed.
- The populated shots are named `private-*` and are **gitignored**, because
  they show real applications and employers. They stay on this machine only.

Three things in the screenshots come from the test setup, not the product, so
they are not counted as findings:
- the "Signed in · 0h ago" age, because copying the files reset their
  timestamps;
- `localhost:4399` in the MCP snippet;
- "No installer has been published", because `downloads/` resolves under the
  scratch root.

---

## 2. Urgent: confirmed this session

Each item below was reproduced or read directly. The first two affect people
other than danny. Fix them before anything else in this plan.

### U1. One account can read another account's cover letters and contacts (reproduced)

**Reproduction.** Signed in as `alex`, which owns only `alex`:

```
GET /api/jobs/..%2F..%2Fdanny%2Fcover-letters%2F<id>/cover-letter?profile=alex
  -> 200, danny's letter, including his phone, email and street suburb
GET /api/jobs/..%2F..%2Fdanny%2Fcontacts%2F<id>/contacts?profile=alex
  -> 200, danny's contact research
```

**Where:** `server/src/index.ts:2523` (GET cover-letter) and `:2626`
(GET contacts) never call `isSafeJobId`. The helpers join the id straight into
a path (`cover-letters.ts:193` `readGenerated`, `contacts.ts` `readReport`),
and Express decodes `%2F` inside route parameters.

**Scope:**
- The PATCH and DELETE cover-letter routes read through the same helper.
- Their writes land in the caller's own `cover-letter-edits.json`, so this is a
  cross-profile **read**, not a write.
- It is still a breach of the one rule `resolveDirs` exists for, on a server
  reachable from the internet (the Cloudflare tunnel) that holds other
  people's records.

**Fix:**
1. Reject unsafe ids **inside** the helpers, in `readGenerated`, `readReport`,
   `readContactState` and every sibling that joins an id into a path, so a
   route added later is safe by default. This is the same one-place principle
   as `resolveDirs`.
2. Add the route guard as well.
3. Add a test that fails if **any** route under `/api/jobs/:id` returns 200 for
   an id containing `..` or `/`. Enumerate the routes from the router rather
   than from a list somebody has to maintain.
4. Then check the Pi's access logs for `%2F..` or `..%2F` in request paths.

### U2. A deleted account keeps being processed, possibly including applications

- `pi-nightly-all.sh:83` runs every directory that has a `USER.md`.
- Removing an account deliberately leaves the profile directory.
- So a removed person's profile is still scraped every night.
- If their policy was on, the autopilot still sends applications in their name.

That is a consent problem, not housekeeping: the person who agreed is no longer
an account, and nobody can see or stop what is sent. **Fix:** the nightly and
the autopilot run a profile only if an account in `users.json` owns it. An
owned profile that the run skips is logged by name. The directory is still
never deleted.

### U3. Rate limits are probably shared by the whole internet (verified the cause)

There is no `app.set("trust proxy")` anywhere in `server/src`. Behind
cloudflared, every request's `req.ip` is therefore the tunnel container's
address. The effects (inferred from that cause, not reproduced):
- 30 failed sign-ins from anyone locks out everyone's sign-in
  (`throttle.ts:74`).
- 5 registrations anywhere freeze registration for everyone (`self-serve.ts:220`).

**Fix:** trust exactly the tunnel hop, and key limits on `CF-Connecting-IP`.

### U4. The privacy notice says things that are no longer true (read)

`LegalPages.tsx:401-411` says OpenAI is used "only to classify a mailbox
message … It writes no score, no resume and no letter", and "If you never turn
on mailbox reading, nothing of yours ever reaches OpenAI." Since 31 August,
CLAUDE.md's API-key route sends the ad and your record to a provider for
**scoring, resumes and letters** (`ai-score.ts`). `draft-blocks.ts` sends an
uploaded resume too.

Other statements that are false today:
- "Nothing is kept on a schedule": `pi-daily.sh:123` archives every profile,
  every night.
- The export is "everything": it skips uploads (`export.ts:120-123`).
- Deletion on request is manual and incomplete.

**Fix:** rewrite the page from what the code does. Bump `LEGAL_VERSION`. List:
- every processor: Anthropic, OpenAI, the local router, Resend, Cloudflare;
- backups;
- uploads;
- how deletion actually works.

### U5. Sign-up breaks for anyone whose name is not plain ASCII (reproduced)

Registering as `Nguyễn Văn An` returned `scaffold_failed`; the log says
`unsafe name: Nguy?n Van An`. `self-serve.ts` accepts the name, then
`pipeline-run.ts:185,529` refuses anything outside `[A-Za-z0-9 ,.'()\/-]`.
Names such as José, Nguyễn and any CJK name, and disciplines such as "R&D" or
"C++", all fail at the front door. The same mismatch exists for email
addresses (`verify-email.ts:92` against `pipeline-run.ts:98`).

**Fix:** pass the name to `profile-new.ts` as data (for example a JSON file or
stdin), not as a pattern-checked argument, and accept any printable Unicode.
Test with the names above.

### U6. On an install that cannot send mail, registration is a dead end (reproduced)

What happened on an install with no mail transport:
1. Sign-up succeeded (`verification_sent: false`).
2. Sign-in then answers `email_unconfirmed`, with text saying the link "was
   sent when you signed up". It was not.
3. Nothing lets the person in.

**Fix:** either do not offer registration unless mail is configured (the rule
CLAUDE.md already applies to the Register link), or skip confirmation where no
transport exists and say so. Never tell someone an email was sent when it was
not.

### U7. Resume headlines are the ad's title copied verbatim, seniority included

`targetTitle()` (`scoring/resume.ts:94-96`) strips a seniority word only at the
start of the title. In 1,181 of 1,241 deterministic resumes the headline is the
ad title, and 21 contain seniority words, for example "Engineering Manager" and
"Cyber Security Engineering Lead". That breaks guardrail 6 on disk.

None of the 16 resumes Seeker actually sent had an inflated headline
(`apply-runs/` checked). Some still read as copies of the ad, for example
"Automation Testers (Junior & Intermediate)" and "Associate / Trainee /
Graduate AI Engineer (Financial Crime)".

**Fix:** build the headline from the profile's own recorded title or target
role, never from the ad. Add a headline check to `validate.ts` that compares it
against USER.md, like the numbers check.

### U8. Scores from two scorers are mixed wherever it matters, except the autopilot

- The deterministic scorer puts 57% of danny's ads at 60 or above. The skill
  puts 12.8% there.
- The skill has never scored 90+. The deterministic scorer put 349 ads at 90+.
- The tailoring threshold, the letter threshold, `apply-plans` and the audit
  all treat the two scales as one.

That is why the Roles tab opens on a keyword-scored **99** with nine
requirements unmet (screenshot `private-27b-demo-job-fold`), why 1,241 roles
got 3–4 page resumes, and why the audit reports 1,265 "shortlisted" roles
without a letter.

**Fix:** see §6, phase 6 (Q1).

---

## 3. What Seeker should be, in one paragraph

Competing products (LazyApply, JobCopilot, AIApply, LoopCV) sell **volume**,
and their reviews complain about **relevance, fabrication and lack of control**:
- LazyApply has a Trustpilot score of 2.1/5.
- Reviewers report screening answers filled incorrectly and applications sent
  to irrelevant roles.
- Recruiters describe being flooded with generic AI applications.

Seeker's guardrails are the opposite position, and the product should say so
plainly:

> **Seeker finds the jobs you are actually qualified for, writes applications
> that only say true things about you, sends the ones it is allowed to, and
> hands you the rest ready to send.**

Every screen should reinforce three promises: **it is honest** (nothing
invented), **it is visible** (you can always see what it did, why, and what it
will do next), and **you are in control** (limits, pause, and nothing
consequential without your agreement). The current UI keeps all three promises
in its behaviour, then buries them in paragraphs of explanation. The redesign
is mostly about **saying less and showing more**.

---

## 4. A new user's walk through the app

**The persona:** somebody who has heard that Seeker can automate their job
applications. They are not technical, not patient, and not yet convinced.
Their question at every screen is *"how far am I from it applying for me?"*

Each finding gives what they see, the evidence, why it matters (with the
principle), and the fix.

### 4.1 Sign in and register (`01-signin.png`, `02-register.png`)

| What they see | Evidence | Principle | Fix |
|---|---|---|---|
| The tagline "Job search, with the receipts kept" is clever but doesn't say what the product does | `01-signin` | Clarity over personality (Mailchimp) | "Finds jobs that fit you, and applies with only true things about you." |
| A paragraph about reset codes under the sign-in form | `01-signin`, 86 words on a 2-field page | Hick's law, cognitive load | Move it behind the "Forgot your password?" link |
| The sign-up promises "about ten minutes" | `02-register` | Status must be truthful (heuristic #1) | Measured path: 15–60+ minutes, and it stalls without a model (audit). Say "about 15 minutes, then Seeker searches overnight", or make it true with §6 phase 5. |
| The mailbox consent box has broken line wrapping ("makes one ↵ small model call") and is cut off mid-sentence ("what kind of reply it is,") | `02-register` | Consent to text you have not been shown is not agreement (CLAUDE.md) | **Fix the rendering, not the words.** The wording carries a recorded digest. Fix `white-space` and the clipped container, and let it expand. |
| Five fields plus consent before anything is shown | `02-register` | One thing per page for low-confidence users (GOV.UK) | Keep one page, but move "What kind of work" to the first step after sign-up, where it can be richer |
| Labels in capitals ("YOUR NAME") | `02-register` | All caps hurts legibility (NN/g) | Sentence-case labels |

### 4.2 First landing (`10-alex-first-landing.png`, `11-alex-board-empty.png`)

- **A welcome tour opens over a page full of zeros.**
  - Seven tabs read Today 0, Auto-applied 0, Roles 0, Scraped ads 0,
    Analytics 0, Outcomes 0, Search.
  - A tour interrupts and is forgotten (NN/g, onboarding tutorials).
  - Seven zero tabs are seven dead ends for someone who has nothing yet
    (Hick's law).
  - **Fix:** no tour. A new account lands on **Get started** (§5.4
    wireframe B) until the profile can produce a document. After that it lands
    on **Today**. Tabs with nothing in them are hidden until they have content.
- **"Pause applications" is shown while applying is not enabled.**
  - The card says "Not enabled", and the only button on it is **Pause
    applications**.
  - Offering to stop something that is not running teaches the user the UI
    cannot be trusted. This is automation surprise.
  - **Fix:** the control follows the state:
    - Off: "Turn on applying…", which goes to the consent flow.
    - On: "Pause".
    - Paused: "Resume".
  - Pause already exists as a one-click stop-only flag
    (`PUT /api/autopilot/pause`), so this is only the button logic.
- **The amber banner says "Nothing has run yet" but gives no action.** An empty
  state must say what's happening, teach, and link to the task (NN/g).
  **Fix:** "Nothing has run yet. Finish 3 steps and Seeker searches tonight.
  [Continue setup]".
- **The rail puts "AI" first**, and every nav item carries a two-line
  description (`11-alex-board-empty`). **Fix:** use the five-item rail from
  §5.3, labels only, with the descriptions as tooltips.

### 4.3 Setup (`12-alex-setup.png`, `c12b.png`)

- **1,678 words on one page, 4,549px tall.** At about 240 words a minute
  that's a 7-minute read before doing anything. Seven of the eight steps are
  expanded, and each is a small essay.
  - Examples: "A block is one thing you did … This is what makes the output
    honest by construction rather than by hoping" (`c12b`). Instructions to
    type `### block:work-something` and `Metrics (VERIFIED):` by hand.
  - Principles: progressive disclosure (NN/g); 25 words or fewer per sentence
    (GOV.UK).
  - **Fix:** the checklist shows one line per step and opens only the current
    one. Each step's explanation is at most two sentences, with a "Why?"
    disclosure. The markdown instructions go to the docs, because the upload
    and drafting route replaces them.
- **Two steps are "Blocked" in red on a brand-new account.** Red means
  something broke; here it means "not done yet". **Fix:** a step is To do,
  In progress, Done or Optional. Red is only for a real error (WCAG 1.4.1,
  NN/g).
- **It repeats other pages.** The setup page embeds "What you are looking
  for", "Take your record with you" and "Connect an AI". **Fix:** link to
  them; don't embed them.
- **What stays:** step states computed by `setup-guide.ts`, with no way to
  mark a step done. That is correct and matches the research ("computed
  checklist").

### 4.4 Profile (`13-alex-profile.png`, `c13a.png`, `private-29-demo-profile.png`)

- **27 fields, each with its own Save button.** The page is 6,055px tall and
  has no h1. The populated profile is 10,421px with 38 Save buttons.
  - Primer: start forms with an explicit save; confirm the save.
  - **Fix:** group into sections (Contact, Work rights and availability,
    Experience summary, Links), with **one Save per section**, a clear
    "Saved" confirmation, and validation when the user leaves a field
    (Baymard).
- **Placeholders are shown as the field's value.** The inputs literally
  contain `[EMAIL]`, `[SUBURB], [STATE] [POSTCODE]`, `[LINKEDIN_URL]`. To a new
  user these look like answers or bugs.
  - NN/g: placeholders "hurt usability more than help".
  - **Fix:** a `[PLACEHOLDER]` renders as an **empty** field with a "Not
    answered yet" chip.
  - Saving an empty field stays refused, because the server rule stands.
    That is a display change only; the file keeps its bracket token until the
    person types a value.
- **The upload card is at the top** with an amber paragraph about what it will
  never quote. The idea, "give us your resume and we'll draft your record", is
  the most valuable action on the page and deserves to lead. The caveat
  belongs in one sentence under the button.
- **The readiness report is at the bottom**, as red Blocker cards with raw
  file syntax (`[INSTITUTION] — [CITY], [STATE]`). **Fix:** move it into Get
  started (§5.4 wireframe B), in plain words, each with a link to the field
  that fixes it.

### 4.5 AI (`15-alex-ai.png`)

- **Three routes** (Your Claude, API key, Built in), with "Your Claude"
  preselected. That route needs Claude Code or Desktop, a token, a JSON config,
  and a 12-line first message to paste. A non-technical user will stop here.
- The page says "Nothing is scoring your jobs yet", while
  `setup-guide.ts:376` shows a model is **install-wide**: a friend cannot pick
  API key or Built in unless the operator has set one up.
- **Fix:**
  - Default to whichever route this install already has working, and say
    "Scoring is set up for you."
  - Show "Use your own Claude" as an upgrade, not a requirement.
  - Collapse the config snippets behind "Show setup steps".
  - Keep the "it cannot apply" line; it is exactly the right sentence.

### 4.6 Settings (`14-alex-settings.png`)

- **Four notices before the first control.** A grey paragraph about
  machine-wide settings, a red "Not signed in to SEEK", an amber "This machine
  cannot send applications yet … one shared secret", then the controls.
  - The amber one describes a missing `SEEKER_SERVICE_TOKEN`. That's an
    operator fault, shown to every user as their problem.
  - **Fix:** operator faults go to the admin page and the health check (§6
    phase 1). A user sees "Applying is unavailable on this server right now"
    only when it applies to them.
- **What works well:** the Cautious, Steady and Pushing it presets, the
  numbers with their bounds, and a single Save for the section.
  - Rename the presets "Careful / Standard / More".
  - Show `effectiveDailyCap`.
  - Keep "Every setting here can only stop an application". It is a genuinely
    reassuring sentence.
- Labels are mixed: "AUTHORIZED JOB BOARDS" is American spelling in capitals.
  Use sentence case, Australian spelling.

### 4.7 Today, populated (`private-20-demo-today.png`)

- **The status line is right in spirit and wrong in data.** "Running — the
  standing policy is on … 0 sent today, 59 in total" sits above:
  - "Last search: 0 ads found, 0 kept, 0 scored, 0 sent", which is the unfed
    run report (v1 §1.1);
  - "Last run: 2d ago · policy c9e02f1ff6103f2a · cap 5".

  A policy hash is jargon, and the zeros are not measurements. **Fix:** the
  status line is the page (§5.4 wireframe A), and every number is measured or
  shown as "not measured".
- **"Falling due" is a wall of red "42d ago / PASSED 58" follow-ups.** The
  items are real: 58 applications with no reply logged. The red and "PASSED"
  framing reads as failure.
  - **Fix:** "58 applications have had no reply for 6+ weeks. [Review them]"
    opens a list where the **operator** can bulk-set a status.
  - **Never** word or build it so that silence suggests Ghosted. CLAUDE.md
    forbids inferring that.
- **The session badge and the Settings page disagree.** Today judges the SEEK
  session by file age (`server/src/autopilot.ts:61-73`); Settings reads the
  token expiry. On mobile the two sat side by side: Today said "Signed in",
  and Settings said "The access token expired 23/09/2026"
  (`private-mobile-strip`). **Fix:** one source, the saved heartbeat verdict
  (v1 §1.6).

### 4.8 Roles board (`private-21-demo-roles.png`)

- **The default sort puts keyword-scored 99s on top.** The first eight rows
  are 98–99, all marked `KW`. Opening the first shows "Fitness 99" beside
  **nine unmet requirements** (Kubernetes, Go, GCP, microservices…).
  (`private-27b-demo-job-fold`.)
  - PAIR: calibrate trust; show confidence as categories with guidance.
  - **Fix:**
    - Rank by model scores first.
    - Show an estimate as "Estimated fit: likely / possible / unlikely", never
      as a number on the same ring.
    - A 99 from `score.ts` and a 99 from the skill must never look alike.
- **Status filter "New 3242".** A pile that size is not a to-do list. **Fix:**
  saved views: "Worth a look (model 70+)", "Ready to send", "Needs you",
  "Applied".
- **Good as is:** a readable table, checkboxes for bulk action, CV and Letter
  links, and a card layout on mobile. Keep it.

### 4.9 Job page (`private-27-demo-job.png`, `private-27b-demo-job-fold.png`)

- **2,079 words and 5,589px.** The decision (apply or not, and how) is below
  about 13 sections, and the ad itself is at the very bottom.
- The score explanation reads "keyword_score is coverage x 60; metric_score is
  the residual that maps the fitted model onto the 0-100 scale". That is
  developer text on a user's screen.
- **Fix:** see §5.4 wireframe C.
  - A sticky header with the role, the fit band, the scorer, the status, and
    one primary action chosen by state.
  - Tabs: Overview (why it fits, gaps), Documents, Apply, Tracking, The ad.

### 4.10 Applications, Analytics, Outcomes (`private-22`, `private-24`, `private-25`)

- **The counts disagree.**
  - The Auto-applied tab badge says 0, while the page says 59 sent.
  - Analytics says 59 applied.
  - Outcomes says "118 applications on file".

  Each is defensible on its own terms. Side by side they read as a bug.
  **Fix:** one definition of "application", used everywhere, with a footnote
  where a view counts differently.
- **"Ghost rate 0%" is drawn in red**, and "Response rate 0%" in green. Colour
  must carry meaning (WCAG 1.4.1). **Fix:** neutral numbers, with colour only
  for a change that matters.
- **The "By company" table lists 60 rows, each with 1 sent and 0 everywhere
  else.** A dashboard is status at a glance (NN/g). **Fix:** collapse it
  behind "Show all", and lead with the funnel.
- **Outcomes opens with an amber "Read this before the numbers" block of four
  paragraphs.** The honesty is right, but the placement is wrong. **Fix:** one
  line ("Too few replies to judge scores yet: 0 of 59 have a reply
  recorded"), with detail on demand.
- **The real root cause is data, not UI.** Replies can't be joined to
  evaluations because imported ledger ids (`imported:seek:N`) never map back,
  and the mailbox hasn't been read since 16 August. See §6 phase 7.

### 4.11 Mobile (`private-mobile-strip.png`)

- Two rows of chrome (a scrolling nav strip plus a name, Legal and Sign out
  row) take about 90px before the page title. The title block repeats "Sam
  Example — software engineering…" on every page.
- The board tabs scroll sideways with the scrollbar hidden, so "Scraped ads"
  and the rest are invisible.
- The job page puts a 99 ring and three form controls above the fold. The
  action a person on a phone wants (read the ad, send it) is far below.
- **Fix:** a bottom tab bar with five items, a compact page header, and on the
  job page a pinned primary action at the bottom (§5.4 wireframe C).

### 4.12 Things measured across the whole app

| Measure | Worst page | Target |
|---|---|---|
| Words on a page | Demo profile 2,955; job 2,079; setup 1,678 | ≤ 400 on any page before "Show more" |
| Page height | Profile 10,421px | Profile ≤ 3 screens, with sections that fold |
| Save buttons on one page | 38 | One per section |
| Pages with no h1 | Profile, Settings | 0 |
| Text in slate-400 (fails 4.5:1) | Job 32 elements, profile 30 | 0 for content |
| Distinct text colours on one page | 14 (Today, job) | ≤ 5 (text, muted, accent, danger, success) |
| Focus-visible styles | 0 in the codebase | Every interactive element |
| Dark mode | none | Tokens with a dark set |

---

## 5. Design direction: professional, minimalist, straightforward

### 5.1 Principles, in priority order

1. **Status first.** Every screen answers *what is it doing, why, and what
   next* in one line before anything else (HAX G1, G11; NN/g heuristic #1).
2. **One primary action per screen.** Everything else is secondary or
   collapsed (Hick's law, progressive disclosure).
3. **Say it in one sentence.** Reasoning goes behind "Why?" or into the docs.
   25 words or fewer per sentence, sentence case, plain words (GOV.UK,
   Mailchimp).
4. **Colour means something or it isn't used.** Neutral surfaces, one accent,
   and status colours always paired with a word (WCAG 1.4.1, Geist, Primer).
5. **Never show a number without its meaning.** No bare zeros, no unmeasured
   counts, and no score without its scorer (PAIR, heuristic #1).
6. **Honest automation copy.** "Sent for you" (SEEK) and "Ready for you to
   send" (everywhere else). Never "applies for you" across the board.
7. **Consequential actions need a deliberate act; stopping never does.**
   Pause is one click. Turning applying on is consent plus the phrase
   (NN/g confirmation dialogs, HAX G16/G17).

### 5.2 Visual system

**Colour** uses semantic tokens on `:root` and a dark set under
`prefers-color-scheme`, following Radix's 12-step scale and Primer's
functional tokens.

| Token | Light | Use |
|---|---|---|
| `--bg` | `#FAFAFA` | page |
| `--surface` | `#FFFFFF` | cards, table |
| `--surface-sunken` | `#F4F4F5` | code, wells |
| `--border` | `#E4E4E7` | dividers, cards |
| `--text` | `#18181B` | body |
| `--text-muted` | `#52525B` | secondary; 7:1 on white, replaces slate-400 |
| `--accent` | `#1D4ED8` | links, primary buttons, focus |
| `--success` | `#15803D` | sent, offer |
| `--warning` | `#B45309` | needs you |
| `--danger` | `#B91C1C` | errors only |

- **Neutrals:** zinc rather than slate. It's a less blue grey, which reads
  more professional and matches the Linear 2026 and Geist direction.
- **Type:**
  - Inter, actually loaded from Google Fonts with `font-display: swap`.
  - Scale: 12 / 14 / 16 / 20 / 24 / 32.
  - One page-title style (24/32, semibold).
  - `tabular-nums` for every number.
  - A mono face only for ids and code.
- **Spacing:** a 4/8 scale. Cards have 24px padding, sections are 32px apart,
  and table rows are 44px.
- **Radius:** 6 (inputs, badges), 8 (buttons), 12 (cards). **Shadow:** none on
  cards (borders only), and one shadow for popovers and dialogs.
- **Focus:** a 2px `--accent` ring with a 2px offset, at least 3:1, never
  covered by sticky headers (WCAG 2.4.11).
- **Motion:** 150ms for state changes only, respecting
  `prefers-reduced-motion`.
- **Icons:** one set (Lucide), at 16/20px, and never used as the only label.

### 5.3 Information architecture

The rail becomes five items, with labels only:

```
Today         what happened, what needs you
Jobs          the board: views, filters, the job page
Applications  sent, ready to send, replies, stages
Profile       your record, uploads, resumes
Settings      search - applying - AI - mail - account
```

- **Get started** replaces Today for a new account until the profile can
  produce a document, then disappears. Its steps remain reachable from
  Profile.
- **Insights** (Analytics plus Outcomes) moves to a tab inside Applications.
- **Search in documents** moves into Jobs as the search box.
- **Download the app** moves into Settings.
- **Admin** stays gated.
- Every tab, filter and sort lives in the URL.

### 5.4 Wireframes

**A. Today (returning user)**

```
┌───────────────────────────────────────────────────────────────────────────┐
│ Today                                                     [Pause applying]│
│ Applying is on. Sent 3 of 5 today on SEEK. Next run tonight, about 8:30pm.│
│                                                                           │
│ Needs you (4)                                                             │
│  ○ 2 applications need an answer only you can give        [Answer]        │
│  ○ Westpac wrote: "we will not be progressing…"  Mark as Rejected? [Yes]  │
│  ○ 6 strong matches have no cover letter yet              [Write them]    │
│  ○ Your SEEK sign-in expired                              [Sign in again] │
│                                                                           │
│ Last night                                     Wed 23 Sep · finished 11:01│
│  1,190 ads found · 455 in scope · 12 scored · 0 sent                      │
│  Nothing sent: the best new match scored 60 (you apply from 70).          │
│  ⚠ Scoring fell back to keyword estimates (model session limit)  [Details]│
│                                                                           │
│ New strong matches                                        [See all in Jobs]│
│  84  Junior Software Engineer · Howden · Sydney            Ready to send  │
│  78  Full Stack Engineer · Acme Learning · Remote                 Sent for you   │
└───────────────────────────────────────────────────────────────────────────┘
```

**B. Get started (new user)**

```
┌───────────────────────────────────────────────────────────────┐
│ Get started                                    2 of 5 done    │
│ Seeker needs your experience before it can write anything.    │
│                                                               │
│ ✓ Account created                                             │
│ ● Add your resume                                             │
│     We draft your record from it. You check every line.       │
│     [Upload resume]   or  [Type it in instead]                │
│ ○ Your details        work rights, location, availability     │
│ ○ What you're looking for                     ✓ set at sign-up│
│ ○ Turn on applying (optional)                                 │
│                                                               │
│ Once step 3 is done, Seeker searches tonight.  [Why?]         │
└───────────────────────────────────────────────────────────────┘
```

**C. Job page**

```
┌─────────────────────────────────────────────────────────────────────────┐
│ ← Jobs                                                                  │
│ Junior Software Engineer                    Strong fit · 84 · Claude    │
│ Howden · Sydney · closes 3 Oct · SEEK Quick Apply                       │
│ [Review and authorise ▸]   Status: New ▾   ⋯                            │
├─────────────────────────────────────────────────────────────────────────┤
│ Overview   Documents   Apply   Tracking   The ad                        │
├─────────────────────────────────────────────────────────────────────────┤
│ Why it fits                     │ Gaps (be ready to talk about these)   │
│ • 12 of 14 requirements covered │ • Kubernetes — not in your record     │
│ • Harbourline Tax: shipped …    │ • Go — not in your record             │
│ • Minishift: …                  │                                       │
└─────────────────────────────────────────────────────────────────────────┘
```
On a phone the primary action is pinned to the bottom of the screen.

**D. Profile: your details**

```
Contact                                                         [Save]
  Email          [ danny@…               ]
  Phone          [                        ]  Not answered yet
  Location       [ Ashfield, NSW 2131     ]
Work rights and availability                                    [Save]
  Work rights    [                        ]  Not answered yet
                 ⓘ Your note: "If a form asks …"      (read-only caution)
```

### 5.5 Component kit

This is the minimum set, built once in `dashboard/src/ui/`. v1 phase 3.2 lists
what each one replaces.

- Button
- Card
- Section
- Stat
- Badge (one status map)
- Field / Input / Select / Textarea
- EmptyState
- Skeleton
- Tabs
- Dialog (replaces `window.confirm` and `window.prompt`, including the native
  password prompt)
- Toast
- Copyable
- RelativeTime
- StatusLine (new)
- NeedsYouItem (new)
- FitBand (new)

`FitBand` shows the band, the number and the scorer together, and renders an
estimate differently from a model score.

---

## 6. The work, by phase

Phases are ordered by risk. A phase can start before the previous one is fully
finished, **except that phase 0 must be complete before any new autonomy in
phase 2 ships.** Items marked (v1 §x) are specified in the 23 September plan.

### Phase 0: stop the harm (days)

- **U1–U3, U5, U6** above.
- A per-profile autopilot lock (v1 §0.1).
- Atomic, locked ledger and `users.json` writes (v1 §0.2).
- An unreadable `users.json` must never look empty (v1 §0.3).
- A storage outage must not look like being signed out (v1 §0.4).
- `effectiveDailyCap` in the panel (v1 §0.5).
- Constant-time admin token comparison, and narrower CORS (v1 §0.6).
- **Upload hardening:**
  - check file signatures (magic bytes), not just the extension;
  - a per-profile quota;
  - a `pdftotext` timeout, with text cached rather than extracted on every GET;
  - the app container runs as a non-root user.
- **Sessions:** logout revokes the session. TOTP rejects a code that has
  already been used once. Admins are required to use 2FA.

### Phase 1: make failures visible (1–2 weeks)

- Run reports with real counts, written on every exit, keeping history
  (v1 §1.1).
- A step that produces nothing reports FAIL; an unconfigured step reports
  SKIPPED (v1 §1.2).
- `SEEKER_HOST`, and sync categories (v1 §1.3).
- A digest sent even when a profile failed, stating the reason nothing was
  sent (v1 §1.4).
- A Runs view and a real `/api/health` (v1 §1.5).
- A saved heartbeat verdict as the only source of session state (v1 §1.6,
  fixes §4.7).
- **Operator faults go to the admin, not the user:** a missing service token,
  no mail transport, no model route. There is an admin "Install health" card.
- **MCP answers "what happened last night" and "why was nothing sent".** Add
  tools that read run reports, `apply-runs/` refusals and the ledger
  (read-only), in both `mcp/seeker-mcp.mjs` and `mcp-http.ts`, with the drift
  test run in CI.

### Phase 2: autonomy inside the guardrails (2–3 weeks)

All of v1 phase 2:
- work lists read liveness;
- applyability runs without a session;
- sign in only when needed;
- `pi-skill-apply` covers every profile;
- the model can land its batch (then land the second profile's `.tmp-*` batch);
- a letters-only mode;
- reposts;
- stale regeneration;
- form-read memory;
- answer-key selection;
- supply;
- mailbox mapping in Settings.

Added here:

- **A2.1 A model for every account, within a budget.** Today a friend's
  scoring and drafting depend on the operator's install-wide key or router
  (`setup-guide.ts:376`).
  - Record the route per profile, with a monthly call budget per account that
    the operator sets.
  - When the budget runs out, the account falls back to the local router, and
    the digest says so.
  - It never falls back silently to the deterministic scorer while the board
    goes on looking the same (U8).
- **A2.2 Onboarding runs its first search immediately, not at 8:30 the next
  morning.** When Get started completes, queue `find_jobs` plus model scoring,
  capped at, say, 60 ads, so the first strong matches appear within the
  session. The "about ten minutes" claim becomes true.
- **A2.3 A readable form is remembered.** A role whose plan resolved fully
  becomes "Ready to send" (non-SEEK) or eligible (SEEK) without a person
  opening the job page.

### Phase 3: design system (1–2 weeks)

- Tokens, the component kit, and the accessibility baseline (§5.2, §5.5,
  v1 §3).
- Build-time lint: no `text-[..]`, no hex colours in className, no undefined
  `brand-*`, no `window.confirm` or `window.prompt`.

### Phase 4: the key screens (2–3 weeks)

In this order, because each is the next thing a new user meets:

1. **Get started** (wireframe B), replacing the welcome tour and most of Setup.
2. **Profile** (wireframe D): sections, one save each, and placeholders shown
   as empty with a chip.
3. **Today** (wireframe A): status line, Needs you, Last night.
4. **Job page** (wireframe C): sticky decision header, tabs.
5. **Jobs board:** views in the URL, fit bands, and estimates ranked below
   model scores.
6. **Applications:** Sent for you, Ready to send, Replies, with Insights
   inside.
7. **Settings:** Search, Applying, AI, Mail, Account, Download, and admin
   faults moved out.
8. **Mobile:** bottom tab bar, compact header, pinned actions.

### Phase 5: onboarding end to end (1 week, overlaps 4)

- **Register:** a plain tagline, sentence case, and the consent box rendering
  fixed (**not re-worded**, because of the digest).
- **Resume upload drafts the record, and a person approves each block**
  (unchanged rule). Show the drafts as cards with "Add" and "Skip", and each
  draft's source quote beside it.
- **Blocks can be corrected, not only appended.** Today a block added with a
  `[PLACEHOLDER]` can never be fixed from the dashboard (`sot-append.ts` only
  appends). This needs a **new, narrow writer**:
  - it replaces one bracket token inside one named block;
  - it asserts every other byte of the file is unchanged, in the same shape as
    `assertOnlySectionChanged`;
  - the new value is typed by the person;
  - it is recorded like any other USER.md edit, so `stale.ts` sees the change.

  This is a deliberate extension of "only a person writes USER.md" and needs a
  CLAUDE.md entry of its own before it is built.
- **The time to a first strong match** is measured and shown to the operator
  per new account (§8).

### Phase 6: output quality (2 weeks)

- **Q1. Stop mixing scorers everywhere.** The tailoring and letter thresholds,
  `apply-plans` and `audit` read `scored_by` exactly as the autopilot does. A
  deterministic score may queue a role for model scoring; it may not trigger a
  tailored resume or letter. That also stops the 3–4 page resumes. Then decide
  on `score.ts` (§7, decision 5).
- **Q2. Resume headline from the record, not the ad** (U7), and a `validate.ts`
  headline check.
- **Q3. Resume format:**
  - A4, not US Letter (`pdf.ts:15-16`);
  - a two-page cap, trimming by lowest-relevance bullets, and never by editing
    them;
  - the `compact` template when needed;
  - PDF Title and Author metadata;
  - keep accented characters (the WinAnsi stripping at `pdf.ts:80-89` deletes
    them from names like José);
  - the education section trimmed to what is relevant, not the full
    transcript.
- **Q4. Letter PDFs get human filenames**, like the resumes.
- **Q5. A scoring evaluation set.**
  - Hand-label about 100 danny ads (fit or no fit), stratified across both
    scorers.
  - Report agreement for each scorer, and re-check it whenever a prompt or
    weight changes.
  - Labelling stays a person's act. The set informs thresholds; nothing
    retunes itself (the `outcomes.ts` rule).
- **Q6. Interview preparation.** `InterviewMode` shows 3 talking points. Add:
  - the gaps as "be ready to discuss";
  - the ad's own questions;
  - the company blurb from the ad.

  Everything is quoted, nothing composed, under the same rules as outreach.

### Phase 7: close the feedback loop (1 week)

- **Map `imported:seek:N` ledger entries and mail signals back to evaluation
  ids by SEEK job number**, so outcomes can be joined to scores.
- **Get the mailbox read again:** configure `HIMALAYA_ACCOUNT_DANNY`
  (phase 2 moves this into Settings). The last scan was 16 August.
- **Proposals, never inferences:**
  - A rejection or interview email becomes a "Needs you" item on Today with
    the quote.
  - Silence becomes only "No reply logged for N weeks. Review", which the
    operator acts on.
- **Once there is data,** Outcomes shows reply rate by fit band, per scorer.
  It stays a display. Nothing adjusts a threshold.

### Phase 8: multi-user, privacy and legal (1–2 weeks)

- **Who gets run each night:** owned profiles only (U2). Skip profiles
  unverified for 14 days and inactive for 60 (like JobCopilot's check-in
  pause), and say so in their dashboard.
- **Fair scheduling:**
  - Profiles run in a rotating order, not alphabetical, so the one cut off by
    the 4-hour timeout isn't always the same person.
  - One global limit on concurrent browsers.
  - Child-process timeouts on web-triggered runs (`pipeline-run.ts:34-75`
    today has none).
- **Shared ad intake:**
  - Scrape each distinct SEEK or Jora search once per night and fan the ads
    out to every profile whose tracks match.
  - At 20+ users that's the difference between one sweep and twenty from one
    home IP, which also risks SEEK blocking danny.
  - Raw ads are public data. Scores and documents stay per profile.
- **Account deletion that actually deletes, on request:**
  - A self-service "Delete my account and data" with a typed confirmation.
  - It removes the profile, sync and uploads, Gmail tokens and the policy
    entry.
  - It records that a deletion happened (not what).
  - It purges the person from backups older than N days, or backups rotate
    within N days.
  - This reverses "removing an account never deletes a profile" **only when
    the person asks**. The admin-removal path stays non-destructive.
- **Export includes uploads** (`export.ts:120-123`).
- **Backups:**
  - Run once per night, not once per profile.
  - Store them off the SD card.
  - Encrypt them (pass `SEEKER_BACKUP_PASSPHRASE` into compose).
  - Rotate them (for example 14 dailies and 8 weeklies).
  - Test a restore quarterly.
  - `users.json` holds TOTP secrets, so an unencrypted backup is a credential
    leak.
- **Personal data in logs:** stop logging digest bodies and mail subjects;
  mask handles in `[register]` and `[forgot]`.
- **Privacy notice rewritten from behaviour** (U4). Name APP-style rights:
  access (export), correction (phase 5 editing) and deletion. Name overseas
  processors (APP 8). Say what contact discovery stores about recruiters.
- **Registration posture:** see §7, decision 1. Until it's decided, keep
  `SEEKER_OPEN_REGISTRATION` off on the live site.

### Phase 9: operations (1 week)

- **Versioned releases:**
  - Tag images with the git SHA, not `:1`.
  - Write `VERSION` (SHA and date) into the image and show it in
    `/api/health` and the admin page.
  - `deploy-pi.mjs --rollback` restarts the previous tag.
- **Disk:**
  - Docker log rotation (`logging: max-size`).
  - Prune build cache after a deploy.
  - Rotate `sync/logs` after 30 days.
  - A free-space check in the nightly that stops before the disk fills.
  - Archive raw ads older than 90 days, but never evaluations the operator has
    touched.
- **Resource limits** for each compose service (memory for the app,
  pipeline, Postgres and Redis).
- **Playwright:** the base image (`v1.49.0`) and the client (1.62.0) disagree,
  so every build downloads a second Chromium. Pin them to the same version.
- **README deploy section** replaced with `deploy-pi.mjs`. The current manual
  steps (`mv ~/seeker ~/seeker.prev`) would lose bind-mounted profiles and
  config.
- **Timer install:** `seeker-skill-apply.service` says `sudo cp` into system
  scope, and `install-timers.sh` warns against exactly that. Make it one
  install path (and fold it into the nightly, v1 §2.4).
- **Remove `.tmp-<profile>-*` from the deploy tarball**, after landing them
  (v1 §2.5).
- **Uptime:** an external check on `/api/health` (UptimeRobot or similar)
  that emails the operator.

### Phase 10: platform and code health (ongoing)

All of v1 phase 7:
- tests run by glob, including the 8 server tests that never run;
- routers and a `profileRoute` wrapper;
- one error shape;
- SSE for run progress;
- workspaces and a `shared/` types package;
- lint;
- storage performance.

Added here:

- **Dependencies.** Electron 33 is many majors behind (security). Vite 5 → 7,
  React 18 → 19 and Express 4 → 5, done in that order, each on its own branch
  with the smoke suite.
- **Desktop:**
  - The installer offered (0.1.1, 30 August) predates 11 pipeline commits.
    Rebuild it on each release, or stop offering it (§7, decision 4).
  - The token is stored as plaintext JSON (`desktop/src/core/store.ts`).
    Revisit `safeStorage` now that tokens reach other people's machines.
- **Code-split the dashboard.** The main chunk is over 500 kB. Lazy-load
  Settings, Admin, Insights and Legal.

### Phase 11: documentation (days)

- **CLAUDE.md is 1,597 lines and about 16,000 words, loaded into every
  session.** Split it:
  - `CLAUDE.md`: the rules and the guardrails, at most about 300 lines.
  - `docs/decisions/`: dated records of each reversal and incident, which is
    where the "This used to say…" history belongs.
  - Link each rule to its decision record.
- **`AGENTS.md` has drifted and contradicts CLAUDE.md** (it says "two
  implementations" of step 3; it has no guardrail-8 validator and no
  auth/MCP/desktop sections). Generate it from CLAUDE.md, or reduce it to a
  pointer.
- **One skill source:** `.claude/skills` and `.agents/skills` have diverged.
- **README:** fix the stale "no authentication" and deploy sections, and add
  desktop, MCP, the tunnel and Postgres status.
- **Commit `docs/plans/`** (not the `private-*` screenshots).

---

## 7. Decisions only you can make

Each has a recommendation. Most later work depends on the first two.

1. **Who is Seeker for: you and invited friends, or anyone on the internet?**
   Open registration drives most of the security, privacy, cost and scaling
   work above.
   *Recommendation:* **invite-only for now.**
   - Registration off, invitations on.
   - Revisit after phases 0, 8 and 9. A job-search tool holding strangers'
     employment histories on a Raspberry Pi behind a home connection is a
     large responsibility for no gain yet.
2. **Who pays for friends' model use, and how much each?**
   *Recommendation:*
   - The built-in router is the default for everyone, at no per-call cost.
   - An operator-set monthly budget per account on the paid key.
   - "Use your own Claude" (MCP) as the free upgrade path.
3. **Postgres: finish it or stop it?** It covers evaluations only, has never
   started its comparison week, and runs a nightly job for one profile.
   *Recommendation:* **stop it**, and remove the service and the `dual-read`
   step. Revisit only if multi-user growth makes file storage the bottleneck.
   Measured today it is not (about 334 ms to read 1,340 files, and parallel
   reads would help more).
4. **The desktop app: keep investing or freeze it?** It is unsigned, doesn't
   auto-update, has no tray icon, is behind the pipeline, and has no evidence
   of regular use.
   *Recommendation:* **freeze it and hide the download page** until you want
   friends scraping from their own machines. Revisit with decision 1.
5. **The deterministic scorer: re-fit it, restrict it, or retire it from
   shortlisting?**
   *Recommendation:* **restrict it.** It is a pre-filter that decides what
   gets a model score and is never shown as a fit number. Keep it as the
   no-model fallback, with its output labelled "estimated".
6. **Stay on the Pi or move to a small VPS?** The Pi is a single point of
   failure, holds the only authoritative data, and has an SD card for disk.
   *Recommendation:* **stay for now** and fix backups (off-device and
   encrypted) and monitoring. Revisit if more than about 10 active profiles,
   or if SEEK blocks the home IP.
7. **SEEK and platform terms.** SEEK's terms prohibit automated applications
   (CLAUDE.md already records this). The autopilot drives your own signed-in
   session, as you, at human pace. That is a risk you've chosen for your own
   account.
   *Recommendation:* keep it to your own account and don't turn it on for
   friends until they have read that sentence in the consent text. Consider
   adding it there, which is a wording change and therefore a digest change,
   so do it deliberately.
8. **Positioning copy.** Do you want Seeker to describe itself as applying for
   you, or as preparing applications and sending the ones it is allowed to?
   *Recommendation:* the second (§3). It's true, and it's the gap competitors
   leave.

---

## 8. How we will know it worked

| Measure | Now | Target |
|---|---|---|
| New account to first strong match on the board | never without a model; next morning at best | < 30 minutes, same session |
| Words on the first screen a new user sees | 241 plus a tour | < 80 |
| Nights where the run report has unmeasured zeros | every night | 0 |
| Nights that fail silently (a FAIL logged as OK) | 2 steps last night (second profile's scoring, email-scan) | 0 |
| Share of tailored resumes and letters from model scores | about 10% | 100% |
| Resumes over 2 pages | 1,234 | 0 |
| Replies joined to an evaluation | 0 of 26 | > 90% |
| Serious axe violations on key pages | not measured | 0 |
| Cross-profile read attempts that succeed | 2 reproduced | 0, with a test proving it |

---

## 9. Risks

- **Doing autonomy before safety.** Retries and catch-ups without the lock
  multiply double applications. Phase 0 is a hard gate.
- **Redesigning copy that carries a digest.** Consent wording changes raise
  "the wording has changed" for everyone. Only change it deliberately.
- **Tidying prose that is evidence.** Quoted mail, resume evidence lines and
  USER.md cautions are displayed verbatim on purpose.
- **Hiding a real problem in a cleaner UI.** Shorter copy must not drop a
  refusal's reason. Every "0 sent" still names its cause.
- **Scope.** This is about 3–4 months of evenings. Phases 0 and 1 and the
  Get started / Today / Profile screens deliver most of the value. Do those
  first and re-plan.

## 10. Sources

- **Code audits:** read-only reports from this session; file:line references
  inline.
- **Screenshots and measurements:** `docs/plans/2026-09-24-ux-review/`
  (populated shots local only).
- **UX research, with every URL:** `docs/plans/2026-09-24-ux-review/ux-research.md`.
  Main sources:
  - NN/g: progressive disclosure, onboarding tutorials, empty states,
    placeholders, data tables, confirmation dialogs, visibility of status,
    error messages.
  - GOV.UK: question pages, clear language.
  - Microsoft HAX toolkit (18 guidelines).
  - Google PAIR (explainability and trust; feedback and controls).
  - WCAG 2.2 (1.4.1, 1.4.11, 2.4.11).
  - Primer (saving patterns, colour).
  - Radix Colors.
  - Vercel Geist.
  - Linear design refresh 2026.
  - Material 3 (spacing, colour roles).
  - Baymard (inline validation).
  - Trustpilot pages for LazyApply and AIApply.
  - LoopCV and JobCopilot documentation.
