# Seeker improvement plan: autonomy, design, experience

> **Superseded by `2026-09-24-master-plan.md`.** Kept as the detailed reference
> for the mechanics (file:line, change, check) of the phase 0-7 items it cites.

Written 23 September 2026 from three read-only audits (the dashboard, the
pipeline and nightly runs, and the server) and tonight's run log
`sync/logs/run-2026-09-23-2017.log`. Every item names a file and line, the
change, and a **check that fails on the empty case**. That last part follows
`docs/checks.md`: a fix whose check passes when nothing ran is not a fix.

## What "more autonomous" means here

It does **not** mean fewer gates. Every gate in CLAUDE.md stays: consent plus
the typed phrase, the plan-hash authorisation, the numbers check, guardrail 8,
the AI-tells refusal, the ledger. Autonomy means two things:

1. **Less work the operator has to notice and redo by hand.** Tonight a person
   had to find that the second profile's scoring landed nothing, danny's letters hit a
   session limit, the mailbox was never read, and all three run reports said
   zero.
2. **Less wasted work.** Scoring and letters written for ads that liveness had
   already marked closed. Forty form reads spent on roles that publish no form.
   A SEEK sign-in code mailed every day whether the session was dead or not.

Most of the plan is wiring: checks that a step actually produced something,
and outputs that are already written but never read. Very little of it is new
capability.

## Non-goals (do not build these, whatever the phase)

- An ATS submitter, or anything that obtains a captcha token.
- A status or stage inferred from mail or silence. Signals only propose.
- Anything that appends to USER.md without a person pressing Add per block.
- Any path that sets `enabled` other than consent followed by the phrase. That
  includes MCP.
- Writes to the operator-owned sync files listed under Persistence.
- Stamping `sot_block_hashes` or a consent record onto anything after the fact.
- Repairing refused prose. A refusal means asking again from scratch.
- Re-scoring an ad with a different scorer to get a better number.

## Order and why

| Phase | Theme | Why it comes here |
|---|---|---|
| 0 | Safety before any new autonomy | Retries and catch-ups multiply the double-application race. The lock has to exist first. |
| 1 | Make failures visible | You cannot automate what you cannot see failing. Tonight three failures reported OK. |
| 2 | Autonomy inside the guardrails | Only safe once 0 and 1 are in. |
| 3 | Design system primitives | Do this before moving pages around, or every page gets restyled twice. |
| 4 | Information architecture | The biggest UX change, built on the phase 3 primitives. |
| 5 | Component decomposition | Mostly falls out of 3 and 4. |
| 6 | Copy pass | After the layout, so the text is written for the page it ends up on. |
| 7 | Platform and code health | Runs alongside the others; nothing user-facing waits on it. |

---

## Phase 0: safety before any new autonomy

### 0.1 A per-profile run lock around the autopilot (double application)

- **Where:** `scripts/pi-skill-apply.sh:220` runs `apply --autopilot` for danny
  at 10:15, and `pi-daily.sh:345` runs it from `seeker-daily` at 08:30 ±1h
  with `Persistent=`. After a catch-up both can run at once.
  `pipeline/src/apply/` has no lock. The ledger duplicate check reads and then
  appends, so two runs can both see "not applied" and both send.
- **Change:** in `apply/autopilot.ts`, take an `O_EXCL` lockfile
  `sync/<slug>/.autopilot.lock` holding the pid, host and start time before
  reading the ledger, and release it in `finally`. A lock older than a bound
  (for example 3 hours) whose pid is not alive is reported and cleared by name,
  never silently. The second run exits with a distinct code and message
  ("another autopilot run holds the lock since …"), and that is written to the
  run report.
- **Check:** a test starting two autopilot runs on a fixture profile, asserting
  exactly one acquires the lock and the other exits with the lock code. Also
  assert the lock is gone after a run that throws.

### 0.2 Atomic, serialised writes for the two irreplaceable files

- **Where:** the submission ledger is rewritten without a temp file or lock by
  both `server/src/ledger-routes.ts:118-133` and
  `pipeline/src/apply/ledger.ts:267`. `server/src/auth.ts:494` writes
  `users.json` in place, and a torn write stops the server from starting,
  which locks everyone out.
- **Change:** one `writeFileAtomic(path, data)` helper (temp file named with
  pid and a random suffix in the same directory, `fsync`, `rename`). Wrap the
  ledger read-merge-write in the 0.1 lockfile (or a separate
  `.ledger.lock`) on both sides. Then move the three settings writers that use
  a fixed `${path}.tmp` (`settings.ts:490,613,636,808`,
  `operator-profile.ts:253`) onto the helper.
- **Check:** a test that kills a writer between the temp write and the rename,
  and asserts the original file still parses with its original entries. A test
  of two concurrent appends asserting both entries survive.

### 0.3 An unreadable users.json must not look like a fresh install

- **Where:** `server/src/auth.ts:468`. Any read error, not just `ENOENT`,
  returns `emptyUsers()`. A permissions fault or a missing bind mount therefore
  reopens bootstrap. It is the same rule `readLedger` already follows: only
  `ENOENT` may mean empty.
- **Change:** `ENOENT` means no users. Anything else throws, and the server
  answers `storage_unavailable`.
- **Check:** a test with a `users.json` that is `chmod 000` (or a directory in
  its place), asserting the server refuses rather than serving the bootstrap
  page.

### 0.4 A storage outage shows up as "you are signed out"

- **Where:** `dashboard/src/api.ts:77` sends every 401 **and** 503 to the
  sign-in screen. The server uses 503 for `setup_required`,
  `storage_unavailable` and `cannot_sign_in_here`.
- **Change:** send only 401, and 503 carrying `setup_required`, to the sign-in
  handler. Show `storage_unavailable` as a full-page "The server can't read
  its data right now" state, with a retry.
- **Check:** a dashboard test mocking a 503 `storage_unavailable` and asserting
  the auth handler is not called.

### 0.5 The autopilot panel quotes the wrong cap

- **Where:** `server/src/autopilot.ts:270-277` shows raw `dailyCap`, not
  `effectiveDailyCap`, and defaults `boards` to `[]` where `settings.ts`
  defaults to `["seek"]`.
- **Change:** read both through `loadPolicySettings` so there is one loader.
  Also retire the duplicate policy endpoint (`/api/apply-policy` at
  `index.ts:1247` next to `/api/settings/policy` at 1082); see 7.2.
- **Check:** a fixture with `dailyCap: 15` and `perBoardDailyCap.seek: 5`,
  asserting the panel payload says 5.

### 0.6 Constant-time admin token comparison, and a narrower CORS rule

- `server/src/index.ts:925`: `supplied === ADMIN_TOKEN`. Use `timingSafeEqual`
  like the rest of `auth.ts`.
- `server/src/index.ts:344`: CORS with credentials allows any `localhost` or
  `127.0.0.1` port, so any local dev server is a trusted origin. Allow the
  configured dashboard origin and the Vite dev port only.

---

## Phase 1: make failures visible

### 1.1 Run reports carry real counts, and every exit path writes one

- **Where:** neither caller passes counts (`pi-daily.sh:379-380`,
  `run-nightly.ps1:367`), and `run-report.ts:189-194` defaults them to 0. The
  live `sync/run-status.json` says 0/0/0/0 for all three profiles, and
  `TodayView.tsx:583-586` shows those as fact. `run-nightly.ps1:367` always
  passes `--status 0`, even after validate fails. Early exits (validate
  failure at `pi-daily.sh:306`, dead session, paused run) write no report, so
  yesterday's stays on screen.
- **Change:**
  - Each step appends a line to `sync/<slug>/run-steps.jsonl` (step, start,
    end, exit code, produced count, first readable error line using
    `stepSummary`'s rule).
  - `report` reads that file instead of taking counts as arguments. A missing
    count becomes `null` ("not measured") and never 0.
  - Wrap both scripts in `trap … EXIT` or `try/finally`, so a report is always
    written. It carries the step that stopped the run.
  - Keep the last 30 runs per profile, not only the latest.
- **Check:** a test running `report` with no step lines, asserting the counts
  are `null` and the dashboard renders "not measured", not 0. A test running a
  script that exits at validate, asserting a report exists and names
  `validate`.

### 1.2 A step that produced nothing reports FAIL, not OK

- **Where:** the second profile's `claude -p` scoring exited 0 and was logged OK.
  Tonight's log says "every script call this session was held for approval"
  and "command line is too long", and nothing landed. Email-scan logged OK
  after "skipped: no mailbox is configured". `pi-skill-apply.sh:221` ignores
  the autopilot's exit status.
- **Change:** count `jobs/` and `cover-letters/` before and after each model
  pass. "Given N to do, landed 0" is FAIL with the reason. A skip because
  something is not configured is SKIPPED, a third state shown in amber, never
  OK.
- **Check:** run the scoring wrapper against a stub model that lands nothing,
  and assert FAIL.

### 1.3 Host keys, history, and sync

- **Where:** run reports are keyed `<host>/<slug>`, and `SEEKER_HOST` is not
  set in `docker-compose.yml`, so every `compose run` container has a random
  hostname and keys accumulate. `run-status.json` is not in `OPERATOR_FILES`
  or `HOST_LOCAL_FILES` in `sync-pi.mjs:77-141`, so the workstation push very
  likely overwrites the Pi's. That is inferred, not traced; confirm it first.
- **Change:** set `SEEKER_HOST=pi` on both compose services. Put
  `run-status.json` and `run-steps.jsonl` in `HOST_LOCAL_FILES`. Collapse old
  random-host keys once, reporting which were merged.

### 1.4 A nightly health digest that is sent even when a profile failed

- **Where:** `ExecStartPost` sends the digest only if `ExecStart` succeeded, and
  `pi-nightly-all.sh:150` exits 1 on any profile failure, so the night you most
  need the digest is the night it is not sent. `digest.ts:219-286` covers email
  signals only. `digest-send.ts:45-50` has its own transport and ignores the
  Resend key that `mail.ts` supports.
- **Change:**
  - Send the digest from `ExecStopPost`, which runs on success or failure, or
    from a wrapper.
  - `digest-send` sends through `mail.ts`.
  - Add a "last night" section per profile:
    - sent N, and the limit that bound it (cap, form reads, supply, or no
      eligible role);
    - the session state;
    - failed or skipped steps with their one-line reason;
    - the `skipped_no_letter` count;
    - stale artefacts;
    - the top 3 new matches.
  - Write the "sent nothing because…" line from the autopilot's own refusal
    counts, never inferred from silence.
- **Check:** a test rendering the digest for a run whose autopilot exited 2,
  asserting it says "session dead", not "nothing eligible".

### 1.5 A "Runs" view in the dashboard

- The data is 1.1's `run-steps.jsonl`. Show a timeline per night, with a row
  per step: state (OK, FAIL, SKIPPED), duration, produced count and first
  error line. Link to the full log where the host serves it.
- Extend `/api/health` (`index.ts:474-487`) with the last run per profile,
  session age and last heartbeat verdict, storage readability, and model route
  availability. That makes an uptime check meaningful.

### 1.6 Save the session heartbeat verdict

- `server/src/autopilot.ts:61-73` judges session health from file age only.
  The heartbeat already produces a real verdict. Write it to
  `sync/<slug>/session-state.json` and show that.

---

## Phase 2: autonomy inside the guardrails

### 2.1 Stop scoring and writing letters for closed ads

- **Where:** `liveness.ts:12` claims "the scoring step reads this file". It does
  not. The only reader is `scripts/next-batch.mjs:47`. `ai-score.ts:168-175`,
  `score.ts` and the skill's work list (`SKILL.md:103-118`) ignore both
  `liveness.json` and `applyability.json`. `dropClosedAds`
  (`apply/autopilot.ts:1226-1268`) loads every candidate's page each night,
  with a 4-second wait each, and discards the result.
- **Change:**
  - One `workList(slug)` function in the pipeline that excludes ids liveness
    marked closed. All three scorers and the skill instructions use it, and
    the skill is told to call a script for its list rather than build one.
  - `dropClosedAds` writes what it learns back to `liveness.json`, with a
    source and a timestamp.
  - Add `liveness` to `run-nightly.ps1`, which has none, and to the
    `find_jobs`/`score_found` sequences (`server/src/pipeline-run.ts:266-296`).
- **Check:** a fixture queue where half the ids are closed in `liveness.json`,
  asserting the work list excludes exactly those. Also: an **absent**
  `liveness.json` includes everything and says so in the log. It must not
  exclude everything.

### 2.2 Run applyability without a session

- `pi-daily.sh:292-296` skips it without a session, saying "it reads SEEK as
  you". `applyability.ts:74-86` is an unauthenticated curl. Remove the gate
  and correct the comment.

### 2.3 Sign in only when needed, and check the session right before the autopilot

- **Where:** the heartbeat runs at the start of `pi-daily`, and the autopilot
  runs hours later. `pi-skill-apply.sh:216` signs in unconditionally, mailing a
  code every day.
- **Change:** probe with `--seek-probe` right before the autopilot, and run
  `--auto-code` only if the probe fails. Record which happened. Drop the
  unconditional sign-in.

### 2.4 `pi-skill-apply` covers every profile and loses its fragile waits

- **Where:** `SLUG=${1:-danny}` (:36). It waits on `pgrep -c claude` (:138),
  which matches any claude process on the box, for up to 2 hours. It writes
  all letters in one uncapped `claude -p --model opus` call (:186). It is a
  system unit ordered `After=` a user unit (:22,33,52), and that ordering does
  not work across the system and user managers.
- **Change:**
  - Loop over profiles with the `pi-nightly-all.sh` rule (a directory with a
    `USER.md`), and print the count.
  - Wait on the pids it started.
  - Cap letters per batch with the `run-nightly.ps1:254-267` reasoning.
  - Move it to user scope next to `seeker-daily`, or better, fold it into
    `pi-nightly-all.sh` as a stage so there is one ordering.
  - Write a run report through 1.1.

### 2.5 Let the unattended model actually land its batch

- **Where:** `.claude/settings.json` allows the bare `npm run write-*`, and there
  is no root `package.json`. From the repo root, which is the working directory
  the nightly `claude -p` uses, the allowed command can never run, so landing
  is held for approval and nothing is written.
- **Change:** add a root `package.json` whose scripts proxy to `pipeline`
  (`"write-evaluations": "npm --prefix pipeline run write-evaluations --"`, and
  the same for the others). This is also the start of 7.4. Or allow the exact
  `npm --prefix pipeline run write-*` form. Then have the model pass batches
  by **file path**, never inline, which also fixes "command line is too long".
- **Then:** land the nine `.tmp-<profile>-*` files in the repo root. They are
  the second profile's unlanded batch from tonight, not clutter. Land them through
  `write-evaluations` and `write-cover-letters` so every check runs. Delete
  them only after they land.
- **Check:** a nightly smoke that runs `claude -p` with the exact settings file
  against a one-ad fixture, and asserts one evaluation landed.

### 2.6 A letters-only mode for `skipped_no_letter`

- **Where:** `ai-score.ts` only works on unscored ids (:168-172) and has no
  default `--limit`. The autopilot's `skipped_no_letter` roles never get a
  letter unless a person asks.
- **Change:** `ai-score --letters-only`, taking ids the autopilot marked
  `skipped_no_letter` plus scored ids above `coverLetterThreshold` with no
  letter. Order by score, cap per run.
  - **It must land through `land/cover-letters.ts`.** A refused letter is asked
    for again from scratch with the reason named. It is never repaired.
  - On the router route the model only chooses from the person's own recorded
    sentences (`ai/templates.ts`).
  - `claude-code` mode does not delegate this, for the same reason it does not
    delegate scoring.
- **Check:** a fixture with a role at 72 and no letter, asserting it is picked.
  A refused letter, asserting the second request carries the reason and not
  the first letter's text.

### 2.7 Reposts: regenerate the live id first; never copy documents across

- **Where:** dedupe already groups the dead scored id with the new live id
  (`dedupe.ts:136-168`). Tonight: "406 group(s) have a primary outside the
  work list". Nothing moves the live id up the queue, so the documents stay on
  the dead one and the autopilot records `skipped_no_letter` on the live one.
- **Change:** when a group's scored member is closed and an unscored member is
  live, put the live id at the front of the work list and mark the pair in the
  board, as "repost of …". **Do not copy** the evaluation, resume or letter.
  Landing a copy would stamp fresh `sot_block_hashes` onto old prose, the claim
  the field exists to make honestly.
- Also fix the dedupe primary choice: prefer the live, in-work-list member as
  the primary.

### 2.8 Stale artefacts queue themselves for regeneration, narrowly

- `npm run stale` reports, and today nothing acts on it (tonight: 150
  artefacts cite a changed block).
- **Change:** queue for regeneration only artefacts where **all** of these
  hold:
  - the verdict is `stale`, never `unknown`;
  - the operator has not advanced the status past `New Match`;
  - there is no entry in `cover-letter-edits.json`;
  - the ad is live.

  Everything else stays a report. Regenerating is a fresh write through the
  normal door with a new digest, never an edit of the old file.

### 2.9 Stop spending form reads on roles with no readable form

- Tonight: "0 plans written; 40 roles publish no readable form". Every night
  uses up `--limit 40` on the same roles.
- **Change:** record "no readable form" per id, with a date, in the plans
  directory (a pipeline artefact). Skip those ids for N days unless the ad
  changed.

### 2.10 Select an answer key for an unanswered form question (designed, not built)

- `docs/auto-apply.md:99-109` designs a call that maps an unanswered form
  question to an **existing** answer-bank key. It chooses a key; it never
  writes an answer.
- **Rules to keep:**
  - Held-back categories (legal, criminal history, consents,
    self-identification, referees, motivation essays) are never mapped.
  - A mapping is a proposal shown in the apply panel until a person accepts it
    once. After that it is a rule. The policy still cannot supply or defer
    anything.
- `docs/auto-apply.md:873-879`: skills questions answered from USER.md blocks,
  through the same select-don't-write shape as the router.

### 2.11 Supply

The limit is supply, not the cap (37 quick-apply ads in scope, top score 60).
Autonomy that finds more real ads is worth more than anything in the apply
path.

- **Schedule what is already written:**
  - `alerts.ts`, as a report sent in the digest. It still writes no RawAd.
  - `ingest-email` and `ingest-url` for ads the operator forwards to
    themselves.
- **Raise SEEK `maxPages`** (`scrape.ts:109-111,203`) for the first track, and
  print per-page yield so the right number is measured, not guessed.
- **A dashboard "Add an employer" flow** from alert mentions. It stays one
  deliberate act per entry, through `employers-edit.ts`.
- **Report per-track yield in the digest**, including the zeroes.

### 2.12 Mail reading is configured in the dashboard, not by an environment variable

- Tonight: "skipped: no mailbox is configured for danny. Set
  HIMALAYA_ACCOUNT_DANNY". The same variable gates `--auto-code`.
- **Change:** the Settings page shows which mailbox account is mapped per
  profile. The mapping lives in a per-host config file the server can edit.
  The credential stays in Himalaya's `chmod 600` file and is never read by the
  server. The mapping stays the operator's call; this only moves where they
  make it.

---

## Phase 3: design system primitives

The dashboard has no component layer. The same button is written 17+ ways,
there are three `Card` helpers, `Section`, `Stat` and `Copyable` are each
defined 2-4 times, and 11 separate status-colour maps disagree ("Applied" is
amber in `StatusBadge.tsx:8`, sky in `AutoApplied.tsx:74`).

### 3.1 Tokens

- **Where:** `tailwind.config.js` defines `brand` 50-700 only. Nine places use
  `brand-800` or `brand-200`, which do not exist, so those classes emit no CSS:
  - `SideNav.tsx:206` (the active nav item);
  - `JobDetail.tsx:345`;
  - `LegalPages.tsx:55`;
  - `ResumeUploadPanel.tsx:176,216`;
  - `SettingsView.tsx:1170`;
  - `SetupAsk.tsx:61`;
  - `DownloadView.tsx:112,117`.

  Inter is named as the font but `index.html` never loads it.
- **Change:**
  - **Colour.** A full `brand` 50-950, plus semantic CSS variables:
    - surfaces: `--surface`, `--surface-raised`, `--surface-sunken`;
    - borders: `--border`, `--border-strong`;
    - text: `--text`, `--text-muted`, `--text-subtle`;
    - accent: `--accent`, `--accent-fg`;
    - status: `--success`, `--warning`, `--danger`, `--info`.

    Map them in Tailwind (`bg-surface`, `text-muted`). Pick one error colour,
    red or rose, not both.
  - **Type scale.** Five steps: 12/14/16/20/28. Retire `text-[11px]` (51 uses),
    because 11px at `slate-400` fails contrast. One page-title style.
  - **Radius and shadow.** Three radii (sm for inputs and badges, md for
    buttons, lg for cards) and two shadows.
  - **Font.** Load Inter from Google Fonts in `index.html` (or self-host it),
    with `font-display: swap`. Use tabular numerals for scores and counts.
  - **Dark mode.** Redefine the variables under `prefers-color-scheme: dark`,
    with a manual override stored per viewer.
- **Check:** a build-time grep (added to CI) that fails on `text-[`, hex
  colours in `className`, and any `brand-` shade not in the config. It should
  also fail on the zero-match case of a misspelled pattern: assert the grep
  found the known count before the migration.

### 3.2 Components (`dashboard/src/ui/`)

Build these once and replace every local copy:

| Component | Replaces |
|---|---|
| `Button` (primary / secondary / ghost / danger; sm / md; loading state) | 17 `bg-brand-600`, 7 `bg-slate-800`, 7 `bg-slate-900`, and the `buttonClass` constants in ApplyPanel, ContactsPanel, CoverLetterPanel, OutreachPanel, ResumePanel |
| `Card`, `CardHeader` | `SettingsView.tsx:127`, `AiView.tsx:98`, `AccountView.tsx:43`, and 25 inlined cards |
| `Section` | `JobDetail.tsx:85`, `SetupView.tsx:91`, `OutcomesView.tsx:65` |
| `Stat` / `StatRow` | `TodayView.tsx:78`, `ScrapedAds.tsx:230`, `AnalyticsView.tsx:23`, `AutoApplied.tsx:412-441` |
| `Badge` with one `STATUS_TONE` map | `StatusBadge`, `AutoApplied` `STATUS_TONE`, and the other 9 style maps |
| `Field`, `Input`, `Select`, `Textarea` with visible labels and error text | `AuthGate.tsx:75`, `JoinForm.tsx:49`, and the field constants |
| `EmptyState` | about 8 dashed boxes |
| `Skeleton`, `Spinner` | "Loading…" text (0 animations today) |
| `Tabs` (roles, `aria-selected`, keyboard arrows) | the board tabs `App.tsx:765-785`, `StatusTabs` |
| `Dialog` (focus trap, Escape, labelled) | `FirstRun.tsx:212`, 6 `window.confirm`, 2 `window.prompt`. One of those prompts asks for a new password in a native plain-text box (`SetupView.tsx:491`). |
| `Toast` | the 2.5-second "Saved!" timeouts (`SettingsView.tsx:700-742`) |
| `Copyable` | `SetupView.tsx:191`, `AiView.tsx:118` |
| `RelativeTime` plus one `formatRelative` | 6 separate formatters |

### 3.3 Accessibility baseline, folded into the primitives

- Use `focus-visible:ring` on every interactive element (it is used 0 times
  today). About 10 inputs remove the outline and replace it with only a border
  change.
- Add `aria-sort` to JobTable headers (`JobTable.tsx:118-130`), and hide the
  inactive sort glyph with `aria-hidden`, not `text-transparent`.
- Replace real content at `text-slate-400` (125 uses) with `--text-muted`, set
  to at least 4.5:1.
- Give every page one `h1`. Profile and Settings have none (`App.tsx:660`
  gates the only one on the board).

### 3.4 Visual direction

A job search is anxious, repetitive work. The look should be calm, dense
enough to scan 400 roles, and should put the one number that matters (the
score) and the one decision (apply or not) first.

- **Neutral-first.** Slate surfaces, one accent colour, and colour reserved
  for meaning. Status colours are the only saturated colour on the board.
- **The score is the visual anchor on every row and every card.** ScoreRing
  stays, with its colours taken from tokens rather than hex
  (`ScoreRing.tsx:15,25`).
- **Density on the board, generous spacing on the job page.** Board rows at
  about 44px. Job page sections separated by space, not borders.
- **Motion only for state change:** a toast in, a row updating, a run
  progressing. Honour `prefers-reduced-motion`.

---

## Phase 4: information architecture

### 4.1 Navigation

**Where:** `SideNav.tsx:67-129` orders the rail AI, Jobs, Profile, Setup,
Settings, Get the app. The page people use every day is second.

**Change the rail to:**

1. **Today:** what happened overnight, what needs you.
2. **Jobs:** the board.
3. **Applications:** sent, replies, stages.
4. **Profile:** your record, variants, uploads.
5. **Settings:** search, autopilot, AI, mail, account.

Setup becomes a banner and checklist until it is complete, not a permanent
rail item. Get the app moves under Settings. Admin stays gated.

**Put the board tab in the URL.** Today it is React state (`App.tsx:246`), so a
refresh always lands on Today and Roles cannot be linked. Use
`#/jobs?tab=roles&status=new&profile=…`, and add filters and sort to the same
query string.

### 4.2 Merge the overlapping views

| Today | Becomes |
|---|---|
| Today + Auto-applied both show "sent today" (`App.tsx:719-721`, `AutoApplied.tsx:412-419`) | **Today** keeps last night and "needs you". **Applications** keeps the full history and replies. Neither repeats the other's numbers. |
| Analytics + Outcomes, same badge (`App.tsx:557,562`) | One **Insights** tab: funnel, outcomes, per-track yield, scorer mix |
| Search tab (documents) vs search settings (`App.tsx:1045-1050`) | Rename the tab **Find in documents**. Search settings live only in Settings > Search. |
| API key entered in two places (`AiView.tsx:573`, `SettingsView.tsx:1807`); routes explained on AI, switched on Settings | One **Settings > AI** page: route explanation, switch, key and router status together |
| `ResumeUploadPanel` on AI and Profile; `SearchPanel` on Setup and Profile | One home each: uploads on Profile, search on Settings. Setup links to them rather than embedding them. |
| `SettingsView` `section="ai"` (`:86,833`) | Delete; it is dead code |

### 4.3 Today becomes a "needs you" inbox

This is where autonomy shows up for the person. Group what needs a person,
each item with a single primary action:

- plans waiting on an answer only you can give;
- proposed status changes from mail, with the quoted sentence and an Accept
  button that goes through the normal status endpoint;
- `skipped_no_letter` roles, with a "Write letters now" button where a route
  exists;
- a dead session, with the one command or button that fixes it;
- stale artefacts on roles you have progressed;
- setup gaps from `readiness`.

Below that, "Last night": the phase 1 run summary (sent N, the binding limit,
failed steps). Nothing is shown as 0 that was not measured.

### 4.4 The job page puts the decision within reach

- **Where:** `JobDetail.tsx` stacks 13 sections, and Apply is at about line
  993, after roughly 9 sections of scrolling.
- **Change:** a sticky header with the title, employer, score, status, the
  deadline, and a primary action that depends on state:
  - **Review plan** if a plan exists;
  - **Authorise** if the plan is complete;
  - **Open on SEEK** if the ad is not quick-apply.

  Below it, tabs held in the URL:
  - **Overview:** why this score, gaps, talking points;
  - **Documents:** resume, letter, variant;
  - **Apply:** plan and authorisation;
  - **Tracking:** stages, contacts, follow-up, correspondence.
- On a phone the primary action stays pinned to the bottom.

### 4.5 The board

- Saved views: "New above 70", "Quick-apply", "Waiting on me".
- Keyboard: `j`/`k` to move, `o` to open, `s` to set status, `/` to search.
- Row hover preview of gaps and the top talking point, so review does not need
  a page change per role.
- Bulk status change stays (it already reports failures well,
  `JobTable.tsx:463-491`).
- Optimistic status updates, rolled back with a toast on failure.

### 4.6 Global chrome

- Poll board data only on board routes, and pause when the tab is hidden
  (`visibilitychange`). Today six endpoints are polled every 60 seconds on
  every page, including Settings (`App.tsx:486-499`).
- The header Refresh refreshes the current page's data, not the board's.
- Show the display name once, not twice (`App.tsx:698` and the rail foot).
- Remove the hardcoded profile fallback (`App.tsx:623`).
- Fix links that drop the profile (`TodayView.tsx:392,401`,
  `SetupView.tsx:873`) by using `hrefFor`.
- **Mobile:** replace the two-row horizontal scroll rail (`SideNav.tsx:318-337`)
  with a bottom tab bar for the five items, plus a "more" sheet.

### 4.7 Run feedback

`RunStepButton` shows only "Working…". It should show:

- elapsed time;
- the current step within a sequence (from `run-steps.jsonl`);
- on failure, the first readable line;
- a link to the Runs view.

Move from 4-second polling to server-sent events for run progress (7.3). Fix
`onFinished` as an inline arrow restarting the poll interval on every render
(`App.tsx:1081,1099`, `RunStepButton.tsx:103`). When run state cannot be read,
render a retry, not nothing (`RunStepButton.tsx:105`).

---

## Phase 5: component decomposition

Largely the result of phases 3 and 4. Targets:

- **`SettingsView.tsx` (1856 lines, about 35 `useState`s):** split into
  `ProfilePage` and the Settings sub-pages:
  - `Search`;
  - `Autopilot` (policy and consent card, `:1266-1630`);
  - `SeekConnection` (`:1099-1263`);
  - `AI`;
  - `Mail` (GmailPanel `:314`, NotificationsPanel `:446`);
  - `Account`.

  Replace the four copy-paste save flows with one `useSavingForm` hook.
- **`AuthGate.tsx` (1194 lines):** `LoginForm` is about 570 lines covering five
  modes. Split one component per mode. `BootstrapForm`,
  `ForcedPasswordChange` and `ViewingAsBanner` go to their own files, sharing
  `Field` with `JoinForm`.
- **`JobDetail.tsx` (1056 lines):** the four tab components from 4.4, plus
  `ScorePanel`, `Timeline`, `MetaPanel`, `ActionList` and `Correspondence` in
  their own files.
- **`App.tsx` (1145 lines):**
  - replace the nested-ternary switch (`:844-1118`) with a route table;
  - extract `BoardPage`, `EmptyBoard` (`:989-1105`) and `StaleRunBanner`
    (`:104`).
- **Data layer.** Adopt TanStack Query (small, no UI opinions) for caching,
  de-duplication, background refetch, visibility-aware polling and optimistic
  updates. It ends duplicate fetches such as `SetupView.tsx:736-747`
  re-fetching what App already has. Map error codes (`request_failed_500`,
  `update_failed`, `job_not_found`) to sentences in one table.
  `App.tsx:790` stops telling end users to check `localhost:4321` and the
  README.

---

## Phase 6: copy pass

On-screen text is written like the design docs: long, careful, and
explanatory. The reasoning is right; the location is wrong. The rule for the
pass: **one sentence on the page, and the reasoning behind a "Why?"
disclosure or in the docs.**

- **Examples to shorten:**
  - `App.tsx:115-118`;
  - the footer on every page (`App.tsx:1121-1122`);
  - `SettingsView.tsx:901-903,997,1116-1119`;
  - `TodayView.tsx:612-614`;
  - `AutoApplied.tsx:488-489`;
  - `FirstRun.tsx:88-93`;
  - `JobDetail.tsx:847-849`.
- **Jargon to remove:**
  - "policy {hash}" (`TodayView.tsx:605`);
  - raw outcome codes (`TodayView.tsx:146`);
  - "No driver record" (`AutoApplied.tsx:255`);
  - file paths such as `sync/{profile}/submission-ledger.json`
    (`App.tsx:937`).
- **Casing:** sentence case everywhere ("Save education", not "Save
  Education").
- **Hardcoded state:** `FirstRun.tsx:125` shows "Applying for you: Off" as
  fixed text. Read it.

**Exempt from the pass:**

- **The consent paragraph.** Its digest is recorded, and editing a word raises
  "the wording has changed since you agreed" on every profile. Change it only
  deliberately and on its own.
- **USER.md cautions shown beside form fields.** They are shown on purpose,
  verbatim.
- **Quoted evidence**: mail quotes, resume evidence lines and draft-block
  quotes.

---

## Phase 7: platform and code health

### 7.1 Tests that exist but never run

- Server tests that run nowhere: `apply-consent-drift`, `config-drift`,
  `mail-reading-drift`, `login-identity`, `login-order`, `forgot-lookup`,
  `totp`, `router-roundtrip`. The three drift guards are the ones that matter
  most.
- Pipeline tests left out of `npm test`: `mail-account.test.ts` and
  `tracks.test.ts`.
- **Change:** run tests by glob, not by name list, in `run-smoke.sh` and
  `pipeline` `npm test`. Add a CI step that fails if the number of test files
  found is below the number committed. That catches a glob that matches
  nothing.
- Add unit tests for the guardrail code that has none: `validate`,
  `guardrail8`, `land/*`, `ai-tells`, `prefilter`, `liveness`,
  `applyability`, `run-report`, and `readLedger`'s "only ENOENT is empty"
  rule.
- Add dashboard component tests (Vitest and Testing Library) for the phase 3
  primitives and the auth-handler routing in 0.4.

### 7.2 The server

- **Where:** `index.ts` is 3,387 lines holding 132 inline routes. Its header
  route list (1-75) and startup banner (3366-3386) are both incomplete copies.
- **Change:**
  - `express.Router()` per area: auth, jobs, apply, settings, runs, admin, mcp.
  - One `profileRoute(handler)` wrapper for the repeated `resolveDirs` /
    try / log / 500 shape. It **must** keep `resolveDirs` as the only
    slug-to-path function.
  - Generate the route list from the routers.
- **Consolidate the overlaps:**
  - `/api/apply-policy` vs `/api/settings/policy`;
  - `/api/apply-plans` vs `/api/jobs/:id/apply/plan`;
  - the four SOT endpoints.

  Keep old paths as aliases for one release, because the MCP client and the
  desktop app call them.
- **Error body:** always `{error, message?, detail?}`, where `message` is a
  sentence the dashboard can show. `storage_unavailable` moves off 503 or gets
  its own handling (0.4).
- **Validation:** there is none at the route boundary today. Hand-rolled is a
  stated choice (`pipeline/src/validate.ts:8`), so either keep it and put the
  `coerce*` guards in one module per area, or adopt zod for request bodies
  only. Either is fine; the problem is that it is currently scattered.
- **Scattered empty catches:** `GET /api/apply-plans` (`index.ts:2335`) has a
  bare `catch {}` on `readdir`. Audit every bare catch against the rule
  `storage.ts` states.
- **Stale comment:** `index.ts:877` says "This server has never had
  authentication". Delete it.

### 7.3 Real-time updates

Add one SSE endpoint, `/api/events?profile=`, for run progress, new matches
landing, and ledger appends. The dashboard falls back to polling when it
drops. Run state lives in an in-memory `Map` (`index.ts:1456`) and is lost on
restart; persist the in-flight run to `run-steps.jsonl` (1.1) and read it back.

### 7.4 Monorepo and shared types

- **Where:**
  - There is no root `package.json`. Four packages each pin their own
    TypeScript, tsx and `@types/node`.
  - `JobStatus` is defined three times, and `ScoreBreakdown`, `JobDetail`,
    `ScrapeSummary` and `DashboardJob` twice or more.
  - `dashboard/src/api.ts` is 1,935 hand-written lines.
  - The MCP tool table exists twice (`mcp/seeker-mcp.mjs`,
    `server/src/mcp-http.ts`).
- **Change:**
  - npm workspaces at the root, which also gives 2.5 its root scripts.
  - A `shared/` package for types and constants (`JOB_STATUSES`, policy
    bounds, `STALE_AFTER_HOURS`, the consent wording). It replaces the mirrored
    pairs that today depend on drift tests, where they can be imported. Where
    they cannot (the dependency-free MCP file is deliberately dependency-free),
    keep the drift test and make sure it runs (7.1).
  - Wire `schema/job.schema.json` into a test, or delete it: `SCHEMA_FILE`
    (`paths.ts:56`) is never used.

### 7.5 Lint, format, clutter

- Add Biome, or ESLint and Prettier, with one config at the root. Lint rules:
  no explicit `any`, no `console.log` in the dashboard, no bare `catch {}`
  without a comment.
- The skill exists twice and the copies have diverged (`.claude/skills` vs
  `.agents/skills`). Pick one and generate the other.
- Remove committed one-offs: `pipeline/tmp-letter-worklist.mjs`,
  `.agents/tmp-*`. Promote `scripts/next-batch.mjs` into 2.1's `workList`.
- `worker.ts:40-43` says the desktop app never applies; CLAUDE.md says it does.
  Fix the comment.
- `seeker-daily.service:76,88` hardcodes `--profile danny` for `dual-read`.
  Loop over profiles or drop it.

### 7.6 Storage performance

- Evaluations are read one file at a time in sequence (`store.ts:210-240`): about
  334 ms for 1,340 files. Read them in parallel with a concurrency bound.
- `/api/raw` returns 13 MB with bodies, and `?bodies=0` strips them only after
  the full parse. Keep a summary index file written by `write-raw.ts`.
- `loadUsers()` reads `users.json` on every `/api` request
  (`auth.ts:1083`). Cache it on mtime.
- The status-overrides cache never expires and assumes one writer
  (`store.ts:70-80`). Check the mtime on read.
- Decide whether to finish the Postgres move (`store/pg.ts`, `dual-read.ts`)
  or stop it. A shadow comparison that runs nightly for one profile forever is
  cost with no end state.

---

## Suggested first week

1. **0.1 and 0.2** (lock, atomic ledger). Nothing else autonomous is safe until
   these land.
2. **2.5** (root scripts, then land the second profile's batch). This is the fastest real
   win; a full night of that profile's work is sitting in `.tmp-*`.
3. **1.1 and 1.2** (real counts, FAIL on zero landed).
4. **1.4** (the digest is sent on failure and says why nothing was sent).
5. **2.1** (the work list reads liveness).
6. **3.1 and 3.2** (tokens and primitives), then 4.1 and 4.4 on top of them.

## Verification at the end of each phase

- Phases 0-2: one full nightly on the Pi and one on the workstation. The run
  report has non-null counts, the digest arrives, and a deliberately broken
  step (a stub model that lands nothing) shows FAIL in the Runs view and in the
  digest.
- Phases 3-6: the three `dashboard/test/*.live.mjs` suites pass. There is a
  screenshot pass at 375px and 1440px, in light and dark, for Today, Jobs,
  a job, Settings > Autopilot and sign-in. Then an axe run with zero serious
  violations.
- Phase 7: CI runs every test file it finds and fails if it finds fewer than
  are committed.
