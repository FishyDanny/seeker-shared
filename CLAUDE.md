# Seeker — Operating Guardrails

> Auto-loaded on every Claude Code session in this repo. Defines HOW the
> Source of Truth may be used and the absolute limits on resume generation.
> Replaces the former `hermes/memory/MEMORY.md`.

## Purpose

Seeker is an autonomous job-search pipeline. For each profile it scrapes SEEK and
Jora, scores every role against that person's verified experience, writes a
structured evaluation JSON, and generates a tailored ATS-friendly PDF resume. A
React dashboard renders those outputs as a filterable table.

## Profiles

Seeker runs several job searches from one codebase. A profile is a directory
under `profiles/<slug>/` holding a `USER.md` (Source of Truth), a `search.json`
(boards + pre-filter config) and a `resume-variants/` directory of pre-written
resume bodies; its outputs live in `sync/<slug>/`.

| Slug | Whose | Discipline |
|---|---|---|
| `danny` | the operator | software engineering |

Every pipeline command takes `--profile <slug>`, defaulting to `danny`. Never
read one profile's Source of Truth while writing another's outputs — the blocks
are not interchangeable and a cross-contaminated resume is a fabrication.

## Source of Truth (SOT)

- `profiles/<slug>/USER.md` is the master record of that person's skills, tags,
  and achievement blocks.
- Each achievement block has a stable `id` (e.g. `block:work-example-marketing`).
- Block metrics, channels, timeframes, and company context are IMMUTABLE FACTS.
- Bracketed placeholders (e.g. `[WORK_RIGHTS]`) mean that block is not yet ready.
  Treat unreadied blocks as UNAVAILABLE — never substitute a guess.
- The id prefix states what kind of evidence the block is, and it is load-bearing:
  `block:work-*` is paid employment, `block:extracurricular-*` is unpaid or
  student-society work, `block:study-*` is university coursework. A profile whose
  blocks predate this convention may use bare ids; a new block must not.

## Guardrails (non-negotiable)

1. **Never hallucinate experience.** You may only write about an achievement,
   metric, tool, or channel that exists in a verified `profiles/<slug>/USER.md` block.
2. **Select, don't invent.** For a given resume you CHOOSE a subset of block ids
   that best fit the ad. You may REPHRASE the narrative wording to mirror the ad's
   vocabulary. You may NOT change the numbers, the channels, the dates, or the
   companies.
3. **Audit trail.** Every resume records the selected block ids in the JSON field
   `source_of_truth_blocks`. Every talking point cites its `evidence_block_id`.
   Every generated cover letter carries its own `source_of_truth_blocks`. If you
   cannot back a claim with a block id, the claim does not appear. Guardrails 1-8
   bind cover letters and resume variants exactly as they bind a tailored resume —
   they are all generated prose about a real person's real experience. What the
   operator types over a letter afterwards is theirs, not yours; `validate.ts`
   reports it as a warning and never as an error.
4. **Gaps are honest.** Anything the ad requires that no block supports goes into
   `gap_analysis` as a missing requirement — it is NEVER papered over with invented
   experience.
5. **Numbers are sacred.** If the ad asks for "scaled budgets to $500k/mo" and the
   best block shows $60k/mo, that is a gap. Do not round up, do not imply parity.
   `pipeline/src/validate.ts` mechanically rejects any number in a generated resume
   that does not appear in `profiles/<slug>/USER.md`.
6. **No role inflation.** Do not promote a title or seniority beyond what the
   blocks state. "Specialist" stays "Specialist"; do not become "Head of". Where
   two sources disagree on a title, that is a placeholder to resolve, not a choice
   to make — always stop rather than pick the flattering one.
7. **Rephrase, don't fabricate.** Mirroring ad vocabulary (e.g. writing "demand
   generation" when the ad says it and a perf-marketing block supports it) is
   allowed rephrasing. Inventing a demand-gen program that never ran is fabrication.
8. **Coursework and volunteering are never employment.** A `block:study-*` may
   appear only under a PROJECTS or EDUCATION heading and must name its course; a
   `block:extracurricular-*` only under a LEADERSHIP or PROJECTS heading and must
   name the organisation as unpaid. Rendering either under EXPERIENCE is
   fabrication even when every fact inside the block is true — the placement is
   itself a claim.

   This used to say the validator could not see headings and the rule was on you.
   It now can: `pipeline/src/guardrail8.ts` reads the rendered body, attributes
   each entry line to a block, and `validate.ts` **errors** when one whose section
   is `projects` or `leadership` sits under a heading that reads as employment.
   Be exact about what that does and does not cover, because the gap is where the
   next one of these will happen:

   - It attributes a line only when a phrase **unique to one block** appears in
     it. A line it cannot place is counted as unchecked, not as passing —
     `npm run placement` prints both numbers every run, and a low attribution
     rate means the check is seeing less than it appears to. `docs/checks.md`
     generalises this: every guardrail here is phrased as an absence, an absence
     is satisfied by nothing at all, and nothing at all is what a broken upstream
     step produces. Five separate bugs in this repository have been that shape.
   - A block that declares **no section** is exempt from it entirely, because
     nothing knows what the block is. `npm run readiness` reports that as a
     blocker for the same reason.
   - Naming the course and marking unpaid work unpaid are **warnings**, not
     errors. Those are incomplete rather than false.
   - **Unique means unique as words, not only as a phrase (16 October 2026).**
     Danny's society block ends "— UNSW", so "UNSW" was its signature while it
     sat inside the capstone's and the ML project's Role lines; every line
     naming UNSW matched two blocks and went unchecked, and 20 unsent resumes
     put the capstone, a template line or an employer he never worked for under
     EXPERIENCE. A phrase another block's Role line contains is now nobody's
     signature, and `checkExperienceEntries` requires every dated entry under an
     employment heading to name a paid role's own words: an error at both doors
     and at send, a warning in `validate` over documents on disk (an error for
     a variant). An estimate's or a restricted role's placement finding is a
     warning in `validate`, as an estimate's headline is: neither is ever sent.
     Month names are generic words too: one paid role's Role line spelled out
     "October", and every society line dated October read as that role.

## Pipeline Ownership

The pipeline is deliberately split. Deterministic work is code; only judgement is
model work.

| Step | Owner | Artefact |
|---|---|---|
| 1a. Scrape SEEK | `pipeline/src/scrape.ts` (Playwright) | `sync/<slug>/raw/<id>.json` |
| 1b. Scrape Jora | `pipeline/src/jora.ts` (Playwright) | `sync/<slug>/raw/<id>.json` |
| 1c. Scrape Workforce Australia | `pipeline/src/workforce.ts` (REST API, no browser) | `sync/<slug>/raw/<id>.json` |
| 1d. Ingest employer ATS boards | `pipeline/src/employers.ts` (ATS JSON APIs) | `sync/<slug>/raw/<id>.json` |
| 1e. Bridge job alerts to employers | `pipeline/src/alerts.ts` (mail + Adzuna API) | a report — **writes nothing** |
| 1g. Read venture funds' portfolio boards | `pipeline/src/vc-boards.ts` (board links, then the employer's ATS API) | `sync/<slug>/raw/<id>.json` |
| 1h. Read UNSW Connect | `pipeline/src/unsw-connect.ts` (the store the server renders into `/careers`) | `sync/<slug>/raw/<id>.json` |
| 1i. Read Employment Hero | `pipeline/src/employment-hero.ts` (sitemap, then each job page's JSON-LD) | `sync/<slug>/raw/<id>.json` |
| 1j. Read UNSW's employability job list | `pipeline/src/unsw-employability.ts` (the CSV the page names, then each employer's ATS API or JobPosting) | `sync/<slug>/raw/<id>.json` |
| 1k. Watch graduate programmes | `pipeline/src/programme-watch.ts` (each page in `profiles/<slug>/programmes.json`, once a day, no model) | `sync/<slug>/programme-watch.json` — **writes no ad** |
| 2. Relevance pre-filter | `pipeline/src/prefilter.ts` (title rules, offline) | `sync/<slug>/queue.json` |
| 2f. Re-check older scored roles | `pipeline/src/recheck-closed.ts` (own timer at 03:30, capped) | `sync/<slug>/scored-liveness.json` |
| 3. Score + tailor | **Claude, via the `seek-intelligence` skill** | `sync/<slug>/jobs/<id>.json` + `sync/<slug>/resumes/<id>.txt` |
| 3-alt. Score without a model | `pipeline/src/score.ts` (deterministic) | the same two artefacts |
| 3b. Write cover letters | **Claude**, landed by `pipeline/src/write-cover-letters.ts` | `sync/<slug>/cover-letters/<id>.json` |
| 3b-alt. Write a letter without a model | **there is no such step, deliberately** | — |
| 4a. Render resume PDF | `pipeline/src/render-resume.ts` | `sync/<slug>/resumes/<id>.pdf` |
| 4b. Render letter PDF | `pipeline/src/render-cover-letter.ts` (pdflatex) | `sync/<slug>/cover-letters/<id>.pdf` |
| 5. Verify guardrails | `pipeline/src/validate.ts` | exit code |
| 5a. Check placement (guardrail 8) | `pipeline/src/placement.ts`, also run inside step 5 | exit code, or `--fix` |
| 5b. Find superseded artefacts | `pipeline/src/stale.ts`, summarised in step 5 | report |
| 5c. Check a profile is ready | `pipeline/src/readiness.ts` | report |
| 5d. Advise on document quality | `pipeline/src/quality.ts`, summarised in step 5 | report |
| 5e. Check a draft before installing it | `pipeline/src/check-resume.ts` | exit code |
| 0. Start a profile | `pipeline/src/profile-new.ts` | `profiles/<slug>/` |
| 6. Find contacts | `pipeline/src/contacts.ts` (DNS + ad parsing) | `sync/<slug>/contacts/<id>.json` |
| 7. Plan the application form | `pipeline/src/apply.ts` (ATS form JSON + answer table) | `sync/<slug>/apply-plans/<id>.json` |
| 8. Send it, unattended | `pipeline/src/apply/autopilot.ts` (`--autopilot`), gated by `config/auto-apply-policy.json` | `sync/<slug>/submission-ledger.json`, `apply-runs/<id>.json` |
| 9. Read the replies | `pipeline/src/email-scan.ts` (Himalaya + one small model call per candidate message) | `sync/<slug>/email-signals.json` |
| 9b. Learn from the replies | `pipeline/src/outcome-lessons.ts` (deterministic) | `sync/<slug>/outcome-lessons.json` |
| 9c. Prepare for a reply that asks | `pipeline/src/prep-docs.ts` (no model; quotes `profiles/<slug>/story-bank.md` if he has written one, and his `debriefs.json`) | `sync/<slug>/prep/<id>.md` |
| 9d. Label the mailbox | `pipeline/src/mail-label.ts` (rules, then one small model call per message they cannot decide), every 15 minutes on the Pi | coloured Gmail labels and stars, `sync/<slug>/mail-labels.json` |
| 9e. Read Glassdoor ratings from its alerts | `pipeline/src/employer-ratings.ts` (no model), in the morning run on the Pi | `sync/<slug>/employer-ratings.json`, shown on the role page only |
| 9f. Draft the follow-ups | `pipeline/src/followups.ts` (no model; drafts only, sends nothing), nightly after the mailbox | `sync/<slug>/followups.json`, `followups.md` |
| 9g. Find speculative targets | `pipeline/src/speculative-targets.ts` (no model; the employer's own site, robots.txt first; builds letters, sends nothing), weekly in the morning run | `sync/<slug>/speculative-targets.json` |
| 3a. Read what employers say about themselves | `pipeline/src/research-company.ts` (ad text, linked site, no model). **No longer scheduled** since 21 October 2026: 3c replaced it as the writer's input, and only `prep-docs.ts` still reads a file it left | `sync/<slug>/research/<key>.json` |
| 3c. Research the employer and the role | `pipeline/src/research/employer-facts.ts` (the provider's web search, each quote read on its page) and `research/role-notes.ts`, inside `ai-score.ts --prepare`; landed by `land/research-notes.ts` | `sync/<slug>/employer-facts/<key>.json`, `research-notes/<id>.json` |
| 3d. Prepare the chosen roles | `ai-score.ts --prepare`: the autopilot's own local gates choose the roles, the key researches and writes, the reviewer reads, each document through its door | `jobs/<id>.json`, `resumes/<id>.txt`, `cover-letters/<id>.json`, `form-answers/<id>.json`, `prepare-attempts.json` |
| 3e. Make my application | `pipeline/src/make-application.ts`, started by the button on a role's page | `sync/<slug>/applications/<id>/` |
| 3f. Ready the hand-send queue | `pipeline/src/hand-send-queue.ts` (`npm run hand-send-queue`): the server's queue, then `recheck-closed --ids`, then `score:ai --prepare --for-person` | `scored-liveness.json` through recheck-closed, documents through `land/`; the skips, `hand-send-skips.json`, are the server's |
| 4c. Pull packs into the vault | `scripts/pull-applications.mjs`, on the workstation | the vault's `Applications/<Company>/` |
| 5f. Review documents before sending | `ai-score.ts --review` (`apply/auto-review.ts`), and the last step of 3d | `document-reviews.json`, `document-review-attempts.json`, `review-log.jsonl` |

Do not do step 1, 2, 4, 5, 6, 7 or 8 by hand or by reasoning — run the script. If
a script fails, report the failure; do not substitute an improvised equivalent.
Step 8 in particular: never send an application by driving a browser yourself.
The refusals in the driver and the policy are the whole safety argument, and a
hand-driven submission has none of them.

## Editing USER.md strands every document already written from it

`validate.ts` checks that every number in a resume appears in USER.md. It cannot
check the numbers that are **no longer there**. Change a job title, or an end date
from "present" to a month, and every resume, letter and PDF generated before that
keeps asserting the old one — silently, with a green validate, because each claim
in them was true when it was made. Three of danny's resume variants asserted a
superseded title for five days in August 2026 and nothing noticed.

So every evaluation and every letter now records `sot_block_hashes`: a digest of
each block it cited, taken at the moment it was written. `npm run stale` compares
those against USER.md as it stands.

- **Three verdicts, and `unknown` never collapses into `current`.** An artefact
  written before digests were recorded is not evidence of anything. Reporting it
  as current would be the false assurance the whole check exists to prevent.
- **Nothing stamps a digest onto an existing artefact**, and nothing may be added
  that does. That would assert it is current against a USER.md nobody checked it
  against, which is exactly the claim the field exists to make honestly.
- **A variant has no citations**, so it falls back to comparing mtimes and says
  so. Weaker, and still the check that would have caught the five-day drift.
- Staleness is **reported, never enforced**. A changed block may or may not have
  touched what an artefact asserts, and stopping a night's applications over a
  typo fix is out of proportion. Regenerate, then look again.

## The settings page edits the Source of Truth, and that is the point

`#/settings` is where the operator's own details, the standing policy and the API
key are set. Three rules govern it, and the first is the one that looks like a
violation and is not.

- **Your details are written into `profiles/<slug>/USER.md` itself.** The rule
  against a second Source of Truth says the dashboard must not *hold* these
  facts; it does not say they can never be edited. A settings store under `sync/`
  would be the failure that rule names. This edits the one copy.

  Only `- Label: value` bullets inside `## Operator Profile`, and only the text
  after the colon on that one line. `assertOnlySectionChanged` compares every
  line outside the section byte for byte and refuses the write if any of them
  moved — the whole safety argument for editing a Source of Truth from a web
  form. Continuation lines are never touched and are shown read-only beside the
  field, because that is where cautions like "Never let that become a claim of
  N years of employment" live. An empty value is refused: a blank bullet reads
  as an established answer of nothing, and `[PLACEHOLDER]` is how this file says
  "not settled".

- **No setting can make the system less careful.** Every policy field can only
  stop an application, and the editor writes only fields the policy already has,
  inside the loader's own bounds. `enabled` is the one control that causes rather
  than prevents, so it requires a typed phrase — the same shape of deliberate act
  as authorising a single application.

- **The key is written and never read back.** `GET` reports presence and a
  fingerprint. **No endpoint returns the key and none may be added**, exactly as
  `apply-accounts.json` records that a login exists and has no password field.
  A key in the real environment wins over the file, so the page says which is in
  force rather than implying the file is.

### Judgement arrives by one of three routes, and which one answered is recorded

`config/seeker.json` carries `modelAccess`: `claude-code` or `api-key`. Beside it
sits `SEEKER_FALLBACK_AI_URL`, which names a model this installation runs itself.
Between them there are three routes, and **all three now do the same work**.

- `claude-code` — a person's Claude Code session supplies judgement, running the
  `seek-intelligence` skill against this repository, or driving it over MCP.
- `api-key` — `pipeline/src/ai-score.ts` calls a provider for steps 3, 3b and 9:
  the score, the tailored resume, the cover letter, and classifying the mailbox.
- the built-in router — the same script, against a model on this machine, at no
  cost per run.

**This reverses what this section said until 31 August 2026**, and the reversal
is worth stating rather than quietly editing, because the old rule was load
bearing and the reason it was wrong is not obvious.

It said a key was used for step 9 and that this was "the only step a key is used
for. It writes no score, no resume and no letter." That was a true description of
the code and it was never a safety property. Its consequence was measured on the
live install: an account with a paid key was told on the AI page that "overnight
runs can score and sort mail on their own", and got a keyword matcher; an account
with neither was told the built-in model made "scores rougher and letters
plainer", and it made neither. Both were shown a working system and given
`score.ts`. That is the failure this repository is written against, pointed at
the operator instead of at an employer.

What made the old rule feel like a guardrail was a real argument about a
different thing — that **nothing which writes prose about somebody may run
unattended without the guardrails**. That argument is untouched, and it is
enforced where it always was:

- **Every evaluation goes through `land/evaluations.ts` and every letter through
  `land/cover-letters.ts`.** Those are the functions `write-evaluations.ts` and
  `write-cover-letters.ts` call — the same door the skill uses and the same door
  `POST /api/evaluations` uses over MCP. Numbers are checked against USER.md
  (a letter's only since 20 October 2026: until then the letter door checked
  none, and `validate` found a bad figure after the letter had landed; no
  employer figure enters a letter at all, under Smarter applications),
  guardrail 8 placement is checked, both thresholds are enforced in both
  directions, a reserved role is refused a letter, and anything on the AI-tells
  list is refused. **There is no argument to `ai-score.ts` that skips any of it,
  and none may be added.**
- **Nothing repairs a refused batch.** Each entry is checked alone before landing
  and dropped by name if it fails, which costs one role rather than the run. A
  letter refused on its merits is **asked for again**, with the reason named and
  the first answer discarded whole — which is a fresh answer through every check
  from the start, not an edit of prose that has already been judged.
- **`scored_by` and `written_by` say which instrument answered**, as
  `api-key:gpt-4o-mini` or `local-router:auto/best-fast`. CLAUDE.md's rule that
  two numbers on one scale from two instruments are not the same measurement
  needs the producer to be recoverable, and it is.

**The router is asked to select, never to write.** That is the other half of why
this is safe, and it is a property of the request rather than an instruction in
it. On that route the model is handed a numbered list of the person's own
recorded sentences and returns `B7`; the sentences around them come from
`pipeline/src/ai/templates.ts`, which is written once, by a person, and says
nothing about any candidate. Nothing it returns is typed by it, so a small model
cannot fabricate through it — the failure available to it is choosing a worse
sentence, which produces a plainer letter rather than a false one. The resume on
that route is built by `scoring/resume.ts`, which quotes and cannot compose.

**`score.ts` delegates to `ai-score.ts` when this host has a route**, so there is
one step called "score" for the nightly, the dashboard button and the desktop
app, and the instrument depends on what the host can reach rather than on every
caller learning a new name. `--deterministic` forces the old scorer, and
`claude-code` mode never delegates — spending a provider call underneath somebody
else's Claude would produce two numbers for one ad from two instruments, which is
the silent mixing this document forbids everywhere else.

**`judgementBy` narrows that to scoring, letters and the review (21 October
2026).** Danny asked for his Claude subscription and this repository's Claude
Code session to do the judgement instead of the key. `modelAccess:
"claude-code"` would also have withheld the mailbox classifier, and the mail
labeller costs cents a day and finds an interview within fifteen minutes, which
a session that may be closed cannot. So `config/seeker.json` takes
`judgementBy`; absent, it follows `modelAccess`. With it set to `claude-code`:
- `ai-score.ts` spends nothing on scoring, letters or the review (never on
  `--prepare`, below) and prints `skipped:`, which `run-steps.ts` records as a
  skip rather than a quiet night;
- `score.ts` writes estimates, which earn no document;
- the session scores, writes and reviews through the same doors, and records
  `scored_by: skill`, `written_by: claude-code:<model>` and
  `review-docs --reviewer model:claude-code:<model>`.

The Pi set it on that day.

**The key takes over when the session has been quiet (22 October 2026).**
Danny asked for applying to continue while he sleeps. With
`judgementFallbackMinutes` set (30 on the Pi), `judgement-route.ts` reads
`claude-session.json`, which every sitting writes at its start and end
(`claude-session.ts`). Past the threshold the key scores, writes letters and
reviews again, and the step logs why. Absent, nothing falls back.
- **A fallback score is narrowed.** The morning run scores about fourteen
  hours after the evening's last sitting, so a fallback is its usual route. It
  scores only roles the autopilot's own field gate would send
  (`inChosenFields`), early-career and junior associate titles first
  (`orderForScoring`), at most 40 a run on a key or the router and 100 on the
  Claude route (`fallbackScoreCap`; Danny, 26 October 2026: the 40 had gone to
  mid-level roles at 8 to 38 while graduate roles waited); the rest keep
  estimates for the next run or a sitting.
- **The heartbeat is host-local** in `sync-pi.mjs`: a pushed copy could make a
  host believe a session is on duty.
- **A sitting stands aside when the key is working.** If `.model-run.lock` is
  held by an `ai-score` run, the sitting skips letters, reviews and scoring.
  Otherwise two writers could land the same role's letter.
- **The Pi's own Claude is the free alternative.** `pi-skill-apply.sh` runs
  `claude -p` workers on Danny's subscription. On 22 October its sign-in had
  expired ("OAuth session expired and could not be refreshed"), and only he
  can renew it, ideally with a long-lived token.
- **Or the router answers instead (23 October 2026).** Danny asked for the
  router this install runs (omniroute on the Pi, `SEEKER_FALLBACK_AI_URL`) to
  answer when his subscription is not. `judgementFallbackTo: local-router`
  sends the fallback there even with a key set, and the step logs "the router
  answers". Scoring and letters run as on any router host: templated letters,
  quoted resumes. The review refuses the router, so a role it cannot review
  waits for a sitting. `--prepare` stays on the key inside the daily ceiling.
  With no router named, the run skips rather than spending the key. Absent
  means the key.

**`score:ai --prepare` is outside it, by Danny's second decision that day.**
The key prepares each role the autopilot would reach (its research notes,
resume and letter, and prepare's own bounded review) inside the daily ceiling
on research and writing (one $10 total for the host; see Smarter applications),
and the autopilot sends only documents
prepared that way; his session keeps the scoring. `judgementLeftToSession` is
the one read of `judgementBy` in `ai-score.ts` (`score.ts` reads it too, to
write estimates rather than delegate), and it answers no for `--prepare`
whatever the setting: an early return on the setting alone would stop every
preparation on the Pi, and nothing would be sent.

How that combines with the fallback above: scoring, standalone letters
(`--letters-only`, the role page's letter button) and the standalone review
wait for the session only while it is on duty (`judgementRoute` answers
`session`), and once it has been quiet past `judgementFallbackMinutes` the key
answers those too (a fallback score is narrowed, as above). Prepare asks neither
question and runs on the key either way, so roles already scored keep getting
documents all night. A role with no model score yet follows the route as well:
"Make my application" waits for the session's next sitting
(`scoring_left_to_session`) only while it is on duty, and once it has been quiet
the key scores that one role under the ceiling. `make-application` and the
server's blocker (`server/src/judgement-route.ts`, a mirror held to the original
by test) ask the same question; a pasted role is first on the work list until a
model scores it, once the pre-filter has run (the list is empty while a profile
has no `queue.json`, so a paste made before it ever ran waits for it). It read
`judgementBy` alone until 22 October 2026, which left a paste waiting for a
sitting nothing would hold.
`docs/superpowers/specs/2026-10-18-smarter-applications-design.md` holds the
design.

**Danny's Claude subscription answers through the CLI (23 October 2026).**
OpenAI refused his key from 22 October and he chose not to restore it. A fourth
route, `claude-cli`, spawns the official `claude -p` (no shell, prompt on
stdin, `--restricted`, no tools for JSON, only WebSearch for research) in
`pipeline/src/ai/claude-cli.ts`. `docs/claude-cli-route.md` has the long form.
- **Never WebFetch.** It would fetch from inside the Pi's network, where a
  prompt in a page could aim it at omniroute, the dashboard, the LAN or a
  metadata address. Every call denies it (and Bash, Read, Edit, Write) by name;
  every page research cites is read only by Seeker's guarded fetch. Do not
  allow it.
- **Never behind the router.** Anthropic's terms forbid routing a consumer
  subscription through a third-party proxy or a tool that stores its token, so
  there is no `cc/` provider in omniroute and none may be added. The CLI holds
  its own sign-in: `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, which
  Danny puts in `.env`. Seeker never writes, prints or stores it. The child gets
  only the variables `CHILD_ENV_NAMES` names (never this install's secrets,
  `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` or a proxy), and it neither updates
  itself nor reports home.
- **His profile only.** `config/seeker.json` `claudeCliProfiles` (the Pi:
  `["danny"]`) is checked in `claudeCliRoute`, the one resolver. Absent or empty
  is nobody. A friend's profile never reaches the subscription.
  `pi-skill-apply.sh` runs its `claude -p` workers only for a profile both
  owned and on `claudeCliProfiles` (an empty list runs none, said in one line).
- **Per step.** `claudeCli: { score, research, write, rewrite, answer, review }`,
  each `sonnet`, `opus` or `haiku`, or `{ model, effort }` with an effort of
  `low` to `max` passed as `--effort` (a rewrite or an answer with none of its
  own takes write's); with an effort the instrument reads
  `claude-cli:<model>@<effort>`, and `score:ai --compare-score` measures one
  before it scores (`docs/claude-cli-route.md`). A listed step answers before
  any key or router; the session on duty still spends nothing; otherwise the
  CLI is how a quiet session's step is answered, and the fallback only where it
  is not configured. `--prepare` uses it whenever configured, and a host whose
  CLI researches and writes for a profile prepares just in time with no key
  (`preparingRoute`).
- **Same doors, same checks.** Every fact is still verified on its page by
  Seeker's own fetch, under the employer-host rule; every document lands through
  `land/`. Instruments read `claude-cli:<model>`; the autopilot's default
  `requireScoredBy` accepts the family (a list written in the policy file is not
  widened).
- **No dollars, one limit.** Each call is recorded in `ai-usage.jsonl` as
  `claude-cli`, `cost_usd: 0`, with the CLI's token counts; the daily ceiling
  counts it as nothing and is not asked for it. Claude's usage limit stops the
  run cleanly in one line, and the roles wait. One role's failed call costs
  that role (a refusal is recorded for the day); three calls in a row Claude
  did not answer stop the run cleanly, in one line; a CLI not signed in or not
  installed, three crashes in a row or three roles in a row refused fail it. An
  answer holding two JSON objects is no answer.
- **Labelling stays on free providers, by Danny's choice.** Mail labelling and
  reply-reading keep the router's `SEEKER_FALLBACK_AI_MODEL`; scoring and letters
  on the router ask for `SEEKER_ROUTER_JUDGE_MODEL` (the Pi: omniroute's
  `seeker-judge`), empty meaning the default. The router is the last resort when
  the subscription is not configured for a step.

An absent `modelAccess` means `api-key`, which is what every host did before the
field existed. Switching to `claude-code` **does not delete a stored key** —
erasing a credential as a side effect of a radio button is a surprise and an
irreversible one.

Two things about the router that were found by running it and are worth keeping
written down, because both are invisible from the code:

- **`SEEKER_FALLBACK_AI_MODEL` was empty rather than unset on every host**, and
  `??` defaults only on `undefined`, so the request carried `"model": ""` and the
  router answered `400 Missing model`. The fallback that exists to turn a refusal
  into an attempt had never completed a call, while the AI page reported the
  model it would have used. Empty counts as absent now.
- **`auto/best-fast` resolves to a different model on every call.** Some of what
  it lands on emits reasoning before answering and never reaches the answer: one
  role was refused at 8,000 tokens, again at 16,000, and again with a third of
  the prompt removed. No budget fixes that. What does is asking for one thing at
  a time — the requests are per step for that reason, which is also what
  `ai/instructions.ts` says in its own header.

### The three editable paths are mounted, not baked

`docker-compose.yml` bind-mounts `./profiles`, `./config` and `./.env` into the
app container, read-only into the pipeline. Until 12 August 2026 they were baked
into the image, which was correct while they were read-only inputs and became
silent data loss the moment they were not: a work right typed into the dashboard
would have lived in the container's filesystem and vanished at the next
`up --build`.

`deploy-pi.mjs` therefore **excludes all three**, for the reason `sync/` was
always excluded — the Pi's copies are now edited by a person, and a deploy
carrying a stale local `USER.md` across would revert their work rights to
whatever the workstation last had. `--push-profiles` and `--pull-profiles` move
them deliberately, in one named direction, overwriting the destination.

### This server now has a login, and each account sees only its own profiles

Until 19 August 2026 every mutating endpoint was open. That was defensible while
one person owned every profile on the disk, and stopped being defensible the
moment a second person's USER.md was on the same disk — that file is somebody's
whole employment history, and `?profile=` was the only thing between one person's
dashboard and another's.

`server/src/auth.ts` holds it. Three principals, and they are not
interchangeable: a **user** with a session cookie or a personal access token, who
sees exactly the profiles listed against their account; a **service** holding
`SEEKER_SERVICE_TOKEN`, which sees every profile and is logged on every request
because it is the one principal that bypasses ownership; and **nobody**, which
reaches `/api/health` and the auth endpoints. `docs/multi-user.md` records the
design.

- **Ownership is enforced in `resolveDirs` and nowhere else.** It is the only
  function turning a slug into paths — 41 handlers call it, one line reads
  `req.query.profile`, `profileDirs` is called once in the server. That is what
  makes isolation a property of the server rather than of every handler
  remembering to check. **Never resolve directories from a slug anywhere else**:
  such a route is a hole with no other symptom, because the dashboard still looks
  right. An unowned profile answers **404, not 403** — a 403 confirms it exists.
- **Absent `config/users.json` refuses; it does not open.** With no accounts the
  server serves the first-run page and answers 503 to everything else. This is
  the `modelAccess` rule again: an absent field defaulting to the permissive
  value is how a control switches itself off quietly, and "no users configured"
  looks identical whether the cause is a fresh install or a bind mount that did
  not attach. The first account is made by `npm run user -- add` on the host, or
  through the bootstrap page using a code printed to the log at startup — a
  bootstrap endpoint taking no secret hands the install to whoever reaches the
  LAN first.
### Signing in is by address; the username is now an internal handle

Until 26 August 2026 an account was reached by a username somebody invented at
signup. It is reached by its email address now, and the signup form no longer
asks for a username at all — it was a second thing to invent and then remember,
on the screen where somebody is still deciding whether this is worth the
trouble.

- **The handle did not go away and must not.** `profiles/<slug>/` holds a
  person's USER.md and `sync/<slug>/` holds their append-only submission
  ledger. Renaming those is the one irreversible operation here whose failure
  mode is applying to an employer twice. So `handleFromEmail` derives a handle
  from the **local part** — not the whole address, which would put somebody's
  mail provider in a directory name — and it is simply never typed again.
- **A colliding local part counts up; it does not refuse and it does not
  reuse.** Two people at different domains sharing a local part is ordinary. A
  candidate is free only when no account has that username, no account owns
  that slug, **and no directory of that name is on disk** — the third is not
  redundant, because removing an account deliberately leaves the profile, and
  handing that folder to a stranger is the cross-profile leak the ownership
  rules exist to prevent.
- **Only the primary address authenticates.** Not `notify.email`, not the
  tracked `mail_addresses`: those are addresses an account *reads*, and two
  people watching one shared inbox is a thing people want. `addressesOf` in
  `self-serve.ts` is deliberately the wider set, because mailing a reset to an
  address somebody reads is safe in a way that accepting it as a credential is
  not.
- **Two accounts may not share an address**, enforced at registration and in
  `user -- email`, both through `emailOwner`. `findUserByLogin` refuses a
  match when more than one account answers anyway, because the file is
  hand-editable and picking the first of two would sign somebody into whichever
  happened to be earlier.
- **A username still signs in, and that is the migration.** An account made
  before this may have no address at all, and every account made before this knows itself by a name. A
  field that refused a username would lock those people out for no gain, so
  there is no data migration — there is a lookup that accepts either.
- **The lockout counts against the account, not the string typed at it.**
  `loginSubject` returns `acct:<id>` once resolved, so reaching one account by
  two names cannot buy two failure budgets and twice the guesses. Anything that
  clears a lockout must clear the same subject: `redeemResetCode` does, and the
  sign-in screen promises a reset ends the pause, so it has to.

### Two doors open onto the internet, and each is held shut by its own rule

Until 20 August 2026 the only way to an account was an invitation somebody
generated. `#/` now also offers **Create an account** and **Forgot your
password**, which is a real reversal of that and is therefore held to rules of
its own. `server/src/self-serve.ts` records the full reasoning.

- **Registration is off unless `SEEKER_OPEN_REGISTRATION` says otherwise.** The
  `modelAccess` rule again, pointing the usual way: absent means closed. It is an
  environment variable rather than a field in `config/seeker.json` for a
  mechanical reason — `deploy-pi.mjs` excludes `config/`, so a flag living there
  is set on the workstation and absent on the host that serves the site, and the
  symptom is a Register link that simply never appears with nothing saying why.
- **A signup creates a profile.** Otherwise the account lands on "Nothing here
  yet" and stays there until somebody with a terminal notices, which is a waiting
  list rather than a signup. The cost is that an unauthenticated request spawns
  `profile-new.ts`, so the rate limit bounds **spawns**, not accounts.
- **Nothing there may reveal whether an account exists.** Unknown username, no
  address on file, broken transport and message sent all produce the same status,
  the same body and roughly the same time — the send is deliberately not awaited,
  because a response two seconds slower for a real account is a username oracle
  with extra steps. On this install a username maps to one person's entire
  employment history. Every branch is logged instead, and the log is the only
  place the difference exists.
- **Self-service has its own rate-limit namespace, and this is the one that
  matters.** `verdict()` keys on the strings it is handed and the sign-in path
  passes the bare username. Passing it here too would mean an anonymous request
  loop against a known username exhausts that account's *sign-in* budget — a
  targeted lockout, from the open internet, with no credential at all.
- **A username is not a slug.** Usernames allow dots, slugs do not, and the two
  patterns live in different files with neither aware of the other.
  `slugFromUsername` strips and then asks `profileDirs` whether the result is
  usable, rather than reimplementing the rule.
- **Neither control is drawn unless the server says it works.** The signed-out
  session payload carries `registration_open` and `mail_configured`, and absent
  means no. A Register link on an install that refuses signups is the same defect
  as a button that re-renders its own screen.
- **`mail.ts` names a command and holds no credential**, exactly as
  `digest-send.ts` and `apply-accounts.json` do. With no transport the reset link
  still goes somewhere that works — the administrator-minted code — and says so.

- **Admin means "may manage accounts", not "may read everyone".** The flag on its
  own grants no profile. Conflating the two would mean whoever runs the install
  reads their friends' Source of Truth by opening a dropdown. Granting yourself a
  profile is a deliberate act recorded in the file.
- **Viewing as somebody else is that deliberate act, made temporary.** An
  administrator may start an impersonation and see the dashboard exactly as
  another account sees it — their USER.md, their matches, their documents. This
  was added on 19 August 2026 so "it says nothing here yet" could be diagnosed
  rather than guessed at over a message, and it is a real reversal of the reading
  half of the rule above. Four properties are what make it defensible, and none
  is optional:
  - **A second cookie, never a re-minted session.** It carries the admin's own id
    and is inert unless their session cookie resolves to that same account, so it
    is not a bearer credential and cannot outlive them signing out.
  - **Read-only, enforced in `requireAuth` by method** rather than per handler,
    so a route added later is refused by default. Their statuses, notes and
    authorisations are the operator-owned files listed under Persistence, and a
    write made from inside their account is indistinguishable from theirs
    afterwards. Passwords, access tokens and `/api/admin/` are refused whatever
    the method — a window, not a handover.
  - **One hour, and re-checked every request.** Revoking admin or deleting the
    account ends it at the next request, not at expiry.
  - **Announced and logged.** A banner names both accounts for as long as it
    lasts, and every request prints both usernames, exactly as the service token
    does and for the same reason: this is the other principal that reads a
    profile its account does not own.

  **Nothing may make it silent or writable.** A "quiet" mode, or a write path for
  fixing something on their behalf, would turn a viewing window into an
  unattributable edit of somebody's own record.
- **Removing an account never deletes a profile.** Erasing somebody's career
  record as a side effect of removing a login is irreversible and unasked for.
  The directories stay; a person removes them.
- **`config/users.json` and `config/session-secret` are per-host and are carried
  in neither direction**, not even by `deploy-pi.mjs --push-profiles`, which
  otherwise replaces `config/` wholesale. Pushing them would delete other
  people's accounts; pulling them would do the same in reverse. Same category as
  `email-signals.json` in `sync-pi.mjs`, and for the same reason.
- **The autopilot needs `SEEKER_SERVICE_TOKEN` set on both compose services.**
  Without it the authorisation POST is refused and nothing is sent — the correct
  failure, and not one to work around by writing `apply-authorisations.json`
  directly. The app states at startup which it is, because the symptom of a
  missing token is a run that reads every form, refuses every authorisation, and
  looks exactly like a night with no eligible roles.

`SEEKER_ADMIN_TOKEN` still exists and still gates the four settings mutations
when set; it is now an extra lock rather than the only one. Binding 8082 to the
Tailscale address instead of `0.0.0.0` remains the stronger position and remains
the operator's call — and now gets it wrong in the direction of locking out
several people rather than one.

### Judgement can arrive through the operator's own Claude, over MCP

`mcp/seeker-mcp.mjs` is a single dependency-free file somebody downloads and
points Claude Code or Claude Desktop at. Their own subscription does steps 3 and
3b; nothing is billed per run and no key is stored. `docs/mcp.md` records it.

**The write path is the whole point and must not be shortened.**
`POST /api/evaluations` and `POST /api/cover-letters` write nothing themselves —
they hand the batch to `write-evaluations.ts` and `write-cover-letters.ts`, the
same scripts a person runs by hand, which enforce the thresholds in both
directions, check every number against USER.md, check guardrail 8 placement,
stamp `sot_block_hashes`, and refuse a batch containing anything on the AI-tells
list. There is deliberately no code path from MCP to `sync/<slug>/jobs/`.

A refusal returns **422** with the reason verbatim and nothing is written. 422
rather than 500, because a batch rejected on its merits and a server that failed
are different situations with different next moves. **Nothing repairs a refused
batch and nothing may be added that does** — the reasoning CLAUDE.md already
records for prose generalises exactly: a repair pass runs after every guardrail
has judged the content, which is precisely where one must not run.

A personal access token reads and writes only the profiles its account owns, and
cannot change a password, mint another token, or administer accounts. A password
reset deliberately does **not** revoke tokens: resetting is an administrator
helping somebody back in, and silently breaking their Claude setup as a side
effect would be a surprise.

### Setup is a computed guide, not a checklist

`#/setup` and `server/src/setup-guide.ts` say what a new person still has to
write, in order. It calls `readiness.ts` and never re-derives a finding —
readiness answers "what is still wrong", the guide answers "what am I meant to
do", and only the second gets somebody with an empty USER.md to the end.

**Every step's state is computed and there is no way to mark one done.** A step
cannot be dismissed while still producing thin documents, and cannot linger after
being fixed by editing the file directly. It also never writes to USER.md:
everything outside the Operator Profile bullets is somebody's own account of
their own career, and a wizard that filled it in would be composing claims about
a person's history.

### Nothing can see what USER.md never recorded

`readiness.ts` checks the file has the structure the generators need.
`validate.ts`, `placement.ts` and `stale.ts` check the output. **None of them can
see an omission**, and a document written from an incomplete block is not false —
every sentence in it is true — it is thinner than the person.

That has shipped: the Harbourline Tax block recorded the role and the narrative and not
the stack, the deployments, Cloudflare, Azure AD, or five platform integrations,
on the most-cited block in the profile, for months. It surfaced because Danny
narrated it out loud while preparing for an interview.

`npm run block-mirror` and the panel on `#/setup` are the answer, and the shape
of it is a guardrail rather than a design preference. It compares each block
against **that person's own other blocks**, never a template — the two profiles
here do not share a vocabulary. It says how many documents already rest on each
block, because an omission on a block 712 artefacts cite has cost 712 times what
one nothing cites has. It links to the sentences actually made from a block,
which is where the one caught instance was caught.

**Nothing in it suggests a fact, and nothing may be added that does.** That
inverts guardrail 1: the file is the source, and a suggestion is a claim looking
for a yes. `docs/checks.md` records the full reasoning and states the gap as
permanent.

## A person may now dictate their own record, and only in one direction

Everything above says nothing writes to USER.md outside the Operator Profile
bullets, because "a wizard that filled it in would be composing claims about a
person's history". That rule stands and its reason stands. What changed on 22
August 2026 is that a person can hand their own resume to their own model and
have it transcribed, which is a different act with a different failure mode.

Four things carry it, and the separation between them is the entire safety
argument.

- **`server/src/sot-append.ts` is the only writer, and it only ever appends.**
  Every byte already in the file is still there, in the same order, when it
  returns — checked in code rather than trusted, exactly as
  `assertOnlySectionChanged` checks the Operator Profile editor. A caller cannot
  edit a metric, move a date or delete a block. It refuses markdown with no
  block heading, an id already in the file, an empty body and anything over
  64 KB. It cannot check whether what was appended is **true**, and pretending
  to would be worse than saying so.

  Its `blockIds` mirrors `parseBlocks` in `pipeline/src/sot.ts` and **must stay
  identical to it**, the arrangement `hashPlan` already has. The first version
  did not: it matched `id: block:...`, a syntax neither real USER.md uses, so on
  live files it found nothing in either argument — every correctly-written block
  was refused as having no id, and the duplicate check compared against an empty
  set and passed by having nothing to compare. `docs/checks.md` names that
  shape; this is it, in the one function standing between a model and somebody's
  career record.

- **`server/src/uploads.ts` stores a document to transcribe FROM, never to
  generate from.** Nothing Seeker writes may quote an upload. A fact that exists
  only there has not been recorded yet, and the panel says so where somebody is
  about to lean on it. Absent text is always a named reason — "this host has no
  PDF reader" and "this PDF is a scan" and "the document is empty" are three
  different claims needing three different next moves.

- **`pipeline/src/draft-blocks.ts` proposes and writes nothing.** It prints
  drafts to stdout; `appendBlocks` remains the only write path, and **no
  endpoint may be added that shortens it**. This is the separation
  `POST /api/evaluations` has from `sync/<slug>/jobs/`, for the same reason.
  Every draft carries the resume lines it was built from, **verbatim and checked
  to be verbatim** — a paraphrase presented as a quote is worse than no quote,
  because it reads as confirmation while being the model's own sentence. The
  quotes are shown beside the draft, and a draft with none says so out loud.

  **Anything the resume does not state is `[PLACEHOLDER]`, never a figure.**
  This is stricter than it looks and the reason is specific: `validate.ts`
  enforces guardrail 5 by checking every number in a generated resume *against*
  USER.md. A metric invented here and appended is therefore verified by
  construction from then on, permanently, and no check in this repository can
  ever see it again. An invented number is more dangerous entering this file
  than anywhere else in the pipeline.

  It is the **second** step that uses an API key, and that reverses the rule
  above stating step 9 is the only one. The rule's own justification survives
  intact — this writes no score, no resume and no letter — and what it writes is
  nothing at all. Without a key the answer is not a worse draft, it is the MCP
  route, said as an alternative rather than as a missing feature.

- **A draft is not a decision.** The person reads the exact bytes that will
  land, in an editable box with no transformation between it and the file, and
  presses Add per block. **Nothing may auto-append**, however confident the
  draft looks and however many placeholders it has none of.

### The dashboard can run a pipeline step, and the table is the limit

`server/src/pipeline-run.ts` holds `RUNNABLE`: a fixed table of steps
`POST /api/run/:step` will spawn — the scrapers, the pre-filter, dedupe,
deterministic scoring, both renderers, validate, placement and stale. A step not
in that table cannot be run from the web at all, and `isRunnableStep` is the only
thing consulted.

**Nothing that applies to a job may be added to it.** Step 8 is gated by
`config/auto-apply-policy.json`, a recorded authorisation and a plan hash, and a
button that spawned it would have none of them — CLAUDE.md already says never to
send an application by driving a browser yourself, and a route that skips the
policy is the same act with a nicer surface.

**Step 3b was in it from 29 September 2026, and is out again (22 October
2026).** It had said 3b could not be added because "there is no deterministic
cover letter, so there is nothing to put in the table", and was added once
`ai-score.ts --letters-only` landed every letter through `land/cover-letters.ts`,
the door the skill and MCP use. `pi-apply-cycle.sh` ran that unattended four
times a day until 21 October 2026, when `--prepare` replaced it there: a letter
written without the role's research is not sent by a host that prepares, and on
such a host the command writes under the daily ceiling, so a whole-profile run
from a button, a web sequence or the MCP `seeker_run_step` could spend the
host's $10 on letters nobody sends. `write_letters` therefore left `RUNNABLE`
(and so the MCP list), and `tailor`, `after_gathering` and `everything` only
render. Letters for the roles the autopilot sends come only from prepare, and a
role's own page can write that role's letter or make its whole application.
There is still no deterministic letter.

**A role's page can write that role's letter (14 October 2026).** It had no
way to ask for one, so `POST /api/jobs/:id/cover-letter/write` runs
`ai-score.ts --letters-only --limit 1 <id>` (`writeLetterFor`), then renders the
PDF. It is not a `RUNNABLE` entry, the way rendering one resume is not: the id
comes from the route, passes `isSafeJobId` and becomes its own argv entry. The
page offers it only where "Make my application" cannot run (`packPossible`). The server says
first whether the role may have a letter (`letterBlocker`, which restates
`wantsLetter`), so the page explains instead of drawing a button the door
refuses. The run is recorded as `write_letter:<id>`, which `usesModel` counts,
so it takes part in the one-model-run rule below and the lock check.

**Only one model-spending run per profile at a time, among runs started from
the web.** `usesModel` marks `score`, the one-letter write (`write_letter:<id>`)
and Make my application (`make_application:<id>`), and a sequence containing
`score`. Both run routes answer 409 `model_busy` while another is going for that
slug. `score_found` and `after_gathering` both score, and two
scorers racing over one work list write the same evaluations and pay for them
twice, on a key somebody else pays for.

**Since 4 October 2026 that covers the timers too.** `score.ts` and
`ai-score.ts` (with or without `--letters-only`) claim
`sync/<slug>/.model-run.lock` at their entry points
(`pipeline/src/apply/model-run-lock.ts`, mirrored byte-for-byte in
`server/src/` and drift-tested), whoever started them: the nightly, the apply
cycle, the morning's `score:ai` fallback, or a button. A second claim is
refused at once with exit 4, naming the holder. The server never claims it --
its own child would be refused -- it looks, and answers **503 model_busy with
Retry-After**, naming the holder, before spawning anything. A held ledger lock
is 503 `ledger_busy` on "I sent it" as well as on the ledger POST; it was 500.
What the lock still does not cover, plainly: the `claude -p` skill workers in
`pi-skill-apply.sh` and `run-nightly.ps1`. They land through
`write-evaluations` rather than running a scorer, so they hold nothing and a
button can still race them. Closing that means a holder around the workers'
lifetime, not a second shell-level copy of the lock protocol.

### The app image drives a browser now, and that reverses a stated rule

`Dockerfile` said this image "is not the one that drives a browser —
Dockerfile.pipeline is", and skipped the browser download for "an image that
will never launch it". That was true while the only board sweeps were the
nightly ones. It stopped being true when the scrapers were added to `RUNNABLE`,
because that is what **Find jobs for me** spawns — in this container.

On the live install that button could never work, and the way it failed is the
point. Chromium was in the image regardless; only the system libraries were
missing. Playwright's error for that ends in a box of ASCII art, the run record
kept each step's last line, and a newly registered account was shown, in full:

```
scrape_seek: FAILED — }
```

under a run that reported itself finished, on a board that then stayed empty.

So the libraries are installed beside the browser that was already there. Three
things make the reversal safe rather than a widening:

- **Nothing new is spawned.** `RUNNABLE` is unchanged and still excludes
  everything that applies to a job. This makes an existing button work; it does
  not add one.
- **The sign-in path stays out.** `seekLogin` is still refused before it spawns,
  for the reason below — it is headed by design, and a browser being launchable
  does not make an unattended sign-in acceptable.
- **It is the cheaper half.** The 150 MB was already being carried. Only apt
  packages were added, so `--with-deps` is deliberately not used: it would
  re-download the browser.

`stepSummary` in `server/src/pipeline-run.ts` holds the other half of the fix.
A step's **last** line is its counts on success and whatever the crash ended
with on failure, and those are not the same kind of thing. A failure now takes
the **first** readable lines — what went wrong is stated at the top of a crash,
and everything after it is where — with stack frames and the object dump a
thrown `Error` prints excluded, because they are readable and say nothing.

A failed step inside a sequence is also logged now. It was not, and the
sequence's `ok` comes from the scoring step alone — deliberately, since a sweep
of a board somebody does not use is not a failed night — so a crashed scraper
left no trace anywhere on the host.

`seekLogin` is deliberately **not** in the table, and it refuses before it
spawns. The app image installs neither himalaya nor a browser — it is not the
container that drives SEEK, `Dockerfile.pipeline` is — and the sign-in path is
headed by design. `captureSessionWithEmailedCode` checks the mailbox first, so
without `seekLoginBlocker` the failure read "the mailbox is not readable", which
is true and is not the problem, and sends somebody to fix a mailbox that is
fine. The GET reports the blocker so the card explains instead of drawing a
button that answers 503.

## There is a desktop app, and it is a worker rather than a second Seeker

`desktop/` is an Electron app somebody downloads from `#/download` and runs on
their own computer. It exists because scraping needs a real browser per person,
and one small server running Playwright for five people does not stay one small
server for twenty. `docs/desktop.md` records the design.

**The server owns the record; the app holds nothing.** No board, no statuses, no
notes, no ledger. It pulls what it needs at the start of a run and pushes results
at the end, and **nothing syncs back the other way, ever**. That is what makes
"sync the dashboards" answerable: there is one dashboard, shown in a
`WebContentsView`, and the app window is the site rather than a copy of it.

Two-way sync is refused rather than deferred. `submission-ledger.json` is
append-only and irreplaceable — overwriting one host's copy with another's does
not lose a file, it re-applies to an employer — and `sync-pi.mjs` already needs
three file categories for two hosts. An arbitrary number of laptops multiplies
that, and the failure is invisible until an employer sees the same application
twice.

- **It gathers and it applies.** Filtering, scoring and rendering stay on the
  server, where the record is and where the guardrails already run.
- **`apply.ts` IS in the bundle, and that reverses what this section first
  said.** The rule was that step 8 needs a standing policy, an authorisation
  against a specific plan and that plan's hash, and a laptop has none of them.
  That was a statement about what the app had. All three are now real: the
  policy is pulled from the server and cannot be edited on the app; the
  authorisation goes through the same endpoint with the same plan hash; and the
  submission ledger is shared, which is the one that made the rule right at the
  time. **Nothing may treat an unreadable ledger as an empty one** — the two
  look identical to a duplicate check and only one is safe to act on.

  That was written before it was true. The guard covered the remote pull, and
  only when ledger sync is configured — which on the server's own host it is
  not, because the local file IS the shared one. `readLedger` caught every
  failure and returned an empty ledger, so a corrupt or half-written file read
  as "nothing has ever been sent", and two things followed silently: every
  employer looked new, and `appendToLedger` re-reads immediately before writing,
  so the next append wrote a file holding only the new entries. The
  irreplaceable record, destroyed by one bad read. **Only `ENOENT` may yield an
  empty ledger**; anything else throws and the caller stops.
- **It authorises with a personal token, never `SEEKER_SERVICE_TOKEN`.** That is
  the one principal which bypasses ownership, and a copy on a friend's laptop
  would let that machine read everybody's record.
- **Nothing in the app decides to apply.** The policy does, it is off until
  somebody types a phrase on the website, and every field in it can only ever
  stop an application. The app's confirmation dialog is not a second
  authorisation and must never become one.
- **It earns no privileges.** Everything lands through `POST /api/raw`, which
  hands off to `write-raw.ts`.
- **It never sees a password.** Sign-in happens on the real site inside the
  view; the app then asks that session for its own token, named after the
  machine so it can be revoked separately.

**The pipeline source is the input, never a copy.** The scrapers are compiled
from `pipeline/src/` at build time, so there is still one implementation of a
board sweep. Three traps there are closed and every one of them was silent:
`import.meta.url` is empty under CJS and would have made `REPO_ROOT` the
filesystem root without failing; a step removed from the build list stays on
disk and goes on being forked unless the directory is cleared; and `app.asar` is
not a filesystem, so Playwright and the compiled steps must be unpacked — which
breaks only in the packaged build, the one nobody runs until it is in front of
somebody else.

**Chromium is downloaded on first run, not shipped.** 150 MB in an installer is
what makes people abandon one. Presence is checked by looking for the directory
Playwright would have created, never a flag the app set: a flag survives the
directory being deleted, and then the app reports itself ready and every scrape
fails to launch.

**The installers are unsigned and the download page says so.** Signing needs a
paid certificate and an identity check per platform. `server/src/downloads.ts`
lists what is actually in `downloads/` rather than offering fixed links, for the
reason the Register link is drawn only when registration is open: a page must not
promise what the server does not have.

## The launchpad runs the whole search for friends, on the operator's AI

Added 29 September 2026. `#/launchpad` has a button for each part of the search
and one for all of it, and the desktop app opens on it. `docs/launchpad.md`
records the design. The rules:

- **The key never leaves the Pi.** Friends "use the operator's key" because
  every AI step they start runs on the server: scoring, tailoring, letters and
  drafting. The app holds a personal token and nothing else. **No endpoint
  forwards arbitrary prompts to the key, and none may be added.** That would be
  unlimited spend for every token holder, and prose about a person written
  outside `land/`.
- **Every model response is metered per profile**, in
  `sync/<slug>/ai-usage.jsonl` by `pipeline/src/ai/usage.ts`, retries included.
  Tokens are the record and dollars are priced at read time by
  `server/src/usage.ts`, as a labelled estimate. Absent counts are null and are
  shown as *unpriced*, never as free. The date is kept to the day, because the
  privacy notice and admin page both say no activity times are kept. The file is
  in `HOST_LOCAL_FILES` for `sync-pi.mjs`, for the reason the ledger is held
  back: overwriting it loses the calls only one host saw.
- **The launchpad says which AI will answer before anything is spent.** In
  `claude-code` mode or with no route, Score gives estimates. The PDF button only
  renders and needs no AI; its card says where letters come from on this host
  (`pdfCardBody`), and says nothing it cannot know of a server older than the
  field. It says so beside the buttons.
- **The banner measures the record, not the uploads.** `completeness.ts` reads
  readiness and never re-derives it. Documents with no entries added from them
  still read as an empty profile. It cannot be dismissed; adding to the record
  is the only way it goes away.
- **Word, Google links and typed notes become text on the way in**, in
  `server/src/intake.ts`, so readers of an upload still know three formats. A
  link is fetched from Google's document hosts only, and every redirect hop is
  checked before it is followed. An upload is still transcribed from, never
  generated from.
- **The site bridge now runs searches and applications, and that reverses
  `site-preload.ts`'s "one call".** The app is where both have to happen, and
  the launchpad is where people press the button. Each call is something the
  strip already did. Applying goes through the same native dialog, whose
  `cancelId` was 1 (Escape meant "Apply now") and is now 0. `main.ts` checks
  every site invoke's sender frame against the configured server. **Nothing on
  the bridge can read, write or turn on the policy, and nothing may be added
  that does.**
- **The app's Apply had nothing to apply to, and now pulls it.** The autopilot
  reads `jobs/`, `raw/`, `resumes/` and `cover-letters/` from local disk, and
  nothing ever copied evaluations to a laptop, so every run found nothing
  eligible. `GET /api/worker/apply-bundle` hands over the roles at or above
  `minScore`, with their documents, the operator's letter edits and the answer
  bank. `pullApplyBundle` replaces the local directories whole before each
  apply. It is a working copy and nothing flows back. Since 21 October 2026,
  when the server prepares just in time it hands over only the roles whose
  documents it judged fresh (`fresh_only`, `server/src/fresh-documents.ts`,
  drift-tested against `research/fresh.ts`), with their research notes, and
  never a role held for the person (`held_for_you`), one he moved past New Match
  or whose employer and role he moved under another id (`not_new_match`), or one
  at an employer inside the cooldown (`same_employer`); it reads the ledger
  strictly, and the authorise endpoint asks the same. A laptop judges none of it
  from its own environment. Deploy the server before any laptop.
- **Complete workflow waits for the server.** It polls the run it started, and
  a run record that vanished (server restart) is `unknown`. Unknown stops before
  applying, because it is not success.
- **On a worker, ownership is the server's answer.** The autopilot's
  "no account owns this profile" gate read `config/users.json`, which a laptop
  does not have, so the app's autopilot also exited 3 on every run. With ledger
  sync configured it now asks `GET /api/profiles` with the personal token
  (`isOwnedPerServer`). A failure to ask stops the run; it is never read as
  owned.
- **`write-raw.ts` leaves an id it already holds alone.** `scraped_at` means
  first seen, and the scrapers skip known ids. `write-raw` overwrote, so the app
  pushing its whole `raw/` directory every run re-stamped every ad as found
  today, and pulled ads would have gone round the same loop. It counts them as
  "already known", which is neither a refusal nor a failure.
- **`score.ts` and `ai-score.ts` load `.env` themselves.** A key saved on the
  settings page after the server started was in the file and not in the
  environment the server hands to what it spawns, so a dashboard-started score
  never saw it. The real environment still wins. Clearing a key that was loaded
  at startup still needs a restart to take effect for spawned runs.

## A model reads every document before the autopilot sends it (12 October 2026)

`requireReview` (7 October) sends only documents somebody approved, and on the
Pi nobody approves them overnight: from 8 to 12 October the autopilot held back
372 roles and sent nothing. Danny asked for the Pi to run on its own, so
`npm run score:ai -- --review` now reads the roles the last autopilot run held
back as unreviewed, and approves them or revises them. `apply/auto-review.ts`
holds the rules; `docs/plans/2026-10-12-unattended-review-research-plan.md` the
design.

- **The reviewer writes no sentence.** A revision is a plan (which block, which
  recorded fact, which paragraph) and the writer produces a fresh document from
  it, through `rewriteFailingDocuments` and every door in `land/`. It runs in
  the same process because a child `score:ai` would be refused the model-run lock.
- **Every problem it names is quoted, and a quote not in the document is
  dropped.** An approval that names a truth or weakness problem is read as a
  revision. **Nothing may relax either check.**
- **Bounded within a run and across runs.** Three reviews per role, eight roles
  and twenty minutes per cycle, and a role still unapproved is recorded against
  its documents' digest and not reviewed again until they change.
- **`reviewer` names the instrument** (`model:api-key:gpt-5.5`) on every
  approval, so Danny's own reviews and the model's stay distinguishable. A letter
  carrying his edits is never rewritten; the outcome says so.
- **It revises only for what matters, and never for what the system sets.**
  The first live run spent three rounds asking for the advertised title on line
  2 (which `targetTitle` sets without seniority, deliberately) and for a letter
  to name an employer advertising as Private Advertiser. A rewrite is a fresh
  document that can bring new faults, so style goes in the note.
- **Software, data, actuarial and finance roles are read first**, then by
  score: the first backlog was led by retail roles scored 100.
- **A model's approval is enough to send, by Danny's decision on 13 October
  2026.** His 7 October instruction ("check the resumes and cover letters ...
  before sending") is met by this reviewer; he chose it over sending only what
  he had approved himself, so the Pi can run unattended. A person's review
  (`npm run review-docs -- --approve`) still counts and is recorded without a
  `reviewer` field. Do not narrow `reviewMatches` to people's reviews without
  asking him.
- **The autopilot sends only the fields Danny chose (13 October 2026).** The
  policy's `onlyFamilies` (software, data, insurance, finance) is read against
  `classifyRole`'s family of the title, and a title in no family against
  `onlyTracks`, the search track that found it. He chose this over sending
  every entry-level role, after retail roles went out under a goal that named
  actuarial and computer-science work. Stops applications only; a role left
  out stays on the board, and the reviewer never reaches it, which is also
  where its cost goes. **On 16 October 2026 he added `client`** (sales,
  business development, account management, customer and client service,
  broking, recruitment), after three of his nine positive replies came from
  such roles; retail floor and warehouse work stays in `operations` and out.
  A family-less title naming shop-floor, warehouse or hospitality work is no
  longer admitted on its track. `server/src/role-family.ts` mirrors the
  matchers, conditions included, and is drift-tested. **He took `client` out
  again on 18 October** (the smarter-applications design,
  `docs/superpowers/specs/2026-10-18-smarter-applications-design.md`): ten of
  the next nineteen sends were client roles a graduate in his fields would not
  send. The family stays for classification. Its Goal A gates were merged and
  deployed on 20 October: a family-less title must name chosen work,
  accountant and insolvency titles are another discipline, the floor is never
  under the tailoring threshold, hourly and casual ads are held outside the
  chosen families, and one application per employer per fortnight
  (`employerCooldownDays`, agencies included). On the Pi, `minScore` is 60 and
  the effective daily cap 8.
  **He widened it again on 28 October 2026, for income.** On the Pi:
  `onlyFamilies` adds `client` and `operations` after his four,
  `minScoreOtherLevels` is removed, `skipRoleYearsUnderOne` is off, the cap is
  15, the salary answer was lowered, `onlyTracks` adds `white-collar` and `everyday-work`, and
  search.json's `everyday-work` track sweeps SEEK's retail, call-centre,
  logistics, hospitality and sales classifications. In code, hospitality and
  floor titles (barista, kitchen hand, cashier, forklift driver, crew member)
  joined `operations`, so the floor-work rule no longer drops them; chefs,
  cooks, cleaners and drivers stay in no family. Backups of the policy and
  search.json from before are in the Pi's home directory.
  **Office administration joined `operations` on 4 November 2026**, when
  Danny chose to let the autopilot send an "Operations &
  Administration Coordinator" role rather than send it by hand: an
  "& Administration" may sit between operations and the job word, and
  "administrative" stands beside "administration" and "admin" before officer,
  assistant or coordinator. On the Pi's data that day it moved 70 evaluations
  under 53 titles, all office administration. A bare "coordinator" or
  "officer" still names no function, as the matcher header says. The same
  day, for an "Operations Administrator (Veterinary)" role, the
  autopilot's other-discipline gate stopped asking about a title that names
  administration, reception or office work (`OFFICE_TITLE`): such a title
  names the work, not the setting. Accounting is still decided first. It let
  18 evaluations under 15 titles through, all reception or administration.
- **The process learns only by narrowing.** `review-log.jsonl` records every
  verdict; a fault found three times in a fortnight is added to the writer's
  request as something not to do (`lessonsFromLog`). Nothing in it is a fact
  about the person, and nothing may be added that is.
- **It now reads only just-in-time documents (21 October 2026).** The reviewer
  is the last step of `score:ai --prepare` (`prepareRole`), so it reads a role
  only after the role's documents were written from its current research, and
  the cycles no longer run a separate `--review`. The standalone `--review`, on
  a host that prepares, skips a role whose documents are not fresh unless a
  person names it. Its own calls stay labelled `review`, outside the ceiling on
  research and writing; a revision it asks for is writing, labelled `write`,
  inside it, and a revision the ceiling refuses is recorded against the
  documents' digest for the day rather than paid for again by the next cycle.
  Three readings per role still apply; a prepare run is bounded by
  `REVIEW_MAX_MINUTES` (thirty in the cycle) and by the roles it chose, where
  the standalone review has its eight-role cap and the same variable (25
  minutes unless set).

**The writer for letters and for rewritten resumes is `SEEKER_WRITER_MODEL`
(gpt-5.5); scoring stays on `SEEKER_OPENAI_MODEL`.** Measured on the Pi the same
night, ten roles, nothing landed: gpt-5.5 passed 8 of 8 letters at the first
answer against 3 of 8 for gpt-4.1, and resumes were level, so a first-pass
resume, a hundred or more a day, stays on the cheaper model. `ai/client.ts`
sends the gpt-5 and o-series their own request (`max_completion_tokens`, no
temperature): pointing `SEEKER_OPENAI_MODEL` at one without that was a 400 on
every call. `written_by` and `resume_written_by` record which model wrote.

**What an employer says about itself is read, never remembered.**
`research-company.ts` keeps verbatim sentences from the ad's own about-us text
and from the employer's site only where the ad links it and the host is the
employer's by the label rule under Smarter applications, the homepage's final
host included: robots.txt read first, every redirect hop checked, private
addresses refused. Nothing about the person may come from it.
*Superseded as the writer's input on 21 October 2026:* the writer is no longer
handed its output, and no cycle or morning run schedules it. It was given only
sentences with no figure in them, which is why a letter could say nothing
specific about an employer; research now comes from `research/employer-facts.ts`
(see Smarter applications), whose `ad`-sourced facts still use this file's
sentence readers.

**A reply that asks for something gets a next-steps document**, `prep/<id>.md`,
linked from the To do page. It quotes the email and the cited blocks and
composes nothing: STAR answers are the person's to give. His own, if he has written
any, are quoted under the question they answer (The story bank is his, below).

**It quotes more since 9 November 2026, and still composes nothing.** Each part is
emitted only when there is something to quote, so a role with none of them gets the
document it got before, byte for byte (a test compares the two):

- the advertisement's own `application_questions`, as printed;
- the facts in the role's `research-notes/<id>.json`: each `quote` as it was read on
  its page, with the page. Never a fact's `claim`, nor the notes' summary, angle, gaps
  or preparation, which a model wrote (the reason `research/for-writers.ts` gives). A
  notes file that will not read is said in the document and stops nothing;
- his own debriefs of earlier rounds with the same employer (below), labelled as his
  notes. A second-round invitation therefore quotes the first round's debrief;
- for an assessment, the format the invitation's own sentence names (numerical,
  verbal, logical, inductive, situational judgement, coding, one-way video,
  game-based) and the publisher's own practice page, from a fixed list in
  `assessment-practice.ts` that a person checked, each URL dated. Eight were confirmed
  on 9 November 2026 (SHL, Criteria, Arctic Shores, Sova, HireVue, HackerRank,
  Codility, CodeSignal); Korn Ferry (Talent Q), Aon (cut-e), Cappfinity, Revelian and
  Pymetrics (Harver) are named with no link, because no page of theirs could be
  confirmed. **Never add a URL nobody opened**: a guessed link reads as the
  publisher's. Where the email names a format and no publisher, every publisher that
  runs it is listed as "if the test is theirs", never asserted.

The evaluation's `gap_analysis` was already quoted, under "Be ready for these". A
document is also rewritten when the debriefs it would quote change, recorded as a
digest in its marker only when it quoted some.

**Resumes are one or two pages again.** `MAX_WRAPPED_LINES` was 46 from 1
October; Danny reversed it on 12 October after the standard of his own October
applications (46 to 81 lines, all two pages), and it is 88. The letter and
resume instructions now describe that standard, and `profiles/<slug>/exemplars/`
may hold the person's own documents as examples (`ai/exemplars.ts`): shown as a
standard to match, never as evidence, with employer details slotted out before
they are installed. Nothing in the pipeline writes that directory.

**That standard was not reaching the writer, for two reasons found on 14
October 2026.** Recent resumes on the Pi ran 30 to 60 lines.
`EARLY_CAREER_GUIDANCE` still said "One page, strictly", and most of Danny's
roles are graduate, junior or intern roles. And `askForResume` handed the
writer only the blocks the score cited, two or three on most roles, so it could
not list every paid role and several projects however it was asked. Now:

- **The writer sees the whole placed record**: the cited blocks in full, the
  rest briefly (three verbatim sentences and the stack each).
- **The evaluation records what the resume used** (`resume-evidence.ts`): the
  score's citations plus every block an entry heading traces to, and any paid
  role whose employer is on the page. Never everything handed, which would make
  the block mirror's counts meaningless, and never less than was used, which is
  the direction `stale.ts` cannot survive. `score.ts` already recorded the
  union for its resumes.
- **Letters see the same set**, because they are written after the resume from
  the evaluation's citations, as `citeMostRecentPaidRole` already arranged for
  one block. A decision, not a side effect: reversing it needs a separate field
  for the score's own citations and the server coerce to carry it.
- **Each family has a page plan** in `role-families.ts`: two pages where the
  record fills them for software, data, finance and insurance, one for
  operations, and how many bullets each kind of entry gets. Counts only; like
  everything in that file it may say nothing about a candidate. (From 18
  October it also says which kinds of paid role stay on page one and whether
  LEADERSHIP appears, and the project count is five to eight on the four
  two-page families: see `docs/smarter-applications.md`. Still counts and kinds,
  naming nobody.)

Existing resumes do not change; only ones written from then on.

## The story bank is his, and one step quotes it (2 November 2026)

"STAR answers are the person's to give" (step 9c, above) forbids composing them. It never
forbade keeping them. `profiles/<slug>/story-bank.md` is a file of his own words, and
`prep-docs.ts` quotes a story beside the question he headed it with, byte for byte
(recommendation 5 of `sync/danny/reports/2026-11-02-career-ops-gap.md`). `pipeline/src/story-bank.ts`
holds the format; `docs/story-bank-template.md` shows it with empty slots and no stories.

- **Written by him and by nothing else.** Nothing in this repository creates, appends
  to or edits the file, and `story-bank.ts` imports nothing that could. A model may list
  the questions; it may not draft an answer. This is the line career-ops' evaluations cross
  (`templates/story-bank.template.md`), and it is why that part is not copied.
- **Read by one step, and no other may.** No scorer, writer, reviewer, letter, form answer
  or `land/` door reads it, and `seek-intelligence` reads `USER.md` only. A sentence from it
  in a document sent to an employer would be a claim that never passed a door. A test
  refuses any file but `prep-docs.ts` naming it. It is not USER.md: a story is not a verified
  block, nothing cites it, and `validate.ts` does not check a number against it.
- **Safe when absent.** No file is a bank with no stories and the next-steps document is
  byte for byte what it was before. A file that is there and cannot be read is `unreadable`,
  said in the run and in the document, and existing documents are left as they are rather
  than rewritten without the stories they hold. It is never read as absent.
- **A heading must be the question, word for word,** ignoring case and punctuation. A partial
  phrase quotes nothing. A story matching no question is listed by its heading so a misspelling
  shows; an empty slot and an HTML comment (a note to himself) are never quoted.
- **A document is rewritten when the bank changes,** recorded as a digest in its marker only
  when there was a bank, with his notes under the marker kept and no push sent for it.
- **It goes to the Pi by hand.** Deploys leave `profiles/` alone and `--push-profiles`
  replaces the whole directory, so he copies the one file, as with exemplars and motivation lines.

## Debriefs, stage results and the offer rate (9 November 2026)

About ten interviews had happened and no status record had ever reached Interviewing or
Offered, so the offer rate could not be measured. W5 and W15 of
`docs/seeker-combined-spec.md` hold the design. Nothing here composes a word about him.

- **`sync/<slug>/debriefs.json` is his.** After an interview or a test he writes what was
  asked, what went well, what to change, and the format and result, on the role page
  (`DebriefsPanel`). Written only by `server/src/debriefs.ts` through
  `PUT /api/jobs/:id/debriefs`, behind `resolveDirs`, atomically. Only ENOENT is empty: a
  file that will not read answers 500 and is never written over. Operator-owned in
  `sync-pi.mjs`, kept by `backup.sh`.
- **One step reads it, and no other may.** `prep-docs.ts` (through `pipeline/src/debriefs.ts`)
  quotes earlier entries for the same employer by the ledger's `companyKey`, the role itself
  included; a nameless advertiser matches only its own role. No scorer, writer, reviewer,
  form answer, research or `land/` module, and nothing in `mcp/`, may read it:
  `pipeline/test/debriefs-readers.test.ts` names the only files that may name it. A question
  he answered poorly becomes a story-bank heading he fills in himself; nothing turns a
  debrief into a story.
- **A stage may carry a `result`** (`pending`, `progressed`, `unsuccessful`, `offer`) and a
  `time` (`HH:MM`) with an IANA `tz`, Sydney when he gives a time and no zone. Each is
  refused when malformed, never defaulted. **Nothing infers a result**, as nothing infers a
  stage. `writeTimeline` now refuses to write over a `stages.json` that will not read, where
  it used to replace it with the one role being saved, and writes atomically.
- **Each stage downloads as a calendar file**, `GET /api/jobs/:id/stages/:index.ics`
  (`stage-ics.ts`): timed in his zone with a VTIMEZONE built from the zone's own changes
  around that date, all-day when there is no time, `METHOD:PUBLISH`, no attendee, no
  organiser. No calendar account is connected and nothing is sent.
- **The outcomes view counts interviews and offers from his stages too**, beside statuses
  and the mailbox, each role once, with `by_source` saying how many each source found.
  An interview is an interviewing kind with a result that is not `pending`, or `pending` on
  a stage marked as happened; an offer is a result of `offer` or an `offer` stage with a
  result. A stage on a role nothing else knows is an application (`linkage.from_stages`).
  An unreadable `stages.json` is a caveat, never no interviews. It still writes nothing
  and feeds nothing back.

## Smarter applications (18 October 2026)

Danny asked on 18 October 2026 to maximise his chance of being employed: far
fewer applications, each a real candidate, and the AI spend that takes. The audit,
the arithmetic, the Pi's policy as set, what waits for his yes and the build are
in `docs/smarter-applications.md`; the design is
`docs/superpowers/specs/2026-10-18-smarter-applications-design.md`. Nothing here
adds a way to send: each rule is a stop, or a source for a document that still
lands through the doors.

**The gates only stop, and are asked where the act happens.**
- Part A (deployed 20 October; the list is in the doc): the floor is
  `max(minScore, tailorThreshold)`. `config/seeker.json` is per host and
  `deploy-pi.mjs` excludes it, so the doc's deploy order sets `tailorThreshold` 60
  on the Pi by hand; what a host holds is read on the host, not here. One
  application per employer per `employerCooldownDays` (14), counted from the
  ledger, SEEK's confirmations and the packs below.
- **The autopilot considers only a role still at New Match** (`status` gate,
  `skipped_status`; reverses the first design, under which an outcome ended a hold
  and the autopilot read no status). It asks the role's own id, its duplicate group
  and the same employer and role under any id (`movedRoleKeys`), as the hand-over
  list does. A status file that exists and will not read stops the run.
- **A pasted role is never sent** (`pasted` gate, asked first): its own ad has
  `source: "pasted"`, **or its duplicate group holds a pasted listing**.
- **Asked again where the act happens.** The hold, status and employer rule are
  read again before a form is read and after it. `authorise` refuses a policy
  authorisation for a role he moved, a held role or an employer inside its
  cooldown, and the worker bundle leaves out the same (`not_new_match`,
  `held_for_you`, `same_employer`); an unreadable ledger, status file or list
  refuses both. The server's copies are mirrors with drift tests: change both, or
  neither. `make-application` reads the ledger and any policy authorisation for
  the role again just before `assemblePack`, and refuses for an hour after one.

**Documents are written just in time, and only fresh ones are sent.** Spend
follows sends: `score:ai --prepare` researches and writes for the roles the
autopilot's own local gates would reach (`chooseForDocuments` calls the same
`localSkip`), at most the day's cap less what was sent or waits. It runs on the
key whatever `judgementBy` says (reversing "a `claude-code` host spends
nothing"); his session keeps the scoring. **The autopilot sends only documents
written from the role's current research** (`freshDocuments`): notes at the
current `DOCUMENT_STANDARD` (changing it stops everything older), an evaluation
and resume stamped with the notes' digest, and a letter stamped the same or one he
edited. Anything else is `skipped_needs_documents`: never sent, never repaired in
the loop. Only a host with an api-key route does this (`preparesJustInTime`); a
worker takes the server's answer through the bundle.

**The ceiling is one HOST total of $10 a Sydney day, not per profile (Danny, 22
October 2026;** `dailyWritingBudgetUsd` keeps its name; the repository default is
5 and the doc's deploy order sets it to 10 in the Pi's `config/seeker.json`).
Any profile may use all of it; it was $5 for each. It is a stop
(`spend.ts`, mirrored in `server/src/writing-budget.ts`):
- It counts `research` and `write` lines of every profile's `ai-usage.jsonl` at the
  built-in prices (exact model id or dated snapshot; any other model counts $0.50
  a call, never nothing; the built-in router counts nothing).
- **A call is counted before it is sent**: reserved at its maximum under one
  host-wide lock, settled by its answer, so a timeout or an unparseable reply stays
  at the maximum (an outage can end the day early: the safe direction). A failed
  append throws for a ceiling call. **A usage record of any profile that will not
  parse stops the work**; another account's fault is named only in
  `sync/usage-record-faults.log`.
- Outside it: scoring, the reviewer's own calls, the mail labeller; except the key
  score "Make my application" runs on a role no model has scored, whose first
  resume is writing: filed as `write`, inside it. **Nothing is filed under
  `research` or `write` except by a caller that asked `allows` first.**
  `write_letters` is gone from `RUNNABLE`, the MCP step list and every web
  sequence: no button spends the ceiling on letters nobody sends.

**Research reads the employer, and checks what it was told.**
`research/employer-facts.ts` asks the provider's web search (its `url_citation`s
are the only sources; a URL the model typed is a claim), reads each quote on its
page through the guarded fetch (`verifyQuote`) and drops what it cannot find, for
30 days per employer. **A fact is kept only from a page that is the employer's**
(`pageAboutEmployer`, the rule `research-company.ts` uses too, asked of a
redirect's final URL and of the cache): the host's registered label equals the
name's words joined, its acronym (nab, boq) or its first distinctive word when
that is not a place or common word; a job board, ATS, social site or shared
platform never; a site the ad prints only if its sentence says "our website", "our
site" or "visit us at" and mentions no client. **Accepted residual:** the host is
matched to the name, not to what the site is, so a namesake sharing an acronym
qualifies (`bom.gov.au` for "Bank of Melbourne"); the quote must still be on its
page, and each fact keeps that page in `Research notes.md`. **Nothing in research
is a fact about him, and no model-written sentence about the role or him
reaches a writer or the reviewer**: they get only the cited facts' verbatim
quotes (one stating a figure is not shown) and the lead block ids
(`research/for-writers.ts`, a branded type). The notes' angle stays in
`Research notes.md`, labelled as the research model's suggestion.

**What a letter may say, and who checks it.** No gap is stated and no fact id is
typed into prose. **No employer figure enters a letter**: every figure in it,
greeting and sign-off included, is one a block's Role, dated or verified lines, the
education lines, his recorded availability or work rights, or the advertised title
state, read with its magnitude (`15 million` is not `15`, `AUD500`, `x10` and
`40pc` are money, a multiplier and a percentage); a sentence naming the employer
(its name, capitals, initialism or first distinctive word, unless his record uses
that word: AWS) carries only the title's. Durations, claims to have led people and
level words stand only where a block's Role, dated or verified lines state them
(`land/letter-numbers.ts`, `land/document-quality.ts`; `validate` runs the same,
graded by freshness). Since round 4 a duration also stands when it is no longer
than the shortest dated range of the blocks the letter cites, or of one the
sentence names, in whole months (a block dated 1 June to 5 August 2026: "two months",
never "three"), and a length of study when no longer than the degree's. A length
so licensed is no unrecorded figure either ("nine months" of Minishift), though a
second figure beside it is read and a sentence naming the employer is not
excused. The
advertised title excuses its level and length only where it names the role
applied for ("the [title] role", "applying for the [title]"); the ad's words
excuse a claim only when the sentence says they are the ad's ("the ad asks for",
"you ask for"), never "at least" or "a minimum of"; a level word is a title only
before a role noun or after "as", and never in the greeting. **The model reviewer** (`apply/auto-review.ts`, the last step
of prepare) reads every figure, duration, team claim and level word against the
cited blocks, which a string match cannot decide. **Packs from "Make my
application" have no reviewer**: he reads and sends them himself. **Accepted
residual:** an invented figure, duration or title that happens to be somewhere in
USER.md passes the door, as on main, and is the reviewer's to catch, or his on a
pack. Do not rebuild a classifier of whose figure a sentence carries: two rounds
made precision and recall worse together.

**Exemplars and motivation lines are his**: `stage-exemplars.ts` and
`motivation-draft.ts` write nothing under `profiles/`, and he installs them on the
Pi, never with `--push-profiles`. **Deploy order:** the motivation lines and a
fresh agreement (consent `2026-10-18.1`) **before the first prepare cycle**, the
server before any laptop.

**"Make my application" (Danny, 18 October).** `POST /api/jobs/:id/application`
runs `make-application.ts` for one role under the model-run lock: a score if no
model has scored it, research, resume and letter (`--prepare --for-person`, no
reviewer), the form's answers, the PDFs and the pack `applications/<id>/`
(`pack.json` last). It sends nothing and never drafts a motivation answer. It is
one model-spending run per profile (`make_application:<id>` counts in
`usesModel`: 409 `model_busy`, or 503 with `Retry-After`), not a `RUNNABLE`
entry: the id comes from the route and passes `isSafeJobId`.
- **Which roles**: one scored at or above both thresholds, or unscored; never one
  the ledger records, the ad reserves or whose evaluation cites nothing. The page
  says why not, as a code, first; the pipeline refuses again (exit 3).
- **It follows `judgementRoute`**, as every judgement step does (reversing the
  version that read `judgementBy` alone): with the session on duty an unscored role
  waits for its next sitting (`scoring_left_to_session`); quiet past
  `judgementFallbackMinutes`, the key scores it under the ceiling. A pasted role is
  first on the work list until a model scores it, whatever the pre-filter said of
  it, once the pre-filter has run (with no `queue.json` the list is empty).
- **The hold.** `pending.json` (naming the role) from before the first paid call,
  then `pack.json`; the held list reads both (`apply/held.ts`, mirrored in
  `server/src/held.ts`). They hold the listing and every other listing of the role
  by the ledger's employer-and-role key, count against the employer for
  `employerCooldownDays`, keep it out of the bundle and refuse a policy
  authorisation. **A closed ad ends no hold** (a slow render looks like one); only
  his own act settles the role: his status stops it at the `status` gate, and "I
  sent it" writes the ledger row every duplicate check reads. A pack or mark that
  will not read holds its own role, is named, and stops nothing else.
- **A pasted ad becomes a role.** The launchpad posts a link or text to
  `POST /api/applications/from-ad`; `ingest-url --pasted` writes both as
  `source: "pasted"`, so the gate, liveness and the closed-ad recheck skip it. **The
  server fetches nothing itself**: the ingest reads a link through the guard (SEEK
  refused before any request; credentials, loopback and private addresses refused;
  robots.txt again after a redirect) and writes the ad atomically. With the session
  on duty it starts no run and the page says the role waits. One ad at a time per
  profile, rate limited.

**The vault pull** (`scripts/pull-applications.mjs`, on the workstation, with his
personal token as a bearer header only) writes each pack into
`Applications/<Company>/`, or `<Company>/<Role>/` when that folder is taken: it
holds another job's pack per the record, **or is a folder of his own** the record
has no pack in. It deletes nothing and **never overwrites his work**: a file with
other bytes is his and the pack's copy lands beside it as `<name> (Seeker <day>)`,
except a file the pull wrote and he has not touched. A file name that could leave
the vault is refused by name; a folder name is tidied. Nothing schedules it.

## Special requests are typed on the site and done by a person's Claude

Added 5 October 2026, after a sweep of AI companies' own career pages that no
board covered. `#/requests` takes a request in plain words; it waits as pending
until somebody asks their Claude (Claude Code here, or Claude Desktop through
the `seeker_special_requests` MCP tool) to do it. `docs/special-requests.md`
records the procedure and `docs/plans/2026-10-05-special-requests-design.md`
the design.

- **The request file is the person's; the results are pipeline output.**
  `special-requests.json` is written only by the server and is held back by
  `sync-pi.mjs`. Each result, `special-requests/<id>.json`, is written only by
  `npm run special-request`, which refuses a result naming a role this host
  never scored. Status is never stored: done means a result file exists.
- **Every role still goes through its own door.** A request adds no route
  around ingest, scoring or landing: ads come in through `ingest-url`, scores
  and resumes through `write-evaluations`, letters through
  `write-cover-letters`, with every guardrail above. The result only says which
  of those roles the search found and what it could not read.
- **Nothing does a request unattended, and the server fetches nothing for
  one.** One sweep cost a large share of a week's usage, and a server that
  fetched whatever URL a signed-in user named would need a guard against
  requests into the LAN first. Both are deliberate omissions, not gaps.

## The nightly run covers every profile, and says how many it found

`deploy/seeker-daily.service` ran `pi-daily.sh danny` until 23 August 2026 — one
slug written into a unit file when two profiles were the only ones that would
ever exist. The second was therefore never run on the Pi at all, and every
account created through the registration page got a profile directory that
nothing has ever scraped for. The symptom is the one this repository is written
against: their dashboard is empty, and an empty dashboard is exactly what a quiet
fortnight in their field looks like.

`scripts/pi-nightly-all.sh` iterates instead, and three rules govern it.

- **A profile is a directory with a `USER.md`**, the same rule `profileDirs`
  applies. Not "any directory": a half-made one has no Source of Truth and every
  step would produce nothing from it.
- **The count is printed every run, and zero is a failure rather than a quiet
  night.** Zero means a bind mount that did not attach, a wrong path, or an image
  without `profiles/` in it — and each of those produces a script that finds
  nothing to do and exits 0 looking exactly like success. It is the most
  expensive place in the system to have that shape, because the only symptom is
  somebody's empty dashboard days later.
- **One profile's failure never stops another's.** They belong to different
  people, and a night lost to somebody else's guardrail violation is
  indistinguishable, to them, from a night when nothing was advertised.

**The workstation applies the same rules, since 4 October 2026.**
`run-nightly.ps1` and `email-scan-daily.ps1` listed every directory under
`profiles/`, ownership unread, so a test profile was scraped and scored
here every night for a week after its account was removed -- and failed every
night -- while the Pi had already stopped. Both now select through
`scripts/nightly-profiles.ps1` (USER.md, `npm run profiles:owned`, `-Profiles`
only narrows) and name every profile they leave out. An unreadable owners list
or zero profiles to run stops the night. A profile no account owns is skipped
on both hosts. `pipeline/test/nightly-profiles.test.ts` runs the real
function in PowerShell.

### The apply step runs four more times a day, and it is the cheap half

`scripts/pi-apply-cycle.sh`, on `seeker-apply-cycle.timer` at 13:00, 16:00,
19:00 and 22:00 (added 25 September 2026). The morning run scored, wrote,
rendered and applied once, and everything it missed waited a day: a session
that died at noon, a letter that landed at two, an ad that closed at four.

- **It does not score.** Liveness, the mailbox, `score:ai --prepare` for the
  roles the autopilot would reach next, a render of the resumes that wrote,
  heartbeat, sign-in by emailed code only when the heartbeat fails, then the
  autopilot. Scoring stays with the morning and its model budget.
- **Prepare replaced the letters and the review here (21 October 2026).** The
  cycle no longer runs `npm run research`, `score:ai --letters-only` or
  `score:ai --review`: a letter written without the role's research is never
  sent by a host that prepares, so writing it was a model call for nothing.
  `--prepare` runs for thirty minutes at most (`REVIEW_MAX_MINUTES`; a role
  begun is finished). The morning run (`pi-daily.sh`) prepares three roles
  (`--prepare --limit 3`) because it already reaches its four-hour limit, and
  `pi-skill-apply.sh` no longer asks Claude for letters and keeps the scoring.
  Repeating prepare is bounded the way repeating the autopilot is, and none of
  it may be worked around: the day's cap counted from the ledger and less the
  roles already prepared and waiting, `prepare-attempts.json` (a role that
  ended without approved documents is out until tomorrow), and the ceiling.
- **Repeating the autopilot is safe for three reasons already in it**, and a
  cycle must never work around any of them: the lock (exit 4), the daily cap
  counted from the ledger rather than the run, and the fourteen-day no-form
  memory. Remove one and four cycles become four chances to send twice.
- **A session still dead after sign-in skips the autopilot by name.** The
  heartbeat is re-run after the sign-in rather than trusting its exit code.
- **It steps aside while the morning run is going (15 October 2026).** The
  morning ran 09:16 to 13:39 on 14 October beside the 10:15 and 13:00 runs and
  every one met the others' locks. `pi-apply-cycle.sh` and `pi-skill-apply.sh`
  exit 0, saying so, while a `pi-nightly-all.sh` container is up. The container
  is read rather than the unit, because systemd stops `seeker-daily` at its
  limit and the container carries on holding the locks. Past seven hours it is
  ignored and the locks decide, so a hung container cannot silence every cycle.
  A skipped cycle writes no run record. In practice the 10:15 skill-apply now
  never runs; move its timer after the morning to bring it back.
- **The policy's `onlyFamilies` order is the reading order.** `fieldRank` puts
  the autopilot's candidates and the reviewer's queue in that order, before
  early-career and score, because a run stopped by its budget sends what it
  reached first. Order only: membership is still `inChosenFields`. Danny's lists
  insurance and finance first. `chooseForDocuments` reads the same order, so
  prepare writes for the roles the autopilot would send first. Sends used to be
  bounded by approvals, at twelve reviews in thirty minutes (about $0.85 a
  role); since 21 October they are bounded by what prepare can afford (see
  Smarter applications).

### Guardrail 6 is enforced at the door, and a failed worker is a failure

On 25 September 2026 `validate.ts` refused danny's whole profile over 21
resumes written weeks earlier whose headline copied "Senior ..." from the
ad's title. The check was right and it ran in the wrong place: validate's
exit code gates the autopilot, so one old headline stopped every
application. `headlineProblem` now lives beside `SENIORITY_WORDS` in
`scoring/resume.ts`, `inspectBatch` reports it so `ai-score` drops that one
role by name, and `landEvaluations` refuses a batch carrying one -- the same
door as guardrails 5 and 8. The 21 were rescored through the api-key route,
which `scored_by` records.

The same morning every Claude scoring worker wrote "Failed to authenticate:
OAuth session expired" and `DONE_1` within a second, and `pi-skill-apply.sh`
reported "scoring finished after 0s (4 of 4 workers reported)" and went on
to apply with nothing scored. Reported is not succeeded: a worker that did
not exit 0 is named with its own last line, and the todo list is scored
through `score:ai` -- the api-key or the router, recorded and accepted by
the policy -- rather than by nobody. Letters follow the same fallback. A
Claude login on the Pi lapses; only a person can renew it (`claude login`),
and the morning must not depend on that having happened.

### A user unit may not name a system unit, and every one of them did

The four units were reinstalled at user scope on 24 September 2026 and the
installer listed them as scheduled. Not one had run: each said
`Requires=docker.service`, a user manager cannot see system units, and the
start was refused with "Unit docker.service not found" -- visible only to a
person running `systemctl --user start` by hand. The nightly kept working
because the old root-scope copies were still installed under
`/etc/systemd/system`. `pipeline/test/deploy-units.test.ts` refuses the
reference now. Docker being down is a failure the script reports itself; the
dependency bought nothing and cost every run.

### A deploy cut off left no app, and every run said so only to itself

On 30 October 2026 at 11:43 a session running `deploy-pi.mjs --apply --build
--restart` in the background, piped through `| tail`, ended during `docker compose
up -d seeker`. Compose had removed the old container and created the new one, and
died before starting it. `restart: unless-stopped` does not start a container that
has never run, so `seeker` sat in `Created` until Danny found a Cloudflare 502 at
20:01 on 1 November: `FinishedAt` still zero, `RestartCount` 0, and 1,397 cloudflared
log lines of `lookup seeker on 127.0.0.11:53: no such host`. All 16 autopilot
runs signed in, read a form and stopped at their first authorisation.

What he could have seen: two Gatus pushes at 11:58 on 30 October, no repeat, among
dozens of `Failed user unit: seeker-mail-label.service`. The 18:00 email runs in
the app, so it failed too. `seeker-apply-cycle.service` never appeared, because
the cycle exited 0, and the run reports were read only by the dashboard that was
down with it.

- **A deploy is never backgrounded and never piped through `tail`.** Check
  `/api/health` after every one, and read its version.
- **`--restart` runs compose on the Pi, detached** (`setsid nohup`, its output in
  `/tmp/seeker-up.log`), so a dying session cannot strand the container, then waits
  for compose's own exit and `.State.Status` `running`, and exits 1 by name
  otherwise. Compose's exit as well as the state, because the container being
  replaced also reads as running.
- **The autopilot asks `/api/health` before it reads anything** (`appProblem`,
  passed as `appCheck`), after the day's cap so a full day stays benign. A dry run
  does not ask. The message carries `fetch failed`'s cause, which the old one lost.
- **The cycle exits 1 when an autopilot run failed**, after every profile has had
  its turn, so systemd says so and the Pi's watcher names it. Another run holding
  the lock is not a failure, and nor is a profile with applying off, which exits 6:
  the watcher pushes only on a change, so one unused account keeping the unit failed
  would hide a real failure.
- **Nothing starts the app by itself**, deliberately so far: a timer that brings up
  a container a person may have stopped is Danny's call. So is repeating Gatus's
  alert, which lives in a separate monitoring setup, not here.

### A missing SEEK session degrades the run; it does not stop it

The heartbeat used to `abort` above the intake steps, so a profile with no
session scraped **nothing** — not SEEK, not Jora, not Workforce, not the employer
boards — scored nothing and exited 2.

The session is not what any of those need. `openSignedInContext` has exactly
three callers and all three are in the apply path (`apply.ts`,
`apply/autopilot.ts`, `apply/seek-session.ts`). `scrape.ts` and `jora.ts` drive a
plain browser; `workforce.ts` and `employers.ts` never open one. So a whole
night's intake was being discarded for a credential only the last step uses.

Without a session the run now skips **`applyability`, `prune-documents` and the
autopilot** by name, says which and why, and **exits 0** — everything it was able
to do, it did. Reporting that as a failure would put a red mark against a night
that worked. "Sent nothing because there is no session" and "sent nothing because
nothing cleared the bar" are different nights, so the run says which.

## A profile is written by a person, and readiness is how they see it

`npm run readiness -- --profile <slug>` reads USER.md and says what is missing.
`npm run profile-new` scaffolds one. Both exist because every other check here
runs over output, and an incomplete Source of Truth does not produce errors — it
produces thin documents in which every sentence is true.

The trap it exists for is real and has shipped: adding five correctly-prefixed
blocks to a profile whose twelve older blocks declared no section **partially**
unblocked resume generation, and 56 resumes were written containing coursework
and volunteering with no EXPERIENCE heading at all. `validate.ts` reported zero
errors on every one. Partial section coverage is therefore its highest-severity
finding, above an entirely undeclared profile — that one refuses outright, which
is safe.

It also lints the four paths copied into a resume **with no filtering at all**:
the lines under `## Education`, the `Resume summary`, the `Resume contact line`,
and each block's `Role:` or `Course:` line. An editorial note on any of them is
printed on a document sent to an employer. Everything reading USER.md skips a `>`
blockquote, so that is where an instruction belongs. `Metrics` and its siblings
are *not* on that list — those are gated on the `(VERIFIED)` marker and filtered
for prohibitions, which is why you can write freely in them.

## Intake reads structured text, never a rendered page

Every step 1 source is deterministic: it reads JSON an operator of the site
publishes, or markup they embed, or failing both, text out of the DOM. None of
them asks a model to look at a page. That is a correctness rule as much as a cost
one — a model reading a screenshot produces a different ad body on each run, and
a body that varies is a resume whose evidence varies.

`pipeline/src/extract/` holds the shared tiers, in the order they are tried:

1. **`ats-api`** — the employer's applicant tracking system publishes their whole
   board as JSON for aggregators to index. Supported interface, not a scrape.
2. **`json-ld`** — `schema.org/JobPosting` embedded in the page for Google for
   Jobs. A contract with a search engine, so it outlives any CSS selector.
3. **`dom`** — read the rendered text. The only tier that needs a browser, and
   the only one SEEK and Jora have, because neither publishes the first two.

When a scraper falls through to a lower tier it says so in its log. Silence there
is the failure that matters: an empty body reads as "no ads listed tonight" and
keeps reading that way until somebody notices the queue is empty.

Adding a source means probing it first and writing the adapter against the
payload that came back. An adapter written against an imagined schema returns
nothing, and nothing is indistinguishable from an employer who is not hiring.

## A profile may be looking for more than one kind of work

A double degree is the ordinary case, not the exotic one. `search.json` may
declare **tracks**: each is a whole search — the words that put a title in
scope, and what to ask each board for. `pipeline/src/profile.ts` holds the shape
and `tracksOf`.

- **Every profile has at least one track whether or not it says so.**
  `tracksOf` derives one from `prefilter` when none are declared. That is the
  compatibility guarantee and it is load-bearing: returning an empty array would
  give a scraper loop that runs zero times and a pre-filter that matches nothing,
  and both look exactly like a week with no jobs advertised. Same rule as
  `modelAccess` — the absent value is the one that was already true.
- **In scope for ANY track is in scope.** Any, not all. Requiring agreement would
  mean adding a second discipline empties the board rather than widening it. The
  first match wins the label, so **declaration order is a decision**. A tie where
  both answers are true costs nothing. A tie where one is wrong comes from
  generic words: a software allowlist carries `graduate` and `intern`, so it
  claims "Graduate Actuary" and would badge it software if declared first.
  Declare the more specific track first — the one with no seniority words in
  it — and everything it does not claim falls through to the general one.
- **A track has to reach the boards, or it does nothing.** Filtering by
  discipline while every board is still asked for the first one is a board that
  sorts correctly into two columns and never fills the second. SEEK sweeps each
  track's classifications, Jora and Workable run one paging sweep per distinct
  query, and Workforce takes the union of the occupation codes — that one board
  returns a single flat national list, so a second pass would re-fetch it.
- **A malformed track is refused, never skipped.** `coerceSearch` throws. A track
  dropped quietly is a whole discipline that stops being searched for, and the
  only symptom is a board with none of it on.
- **The track is recorded, and an unlabelled role stays unlabelled.** It travels
  `queue.json` → evaluation → board, read from the queue rather than taken from
  the batch, exactly as the job title is read from the raw ad. An evaluation
  written before tracks existed carries none and renders no badge; inventing one
  would attribute a role to a discipline nothing ever checked it against.
- **The per-track count is printed every run, including the zeroes.** A track
  that claimed nothing is a keyword list that needs widening or a board that was
  never asked, and neither is distinguishable from a quiet fortnight in that
  field unless it is counted out loud.
- **A track is a search preference, never a claim about experience.** Adding one
  says which ads to fetch. Whether the person can do that work is the scoring
  step's judgement against USER.md, and guardrails 1-8 are untouched by it: a
  track with no evidence behind it produces low scores and an honest gap
  analysis, which is the correct outcome and not one to fix by editing USER.md
  on somebody's behalf.

## A mention is not an ad, and step 1e never writes one

Step 1e reads the job alerts Indeed, LinkedIn, Glassdoor, Getro and jobs2web mail
the operator, and queries Adzuna's documented API. Reading mail addressed to the
operator is a different act from reading those sites, which is what makes it
available at all — `docs/vision-free-scraping.md` records what each board answers
and why it is otherwise left alone.

What every one of them yields is a **mention**: a company, a title, a location,
no body. Adzuna's `description` is capped at exactly 500 characters and
ellipsised — measured across every result of an 880-role query — so it is a
snippet in the same way a digest blurb is.

**Never write a RawAd from one.** It is the worst failure available in this
pipeline because nothing downstream catches it: a snippet satisfies the schema,
passes `validate.ts`, earns a `fitness_score`, and produces a tailored resume and
a cover letter — each a judgement about a paragraph of marketing copy rather than
about the role. An empty body is visibly nothing; a wrong body is not.

So step 1e **writes nothing at all**. It names employers to reach through their
own board, `employers.ts` reads that board, and the operator is the link between
them. The tier rules are the ones already established elsewhere here:

- `detectAts(domain)` is trustworthy **because the operator supplies the domain**.
  A domain constructed from a company name caps the whole chain at a guess, no
  matter what answers downstream — otherwise the chain reads *guess → somebody's
  real careers page → their real ATS link → 200 roles*, which is solid evidence
  about the wrong company and worse than a 404 for looking like something.
- A guessed slug is never promoted, exactly as a `pattern` contact address is
  never promoted. The board's own reported name is printed beside every guess
  because that is the check, and **only the operator makes it**.
- Nothing writes `employers.json`. It prints entries to paste, as
  `employers --discover` does.

`docs/alert-bridge.md` records the design, the parser traps, and why the guess
probes ATS slugs directly instead of walking a guessed domain's website.

## Step 3 has three implementations, and they are not interchangeable

`npm run score` scores and tailors with no model at all. It exists so the
pipeline degrades rather than stops on a machine without one, and it is bound by
every guardrail above — structurally, because it has no mechanism for writing a
sentence. Every line it emits is quoted from the ad, quoted from a verified
block, or fixed scaffolding that says nothing about the candidate.

`npm run score:ai` (`ai-score.ts`) is the third, and it reads the ad the way the
skill does, through a provider key or the model this install runs itself. It
lands through the same door and is bound by the same checks — see "Judgement
arrives by one of three routes".

The skill remains the better instrument and remains the default where somebody's
own Claude is available.

- **Never mix them silently.** Every evaluation records `scored_by`. A 68 from
  the skill is a judgement about whether the experience meets the ad; a 68 from
  `score.ts` is a calibrated guess from keyword coverage and title seniority; a
  68 from `api-key:gpt-4o-mini` is the first kind of judgement made by a
  different instrument. They share a scale and are not the same measurement, and
  the field names which one so the difference survives.
- **`score.ts` delegates rather than competing.** `npm run score` hands the work
  to `ai-score.ts` when this host has a route, so one step name serves the
  nightly, the dashboard button and the desktop app. `--deterministic` forces the
  old scorer, and `claude-code` mode never delegates.
- **Do not re-score an ad with the other implementation** to get a number you
  prefer. That is the same move as re-rolling a model's output until it flatters,
  and the operator has no way to see it happened.
- **It refuses rather than guesses.** No declared resume section means no resume,
  not an inferred one; no `Resume summary:` means no summary, not a written one.
  Those refusals are guardrail 8 and guardrail 1 respectively. Do not work around
  one by editing USER.md on the operator's behalf — the missing line is a factual
  claim about their own history and only they can make it.

`docs/deterministic-scoring.md` records how it was calibrated, what it measures
at, and what it cannot do.

## An employers.json entry is a finding, not a guess

`profiles/<slug>/employers.json` is authored input, like `resume-variants/`.
Nothing in the pipeline may write to it — `--discover` prints an entry for the
operator to paste, and that separation is the point.

An ATS slug is subject to the same rule as a contact address, because it fails
the same way. `npm run employers -- --discover <domain>` reports two kinds of
result and never merges them: a slug read out of a link the employer published
on their own site, and a slug constructed from their domain that some board
happened to answer to. The second is a guess even when it returns 600 roles —
a board answering proves a board of that name exists, not that it is theirs.
Only the operator confirms one, and a wrong slug is silent forever, because an
employer with the wrong slug looks exactly like an employer who is not hiring.

### An employer may now be added from the dashboard, and only from a search

The rule above says nothing writes `employers.json`. `server/src/employers-edit.ts`
does, and this is what of.

The rule was written against the **pipeline** promoting a guess: `--discover`
constructs a slug from a domain, some board answers to it, and a step that wrote
its own findings would turn "a board of that name exists" into "this is their
board". That reasoning is untouched — the discovery step still writes nothing.

What it never said is that the operator may only record one in a text editor.
"Only the operator confirms one" is about **who decides**, and a person reading
the evidence on a screen and pressing Add is that person deciding. Same shape as
the settings page editing USER.md: the rule forbids the dashboard *holding* those
facts, not a person editing the one copy.

Without it, an account made through the registration page **can never apply to
anything**. Of every board here, only an employer's own ATS publishes a form that
can be read, and the only way to have one was to open a file on the server. That
is the whole "never asking me anything" half of the goal, blocked on a text
editor.

Four properties keep it narrow, and none is optional:

- **Only what discovery returned may be added.** The endpoint re-runs the search
  for the domain and refuses an entry that is not in the answer, so a hand-rolled
  request cannot write an arbitrary slug. The chain — a slug is either quoted
  from the employer's own site, or constructed and eyeballed — cannot be broken
  from outside.
- **A guess stays a guess.** `confirmed_by` is set from which list the entry came
  out of, never from the caller. A client claiming `linked` for a constructed
  slug is recorded as `guessed`, because that distinction is the one CLAUDE.md
  already calls silent forever when it is lost.
- **It appends, and only to `sources`.** Every other field is compared and the
  write refused if any moved, as `assertOnlySectionChanged` guards the Operator
  Profile editor.
- **Nothing adds itself.** One entry per deliberate act, however many results are
  linked. There is no "add all".

### Board links already in the raw ads are printed for him to choose from (2 November 2026)

`npm run ats-links -- --profile danny` (`pipeline/src/ats-links.ts`, recommendation 3 of
`sync/danny/reports/2026-11-02-career-ops-gap.md`) reads the raw ads on disk and prints, by
employer, each published board link they carry: vendor, the link as the ad printed it, how
many ads print it, the employer's in-field and early-career counts, and whether
`employers.json` already has it. On the Pi's data of 2 November it finds 79 employers
printing a link, 58 of them not in `employers.json`, among them the Workday boards
`--discover` cannot build from a domain.

- **It reads files, fetches nothing and writes no file.** Not `employers.json`, not a
  report. It prints entries in the shape `sources` wants and Danny pastes the ones he
  checks. The rule above stands: adding an employer is his act.
- **A link in an ad is evidence, not a verdict.** It shows a role is advertised on that
  board, not that the board is the employer's whole one, so the report never calls one
  LINKED in `--discover`'s sense and tells him to open each. An agency's ad can print a
  client's board, so an agency's boards (by `recruiterPosted`) are printed under their own
  heading. An employer with an entry on another board is said to have one.
- **SmartRecruiters is named and never offered.** Its API's robots.txt closes it (21 October
  2026), so an entry would be read by nothing.
- **Counts are of the employer's own ads, whichever board found them,** by the ledger's
  `companyKey`, with "in-field" meaning software, data, finance or insurance by
  `classifyRole`. They say where the roles are; they are not scores, and a board role is
  still a hand-over (there is no submitter for these boards).
- **An ad that will not parse is counted and said,** not skipped quietly. The run reads
  every file in `raw/` and takes about two and a half minutes over 31,000 ads on a
  workstation; it is not scheduled.

## A fund's job board is a list of links, never a source of ads

Step 1g (`pipeline/src/vc-boards.ts`, added 1 October 2026) reads Blackbird's
and Airtree's portfolio boards. Three rules, and the first is the one that
matters:

- **The ad always comes from the employer's own ATS**, for the posting id in the
  board's link, through the same adapters step 1d uses. The board's own copy of
  the description is never written anywhere — it is a mention, and a RawAd is
  never written from one. A link whose posting the ATS no longer lists is dropped
  by name. Matching is on the id, never the title.
- **`api.getro.com` is not used.** Its robots.txt disallows everything. The
  board hosts allow crawling with a one-second delay and publish a sitemap, and
  that is what is read, after checking robots.txt on every run.
- **It never writes `employers.json`.** A fund linking to a company's
  Greenhouse board is good evidence the posting is theirs; making that company a
  standing entry is still the operator's act. Links to hosts no adapter reads
  (LinkedIn among them) are counted by host and never fetched.
- **An ATS API its robots.txt closes is not read either (21 October 2026).**
  `api.smartrecruiters.com` disallows every agent but LinkedIn's, and 58 Canva
  roles had come in through it from the fund boards. Every adapter request in
  `extract/ats.ts` now asks `extract/api-robots.ts` first, once per host per
  run: a robots.txt that loads is obeyed, a 4xx other than 429 is no file to
  obey (Ashby's API answers 401), and a 429, a 5xx or no answer refuses that
  run. A SmartRecruiters link is reported by name as a board failure, and
  `--discover` says why instead of offering a guess. Canva's roles still arrive
  through SEEK and Jora, and the ones already on disk stay.

## A university careers portal is read from its own page, and applied to by a person

Step 1h (`pipeline/src/unsw-connect.ts`, added 12 October 2026) reads UNSW
Connect, the university's careers portal on GradConnection's campus platform:
graduate programs, internships and entry-level roles, filtered by the
portal's own discipline slugs in `search.json` (`unswConnect`, off unless
enabled). `extract/campus.ts` and `docs/vision-free-scraping.md` record the
measurements.

- **Its `/api/` is not read, and must not be.** robots.txt disallows it. The
  server renders `/careers` with the whole store in the page
  (`window.__CAMPUS_STATE__`), full bodies included, and pages it with
  `limit` and `offset`. Nothing reads a detail page, and the store is parsed,
  never evaluated. robots.txt is read on every run and a run stops if
  `/careers` is disallowed.
- **Who may apply is appended to the body, and only that.** The graduation
  window and work rights are fields, and the scorer reads only the body, so a
  role for students graduating next year would read as a fit for somebody who
  finished last year (132 of 214 measured exclude a graduate of the year before).
  Anything more costs the duplicate rule: dedupe compares bodies at 0.9 word
  overlap, and against a copy of that rule a fuller block left 16 of 89
  cross-board copies apart where this one leaves 6. Run `dedupe` after the
  first real write for the true number.
- **Where to apply is `apply_url`, never the body.** The listing page's own
  Apply button sits behind the portal's sign-in, so the raw ad records the
  employer's link, or `mailto:` for an email application, and the hand-over
  list links there. It becomes an `href`, so `safeApplyUrl` in
  `server/src/handovers.ts` accepts only http(s) and one address.
- **Nothing here applies.** Every listing hands off, to the employer's own
  form (181 of 214 measured) or to an email address (33). Scored roles reach
  the hand-over list like any employer board. **Sending an email application
  is a submitter, and none exists**: drafting one for the person to send is a
  separate decision, not a gap to close quietly.

### Employment Hero is read a page at a time, from the pages robots.txt allows

Step 1i (`pipeline/src/employment-hero.ts`, added 13 October 2026). The search
loads from `/wp-json/eh-api/v1`, which robots.txt disallows, so it is not used.
The positions sitemaps (17,623 job pages) and the pages themselves are allowed,
and each page carries a JobPosting read through the shared json-ld tier.

- **Most of the sitemap is not a live ad.** Removed pages (404), pages with no
  posting, and postings years old sit beside current ones in no useful order,
  and every `lastmod` is the generation time. So a page is fetched to be
  judged: only URL titles matching the profile's chosen `tracks`, at most
  `maxPages` a run, nothing older than `maxAgeDays` or outside
  `locationFilter`.
- **`Crawl-delay: 10` is honoured**, which is why the run is capped and why
  `sync/employment-hero-pages.json` remembers every fetched page (shared by
  profiles, host-local in `sync-pi.mjs`). A cache that will not parse stops the
  run rather than re-reading thousands of pages.
- **Off unless `search.json` enables `employmentHero`.** `--once` runs it by
  hand for a profile that has not, with the defaults; it is a person's act.
- **Nothing here applies.** Employment Hero puts a sign-in wall in front of
  reCAPTCHA, so these roles reach the hand-over list.

### UNSW's employability job list is a list of links, and the ad comes from the employer

Step 1j (`pipeline/src/unsw-employability.ts`, added 3 November 2026 at
Danny's request). Not UNSW Connect: `www.unsw.edu.au/employability/resources/job-opportunities`
loads a CSV it names in `data-api-url`, with the month in the file name, so the
page is read each run for the current name. robots.txt allows both and its
`Crawl-delay: 10` is honoured for those two requests.

- **A row is a mention.** Employer, role, closing date and link, no body and no
  location, so no RawAd is written from a row. An open row in scope for a track
  is followed to the employer: an ATS link through the step 1d adapters, for
  the posting id in the link (`findPosting`, as 1g does), and any other link
  through `robotsAllow` and `guardedFetch` for a JobPosting. Nothing else.
- **No DOM fallback, deliberately.** A careers index read as one ad is the wrong
  body, and with no location in the row it cannot be held to `locationFilter`.
  A posting that states no location is named, not guessed at.
- **Every row not written is named in the run** with its reason and link, for
  him to paste on the launchpad. On the first dry run that was all 83 open rows
  in scope: half were Hong Kong or Singapore roles, and most of the rest
  published no structured ad. Expect few ads; the names are the product.
- **`sync/unsw-list-links.json`** remembers what each link led to (shared by
  profiles, host-local in `sync-pi.mjs`); a link that led nowhere is followed
  again after a week, and a transport failure is not remembered. A cache that
  will not parse stops the run.
- **Off unless `search.json` enables `unswEmployability`.** Nothing here applies.

Prosple was measured the same day and is not read: its bot check answers this
pipeline's own fetch with a 403 and `cf-mitigated: challenge` on every content
page, and reading it through a client the check does not flag would be getting
past it. `docs/vision-free-scraping.md` has the measurements; the reader is
parked, unmerged, on `hold/prosple-reader-2026-11-03`.

### A graduate programme is watched from its own page, and its eligibility is quoted, never decided (9 November 2026)

Step 1k (`pipeline/src/programme-watch.ts`, W12 of `docs/seeker-combined-spec.md`).
Every 2027 actuarial, insurance, bank and government intake the research found
closed between March and August 2026; the 2028 rounds are likely to open from
about February 2027, for a few weeks each. The only software progressions on
record were graduate programmes. So the day one opens is worth knowing, and so
is the sentence about who may apply: Taylor Fry asks for applicants "graduating
within the next 12 to 18 months".

- **`profiles/<slug>/programmes.json` is his, like `employers.json`.** Employer,
  programme, page URL, an optional note. Nothing in the pipeline writes it. A
  malformed entry, a URL that is not http(s) or carries credentials, the same
  URL twice and an unknown field all throw, naming the entry. No file means no
  programme is watched, and the step says `skipped:`. `docs/programmes-template.json`
  lists the programmes the research notes give a page for, each marked "URL
  from research notes, not checked"; nobody has opened those links, and he
  copies the ones he wants.
- **Each page is read at most once a Sydney day**, after robots.txt, through
  `guardedFetch`, with robots.txt read again for wherever a redirect lands and
  `REQUEST_DELAY_MS` between pages. No model, no browser, no raw ad: a
  programme page is not a job ad and nothing may score one.
- **Open or closed only from words on the page.** A closed sentence wins over
  an open one unless the open one names a later year ("2028 is now open" over
  "2027 has closed"); an open sentence wins over "register your interest";
  "Apply now" beside "graduate" counts only when nothing else decided, because
  nearly every careers page has an Apply now button. "Applications open in
  February each year" is a schedule and reads `unknown`. Anything else is
  `unknown`, and `unknown` means the page was read and said nothing decisive.
- **A failed read is a reason, not a state.** A page that will not load, a
  robots.txt refusal or a private address is `problem`, beside the state and
  sentence of the last read that worked; neither `changed_at` nor `checked_at`
  moves. Otherwise a 503 one morning would make a programme "open again" the next.
- **It never decides eligibility.** Sentences about graduation windows,
  degrees, averages and citizenship are quoted word for word, as `restricted.ts`
  quotes a student-only sentence, and he reads them on the page. A closing date
  is read only from a sentence saying close, closing, deadline or until.
- **`sync/<slug>/programme-watch.json`** is the record: state, sentence, close
  date, eligibility, `checked_at`, `changed_at` and the last 20 state changes.
  Host-local in `sync-pi.mjs`. A record that exists and will not parse stops
  the run and makes the route answer 500, never an empty list.
- **Where it shows.** To do (`ProgrammeWatch.tsx`, through `GET /api/programmes`
  behind `resolveDirs`): programmes that turned open in the last seven days
  first, with the sentence, the closing date and who may apply, then the rest
  with state and the date read. Nothing shows for a profile with no list and no
  record. The evening email lists those that turned open since the last one:
  on a Sydney day after `last_evening`, or on that day from 6pm, when the timer
  sends (`last_evening` holds a date, not a time, so a late email can list one
  twice rather than never). Quoted, with no link but the dashboard's; a record
  that will not read is a line in it, never a throw. The step runs in the
  morning run on both hosts, and the Pi's record is the one its email reads.
- **Not in `RUNNABLE`**, so no button runs it; the morning run does. The spec
  said weekly; it runs daily because a window can be a fortnight.

### A role for current students is not open to a graduate, and only the ad's sentence says so

Added 13 October 2026. `restricted.ts` flags a role whose ad confines it to
people still studying ("Be currently in the penultimate year of your degree",
"currently enrolled", "Currently completing a Bachelor's") **only for a
profile whose USER.md `- Graduation:` line records a month that has passed**.
It stamps `restricted` with a `student-only:*` rule, so every existing consumer
already stops on it: the pre-filter rejects it as `not_open_to_you` before it
is scored, the autopilot counts it apart from reserved roles, no letter is
written, the hand-over list leaves it off, and the Roles table hides it behind
"Only roles open to me" with the count beside the switch.

- **The portal's graduation window is not the rule.** 132 of 214 UNSW Connect
  listings had a window excluding a graduate of the year before, and 43 of those
  said in their own text that recent graduates may apply. The window is a
  loosely set field; the sentence is what the employer meant.
- **Ambiguity stays visible.** Any recent-graduate allowance anywhere in the ad
  wins, a sentence with a negation is skipped, and no graduation line (or a
  placeholder, or a date still to come) checks nothing. A current student on
  this install is exactly who these roles are for.
- **`backfill-restricted` recomputes `student-only` stamps in both
  directions**, under the model-run lock, because the stamp now depends on one
  USER.md fact; identity stamps are still only ever added. Run it after
  changing the graduation line.
- **It reads prose only, so it covers every board but not every wording.**
  Eligibility stated some other way still reaches the board and the scorer.

## A role's distance is a straight line from the suburb USER.md names

Added 14 October 2026. The jobs table and a role's page show "St Leonards,
Sydney NSW (13 km)". `server/src/distance.ts` computes `distance_km` on every
dashboard job: home is the profile's USER.md `- Location:` line, a role's place
is the suburb its ad names, both looked up in `server/src/geo/nsw-localities.json`
(the centre of each NSW suburb and locality from the ABS 2021 Suburbs and
Localities, CC BY 4.0, rebuilt only by `scripts/build-nsw-localities.mjs`).

- **A region gets no distance.** "Sydney NSW", "NSW" and "Greater Sydney" are
  areas some 70 km across, and a number measured from their middle reads as a
  fact about a role that could be anywhere in them. "Sydney CBD" is a place.
- **A suburb two NSW localities share is placed only by the ad's own words**
  (the region it names, or exactly one namesake in Greater Sydney); otherwise
  it gets none. Never guess.
- **It is a straight line, not a commute,** and the label says km, never minutes.
  Nothing here reads an address beyond the suburb, and nothing is sent to a
  geocoding service.

## The dashboard is one world, and its rules are in DESIGN.md

Redesigned 14 October 2026 with the impeccable plugin: a plain-language public
service (Public Sans, one ink-tinted neutral ramp, eucalyptus action colour,
wattle-yellow focus). `PRODUCT.md` holds the product record and `DESIGN.md` the
visual system; read both before changing the dashboard's look.

- **Today and Jobs are one rail entry, Jobs.** It opens on the roles with last
  night in one line above them (`NightStrip compact`); the full report is the
  Overnight tab, still keyed `?tab=today` so old links land on it.
- **The jobs table never scrolls sideways.** It is `table-fixed` with widths on
  the header cells, titles and employers clamp to two lines, and below 1024px
  it becomes cards. Two traps were measured: a hidden `<col>` still counts as a
  column in Chrome, and a spacer `colSpan` wider than the visible columns adds
  an empty one. Both stole a third of the Role column.
- **Windowing needs uniform rows,** so every cell is bounded (80px rows). A
  cell that can grow a line pushes the last rows out of reach.
- **The components still name `slate`, `brand`, `amber` and the rest;** the
  config redefines those names as the world's ramps. Keep the ramps as hex
  literals, which design-lint reads.

## The board reads records held in memory, and asks for only what it shows

Measured on the Pi on 14 October 2026 with 13,274 evaluations and 19,415 raw
ads: the board took ten seconds and a role's page six. Reading and parsing every
file was under a second per directory. The rest was code: a duplicate collapse
that scanned every copy for every ad (6.4 s on each `/api/raw`), a 37 MB jobs
list sent every minute with nothing compressing it, a stat per role per request,
and the role page rebuilding the whole board to find one row while the board's
own requests held the process.

- **`server/src/dir-index.ts` holds each directory parsed.** A request stats the
  directory (a file added or removed is seen at once) and, at most every five
  seconds, every file, re-reading only those whose size or mtime moved. It keeps
  the storage rule: an unreadable directory throws, a file that will not parse
  is counted as skipped. Raw ads are held without their bodies.
- **The board asks for what it shows.** `GET /api/jobs?fields=board` drops the
  role page's fields (8 MB, 1.3 MB gzipped, against 37 MB); the default stays
  full because the MCP tool reads it. `GET /api/raw?counts=1` is the totals and
  `rows_omitted`, no rows. The Scraped ads tab still asks for everything.
- **Everything is compressed** (`compression`), board responses carry
  `no-cache` so an unchanged board revalidates to a 304, and the hashed bundle
  under `assets/` is cached for good.
- **One role is read as one role.** `getDashboardJob` reads one evaluation
  file; the role page, outreach, "I sent it" and status changes use it. Never
  rebuild the board to find a row.
- **The board loads only on the board,** and draws when the jobs and last
  night's line have arrived rather than waiting for all of its requests. A
  count still in flight is hidden, never shown as 0.
- **A faster runtime was considered and is not the fix.** Bun or Rust would
  shave the parse, about 200 ms; every second above that was work done that did
  not need doing.
- **Nothing on a page view spawns a pipeline script it has already run for the
  same input.** The answer bank and readiness are kept until USER.md, the
  answers file or search.json moves; the board asks for profile health (which
  runs readiness and the staleness check, ~4 s of CPU) only while it is empty.
- **The table's scroll box is `relative`, and must stay so.** The score and
  scorer labels carry `sr-only` text, which is absolutely positioned; with no
  positioned ancestor it escaped the box and stretched the page by however far
  the table had scrolled, into blank space with the sidebar gone.
- **The filter box takes clauses** (`dashboard/src/role-query.ts`):
  `fit:>60, found:<1w, location:<20km|remote`, commas between clauses, `|`
  between values, `!` to exclude; plain words search as before. The legend is
  generated from `QUERY_FIELDS`, so a field added there is documented on the
  page. A clause that cannot be read is named under the box and left out,
  never matched against nothing.

## A closed ad files its role away, and writes no status

Added 14 October 2026: Danny asked for closed roles to leave the board by
themselves. `liveness.ts` checks only the pre-filter queue, so a scored role
was never looked at again: 4,692 untouched roles over 30 days old were on the
Pi's board that day.

- **`recheck-closed.ts` checks untouched roles found more than 30 days ago**,
  each night on its own timer (`seeker-recheck.timer`, 03:30), 300 a run and
  25 minutes at most, best fit first. Not in the morning run: that already
  reaches its four-hour limit, and a step after the autopilot would have had
  systemd kill it before its report. One still open
  waits 10 days; one closed is never checked again; an ad that says it recruits
  on a rolling basis or into a talent pool is never checked. It writes
  `scored-liveness.json` only, because `liveness.json` is rebuilt every night
  and would take the cooldowns with it. It fails open as liveness does.
- **Nothing writes a status.** Archived is an outcome the person records, and
  Analytics and Outcomes count it as one; an automatic Archived would skew both.
  `server/src/closures.ts` reads both files and puts `ad_closed` on each row,
  and the board files a role under Closed only while it is still New Match. A
  status the person sets brings it back where that status belongs.
- **One rule for "closed".** The server's `isClosedVerdict` moved to
  `liveness-verdict.ts` (re-exported from `handovers.ts`, drift-tested against
  the pipeline's), and the hand-over list drops a role the board marks closed,
  so the two never disagree.

### A closed ad holds no slot

Found 2 November 2026. A cycle runs liveness, then prepare, then the autopilot.
`liveness.ts` rebuilds `liveness.json` from the queue's work list, which holds no
scored role (41 of 19,801 on the Pi), so the closure the autopilot's sweep recorded
was gone before prepare could read it. `chooseForDocuments` then counted a closed
ad, fresh and approved, as prepared and waiting to be sent, until it aged out at 21
days: up to ten of fifteen on 29 October, and six of the 14 and 15 waiting on 1
November. `remaining` is the cap less what waits, so prepare wrote for fewer roles
than the cap allowed while hundreds waited for documents. Replaying the real chooser
over the Pi's data at 10:47 on 2 November gave 6 waiting, the six the sweep dropped
four minutes later, and 0 with their closures kept.

- **`carriedClosures` keeps the sweep's closures across the rewrite**, for
  `SWEEP_CLOSURE_DAYS` (14) from the last time the sweep saw one. Bounded, unlike
  this step's own, because "no apply control on the ad" is also what a slow render
  looks like. A verdict the liveness step just wrote for the role wins. A hand-off
  is not a closure and is not carried.
- **It cannot cost a send.** The autopilot does not read this file to decide; it
  loads the page, and an ad the sweep misread goes on the next run that sees its
  control. Only prepare and the board read a closure.
- **Prepare names what is waiting**, because a slot held by a role that will never
  go otherwise reads as work in hand.
- **Not `scored-liveness.json`.** That file has one writer, `recheck-closed.ts`,
  and keeps a closure for good, which a slow render must not earn.
- **`skipped_needs_documents` is not all prepare's to do.** The remembered refusal
  is asked after the documents, so a role the form refused and with no fresh
  documents reads as needing them, while prepare passes it over as `skipped_honesty`.
  One insurer's role read that way for five days, and was written for only when the
  answers changed that evening, which voids the memory. It looked like a cap
  rising. Count what prepare passes over before calling a backlog its own.

### How old an ad is, and how old it may be, are two questions

`maxAdAgeDays` asks whether an ad is still open, and measures from the last
confirmation, so a live Quick Apply ad never ages: sends since 18 October ran to 21
days after first seen. `maxDaysSinceFirstSeen` (2 November 2026) asks whether it is
worth a slot, and measures from `scraped_at` alone, whatever has confirmed it since.
Sends 0 to 1 days after first seen took 8 of the 9 interviews on record. Danny set
it at 14.

- **Off when absent, 0 to 3650, and it only stops.** The gate is `first_seen`, beside
  `stale_ad`, recording `skipped_old_ad`. The run and prepare both ask it through
  `localSkip`, so prepare stops writing for these roles, and a prepared role past the
  limit gives its slot back.
- **It is in `SWEEP_GATES`, not the sweep's silent age filter.** A role the run stops
  stays in its outcomes under its own name. `stale_ad`'s pre-sweep drop is why prepare
  prints `skipped_stale_ad 222` while the run prints none: the same gate, reported in
  one place only. Do not chase that difference.
- **A first-seen date is not a posting date, and none is kept.** A new search track's
  first sweep stamps old ads as new, and a repost is a new ad. The evidence is a strong
  hint, confounded with month and channel.
- **In the settings and both MCP lists**, held by `mcp-drift`. Change the settings
  bounds with the loader's.

At 14 on the Pi's data of 2 November it stops 247 roles and leaves 50 for prepare: 27
client, 20 operations and 3 in no family, none in his first four fields. Say that
number before anybody offers to tighten it.

### A sales title is stopped by the title, not the family (3 November 2026)

Danny: "apply to everything that isn't sales". `client` holds sales and customer
service together, so no family choice can say it, and the 188-employer blocklist used
that afternoon missed two sales roles that went out. `skipSalesTitles` (off when
absent, stop-only) is a local gate, `sales_title`, straight after the blocklist,
recording `skipped_sales_title`, so prepare writes nothing for these roles and the
run names each one. A fallback score is narrowed by it too (`chosenFieldsGate`).

- **`SALES_TITLE` in `role-families.ts` decides, from the title alone.** It is not a
  matcher: no family or reader moves, and the server's mirror is untouched.
- **What it leaves on purpose:** work beside a sales team (sales operations, support,
  administration, analytics), a markets "Sales Trader", and shop-floor "Sales
  Assistant" titles, which are operations by his choice of 28 October.
- **Measured on the Pi's data of 3 November:** 1,730 of 20,251 evaluations, and 8 of
  the 136 roles prepare could reach. It stops all six sales roles sent or prepared
  that day and none of the eight non-sales roles prepared beside them.
- In the settings page, the editor and both MCP lists, held by `mcp-drift`.

## Who the person knows comes from their own export, and it is other people's data

Added 1 October 2026. LinkedIn has no connections API for an ordinary member
(its portability API serves the EU only), so `server/src/network.ts` reads the
`Connections.csv` a person downloads from their own LinkedIn settings and
uploads on the launchpad. It flags roles at an employer somebody in their
network currently lists, as a prompt to ask for a referral.

- **The email column is dropped on import and never stored.** Those addresses
  belong to people who agreed to show them to one member, not to be written to
  by software. Nothing composes or sends a message to a connection, and nothing
  may be added that does.
- **Per profile, behind `resolveDirs`:** `sync/<slug>/network.json`, owned by the
  dashboard, held back by `sync-pi.mjs`, deletable by the person in one click,
  never sent to a model.
- **A match is an exact employer key** (the ledger's `companyKey`), and a name of
  only generic words matches nothing. A wrong "you know someone there" sends a
  person to ask an acquaintance at the wrong company for a referral.
- **It is not a contact.** Step 6's sources are untouched; a connection is not
  promoted into one.

**To do lists the employers to ask about (9 November 2026, W14 and workflow
J4).** `server/src/referral-targets.ts`, behind `GET /api/referral-targets`,
lists employers with a role in his four fields (software, data, insurance,
finance, by `familyOf`) still at New Match, not marked closed, not reserved and
not a copy of a role he moved on, where somebody in the export works by the same
`usableKey`. Each names the freshest such role, how many there are, and the
people by name and position. It reads `network.json` through `readNetwork`:
absent is "not uploaded", and a file that will not parse or holds no
connections list is a 500, never an empty network.
- **Name and position only.** Each person is built field by field, never
  spread, so no address, profile URL or connected-on date can reach the page,
  and the page links to nobody: no mailto, no LinkedIn link, no copy button, no
  drafted message or suggested wording. The one sentence under the heading
  describes what he does (three a week, acquaintances first, advice about the
  team, in his own words). A dashboard test reads the component for each.
- **Its own route, and nowhere else.** Not in `buildTodo`, because the evening
  email is built from it and lands in his inbox holding other people's names;
  not an MCP tool; never a model. A server test refuses any module but
  `index.ts` importing it.
- **Every employer on it is advertising now**, because a live New Match role
  is what puts it there, so it is ordered by the freshest role's first-seen
  date. "Not marked closed" is not "open", which is why that date is shown.
  The employers with in-field roles and nobody in the export are one count, so
  a short list says why.

## Contacts are evidence, not answers

Step 6 finds an address to send a follow-up to. It is bound by the same rule the
resume guardrails impose, because it fails the same way: a fabricated contact and
a fabricated achievement both look like findings, so both get acted on.

- An address is only ever `ad` (printed in the ad body), `correspondence` (has
  already written to the operator), `operator` (they typed it in), `provider` (a
  lookup service said so) or `pattern` (constructed from a naming convention).
  **Nothing promotes one source into another.** A constructed address stays
  constructed for its whole life, however plausible it looks and however many DNS
  records answered.
- Only the operator may confirm a guess. Confirming records that *they*
  established it — never infer it from a verification result, a confidence score,
  or the address looking tidy.
- An empty result is a legitimate outcome and must be reported as one. Most ads
  publish no contact at all. Never manufacture a name or an address to fill the
  panel.
- A generated follow-up email is prose about the operator's real experience, so
  guardrails 1-8 bind it. It is assembled by reproducing evaluation talking
  points **verbatim** — never rephrase one into an email. The scaffolding
  sentences must say nothing about their experience.

See `docs/contact-discovery.md` for the full design.

## Seeker drafts outreach and never sends it (9 November 2026)

Danny decided on 9 November 2026 that Seeker only drafts, both emails and
LinkedIn messages, and that he sends every one himself. There is no outbox, no
SMTP, no Gmail draft written and no LinkedIn access of any kind, and none may be
added: an automated message that turned out to go to a constructed guess, or
to someone who had already asked him to stop, is a mistake nobody can take
back, and LinkedIn's User Agreement (section 8.2) bans automated sending
outright. W18 in `docs/seeker-combined-spec.md` holds the research; it is
general information, not legal advice, and no study measures whether either
note raises the chance of an interview. J1's counts by channel are how it gets
measured. Contacts printed in SEEK ads are still read, by his decision the
same day.

- **The note to the recruiter** (`server/src/outreach-drafts.ts`). For an
  application in the ledger from the last two days, autopilot or "I sent it",
  To do drafts a note to the person the ad put forward: an address of source
  `ad` in the role's contacts report, never `pattern` or `provider`, never one
  he rejected. It is the `outreach.ts` construction: which role and that he
  applied, ONE talking point's `pitch` verbatim (it carries
  `source_of_truth_blocks`), an offer to talk, "If you'd rather I didn't write
  again, just say so", and his Name, Phone and Email from the Operator Profile
  as the sign-off. Four sentences at most. It offers a copy button, a
  `mailto:` with subject and body only, and a LinkedIn version under 200
  characters with no talking point. A number the ad printed is shown (an
  agency's consultants are usually rung); a person it named with no address
  is shown by name and employer for him to look up himself.
- **Never to someone because they are in `network.json`.** Those are his
  connections, and the note is to the person an ad named. `outreach-drafts.ts`
  does not read the file, and a test holds that a connection at the employer
  with nothing printed produces no draft.
- **Contacts for what was just sent** come from `contacts --sent-since 2`, in
  every apply cycle (before and after the autopilot) and after the morning's
  autopilot. Deterministic, no model, and `contacts.ts` no longer runs its
  `main()` on import. The report now also records the ad's phone numbers, the
  people it named and whether an agency placed it, each read and quoted.
- **One follow-up, 7 to 14 days after the send** (`followups.ts`, the
  `printed` list). Only to an address of source `ad` or `correspondence`, once
  per application, in-field roles first, and none once a reply, a rejection, an
  outcome or interview status, or an opt-out is on record. A recorded note
  moves the window: the follow-up waits a week on it. It needs the mailbox read,
  like every step 9f list, so a reply is never mistaken for silence.
- **`sync/<slug>/outreach.json` is his record of approaches**, operator-owned:
  written only by the server through `resolveDirs`, under its lock and
  atomically; held back by `sync-pi.mjs`, kept by `backup.sh`, listed by the
  export. "I sent it" records the kind, role, employer key, recipient, where
  the address came from and the day, **never the message**. "They asked me not
  to write again" records an opt-out for that address (or that person at that
  employer), and every later note, follow-up and chase to it is suppressed,
  for any role; only a reply to something the employer asked for is left. Only a
  missing file is empty; one that will not read answers 503 and is never read
  as nobody having said stop. The pipeline's reader mirrors the server's and
  `server/test/outreach-record-drift.test.ts` holds them together.
- **Neither counts against the employer cooldown and neither writes the
  ledger.** Both are about an application already sent. This reverses J9's
  "the employer cooldown counts it" in the spec, by the brief of the same day.
  A speculative letter is the exception (below): it is an approach to an
  employer with no application behind it, and it does count.

## A speculative letter is built from his record and the employer's words, to an address the employer published (9 November 2026)

W18 part 3 and workflow J11. Up to five a week, To do offers a short letter to
an employer in his four fields that is not advertising a role he can apply
for, asking for a conversation about graduate or junior openings and not for
a job. Seeker drafts it and he sends it, under the section above.

- **Step 9g finds them, weekly** (`pipeline/src/speculative-targets.ts`,
  `npm run speculative-targets`, in `pi-daily.sh` after `followups`; on the
  other six mornings it prints `skipped:` and the step record says SKIPPED,
  and `--force` runs it now). Candidates are in-field employers first seen on
  the board in the last 90 days, by `classifyRole`, and every employer
  `employers.json` or `programmes.json` lists, keyed by `companyKey`. A
  generic-only name, a nameless advertiser and a recruitment business are
  nobody to write to. No model call, and it reads none of his connections.
- **The address comes from the employer's own site, and only from there**
  (Danny's decision, 9 November 2026). A site is a host already established as
  the employer's: one `employer-facts` verified a quote on, or a domain
  `employers.json` (an optional `domain` field, read by nothing else) or a
  `programmes.json` page gives it, each asked of `hostNamesEmployer` again.
  **No such host, no target**: nothing constructs one from a name. Its home,
  `/careers`, `/contact` and `/contact-us` are read through the guarded fetch,
  robots.txt first (fetched once per origin), one request per host every
  `REQUEST_DELAY_MS`, at most 20 sites a run and each at most once in 30 days,
  remembered in the output. Only a `mailto:` link counts, on the site's
  registered domain or under it (`registeredDomain`, exported from
  `research-company.ts` so the suffix table is not copied). The local part must
  be a shared mailbox's (careers, graduates, talent, recruitment, hr, jobs,
  people, or a general one such as info or hello); anything else may be a
  person and is refused, and so is a plus-tag. A robots refusal, a failed
  fetch and a redirect off the site are each recorded as the page's reason.
  The guarded fetch follows a redirect before the step can judge where it
  landed, so a page off the site is fetched once and then discarded unread,
  as in `programme-watch.ts`. A quote is taken only from a page on the same
  registered domain as the address, and the server re-checks both.
  An address in a SEEK ad, a `pattern` or a `provider` address is never used.
- **The letter is built, never written.** It has no role, so the letter door
  cannot judge it. Every part is fixed scaffolding defined once in `scaffolding()`
  (no claim about him, no figure), a USER.md line verbatim (the `Resume summary`
  for the employer's family, else the general one; at most two paid roles'
  `Role:` lines; the Operator Profile's Name, Phone and Email to sign), or one
  sentence the employer published, verbatim, from a `web` fact verified on the
  employer's own page with no figure, first person or quotation mark in it.
  Quotes are introduced by a colon. `letter.parts` records each part's kind and
  where it came from; the test checks every part against its source and every
  figure against the parts that carry one.
  - **Paid roles are blocks placed under EXPERIENCE, not `block:work-*` ids.**
    The brief said `block:work-*`, and danny's paid blocks predate the prefix:
    reading the id would find none and drop his roles from every letter, which
    is the vacuous pass. `section === "experience"` covers both, as
    `resolveSection` does, and the leave-off list is honoured.
  - A `[PLACEHOLDER]` in a needed line, no summary, or no Name or Email is no
    letter, said by name in the target's `why`.
- **`sync/<slug>/speculative-targets.json` is generated and host-local**
  (`HOST_LOCAL_FILES`): its 30-day memory is what stops a site being read again
  early, and a pushed copy could only be older. It is rebuilt each run; one
  that will not parse stops the run. A letter is rebuilt every run from USER.md
  and the facts as they stand.
- **To do picks at most five a Sydney week** (`server/src/speculative.ts`,
  `GET /api/speculative`), less the ones sent this week, hiring mailboxes first.
  It leaves out an employer with an in-field role he can apply for now (the
  referral list's own filter, `openInFieldRoles`: he should apply instead), one
  written to or passed over in the last 90 days, one where anybody (any address
  at the employer) asked him to stop, and one inside the employer cooldown. It
  re-checks the file: an address off the site's registered domain, a page off
  it, or a paragraph that is not its parts is never shown.
- **"I sent it" records `kind: "speculative"`** in `outreach.json`, with a null
  `job_id`, the address on the page (never one the request names), source
  `employer-site` and the day. "Not this one" records a `skip` (a new list in
  the record, read strictly by both mirrors; absent means none), which counts
  against nothing. After a letter, "They asked me not to write again" records an
  opt-out for the address it went to. All four routes go through `resolveDirs`.
- **A speculative letter counts against the employer cooldown**
  (`employerCooldownDays`): both `checkEmployerCooldown` and
  `employerCooldownOnServer` take the record's approaches and count only kind
  `speculative`, named after the ledger and the held list and before a SEEK
  confirmation, held together by `employer-cooldown-drift.test.ts`. The
  autopilot's gates and prepare's chooser (`loadLocalGateContext`), the
  authorise endpoint and the worker bundle pass it; a record that will not read
  stops each of them, as an unreadable ledger does. A note to a recruiter and a
  follow-up still count for nothing.

## An application form is a document about them, so the guardrails bind it

Step 7 reads the employer's published application form and fills what the profile
already answers. Every string it types is a claim over the operator's name, so
guardrails 1-8 apply to a form field exactly as they apply to a resume bullet.

- **It copies. It does not compose, with one exception.** A matched field takes
  the recorded value verbatim. There is no code path that writes a sentence into
  a form, which is the same structural argument `score.ts` makes and it holds
  for the same reason, except for one field: a "why do you want this role"
  answer on a SEEK Quick Apply plan (below). A model writes that one, through
  `land/form-answers.ts`, and the door fixes what it may write: his recorded
  line verbatim, nothing removed, reordered or added, then at most one whole
  sentence of one quote the employer published, also verbatim. Verbatim is the
  point: taking words out of a wish turns it into a claim ("I would like to
  learn from experienced developers" without "would like to" says he does), and
  taking them out of the employer's sentence can reverse it ("has not started"
  becoming "has started"), so neither may be edited, however slightly.
- **USER.md answers it, or nobody does.** Work rights, availability, years of
  experience and the rest are read from `profiles/<slug>/USER.md` and are
  read-only in the dashboard. A second place to record a fact is a second Source
  of Truth and the copy edited last wins silently. The operator may type in only
  the keys USER.md deliberately withholds — a salary band, a clearance number —
  and the endpoint answers 403 for anything else.
- **A caution in USER.md is shown, not obeyed.** Where the file says how to
  answer something ("If a form distinguishes professional or commercial
  experience, the answer there is under one year"), the instruction is surfaced
  beside the value, because which box a number belongs in depends on how the form
  worded the question. This is the one place a USER.md instruction is displayed
  rather than applied, and it is deliberate.
- **Some questions are never answered at all.** Legal declarations, criminal
  history, restraints, consents, self-identification, referees and motivation
  essays are held back even when the bank could supply one. They are labelled
  *only you can answer this* rather than listed as gaps, so nothing implies a
  better rule would close them.

  **One exception, by Danny's decision of 18 October 2026** ("only for quick
  apply stuff"), and it reverses this rule for one question on one board. What
  is enforced, and where:

  - **Which question** (`isWhyThisRoleQuestion`, `apply/match.ts`): an
    allowlist, not a pattern. The whole question must be one clause in one of
    four forms ("why do you want...", "why are you interested in / applying
    for...", "what interests / attracts / draws you to...", "why did you apply
    for...") whose object is this role, position, job, team or company, "us",
    or the employer by name, in a free-text box. No second clause or question,
    and no "and", "also", ",", ";" or "/". Anything else stays held: a
    motivation question bundled with a criminal-history, restraint, consent,
    referee, visa or salary question, and "why do you want to work in Australia"
    or "part-time". The first version used a pattern and typed his reason into a
    box that also asked about criminal convictions.
  - **Which board** (`resolveFields`, `apply/plan.ts`): a `seek-dom` read only.
  - **What it may say** (`land/form-answers.ts`): it begins with his recorded
    `Motivation, for <family> roles:` line for the role's family, VERBATIM. Only
    white space, typographic quotation marks and the line's closing full stop
    (typed or left off, and no other mark in its place) are normalised; nothing
    is removed, reordered or added, and a line of two sentences is typed as
    two. After it, at most ONE complete sentence of one fact the role's research
    notes quote, copied verbatim under the same normalisation: nothing appended,
    removed or reordered. That sentence must name the employer (or say "your")
    and have no first person and no word naming or describing him (I, my, me,
    applicant, he, his, candidate, experience, skills and their kin); a quote
    sentence that does not is not used. Any character that is neither one of his
    line's own nor printable ASCII refuses the whole answer, because every word
    check reads the Latin alphabet only. At most 700 characters. Every letter
    rule, the AI-tells list and guardrail 5 apply as well. With no line recorded
    for the family nothing is written and the question stays held: a motivation
    nobody wrote down is guardrail 1 pointed at what he wants.
  - **How long** (`withinStatedLimit`, `apply/match.ts`): a question stating a
    length ("max 500 characters", "200 words") is answered only by an answer
    inside it; over it, the question stays held.
  - **When it is used** (`motivationForPlan`, `apply/autopilot.ts`): only under
    consent `2026-10-18.1` or later (`consentCovers`), and only while it passes
    the door again against the notes and his line as they stand.
  - **Who may authorise it** (`authorise`, `server/src/apply.ts`): a policy
    authorisation of a plan carrying a written answer is refused unless the
    plan was read from SEEK Quick Apply and the consent covers it. The answer is
    a plan value inside its hash, never a `supplied` resolution, and it carries
    `written_by`.

  Only the autopilot builds a plan carrying one; `apply.ts --plan` and the
  dashboard never do, and the button never drafts one. The autopilot writes its
  plan to `apply-plans/<id>.json` before it authorises, so a role whose send
  failed shows there the answer it would have typed. Every other category above
  stays held back.

  The answer is written by `--prepare` (`writeAnswerStep`, under the ceiling,
  to `form-answers/<id>.json`), not by the send, and a role already prepared
  and waiting is not chosen again. So the Motivation lines must be installed in
  USER.md, and the agreement on the Settings page given again (the wording is
  now version `2026-10-18.1`; a grant writes a fresh record and leaves
  `enabled` alone), **before the Pi's first prepare cycle**: a role prepared
  and approved without an answer never gets one later. Until both are done the
  question stays held, by design. The lines are drafted by `motivation-draft.ts`
  from sentences in letters he sent, and installing one is his act.

  **A second exception, by Danny's decision of 4 November 2026** ("Let the auto
  apply do the applications for me", after four applications were each held
  on one such question). It reverses this rule for five kinds of question, on
  every board: gender, Aboriginal or Torres Strait Islander status, recruitment
  adjustments, whether the person has criminal convictions, pending
  proceedings or a bankruptcy, and agreeing to an employer's recruitment
  privacy notice. Each is answered only with the value the person recorded.
  What is enforced, and where (`answerChosenForForms`, `apply/match.ts`, before
  the `NEVER_MATCH` check):

  - **Each answer is a USER.md line labelled "for forms"**, which is the fact
    and the opt-in at once. Without the line the question stays held exactly
    as before. Change the line if a fact stops being true: the autopilot
    declares it on every form until then.
  - **Each branch is narrower than the entry it steps past**, and `heldOnlyBy`
    keeps a question that also asks anything else on the list held whole.
    Still held whatever USER.md says: disability, ethnicity, orientation, age
    and every other self-identification; gender-identity and transgender
    questions; terms and conditions; declarations that the application is
    true; signatures; marketing consent; referees; disciplinary findings;
    eligibility to obtain a clearance; drug and alcohol testing; a question
    about a check certificate rather than a record; and "prefer not to say",
    which is never picked for him.
  - **The criminal-history branch reads the question sentence only**, so an
    employer's preamble ("We conduct police and bankruptcy checks") is not
    read as the question, and it answers only a question asking whether a
    record exists, never consent to a check (`WILLING_CHECK` answers that).
  - **Allowlists of whole question shapes, after two security reviews the same
    night.** The first build read keywords and would have given the recorded
    criminal-history answer to "Do you have a clean criminal record?", which
    inverts it, typed the recorded gender into "Have you been charged with a
    sex offence?", given the recorded status answer to a question about
    experience working with Aboriginal communities, agreed to a privacy notice
    bundled with sharing data, and given a Covid-19 answer to a question about
    Covid-19 "and influenza". Each branch now matches the one
    question asked against known shapes; a word that inverts it (not, never,
    clean, free, without, unable) or a joined second clause ("... and do you
    hold a licence?") keeps it held, and the privacy slot cannot hold "and",
    "or" or "&". Do not widen a shape without a case in the test.

  The same evening further answers were recorded for questions no rule
  covered: Covid-19 vaccination, a pre-employment medical check, any condition
  affecting a job's inherent requirements, exposure to particular kinds of work
  (Domain exposure lines), and hybrid, fully in-person and fully remote work
  (`Hybrid work` and `On-site work` lines, a `hybrid_work` rule). Being based in
  Australia is read from the location on record.

  Fixing this exposed three stems in `NEVER_MATCH` that matched nothing
  (`disabilit`, `ethnic` and `accommodat` with a word boundary after them, and
  `adjustment` without its plural); they are `disabilit\w*`, `ethnic\w*`,
  `accommodations?` and `adjustments?` now, which only holds more.
  `pipeline/test/chosen-for-forms.test.ts` holds every case above.
- **Australian work rights answer only Australian questions (9 November 2026).**
  The entailments read "citizen" and "no sponsorship" with no country, so "Are you
  legally authorized to work in the United States?" was answered Yes, US sponsorship
  No, and the UK and EU Yes, all false. `workRightsElsewhere` (`apply/match.ts`) now
  holds a work-rights question that names a country other than Australia, names New
  Zealand without Australia, or names no country while the ad's `location` is
  abroad (`roleLocation`, from `adLocation` on the plan input). Only holds more.
  `pipeline/test/work-rights-elsewhere.test.ts` holds the cases; a bare "us" is the
  pronoun and is not read as the United States.
- **An unanswered field blocks.** A field spec that does not match, a label that
  moved, a `[PLACEHOLDER]` — all of them land on unanswered, and unanswered stops
  the application rather than being left blank or filled with something
  plausible. A missing answer costs a paused application; a guessed one costs a
  false statement to an employer.

### A held question waits on To do, and only he answers it (9 November 2026, built)

Danny, 29 October 2026: "hold them and email me at end of day then I will give you an
answer". Until then a role refused at the form waited seven days under the honesty memory
until a session happened to read the run log and ask him.
`docs/superpowers/specs/2026-10-30-waiting-for-your-answer-design.md` is the design;
`server/src/awaiting-answers.ts` holds the rules.

- **Read from the run records alone.** `skipped_honesty` outcomes inside the honesty
  memory's seven days (newest outcome per role; a role sent or stopped since is not
  held), whose `unresolved_field` refusals now carry the plan field's `answer_key` and
  `blocked_by` (`apply/honesty.ts`). Grouped by question, newest first, on the To do
  page and in the 6 pm email. Which kind an item is comes from those fields, the answer
  bank and the policy, never from a model. The targeting refusals are left off.
- **What it writes:** one line in USER.md's Operator Profile, through `setOperatorEntry`,
  for an item the list offers at that moment and nothing else: a fact the bank reads
  from a USER.md label (`- <label>: **<value>** Supplied by <name> on <date>, answering
  "<question>".`), or a missing `- Motivation, for <family> roles: <text>` for a family
  the policy sends. An existing line is replaced only where it holds nothing but a
  `[PLACEHOLDER]`. Empty answers are refused. Writing USER.md moves the honesty-memory
  digest, so the next cycle reads every held form again; nothing else is triggered.
- **What it never writes:** a draft of a fact (a fact he did not state is an invented
  one), an `operator_only` question (listed "only you can answer this, on the form
  itself"), a key USER.md withholds (typed on the role's application panel, never into
  USER.md), a question no rule covers, or anything outside the Operator Profile.
  Motivation drafts are deferred: the box is empty unless a draft is on file.
- **Approval happens only on the dashboard.** The email lists questions and counts in
  the form's own words and links to the dashboard, and nothing in it acts.
  `POST /api/todo/answers` takes a signed-in session through `resolveDirs` (another
  account's profile is 404) and refuses an access token or the service token, because
  an approval is his click; it is rate limited. Not approving records nothing.
- **Not counted in `needs_you`**, as the hand-over list is not.
- **The motivation count is an approximation.** Which held roles a missing motivation
  line would reach is read from a "why ..." question held for him on a role of that
  family; the item's existence is decided from the policy and USER.md alone.
  `isWhyThisRoleQuestion` is not copied to the server. The window, the family labels
  and which motivation lines count as recorded are held to the pipeline by
  `server/test/awaiting-answers-drift.test.ts`.

### Nothing submits, and an authorisation is specific

Submission stays out of the pipeline for the reason `docs/browser-automation.md`
gives: it happens once, it cannot be undone, and it is visible to a stranger who
is deciding whether to employ you. What exists is an authorisation the operator
records against a specific plan.

`POST /api/jobs/:id/apply/authorise` **refuses** unless every unresolved question
carries a decision — supplied, deferred, or skipped — and a required field may
not be skipped. It stores the hash of the plan that was on screen; a plan that
moves afterwards makes the authorisation stale, and nothing clears that but
authorising the current plan. Never work around either check by writing the file
by hand, and never infer an authorisation from a status the operator set.

SEEK's and LinkedIn's terms prohibit automated applications. Workforce Australia
and employers' own ATS boards are the targets that do not have that problem.

### Autonomy is a standing policy, and it is held to a stricter rule than you are

`config/auto-apply-policy.json` is the operator's standing instruction. It is off
until it says `enabled: true`, and every field in it can only ever *stop* an
application — there is no setting that causes one to be sent that would not
otherwise have been.

A policy authorisation is a real authorisation: same endpoint, same plan-hash
binding, same refusals. What differs is that it records `authorised_by: "policy"`
and the hash of the policy in force, because a decision a person made and a
decision a rule made are both authorisations and they are not the same thing —
the distinction `scored_by` already draws for scoring.

- **A policy may not answer anything.** It cannot supply a one-off answer and it
  cannot defer a field to the operator. Supplying one would be this system
  composing a claim; deferring one hands over to somebody who is asleep. So the
  only plan it can act on is one that resolved completely, which is stricter than
  what the dashboard permits a person to do. The server enforces this too, so a
  hand-rolled client cannot post its way around it. The why-this-role answer
  (step 7's one exception) does not loosen this: it is a value in the plan,
  written through `land/form-answers.ts` before the plan is built, never
  something the policy supplies, and the server refuses a policy authorisation
  of a plan carrying one outside SEEK Quick Apply or under a consent older than
  `2026-10-18.1`.
- **The submission ledger is the duplicate guard and it is not regenerable.**
  `sync/<slug>/submission-ledger.json` is keyed on the employer and role rather
  than the ad id, because a repost mints a new id and every other signal in the
  system is keyed on one. It is append-only, merged by a stable entry id, and
  held back by `sync-pi.mjs` exactly like an operator-owned file. Overwriting one
  host's copy with another's does not lose a file, it re-applies to an employer.
- **Two gates on the instrument, and both are defaults rather than laws.**
  `boards` defaults to `["seek"]` and `requireScoredBy` to `["skill", "api-key",
  "local-router"]`. Both were narrower and both were silently stopping every
  profile nobody had hand-edited: an empty board list is a gate no page could
  open, and a scorer list naming only the skill meant an install with a paid key
  scored its whole board correctly and applied to none of it. The 64-to-11
  measurement behind the old list is about `score.ts`, holds against `score.ts`,
  and was never an argument about a model — `deterministic-lexical` and
  `deterministic-semantic` are still absent. Matching is by instrument family, so
  a provider version bump cannot stop a night.
- **Two budgets, and the second is the one that binds.** `dailyCap` counts
  applications sent, from the ledger rather than from the run, so a crashed run
  cannot let the next one send a second batch. `maxFormReadsPerRun` counts forms
  read, because a role skipped after its form was read still cost a full walk
  through somebody's apply wizard and consumed no daily slot. Without the second,
  a cap of five over five hundred eligible roles reads forms for hours.
- **A role that earned a cover letter does not go without one.** `loadCoverLetter`
  returning nothing makes the driver select "Don't include a cover letter" — a
  correct branch, because SEEK carries the previous application's choice over and
  leaving the control alone would submit whatever it remembered. But above
  `coverLetterThreshold` that is a decision made by omission. The autopilot
  therefore records `skipped_no_letter` and waits, and that outcome is separate
  from every other skip because it is the only one that resolves by itself: the
  letter is written on a machine with a model and arrives on the next push.
- **Never infer an authorisation from a policy that would have granted one.** The
  record is the authorisation. A role with no authorisation was not approved,
  whatever the policy says today.

### The limits may be changed from a conversation; the switch may not

> Not working over a token, found 10 October 2026: `tokenRefused` refuses token
> holders on every settings write, so `seeker_set_apply_limits` gets 403 and
> writes nothing; `server/test/mcp.smoke.mjs` pins that. Exempting
> `PUT /api/settings/policy` for tokens, or retiring the tool, is Danny's call.

`seeker_apply_limits` and `seeker_set_apply_limits` let an MCP client — or any
holder of a personal access token, through `GET`/`PUT /api/settings/policy` —
read and move the numbers in `config/auto-apply-policy.json`. Added 23 September
2026, because "make it eight a day" and "stop waiting twenty-five minutes
between them" are things somebody says mid-conversation, and until then the one
part of Seeker that a person driving it from their own Claude had to leave and
click was the part governing how much of it ran.

It grants no power the settings page did not already have — same
`writePolicySettings`, same bounds, same refusals, and the HTTP transport reaches
it over loopback like every other MCP tool. Three rules hold it there:

- **`enabled` and the consent record are not fields on it, and must not be
  added.** Every other field can only ever *stop* an application, so raising one
  removes a stop rather than causing a send. `enabled` is the single control that
  causes, it is gated on a paragraph being read and a phrase being typed, and a
  tool that could set it from a chat is that act performed by somebody who read
  four words. `writePolicySettings` refuses it independently, so this is a
  narrowing of the surface rather than the only thing holding it.
- **`dailyCap` and `perBoardDailyCap` move together.** The autopilot takes
  `Math.min(dailyCap, perBoardDailyCap.seek ?? dailyCap)`. The editor could write
  only the first, so raising the cap to fifteen left the real one at five and the
  settings page said fifteen — the shape this document keeps naming, a control
  that reads as changed beside a check elsewhere that quietly refuses. Both tools
  send the pair unless the caller names the per-board entry itself, and
  `PolicySettings` now carries **`effectiveDailyCap`**, which is that minimum.
  Quote that number, never `dailyCap`.
- **`maxFormReadsPerRun` is the other ceiling and it binds first.** A role
  skipped after its form was read cost a walk through somebody's apply wizard and
  consumed no daily slot, so at any real refusal rate a cap of fifteen needs
  rather more than fifteen reads. Raising one without the other stops the run on
  the wrong limit, and the log names the limit it stopped on, which is the one
  that was not the problem.

**A cap was never the reason a night sent nothing.** Measured on 23 September
2026: the cap was raised from five to fifteen and the same run sent one more,
because of 37 live quick-apply SEEK ads in scope that day the highest score was
60. Raising a limit reveals what the supply is; it does not create any. Say which
one was binding before offering to move it.

### A recorded answer can read as no answer, and the salary band did

`sync/<slug>/apply-answers.json` held a value like `"$75,000+ per annum
(minimum). Supplied by Sam Example 7 August 2026."` — the value and its
provenance in one string, which is how the dashboard writes it. `pickSalaryBand`
stripped every non-digit from that and parsed `7500072026`: seven and a half
billion, above every band SEEK offers, reported
as `no_matching_option`, which reads as *the form has no option for what he
wants*. It blocked two applications on a question the profile answers, and the
refusal looked correct from every angle.

`expectedSalary` reads a figure the sentence marks as money — `$75,000`, or
`75k` — and falls back to a bare number only when it marks none. A number that
cannot be an annual salary is refused rather than used, so the year in a
provenance note now leaves the question with the operator instead of picking the
band above `2026`. `pipeline/test/salary-band.test.ts` holds the live value as a
case, because it is the one that was wrong.

The general rule this is an instance of: **a value written for a person to read
is not a value a matcher can read**, and the failure is silent in the direction
that looks like a correct refusal. Any rule that parses a bank answer has to be
tested against what the bank actually holds, not against the tidy form of it.

### Turning applying on is two gates, and they check different things

Until 26 August 2026 the only thing between a fresh account and unattended
applications was a typed phrase. That was never wrong, and it was never enough:
typing *send applications without asking me* proves the act was **deliberate**,
and proves nothing about whether the person was **informed**. Four words can be
typed by somebody who read exactly those four words.

So there are two gates and the order is fixed. `pipeline/src/apply/consent.ts`
holds the wording; `server/src/apply-consent.ts` mirrors it.

- **Consent first, phrase second.** Agreeing to text you have not been shown is
  not agreement, so the panel shows the paragraph in full, records the
  agreement against its digest and the date, and only then offers the box.
  `writePolicySettings` refuses in the same order, so the message somebody gets
  names the step they actually have to do next.
- **The record lives on the profile's policy entry, not on the account.** One
  record, in the file the autopilot already reads. A consent record anywhere
  else would mean the thing that sends applications either consults a second
  file or -- far more likely -- consults nothing and trusts whatever wrote
  `enabled: true`. The check has to live where the act happens. It is per
  profile because that is the honest granularity: it is that profile's Source
  of Truth going to that profile's employers.
- **`enabled` is not the decision.** `coerceProfile` computes it as the
  conjunction of the file and the consent record, so all forty consumers of
  `policy.enabled` are gated without knowing consent exists. A separate
  `mayAutoApply()` that a caller had to remember to call is a caller who one day
  does not, and the symptom is an application nobody agreed to.
- **And it is not silent.** `consentBlocked` distinguishes *turned off* from
  *turned on and not agreed to*, because those need completely different things
  from whoever reads the run log. An absence check that refuses quietly is the
  shape `docs/checks.md` says this repository has shipped five times.
- **Withdrawal turns applying off in the same write**, and more than that:
  `writePolicySettings` never writes `enabled: true` with no agreement behind
  it, on any path. It is a normalisation rather than a withdrawal rule because
  the gate fires only on the transition, so a profile carrying `enabled: true`
  from before consent existed would otherwise assert it forever — sending
  nothing, correctly, while the file claimed the opposite to the next person who
  read it. Touching any setting settles it, and nothing is lost, because such a
  profile was already sending nothing. The panel still draws an amber banner for
  a file hand-edited into that state outside the server.
- **The digest is recorded and not enforced at run time.** Same choice
  `mayReadMailbox` makes: enforcing it would mean editing a comma in the wording
  silently stops every install overnight, and a system that quietly stopped
  sending is indistinguishable from a quiet fortnight in somebody's field. The
  dashboard says *the wording has changed since you agreed* instead, where a
  person can act on it.
- **The transition is measured against the effective state, not the stored flag.**
  `writePolicySettings` gates on `current.applying === false`, and keying it on
  `current.enabled` instead cost a silent no-op that the live migration test
  caught: on a profile carrying `enabled: true` from before consent existed, the
  gate read *already on, nothing changing* and skipped both checks, the
  normalisation then wrote `enabled: false` anyway, and a request asking to turn
  applying on returned **200 having turned nothing on** — no consent asked for,
  no refusal given. Safe and silent, which is the half that matters.
- **`POST /api/jobs/:id/apply/authorise` refuses a policy authorisation without
  consent too.** The same second refusal the no-deferring rule already has, for
  the reason its comment gives: a hand-rolled client, or a pipeline built from
  an older checkout, must not be able to post its way around it. An **operator**
  authorisation is untouched — a person clicking Authorise on a plan in front of
  them is the act consent stands in for, and requiring it of them would be
  requiring consent to be asked in order to not be asked.

**Nothing may backfill a consent record**, and the temptation is real: `danny`
carried `enabled: true` from before this existed, so this change stopped that
profile until somebody agreed. Writing a record for it would assert that a
person read a paragraph on a day they did not, which is the same act as stamping
`sot_block_hashes` onto an artefact nobody checked, and it is the exact claim the
field exists to make honestly.

### There is no submitter for an employer's own board, and there must not be

`seek-driver.ts` is the only driver. A Greenhouse or Lever role can be found,
scored, planned from its real published form, and authorised — and then nothing
sends it. That looks like a missing feature and is not one.

Measured on 25 August 2026, on the live forms:

- Greenhouse serves `GOOGLE_RECAPTCHA_INVISIBLE_KEY` on its application page.
- Lever serves hCaptcha, 22 references on one apply page.

A programmatic POST to either needs a captcha token, and a captcha token can
only be produced by defeating the check it exists to make. **That is prohibited
outright and is not a judgement call**, and it is the same wall as SEEK's terms
forbidding automated applications — arrived at from the employer's side rather
than the board's.

The SEEK driver is not a counter-example. It drives a browser holding a session
**a person signed in to themselves**, through the wizard, as that person. It
forges nothing.

So the shape of this system is: **Seeker prepares an application and a person
sends it.** Every claim shown to anybody has to say that, and the download page
used to say "It can apply" flatly, which is true of SEEK roles and false of
every employer board — the boards a newly registered account is most likely to
have.

Re-measured on 1 October 2026 across every vendor a fund's portfolio board
links to (`docs/vision-free-scraping.md` has the table): Greenhouse now serves
reCAPTCHA **Enterprise**, Ashby and JazzHR serve reCAPTCHA, Workable serves
Cloudflare Turnstile, SmartRecruiters' one-click flow serves DataDome, and
Employment Hero puts a sign-in wall in front of reCAPTCHA. Workday needs an
account per employer, which Seeker cannot hold because it stores no passwords.
The wall is now seven vendors wide, not two.

### The roles nothing can send are handed over, and leave the list only by a person's click

Added 1 October 2026. `server/src/handovers.ts` and `GET /api/handovers` list
the roles above the tailoring threshold that end in a form nothing may submit:
employer boards, and SEEK ads whose Apply hands off to the employer. The
launchpad shows them with the form link, the documents and the answer bank to
copy from; the desktop app can open a Greenhouse or Lever form filled in
(`prefill.ts`, which never locates a submit control). The nightly now builds
those plans (`apply --all --employer-only`, after validate).

- **Ashby and SmartRecruiters forms are not read in advance, and must not be.**
  Ashby's apply page fetches its form from `jobs.ashbyhq.com/api/`, which its
  robots.txt disallows; SmartRecruiters' API host disallows every agent but
  LinkedIn's. They get an answer sheet and open in the person's own browser.
- **Ashby and Workable roles are filled live since 22 October 2026**
  (`kind: "live-fill"`, `pipeline/src/apply/live-fill.ts`). Danny asked to send
  many more of them. The desktop app opens the role in a headed window at the
  person's click; on Workable the person presses Apply. It waits for the form,
  reads the labelled fields on screen, answers them through `matchField`, and
  types the role's own letter into a "Cover letter" box. Rules:
  - **Nothing is stored.** No plan is written. A stored plan would be the
    reading in advance the rule above forbids.
  - **No button is clicked.** Measured: Ashby's Yes and No answers are
    `type=submit` buttons beside Submit Application. Only text boxes, text
    areas, native selects and native radios are touched.
  - **No captcha field is read**, and no file is attached.
  - A question it cannot place is left for the person, never guessed. The
    reader was measured on one form of each.
- **To do shows fifteen hand-overs** (22 October 2026). Fillable ones sort
  ahead of answer sheets, and ahead of the family order, behind only the
  closing date and the letter threshold. The family order decides within each
  kind. Danny asked to send many more Ashby and Workable roles, and the first
  fifteen had all been answer sheets. The emails keep their five.
- **Nothing records a form sent by hand, so the list must not offer one twice.**
  A role leaves when its status moves past New Match ("I sent it" is the
  ordinary status change) -- by employer and role, so the same role under
  another id leaves too -- when the ledger records the employer and role (keys
  mirrored in `server/src/ledger-keys.ts`, drift-tested), or when liveness marked
  it closed. SEEK Quick Apply and SEEK roles of unknown applyability are left to
  the autopilot -- and since 4 October 2026 so is a role scored under Jora or
  another board whose duplicate group holds a SEEK job page, judged by that
  listing's applyability, because the autopilot sends through it
  (`resolveSeekSource`). Each exclusion is counted on the page. A ledger that exists and
  will not parse stops the list rather than reading as empty.
- **Opening a form is not an authorisation and records nothing.** The person at
  the form is the authorisation.
- **"I sent it" writes the ledger, and the ledger first.** The autopilot has
  read status since 22 October 2026 (its `status` gate: only a role still at New
  Match is considered), but its duplicate guard reads the ledger by employer and
  role and no status, and the ledger is what every duplicate check, the employer
  cooldown and a laptop read. A status change alone is not a record of a send,
  and would once have let a SEEK Quick Apply copy of a hand-sent role go out
  again. `markSentByHand` appends an `authorised_by: "operator"`
  entry through `appendLedgerEntries` (the same lock, re-read and atomic write as
  `POST /api/ledger`), then sets Applied; a ledger that cannot be read refuses
  with 503 and changes neither. Only a role the list would offer may be marked,
  so the route cannot write arbitrary rows. Decided by Danny on 1 October 2026.

### Five of them a week are the hand-send queue (9 November 2026)

Applications Danny sent himself drew 12.5 interviews per 100 since 1 October
against 3.4 for the autopilot, and his best-fit roles are hand-overs. But on 2
November only 4 of the 73 listed were actually sendable: the rest were closed,
already sent, or not open to him. So To do now leads with at most five
(`server/src/hand-send-queue.ts`, W13 in `docs/seeker-combined-spec.md`).

- **It is the hand-over list, narrowed, and re-derives none of its exclusions.**
  `listHandovers` already drops what was sent, moved on (under any id), closed by
  either liveness file, reserved (`restricted`), SEEK Quick Apply without a pack
  and SEEK not yet checked. The queue keeps a role only in his first four fields
  (software, data, insurance, finance, by the server's `classifyRole` mirror),
  early career (`early_career` on the item), first seen (the raw ad's
  `scraped_at`) in the last seven days, not past its closing date, and not
  marked "not sending". Freshest first, five at most, each saying whether its
  documents are fresh (`fresh-documents.ts`) and whether a pack exists. It
  cannot overlap the autopilot: the one Quick Apply role the hand-over list keeps
  is one with a pack, which the autopilot holds.
- **`npm run hand-send-queue` readies it** (step 3f, in every apply cycle before
  the SEEK session check; not in the morning, which already reaches its
  four-hour limit, so the 13:00 cycle readies it the same day). It asks the
  server for the queue as the autopilot asks for an authorisation
  (`SEEKER_API`, `SEEKER_SERVICE_TOKEN`), runs `recheck-closed --ids` for those
  ids (age and cooldown waived, at most five; pasted, unreadable, rolling and
  already-closed ads are still not opened, and each is named), then `score:ai
  --prepare --for-person` for the live ones without fresh documents: no
  reviewer, inside the ceiling, under the lock the child takes. It writes no pack
  and holds no role; "Make my application" packs fresh documents without
  spending again. **A server it cannot reach, a refused token or an answer that
  is not a queue fails the step by name**, never "the queue is empty".
- **It runs before the session check, deliberately.** Finding 10's rule (prepare
  only with a live session) is about documents only the autopilot could send. A
  hand-over needs no SEEK session, and a dead one would otherwise skip the queue
  on the days it matters.
- **"Not sending" is `hand-send-skips.json`**, operator-owned, written only by
  `POST /api/handovers/queue/:id/skip` under a lock, atomically, and only for a
  role the queue would offer. It records the id and the ledger's employer-and-role
  key, so the same role under another id leaves too; a nameless advertiser's key
  matches nothing. A file that exists and will not parse is a 500 naming it,
  never an empty skip list. It writes no status.
- **It does not settle a pack's hold, which the spec asks for.** A pack holds its
  employer for `employerCooldownDays` until his status moves (held.ts). Making
  "not sending" end that needs both mirrored held.ts copies to read the skip
  file, which is Danny's call; until then, change the role's status to release
  the employer.
- **The evening email says how many queue roles have documents ready**, in one
  line from `handSendDigestLine`; a queue that cannot be built is said, and an
  empty one adds no line, so a quiet day still reads "Nothing needs you today".

Do not build an ATS submitter. If a board later publishes an authenticated
application API — a documented endpoint with a credential the employer issues —
that is a different thing and this reasoning would not cover it. A captcha token
obtained by any means is not that.

### Seeker does not store credentials

`sync/<slug>/apply-accounts.json` records a host, a username, a date, and a note
of where the operator filed the password. **There is no password field and one
must not be added** — the endpoint rejects a body carrying one rather than
dropping it. A driver that creates an account shows the password once and the
operator puts it in their own password manager.

`docs/auto-apply.md` records the design, the cost arithmetic that ruled out a
browser agent, and the driver contract.

### Four ways a run sends nothing and reads like a quiet night

All four were hit in a single evening on 22 September 2026, on the workstation,
with consent recorded and four complete plans on disk. None of them is a bug and
none produced an obviously wrong log. They are written down because each one
ends in the same place: a run that reports itself finished, a ledger that does
not move, and nothing on screen distinguishing it from a fortnight where nothing
was advertised.

- **`SEEKER_API` and `PORT` default to different ports, and the mismatch refuses
  every authorisation.** `apply/autopilot.ts` posts to `SEEKER_API`, defaulting
  to `http://127.0.0.1:8082`, which is the compose convention. `server/src/index.ts`
  binds `PORT ?? 4321`. A server started by hand on a workstation therefore
  answers on 4321 while the autopilot authorises into a closed port, and the run
  ends `0 sent`. It aborts on the first failure rather than trying the rest,
  which is correct and also means the log names one role rather than the batch.
  **Set `SEEKER_API` whenever the server was not started by compose.** The same
  shape with a *reachable* server and a missing `SEEKER_SERVICE_TOKEN` is worse,
  because 401 reads as a policy decision rather than a wiring fault — the code
  comment at that branch already says so.

- **A captured SEEK session is not a session that survives the evening.** One
  captured at 22:47 was refused at 00:44 the same night, on the same machine,
  with no sign-out in between. `--seek-probe` is one command and answers it;
  `--auto-code` re-takes it without a person. **Probe before a run rather than
  discovering it at the authorisation step**, because the autopilot's message
  for a dead session and its message for a night with nothing eligible are read
  in the same glance.

- **`applyability` and `liveness` answer different questions, and the expensive
  order is the intuitive one.** `applyability` says *how* you would apply —
  whether the form is on SEEK or hands off to the employer. `liveness` says
  *whether the ad is still open*. A closed ad still serves `isLinkOut`, so
  applyability reports it quick-apply and says nothing false. Scoring off that
  alone cost a batch of ten evaluations, resumes and letters of which six were
  for ads already closed; they land on the board at 63-78 marked "New Match" and
  look exactly like live matches. **Run `liveness` before step 3, not after.**
  The authoritative test is stricter than both: reading the form through a
  signed-in browser, which is what `apply.ts` does and what caught all six.

- **A repost is a new id, and the documents stay on the dead one.** One employer's ad
  closed and was re-advertised under a new SEEK job number. The id carrying the
  evaluation, resume and letter pointed at the dead advertisement; the live one
  had a bare evaluation and no letter, so the autopilot recorded
  `skipped_no_letter` and waited — correct, and indistinguishable at a glance
  from a role nothing had been written for yet. The submission ledger is keyed
  on employer and role precisely so a repost cannot be applied to twice.
  **Since 1 October 2026 `carry-reposts.ts` moves them**, nightly before
  scoring, and only for an exact repost: the old id closed and model-scored,
  the new one's body byte-identical and at the same employer. The evaluation
  and letter land through their doors with every check, keep their original
  dates and `sot_block_hashes`, and record `carried_from`; a document today's
  rules refuse is not carried and the repost is re-scored first instead. A
  repost of a role the person already moved past New Match is not carried at
  all, and the run names it. The
  operator's variant, letter edits and status stay on the old id and the run
  says so. Check the id a plan was built against before concluding a role is
  unwritten.

## The tailoring threshold

`config/seeker.json` sets `tailorThreshold` and `coverLetterThreshold`, both
60 in the committed file and on the Pi. The 8 October 2026 work lowered
`tailorThreshold` to 25 to match a `minScore` of 25; the smarter-applications
floor of 18 October (`max(minScore, tailorThreshold)`) superseded that, and the
25 was not carried into main when the two were merged on 29 October 2026.
`deploy-pi.mjs` excludes `config/`, so each host keeps its own copy; read the
host's file rather than assuming these numbers. Score every ad. Write a bespoke
resume body only for the ads that clear `tailorThreshold`, and a cover letter
only for those that clear `coverLetterThreshold`.

Below it, the operator attaches a pre-written variant from
`profiles/<slug>/resume-variants/<name>.txt` through the dashboard. A variant is
authored once from the same Source of Truth and is bound by every guardrail here,
including guardrail 8 — and more tightly, because one bad line in a variant ships
to every role it is attached to rather than to one.

`write-evaluations.ts` and `write-cover-letters.ts` both enforce the threshold and
refuse a batch that breaks it in either direction. Never work around that by
writing the files by hand.

### A letter shape directs the argument, and defines slots rather than sentences

`pipeline/src/letter-shapes.ts` holds four: `direct-match`, `transferable`,
`early-career`, `gap-forward`. Each names its paragraphs, and each paragraph says
what it argues, which evidence fills it, and the specific failure it invites.
Every letter records which one it was written to, in `shape`.

Do not confuse `shape` with `template`. `template` keys into `LETTER_TEMPLATES`
and is typography — fonts, margins, the rule under the letterhead. `shape` is the
structure of the case being made. A letter has both and they are independent.

**No shape may contain prose about the candidate, and none may be added that
does.** This is stricter than the rule for `resume-variants/`, and deliberately:
a variant is at least written from one profile's Source of Truth, while a shape
is shared across every profile and every role, so one candidate-facing sentence
here would be a claim about two different people asserted on every letter either
of them sends. A shape narrows what to say. It never supplies it.

Selecting one is judgement and stays judgement. **Do not build a deterministic
selector** keyed on block id prefixes: danny's blocks predate that convention —
123 bare ids against 3 `study` and 1 `extracurricular` — so such a rule reads
almost no early-career evidence anywhere in his profile and returns
`direct-match` for all of it, not by judging the roles but because the signal is
absent. That is the vacuous pass again.

`write-cover-letters.ts` refuses a letter with no shape, an unknown shape, or a
paragraph count that does not match the shape's slots. `validate.ts` reports both
as **warnings**, because a shape is a label on an argument rather than a claim
made to an employer, and its exit code stops a night's applications. **The count
is the only mechanical check there can be** — nothing can verify that a paragraph
argues what its slot says, and every shape's gap slot is therefore guardrail 4
resting on the writer.

Where `transferable` and `early-career` both fit, use `early-career`: it carries
the tighter guardrail-8 constraint and the looser shape must not be used to
escape it.

### A letter no longer states what the person lacks (1 October 2026)

Every shape used to end in, or open with, the gaps: "I have not worked with
Salesforce, Power BI or Cognos." Danny read the letters that had gone out and
asked for that to stop, and he is right about the reader: a letter that lists
what the candidate lacks hands a hiring manager the reason to stop reading, and
the resume already shows what is there. The gap slots are now "a plain offer to
talk" or a further requirement met with its evidence, the prompt tells the
model not to mention the missing items, and `land/document-quality.ts` refuses
a letter containing a gap statement ("I have not worked", "I do not have", "nor
have I").

This is a reversal of "a letter that quietly omits a gap is the same
fabrication as a resume that does", and guardrail 4 itself is untouched:
every gap is still recorded in the evaluation's `gap_analysis`, and nothing
may imply the person has what they lack. Omitting a shortfall from a letter
states nothing false; writing around it with invented experience still would.

The same review changed two things on the resume. EDUCATION is now a selection
from `## Education` (institution, degree and dates, up to four HD/D results, no
average, no coursework lists) unless USER.md has its own `## Resume Education`;
the full section is still the record a scorer is shown. And the recorded
technical summary is left off roles in no technical family (retail, packing,
trade, admin), where it read as a candidate passing through.
`npm run refresh-sections` applies both to unsent resumes without a model call.
It touches every unsent body, so follow it with `render --stale --sendable`,
which renders only quick-apply, live, unsent roles; a bare `--stale` after a
refresh re-renders thousands.

The autopilot now remembers an honesty refusal for seven days from the form
read, against a digest of USER.md, the answer bank and the matching rules
(`apply/honesty-memory.ts`), and skips that form while the digest holds. It
only ever skips a read, never answers anything; change any of the three and
every remembered refusal is forgotten. A form read costs a 90-300 second
pause, and one form was re-read seven times in eight runs for the same six
questions.

### The rest of 16 October 2026: what the record, the forms and the autopilot changed

Danny asked to maximise his chance of employment after a diagnosis of why
applications were rejected (a private report, not part of this repository).
Beside the letter rules below:

- **USER.md was edited at his direction**, inside the Operator Profile and the
  positioning note, backed up beside it on the Pi as
  `USER.md.before-2026-10-16-summaries`: a general `Resume summary` (read by its
  exact label now) and one per family (`Resume summary, for <family> roles`),
  `Resume headline, general`, languages, office software, professional
  exemptions, and `Leave off resumes and letters: block:<id>`. Every
  summary clause rests on a block. A left-off block is handed to no scorer or
  writer and both doors refuse a document that cites or names one; forms may
  still use it.
- **Resumes put the ad's evidence on page one.** A paid role outside the ad's
  field is one line and one bullet; early-career data, finance and insurance
  resumes order SUMMARY, EDUCATION, PROJECTS, EXPERIENCE; EDUCATION may carry a
  `Further coursework:` line of up to four course names, never a mark; line 2
  is the general headline on programmes and job-less titles. The door refuses
  he/his/him, course-group codes and an empty or "N/A" PROJECTS.
  `refresh-sections` applies the summary, headline and leave-off list to
  unsent resumes, and a changed resume needs reviewing again.
- **A years question is read for what it names** (`apply/match.ts`): a
  software role takes the recorded software years, any other role or field
  the recorded answer for other work, tools only from a recorded years line
  covering every tool named, the overall answer only for a bare question.
  Provenance is stripped from every typed value, and a value still holding a
  date or the person's name is refused. One form got the overall years answer
  for a Data Analyst question and a salary note still carrying its "Supplied
  by" provenance; that cannot recur.
- **Salary follows the ad when the ad pays less**, Danny's rule: an annual
  figure or range topping out under the recorded expectation answers with the
  band holding its top (`pay.ts`); hourly, open-ended or unclear pay keeps the
  recorded answer. The plan records `salary_source`.
- **SEEK checkbox groups have no legend**, so the reader recorded their first
  option as the question ("Word", "Yes, domestic travel"); it now reads the
  question beside the group.
- **The autopilot remembers a formless ad for 14 days** (closed, or applied
  for on the employer's site), and liveness reuses the day's results for 20
  hours: 47% of form reads that week re-read a form already found missing.
  Candidates are read newest first within field rank. `skipRoleYearsUnderOne`
  (default off, stop-only) skips a non-early-career form whose role-years
  question the record answers under one year: 0 of 45 such in-field sends
  progressed. `holdAdsWithInstructions` also holds ads asking for a video,
  Loom, a link or their own site, and held roles reach the hand-over list.
- **The hand-over list ranks by the policy's family order**, early-career,
  freshness and closing date, below the letter threshold last; its first five
  reach To do and the morning digest. `applyability.json` keeps link-out
  verdicts for 60 days, because rebuilding it from one night's queue left
  hand-offs on neither list. `--letters-only` keeps a third of each batch for
  roles only a person can send. `channel-report.ts` reports replies by channel
  and family each morning, and only reports.
- **A SEEK upload no longer becomes the profile's default resume.** The box
  was ticked by default and a resume tailored for one employer was what
  recruiters saw on his profile.

### A letter says when he can start, and why only in his own words (16 October 2026)

Read against Danny's own October letters, the 17 sent that month all used five
paragraphs, recited the resume, opened on a short paid role's exact start and
end dates, and none said why he wanted the job or that he could start
immediately, which USER.md asks to lead with.

- **A letter may state availability and work rights as the Operator Profile
  records them**, and a reason for wanting the role **only by restating a
  `- Motivation, for <family> roles:` line Danny wrote** for that role's family
  (`pipeline/src/letter-facts.ts`). With no line recorded, a letter gives no
  reason, wish or interest of his, and nothing may compose one: a motivation
  nobody wrote down is guardrail 1 pointed at what he wants. The writer and the
  reviewer are both shown these facts; neither is shown the rest of the
  Operator Profile. A notice period and a salary stay out. **The scorer is
  shown work rights, graduation and availability too (28 October 2026)**
  (`standingFacts`), and every route judges an ad's eligibility conditions
  against them, never against the blocks: before that one graduate programme
  scored 26 for "the record does not state citizenship". The deterministic
  estimate judges no eligibility and no longer counts it as a missing skill.
- **`early-career` has four slots.** Its paid-work paragraph is a clause of
  the opening. Letters already written to five are one summary line in
  `validate`, a warning, and the door refuses five for new ones.
- **The door refuses** a paid role dated to the day, a pasted resume heading, a
  paragraph made of the resume's bullets in a row (two or more, 60% of its
  words), "glad" twice, a sign-off inside a paragraph, availability or work
  rights the profile does not record, and "looking to gain experience" unless
  it restates his recorded line. Each was in sent letters and in none of his 53.
  "I would like to learn X from your team" is his own phrasing and passes,
  except where X is a requirement the evaluation found no evidence for.
- **The autopilot does not hold a letter already written for the first four.**
  No cycle runs `--rewrite-failing`, so a held letter would stay held, and 754
  unsent letters on the Pi would have stopped sending. `atSend` in
  `letterDocumentProblems` is that line; what is false or visibly broken still
  stops a send. A person may still run `score:ai --rewrite-failing`; its work
  list uses the door's rules rather than `atSend`, so on the Pi that is a cost
  decision (754 rewrites) rather than a throughput one, and it is Danny's.
- **The close is chosen by ad id** from a fixed set in `letter-facts.ts`, as
  templates are, and the reviewer drops a problem quoting it.

### A letter that reads as generated is a defect, not a matter of taste

`write-cover-letters.ts` **refuses a batch** containing anything on the fixed list
in `pipeline/src/ai-tells.ts` — stated excitement, "I am writing to express my
interest", *delve*, *leverage*, *seamless*, *proven track record*, sentence-initial
*Furthermore*, "not only… but also". The cost of one is not worse prose: the
reader concludes *he did not write this* and applies that to the true parts too.

Three responses to the same finding, and they are not interchangeable:
`write-cover-letters.ts` refuses, because that is the door prose comes in
through; `validate.ts` warns, because its exit code gates the autopilot and
style is not a guardrail; the skill states the rules, because a gate whose
reasoning the writer cannot see is a gate that gets worked around.

**Nothing rewrites prose to remove a tell, and nothing may be added that does.**
Such a pass is exactly the sentence-writing mechanism the deterministic paths are
built to lack, running after every guardrail check has passed. Report and refuse;
never repair.

### Quality advice is reported, never enforced, and it must not push towards inflation

Added 29 September 2026. `pipeline/src/quality-advice.ts` finds what makes a
TRUE document weaker than it needs to be: a bullet opening "Responsible for",
first person on a resume, a letter that never names the employer (95 of 157
danny letters on the first run), an apologetic gap. The landing doors print it
as `advice:` lines, `validate` prints one summary line per kind, and `npm run
quality` lists it. **None of it may become a refusal or an error**: everything
false is already refused at the door, and validate's exit code gates the
autopilot.

The first run found the commonest "weak openers" were "Helped", "Assisted" and
"Participated in", every one quoted from USER.md, where they honestly state a
supporting part. They were removed from the check. **A style rule whose fix is
a stronger verb is a rule that asks for role inflation**; check any new one
against what USER.md actually says before adding it.

`pipeline/src/role-families.ts` says what each kind of reader weighs (software,
data, finance, insurance, operations, early-career) and is fed to the provider
route and named in the skill. It is shared by every profile, so **it may never
say anything about a candidate** and it never chooses a letter shape. A
profile's own positioning note lives in a blockquote in its USER.md.

`npm run check-resume -- --profile <slug> <file>` runs every door and validate
check over a draft that is not installed yet. Use it before copying a new
variant into `resume-variants/`, where it would ship to every role it is
attached to.

### There is still no deterministic cover letter, and there is now a templated one

`score.ts` exists so scoring degrades rather than stops without a model. **The
equivalent for letters was designed and deliberately not built**, and the reason
is written down here because re-deriving it is a mistake somebody will make
twice.

`evaluate.ts` builds a talking point's pitch as `role — strongest metric`: a
resume bullet, in the third person, with two spaced em dashes. Reproducing one
verbatim in a letter — the construction `outreach.ts` uses safely for a follow-up
email — reads as a machine pasting a CV line under a heading. Turning it into
prose means writing "I took" where the block says "took", choosing connectives,
and joining facts into sentences. That is composing prose about somebody's
experience, and being structurally incapable of it is the whole reason the
deterministic paths are safe to leave running unattended.

**Every word of that still holds, and it was never an argument that a letter must
be written from nothing by a large model.** It is an argument that whatever
produces the sentence must not be making claims up. There is a third arrangement
and `pipeline/src/ai/templates.ts` is it:

> the sentences are written once, by a person, into a file that says nothing
> about any candidate; a model chooses which of that person's own recorded
> sentences goes into each gap.

So on the built-in-router route every word that reaches an employer is either
fixed scaffolding from that file, or a span out of their USER.md, or a
requirement phrase out of the advertisement. The model is handed a numbered menu
and returns `B7` — it is never asked to transcribe anything, so there is nothing
to paraphrase and the sentence on the page is the one in the file by
construction. `fillTemplate` still verifies any raw text a caller supplies
character for character and drops what does not match, which is the same position
`draft-blocks.ts` takes about evidence lines: a paraphrase presented as a quote
is worse than no quote.

Four things about those templates are rules rather than style, and each was
learned from output:

- **No template says anything about the candidate**, ever. Not "I have strong
  experience", not "my background aligns". A claim in a shared file is a claim
  asserted on every letter by every person on this install — the same rule
  `letter-shapes.ts` states about itself, and stricter than the one for
  `resume-variants/`.
- **Every quote is introduced, never spliced mid-sentence.** Metric sentences are
  resume bullets with no subject, so dropping one after a full stop produced "at
  Example Insurance Partners Pty Ltd. builds internal tooling" — verbatim, and
  unreadable. The fix is a colon before the quote, never a tidied quote.
- **Ad slots take requirement terms, not sentences off the page.** Whole
  sentences produced "I have not done We use PostgreSQL, but any RDBMS
  background is fine. in a paid role."
- **Several templates per shape**, chosen by ad id so a regeneration is stable
  and two letters written the same night are not identical.

Without any route at all there is still no letter: the autopilot records
`skipped_no_letter` and the role waits. `docs/auto-apply.md` records the worked
example.

## Persistence

- Job outputs live in `sync/<slug>/jobs/` and `sync/<slug>/resumes/`.
- Do not delete or rewrite jobs whose status the operator has advanced in the
  dashboard unless the ad has materially changed (re-scrape gives a new id).
- **A push to the Pi adds; it does not replace (5 October 2026).** The Pi
  scores, writes and rewrites its own artefacts, and `sync-pi.mjs push` used to
  carry every differing file: that night the workstation's nightly replaced
  1,009 evaluations, 3,386 resumes and 198 letters on the Pi with its own
  gpt-4o-mini work, and 25 roles the autopilot had read at 60+ came back under
  it. A push now carries only what the Pi has never seen and reports the rest
  as held back; `--replace` overwrites (`scripts/sync-pi-plan.mjs`). A pull is
  unchanged. The workstation still scores roles the Pi already holds, because
  it never pulls their evaluations; that spend is wasted, not harmful.
- `sync/<slug>/submission-ledger.json` is written by the driver, by workers
  through `POST /api/ledger`, and by "I sent it" on the hand-over list (an
  `authorised_by: "operator"` entry for a form the person sent themselves, so
  the autopilot will not send a copy of it), and by nothing else. It is append-only and irreplaceable: it is the only record that an
  application was actually sent, and losing it means applying to those employers
  a second time where they can see it. Treated as operator-owned by `sync-pi.mjs`
  for that reason. Seeding a second host is a deliberate one-off copy, never a
  sync.
- `sync/<slug>/status-overrides.json`, `correspondence.json`, `actions.json`,
  `job-meta.json`, `cover-letter-edits.json`, `contact-state.json`,
  `apply-answers.json`, `apply-authorisations.json`, `apply-accounts.json`,
  `network.json`, `stages.json`, `debriefs.json`, `special-requests.json`,
  `replies-handled.json`, `hand-send-skips.json` and `outreach.json` are owned by the dashboard. Never write to any of them. They hold the operator's own
  record — statuses, emails, ticked actions, priorities, closing dates, notes, interview debriefs,
  their edited cover letter text, which contacts they have confirmed or typed in,
  the answers USER.md deliberately withholds, which applications they authorised
  and against which plan, which ATS logins exist, what happened after each
  application went out, which searches they asked for, which replies they
  marked as dealt with, and which notes and follow-ups they sent and who asked
  them to stop — none of which any pipeline step can reconstruct.
- `sync/<slug>/special-requests/<id>.json` is a pipeline artefact, written only
  by `npm run special-request` (or `POST /api/special-requests/:id/result`,
  which spawns it). Recording a request again replaces it.

  `stages.json` is bound by the rule step 9 already follows and is the reason it
  is worth stating twice: **nothing infers a stage.** The mailbox may propose
  one, quoting the employer's own sentence, and the operator clicks. There is no
  stage meaning "no reply", for the same reason `proposedStatus` has no entry
  yielding `Ghosted` — that is a decision about what the operator will do, not a
  report of what happened.
- `sync/<slug>/apply-plans/<id>.json` is a pipeline artefact and may be
  regenerated. The operator's authorisation lives in `apply-authorisations.json`
  and is keyed to the plan's hash, so rebuilding a plan never destroys their
  decision and a plan that changed cannot inherit a decision made about different
  content.
- `sync/<slug>/contacts/<id>.json` is a pipeline artefact and may be regenerated.
  The operator's verdicts live in `contact-state.json` and are merged at read, so
  re-running discovery never destroys a contact they confirmed or added.
- A generated cover letter (`sync/<slug>/cover-letters/<id>.json`) is a pipeline
  artefact and may be regenerated. The operator's edits live in the separate
  `cover-letter-edits.json` and win at render, so regenerating never destroys what
  they typed and editing never rewrites the evidence trail. Edited paragraphs win
  only when they are his: not the current generated ones, not any the letter
  replaced, whose digests the letter door keeps in `generated_history` on every
  rewrite (the dashboard's Save sends paragraphs he never touched), and not a
  Save stamped (`updated_at`) before the letter's current `generated_at`, which
  was made over an older letter and reaches the letters rewritten before the
  history existed. A greeting or sign-off he typed wins whatever its age, and an
  edit with no stamp is judged by the history alone. Freshness, the send, the
  renderer and the dashboard all read it that way.
- `sync/<slug>/employer-facts/`, `research-notes/`, `form-answers/` and
  `applications/`, and `prepare-attempts.json`, are pipeline artefacts written
  only on the host that prepares (the Pi), and `sync-pi.mjs` holds them back.
  The four directories sit inside the profile's directory, so
  `scripts/sync-pi-plan.mjs` matches them on the second path segment
  (`HOST_LOCAL_DIRS`); `audit/`, which sits beside the profiles, is matched on
  the first (`HOST_LOCAL_TOP_DIRS`). Adding the four names to the check made
  for `audit` would have held back nothing and said so nowhere, which is why a
  `sync-pi-plan` test holds them. Why each is host-local: pushing an older
  `research-notes/<id>.json` would leave the documents beside it written from
  notes whose digest no longer matches, so the autopilot would refuse them;
  pushing an older pack would replace the one he is holding; and the attempts
  record is what stops a role being researched again and again in one day. A
  pack's letter edits are read from `cover-letter-edits.json` and never
  written.
- The scoring step writes `status: "New Match"` and nothing else. Every later
  status is the operator's, and the four outcome statuses (`Rejected`, `Ghosted`,
  `Withdrawn`, `Archived`) are judgements only they can make. Never infer
  `Ghosted` from elapsed silence.
- `sync/<slug>/email-signals.json` is a pipeline artefact and may be regenerated.
  See below: it holds what the mailbox said, never a status.
- `sync/<slug>/mail-labels.json` is the mail labeller's record and is **not**
  regenerable in the sense that matters: it is what stops a message being
  labelled twice. Host-local in `sync-pi.mjs`; only the Pi runs step 9d.

## The mailbox reports; it does not decide

Step 9 (`pipeline/src/email-scan.ts`) reads the job-search mailbox and records
what employers have said about applications already sent. **It writes
`email-signals.json` and nothing else.** It does not touch
`status-overrides.json`, and no future version may — that file is the operator's
own record and the rule above is not softened by the fact that a machine could
now fill it in faster.

The split is the one `contacts/` and `contact-state.json` already draw. A signal
carries a `proposed_status`, the sentence the employer wrote, and the message it
came from; the dashboard shows the proposal beside the quote; the operator
clicks; and the click goes through the same status endpoint the dropdown uses. A
rejection email is a fact the employer stated rather than an inference — which is
exactly why it is worth surfacing — but it is still not the same thing as the
operator having read it and decided, and only the second belongs in their record.

- **Nothing is ever produced by silence.** There is no code path that emits a
  signal for an application, and no `SignalKind` reachable without a message to
  point at. `proposedStatus` has no entry that yields `Ghosted`, `Withdrawn` or
  `Archived`: those are decisions about what the operator will do, not reports of
  what happened.
- **Every signal quotes its evidence, verbatim.** This is load-bearing, not
  decoration. On the first live run two messages reading *"the Full Stack
  Developer job with [employer] has closed"* were classified as rejections — a
  closed advertisement says nothing about the candidate — and the quote is what
  made that visible at a glance. The prompt now separates the two and the same
  messages classify as `other`.
- **A match is tiered and never promoted**, exactly as a contact's source is.
  `seek-tracking-link` is a fact; `sender-domain` is strong; `employer-name` is a
  guess that is usually right. An ambiguous match resolves to *no match*: filing
  a real rejection against the wrong employer's application is worse than filing
  it nowhere.
- **Generic and relay names cannot identify an employer.** One bank's "...
  Banking Corporation" matched another's "... Banking Corporation Limited" on
  two industry words,
  and mail relayed by JobAdder for three other companies matched the `JobAdder
  Pty Ltd` entry in the ledger. Both lists in `email-scan.ts` were written from
  wrong matches on real mail; an employer left with no distinctive token is
  reachable only by a SEEK link, and the run says so out loud.

**The To do page lists the replies that ask for something, and only the person
takes one off it.** Added 7 October 2026, after nine interview invitations and
assessment requests sat for a week as status proposals among dozens of
rejections and acknowledgements. `server/src/todo.ts` groups the replies of the
kinds that ask (assessment, interview, offer, other) by role. A role leaves the
list only when the person records something for it after the newest reply: a
change to its diary, an outcome status, or a mark in `replies-handled.json`. A
newer email brings it back. Nothing reads a date out of a message — the quote is
shown and the person types the date. A mailbox never read, or a signals file
that will not parse, says so rather than listing nothing. **What it cannot hold
is a reply the scan no longer reports:** `email-signals.json` is rewritten each
run from a window of 120 days at most and every reply is classified afresh, so
an older reply, or one relabelled as an acknowledgement, drops off unattended.
The page says so; keeping past signals on the server would be a second record of
the mailbox. `docs/plans/2026-10-07-todo-design.md` records the design.

**A reply to an application sent by hand is matched too (15 October 2026).**
The scan matched only the ledger, so a role applied to through UNSW Connect, an
external JD or an employer's own site was invisible to it however the person
recorded it, and one employer's phone-screen invitation never reached To do.
`pipeline/src/hand-sent.ts` adds, for one scan and nowhere on disk, an entry for
each role whose status history says it was applied to (Applied, Assessment,
Interviewing, Offered, or a Rejected or Ghosted that can only follow one;
Withdrawn and Archived only after an applied status). The same tiered matching
applies, unloosened. The ledger stays the record of what was sent, and the
duplicate guard reads it alone. The listing is retried twice (30 s, then 90 s)
before a scan gives up, and the error printed is what Himalaya said, not the
command line: one refused connection at 07:15 that morning cost the whole scan.
The mailbox is read at 07:15, 10:00, 16:00 and 17:15 by
`seeker-email-scan.timer`, and in every apply cycle.

**One email at 6pm says what needs the person (20 October 2026).**
`server/src/evening-digest.ts`, sent by `seeker-digest.timer` through
`npm run digest -- --evening --send`, to each account that turned on the email
in Settings. Today: the To do page's list (`buildTodo`, so the two never
disagree), diary dates today or past and unmarked, closing dates today, the
five roles only the person can send, and overdue follow-ups as one count.
Tomorrow: diary and closing dates. Then the replies since the last email. It
replaces the morning replies digest, at Danny's request for one email, and
keeps that digest's rules: nothing in it is composed, quotes are verbatim, no
status change is reachable from it, and its only link is the dashboard. **It
goes out every day, even when nothing is waiting**, so a missing email means
something broke; `last_evening` (a Sydney date in the account's notify prefs)
stops a second one the same day and is set only on delivery. The morning send
now carries only the administrator's "last night" message. The settings page's
"cannot send email" notice read `SEEKER_DIGEST_COMMAND` alone while the sender
also used Resend, so it said email was off on a host sending it; both now ask
`mailConfigured()`.

### Step 9d writes to the mailbox, and only in two ways (17 October 2026)

"It writes `email-signals.json` and nothing else" is still true of step 9.
Step 9d (`pipeline/src/mail-label.ts`) is a separate step and **writes to the
mailbox**, which is new. Danny asked for "a colourful tag system much like what
Gmail has but automatic using AI". An interview invitation arrived one
morning, its sessions were full by the afternoon, and step 9 saw it the next
morning, in an inbox where most threads were unread.
`docs/plans/2026-10-17-mail-labels-design.md` records the design.

Every 15 minutes (`seeker-mail-label.timer`), each new Inbox message gets one
of thirteen labels: `1: Job Alerts`, `2: OA`, `3: Interviews`,
`4: Rejections`, `5: Offers`, `6: Applied`, `7: Recruiters`, `8: Replies`,
`9: Updates`, `10: Opportunities`, `11: Newsletters`, `12: Social` and
`13: Account`. Only mail none of them fits stays unlabelled. OA, Interviews,
Offers, Recruiters and Replies are starred. Fixed rules decide digests,
SEEK's templates and notices, LinkedIn's Easy Apply confirmation and
rejection template, newsletters and LinkedIn notifications; the model decides
the rest. `--then-scan` runs step 9 and 9c as soon as an interview,
assessment or offer lands.

The last six were added on 18 October 2026 (`TAXONOMY_VERSION` 2). Mail the
first seven left unlabelled is decided once more under the new set. Mail
that carries a label is never re-decided, so a removed label stays removed.

**What a review of every label found on 20 October 2026** (`TAXONOMY_VERSION`
5). The thirteen labels were right; three rules were wrong, and one of them
hid an interview.
- **One employer's shortlist and phone call was given up in silence.**
  The model read it as an interview three runs running and quoted
  "consultants" where the email says "consulatnts", so the quote was never in
  the message. At temperature 0 a plain retry asks the same question and gets
  the same answer. A failed quote is now asked for once more in the same run,
  naming the failure and asking for the typos as written (`REASK`); measured
  on that email, three re-asks of three passed. An interview, assessment or
  offer that still cannot be checked is recorded with `claimed_kind` and
  listed on the To do page as a pointer, with no label, no star and no quote.
- **LinkedIn's "Your application to X at Y" is a rejection.** Its plain part
  is one line and the sentence is in the HTML, so the model called it
  unrelated, and a rule filed it, with the "sent to" confirmation, as an
  Update: eight rejections labelled as updates. The body is now read for
  LinkedIn's own template name (`linkedInRejection`), and "sent to" is
  Applied.
- **A digest from a sender no rule lists was a newsletter.** The prompt said
  digests were unrelated, so Built In, the City of Sydney's jobs2web, Wellfound
  and LinkedIn's "are hiring" mail went to Newsletters or Opportunities, 37 of
  them. The model may now answer `job-alert`.

What was labelled wrongly before this stays as it is, by the rule above.

- **Two writes and no others.** An IMAP COPY into one of the thirteen label
  folders adds that label; the message stays in the Inbox, unread. The
  `flagged` flag adds a star. `writeArgs` and `readArgs` in `mail-labels.ts`
  are the only builders of a Himalaya command line, and a test checks that
  they refuse everything else:
  - marking a message read;
  - deleting, moving or expunging a message;
  - removing a label or a star;
  - creating a folder;
  - copying into any folder outside the thirteen.

  **Nothing may be added that archives, marks read or removes anything.** A
  model's verdict hiding mail is the failure this step exists to undo.
- **Writes go out in batches.** Each Himalaya command is its own IMAP login.
  Himalaya 2.0.0 intermittently fails with "Resource temporarily unavailable
  (os error 11)", and it prints that on **stdout**, leaving stderr empty. One
  write per message made about a thousand logins in the first catch-up, and
  it stopped twice. So the run decides every message first, then sends one
  copy per label per fifty ids. A refused batch is tried three times, after
  which every remaining decision is kept for the next run. `message read
  --raw` does not mark a message read; that was measured on an unread message.
- **A recorded message is never touched again**, so a label or star the
  person removes stays removed. `mail-labels.json` that exists and will not
  parse stops the run; only ENOENT is empty.
- **A label the model chose carries a verbatim quote** (`quoteIsVerbatim`),
  or nothing is applied. The quote is checked against the body, with HTML
  entities decoded on both sides. The subject counts only when the body is
  under 200 characters (`evidenceText`), as in an Outlook meeting request or
  a booking confirmation. A quote that is not in the message is asked for
  once more, in the same run, naming the failure; the second answer must
  pass the same check. Three unusable attempts, and the message is left
  alone. **Nothing may loosen the check to let a near quote through**, and
  nothing may label or star on an unchecked answer: an unchecked interview,
  assessment or offer is listed on the To do page and nowhere else.
  A provider that did not answer, or a message that would not read, is
  **not** an attempt. The first review found that half an hour of 503s would
  have given up every invitation that arrived in it.
- **The rules lean one way.** A subject that might ask for something
  (interview, offer, assessment, screening, invitation, next steps) always
  goes to the model, whoever sent it, and the labelling prompt prefers
  interview, assessment or offer when unsure. A missed invitation costs a
  job; a misfiled digest costs nothing.
- **No status, no stage, nothing the dashboard owns.** A label is Gmail's
  record of what kind of mail this is.
- **One classification per message.** The classifier lives in
  `mail-classify.ts`. Step 9's prompt is unchanged and held by a test as a
  literal. Step 9 reuses the labeller's answer (`reusableFor`) when all of
  these hold:
  - it is the same message by Message-ID and subject;
  - the kind is one of step 9's six;
  - the quote is still verbatim.

  A reused answer is recorded as `<model> (mail-label)`. Step 9 now takes
  `.email-scan.lock`, because the labeller starts it too. Every Himalaya call
  in both steps has a timeout, so a hung IMAP connection cannot hold either
  lock open, and a failing owed scan is retried at most three times.
- **Only a mailbox Himalaya reads, of a profile an account owns.** An
  OAuth-connected Gmail (`server/src/gmail.ts`) is read-only and is never
  labelled. Widening its scope is a separate decision.
- **Colours are set in Gmail, never here.** IMAP cannot set them. The first
  four labels were left by a service Danny tried in 2025; 5 to 7 were made
  through the Gmail connector on 17 October 2026 and 8 to 13 on 18 October.

It runs on **both hosts**, from `run-nightly.ps1` and from `pi-daily.sh`. Until
10 August 2026 it was workstation-only, because mail is read through the Himalaya
CLI and that was not in the pipeline image; it is now installed there, pinned and
checksummed, with `~/.config/himalaya` mounted read-only from the Pi host. The Pi
is the copy that matters, because it runs whether or not the laptop is awake.

`email-signals.json` is therefore **held back by `sync-pi.mjs`**, in
`HOST_LOCAL_FILES` rather than `OPERATOR_FILES` — a third category, for pipeline
output each host regenerates in full from a source both can reach. Pushing one
across transfers nothing the receiving host could not produce itself and can only
move it backwards: a workstation that last scanned on Tuesday would silently
replace Friday's signals with Tuesday's.

It is the only thing in this repository that calls OpenAI. The key lives in the
gitignored `.env` at the repository root on each host. On the workstation
`pipeline/src/env.ts` reads it; on the Pi, compose loads the same file from its
project directory and passes `OPENAI_API_KEY` into the container, where the real
environment wins over the file. **No password or key is ever baked into an image
or committed** — the mailbox credentials are a read-only bind mount of a
`chmod 600` file, and that host copy is the only one.

### Step 9e quotes Glassdoor's alerts, and only the role page reads it (20 October 2026)

The README recorded Glassdoor ratings as left out on two grounds: scraping
Glassdoor is against its terms, and a rating is a claim about a third party
Seeker cannot stand behind. Danny asked for them anyway, and the alerts in his
mailbox answer the first ground: each card prints the employer's rating beside
its name ("RecordPoint 4.1 ★") and the listing's pay with whose figure it is
("A$78K - A$100K (Glassdoor est.)"). `pipeline/src/employer-ratings.ts` reads
the alerts it has not read before, after `email-scan` in the morning run, and
keeps both as printed with the alert's date and subject. A month of alerts held
121 rated employers and matched 374 of 9,991 roles on the workstation.

The second ground is met by how the figures are used, and these are the rules:

- **Shown, never used.** `server/src/employer-ratings.ts` reads the file for
  `GET /api/jobs/:id/employer-rating`, which only the role page calls. It is not
  on the board's rows, `/api/jobs`, the MCP tools, the apply bundle, or
  anything a scorer, writer or form reads, and `pipeline/test/employer-ratings.test.ts`
  fails if any other module names the file, the person's data export aside. Pay marked "Glassdoor est." is
  Glassdoor's guess, not the ad's pay, so `pay.ts` must never see it. **Nothing
  may read this file into a score, a document or a form answer.**
- **Quoted, never restated.** The page shows the rating and pay as the alert
  printed them, beside the name it used and its date.
- **Exact or nothing.** A rating needs the same `usableKey` (the ledger's
  `companyKey`, generic names matching nothing); pay also needs the same
  `titleKey`, because it describes one listing. Keys are computed on the server
  only, never in the pipeline.
- **Step 1e still writes nothing.** This is a different step, and what it writes
  has no body and cannot become a RawAd.
- **Review text stays out.** No route to it avoids scraping Glassdoor.

Reads go through `himalayaClient` and `readArgs`, as the labeller's do. A read
that fails is not marked read; a record that will not parse stops the run;
`employer-ratings.json` is in `HOST_LOCAL_FILES`. It has no npm script (the
package file carried another session's edit when it landed), so after the first
deploy, backfill once from `pipeline/` inside the pipeline container:
`npx --no-install tsx src/employer-ratings.ts --profile danny --since <date>`.

Finding the star exposed a decoding bug in `alert-digests.ts`: quoted-printable
was read as one character per byte, so "★" and the en dash in job titles came
out as Latin-1 letters. It now reads the bytes as UTF-8, as `mail-text.ts`
already did.

## Step 9 never read a message, and the scorer now learns from the replies

Found on 1 October 2026 while answering "which applications will get me
employed". `sync/danny/reports/2026-10-01-application-outcomes.md` holds the
analysis; these are the rules that came out of it.

- **The classifier was shown headers, not the message.** `decode(raw)` began
  with several kilobytes of Received, ARC and DKIM headers and never decoded a
  base64 body, so every label step 9 ever produced was guessed from the subject,
  and its "verbatim" quote was invented: SEEK's "unlikely to progress further"
  notice was labelled an acknowledgement four times in four, with sentences that
  appear nowhere in the mail. The pipeline had never recorded a rejection.
  `mail-text.ts` reads the body. **A quote that is not in the message drops the
  label** (`quoteIsVerbatim`), because the dashboard shows the quote as the reason
  to believe it. Never relax that to a warning.
- **SEEK's own notices are read without a model.** The rejection notice carries
  the screening questions the application failed, verbatim, under "Application
  feedback" (`screening_feedback`), and every "successfully submitted" notice is
  recorded as `applications_seen`. The envelope limit was 500, newest first,
  which reached back about three weeks whatever `since` said; it is 6,000.
  **LinkedIn's rejection is read the same way (20 October 2026).** "Your
  application to X at Y" has a one-line plain part and the sentence only in
  its HTML, so step 9 had recorded none of eight. `linkedInRejectionSignal`
  reads LinkedIn's template name, quotes LinkedIn's sentence, and matches the
  role and employer in the subject by the ledger's own keys or not at all. One
  nothing on file matches is kept with no job id and no proposed status, as
  SEEK's is. An Easy Apply role is on no ledger unless the person records it,
  so it counts towards `outcome-lessons` only then.
- **66 of 207 confirmed applications were in no ledger**, and the autopilot
  re-sent four of them (one employer three times). `apply/mailbox-duplicates.ts` checks
  `applications_seen` too. It only ever stops a send, writes nothing, and an
  `email-signals.json` that exists and will not parse stops the run, as the
  ledger does. It does not make those sends ledger entries; that stays a person's
  decision.
- **The years gate runs before the form read.** `maxYearsGateBeyondRecord` was
  applied only after a form had been read and only to "commercial" wording, so
  "3+ years' experience" passed. `statedYearsRequired` (`screening.ts`) reads the
  smallest experience requirement in any wording, ahead of the read. Measured: 0
  of 15 applications to ads stating 3+ years got past a first screen; a two-year
  ad got an interview. Years of a named tool ("3+ years with React") are not
  read as a job requirement, the line `commercialYearsGate` already draws.
  `holdAdsWithInstructions` holds an ad that sets its own test ("include
  the word [codeword]" in an application), off unless set.
- **A reply is matched to an application SEEK confirmed, not only to the
  ledger.** SEEK relays an employer's message as "X at Company via SEEK" with
  no ad link; an employer whose name had no distinctive token had its interview
  invitation dropped before classification. `seekRelay` reads the employer
  and role from the envelope; a reply to an unledgered application is kept with
  `job_id: null` and **no proposed status**, since there is nothing on file to
  file it against. Every matched signal carries the ledger's `role`, which is
  what `outcome-lessons.ts` joins on.
- **The scorer learns, and this reverses `outcomes.ts`'s "it does not feed
  back".** `outcome-lessons.ts` writes counts of how employers treated kinds of
  advertisement; `ai-score.ts` and the skill append them to the scoring request.
  What keeps it from being the quiet loop that header warned against: every
  lesson is about employers and never about the person, nothing touches USER.md,
  a lesson can only **lower** a score (a screening gate caps at 45; context and
  favour change no arithmetic), a lesson needs eight decided applications, and
  each evaluation records `outcome_lessons_digest`. **Nothing may add a lesson
  that raises a score, says what the person can do, or changes an answer given
  on a form** -- the obvious lesson from the years question is to answer it
  differently, and that is fabrication.
- **No mailbox, no lessons.** With no reply read, every application older than
  21 days counts as unanswered and every lesson comes out `avoid`. The
  workstation, which reads no mail, wrote exactly that on 2 October 2026 --
  "avoid graduate and junior roles", the opposite of the replies on the Pi --
  and evaluations scored with it were pushed there. So `outcome-lessons` skips
  a profile whose mailbox `mailAccountFor` cannot name, or that has never been
  scanned, and says `skipped:`; and `loadOutcomeLessons` ignores a lessons file
  already on disk for such a profile (`lessonsUnavailable`).

## The outcomes view reads the mailbox for interviews, and counts what it cannot match (2 November 2026)

`server/src/outcomes.ts` counted an interview only from the person's own statuses.
`status-overrides.json` holds 0 of 108 records ever at Interviewing or Offered, so
its interview column was 0 while invitations arrived (`sync/danny/reports/2026-11-02-career-ops-gap.md`,
recommendation 4). It reports and writes nothing.

- **A signal ties to an application by its job id, else by employer and title**
  through the ledger's own keys (`ledger-keys.ts`), as `channel-report.ts` files a
  role. An interview or offer signal is an interview; an assessment or a rejection
  is a reply and not one, the same split the statuses make. On the Pi's data of 2
  November it reads 11 interviews in 105 replies where it read none.
- **SEEK's confirmations are applications** when neither the ledger (by SEEK's
  number, the imported id, or employer and title) nor an evaluation a status names
  has the role: 66 of 398 on the Pi, counted apart in `linkage.seek_confirmations`.
  They carry no score and fall under board `seek`.
- **The labeller's replies that match nothing are counted out loud.**
  `labelled_replies` and a caveat say how many `mail-labels.json` entries of kind
  interview, assessment, offer or rejection have no signal (step 9 never turned
  them into one) or a signal that ties to no application: 40 of 151 on the Pi, 16
  of them asking for something. They are in none of the figures, so interviews and
  replies are a floor. A labeller record that is absent is `never` and one that
  will not parse is `unreadable`; neither reads as "all matched".
- **No status is written, and nothing feeds back.** `outcomes.ts`'s rule against
  retuning a threshold from what it shows stands, and this adds no lesson.
- **It counts ids, not distinct roles.** A role sent under two ids is two
  applications here (398 against `channel-report.ts`'s 347 roles). Read rates as
  rates, and the channel report for how many roles went out.

## What changed on 8 October 2026, and the rules that came with it

Asked for more interviews. The record on the Pi (181 ledger entries, 100
replies read, 126 applications with a known outcome) said where they come from
and what was in the way; `docs/auto-apply.md` ("Aimed at the roles that
reply") holds the figures.

This work was pushed to GitHub on 9 October and reached local main only on 29
October 2026: a merge made on 20 October never landed because main moved on.
By then two of its decisions had been superseded, and the merge left them out;
both are marked below.

- **The `danny` policy aims at the roles that reply**: `minScoreOtherLevels`
  65, `preferEarlyCareer`, `maxYearsGateBeyondRecord` 2,
  `holdAdsWithInstructions`, `requireReview`, all live on the Pi. *Superseded
  in part:* it set `minScore` and `tailorThreshold` to 25, and the
  smarter-applications floor of 18 October put both at 60 on the Pi. The merge
  kept main's committed `config/`, so neither 25 was carried.
- **Under `requireReview`, the number of applications is the number of
  documents a person reads**, so `review-docs --queue` lists what the last
  autopilot run would have sent, in the run's order, read from the run's own
  report (`apply/document-review.ts`). It rebuilds no gate: the run applied
  every check before the review, and a second copy would drift. The run report
  notes the count and the command. Never make the queue a reason to send
  without the review; it exists to make the review go where the run goes.
- **The apply cycle was to rewrite the documents the autopilot skipped for a
  rule** (`score:ai --rewrite-failing --limit 10`, before the letters), and on
  21 October Danny made it off unless `SEEKER_REWRITE_FAILING=1`, because its
  work list was a backlog of 700+ letters. *Superseded:* the same day the
  cycle's letters and review were replaced by `--prepare`, and the autopilot
  now sends only documents written from the role's current research, so a
  rewritten document would never be sent. The merge left the step out of
  `pi-apply-cycle.sh`. `score:ai --rewrite-failing` remains for a person to
  run, and on the Pi that is a cost decision.
- **An agency's ad is a kind of its own.** `classifyRole(...).recruiter` reads
  it from the company name or the ad's "our client"; `outcome-lessons.ts`
  counts those ads as a context group; under `preferEarlyCareer` the autopilot
  considers them after early-career roles and before the rest. Ordering and
  counting only: no field lowers a floor for them, and the level bar
  (`minScoreOtherLevels`) still applies to an agency's mid-level ad.
- **Follow-ups are step 9f and are never sent.** `followups.ts` reads the
  ledger, SEEK's confirmations and the replies, and writes
  `sync/<slug>/followups.json` and `followups.md`: replies that ask for
  something with a reply draft, named replies gone quiet with a chase, and the
  applications with nothing to reply to. A policy-authorised send never set a
  status, so the role-page reminder never fired for the 128 roles the autopilot
  had sent; and `outreach.ts` drafts only to a discovered address, which a
  SEEK application has none of. The rules every draft keeps: the only sentences
  about the person are the Operator Profile's Name, Phone and Email; the
  employer's words are quoted verbatim; everything only the person knows is a
  `[BRACKET]`; no reason is given for a delay; an ask older than 45 days is
  listed but its draft asks what happened rather than confirming a time;
  nothing is inferred from silence, so a quick apply nobody answered is listed
  as having nothing to reply to, which is a fact about the channel. The To do
  page shows the counts; nothing on it sends.
- **The early-career letter opens with the qualification and its completion
  date, never with "I am early in my career".** The shape's first slot said
  both; the slot now says the first, and the writer's instructions forbid the
  second. Nothing at the door refuses it: that phrase is the writer's to avoid
  and the reviewer's to catch.
- **What the record says about targeting, so it is not re-derived.** Of 126
  decided applications, 9 got past a first screen, every one early-career or an
  agency's ad; senior titles 0 of 9, ads stating 3+ years 0 of 9; SEEK's
  feedback named the years question on 29 of 33 rejections and salary on 12.
  Since 29 September early-career applications progressed 4 of 8 decided,
  other levels 3 of 11, and the three were labour-hire and retail. The only
  software progressions on record are graduate programmes, and the 2027 programmes on the hand-over list are on
  boards the autopilot cannot send to. For a non-software role the honest
  years answer is under one year, and SEEK's auto-screen rejects on it; no
  honest change to this code lifts that.

## What changed on 24 and 25 September 2026, and the rules that came with it

Recorded here in short form; `docs/plans/2026-09-24-master-plan.md` holds the
reasoning and `docs/plans/2026-09-24-ux-review/` the evidence.

- **A job id is judged before any route handler runs.** `app.param("id")` in
  `server/src/job-id-guard.ts` refuses an id that could leave the profile's
  directory, and the two readers that join an id into a path refuse it again.
  Two routes had skipped `isSafeJobId`, and `..%2F..%2F<victim>%2F...`
  returned another account's letter. Never join a request id into a path
  without `isSafeJobId`, whichever layer you are in.
- **A profile runs, and is applied for, only while an account owns it.**
  `pipeline/src/ownership.ts` reads `config/users.json`; the nightly filters
  through it and the autopilot exits 3 for an unowned slug. Removing an
  account leaves the directory (still the rule) and stops the runs.
- **Deleting your own account deletes your data.** `server/src/account-delete.ts`
  is the one reversal of "removing an account never deletes a profile", and
  it is the person's own act behind a typed phrase. A profile another account
  also owns stays. `config/deletions.log` records that it happened, not what.
- **One autopilot per profile at a time, and the ledger is written under a
  lock, atomically.** `apply/file-lock.ts` and `atomic-write.ts` are mirrored
  into `server/src/` and a drift test keeps the copies identical. A second run
  is refused at once (exit 4), never queued. Only `ENOENT` reads as an empty
  ledger or an empty `users.json` on either side.
- **Every step of a run leaves a line, and every count in a report is measured
  or null.** `pipeline/src/run-steps.ts` records each step's state and what it
  added on disk; a step that exits 0 with work pending and nothing produced is
  FAIL, a step that says it skipped is SKIPPED. `run-report.ts` derives its
  counts from those lines and writes on every exit path. Null is "not
  measured" and is never drawn as 0.
- **Last night is one sentence.** `server/src/night-summary.ts` names the
  binding reason nothing was sent. It is read by `/api/night`, the Today
  strip, the `seeker_last_night` MCP tool and the administrator's nightly
  digest, which goes out as `ExecStopPost` so it is sent on the nights the
  run failed. Nothing in it is inferred from silence.
- **The SEEK session badge reads a recorded verdict**, not the session file's
  age: `apply --heartbeat` and the autopilot write `sync/<slug>/session-state.json`.
- **One work list for every scorer, and it reads liveness.** `pipeline/src/work-list.ts`
  leaves out what `liveness.json` marked closed and puts a live repost of a
  closed scored ad first; the skill is told to call it rather than build its
  own. The autopilot records the closed ads it finds back into `liveness.json`
  -- only a SEEK ad with no apply control. Until 1 October 2026 it also wrote
  `live: false` for an ad whose Apply hands off to the employer and for any
  Jora page, which hid every SEEK link-out from the hand-over list and made the
  repost step see one ad on two boards as a closed ad and its repost.
  `controlVerdict` separates "drop from this run" from "closed", and every
  reader asks `isClosedVerdict` (`pipeline/src/liveness-verdict.ts`, mirrored
  in `server/src/handovers.ts` and drift-tested). A repost is carried only on
  the board the old ad left.
- **A role is scored once (4 October 2026).** dedupe makes a queued listing the
  primary even over a scored copy, and the work list then scored it as new:
  1,281 extra evaluations on the Pi, up to 205 of the 359 since 28 September a
  second model score for a role whose first listing was not marked closed and
  was inside the 21-day window. A listing is now left out when another listing
  of its group holds the role (scored, not marked closed; for a model scorer a
  real score or an estimate the operator acted on, dated inside the ad-age
  window). **"Not marked closed" is not "open":** liveness walks the queue, and
  a scored listing has left it, so nothing re-checks it. A real repost of a
  listing that has quietly closed therefore waits until the autopilot's form
  read records the old one closed (a night and a form read) or the window runs
  out, and is then scored first as a repost. Checking the holder's liveness for
  each queued primary would close that. `pi-skill-apply.sh`
  filters its todo through `work-list --model-scorer`, and the workstation's
  scoring prompt names work-list instead of queue.json. Because the evaluation
  may now sit on a copy, the autopilot and the desktop bundle find a role's
  other listings from any member of its group, and the audit counts extra
  evaluations per role rather than scored copies. Existing extra evaluations
  stay until the operator removes them.
- **An estimate is not a fit score.** `scoring/instrument.ts` names one
  (`deterministic-*`, or no producer recorded). An estimate queues a role for
  model scoring and earns no tailored resume, no letter and no plan;
  `land/evaluations.ts` refuses a body from one. The board sorts estimates
  under every model score.
- **The resume headline is not the ad's title.** Seniority is stripped
  anywhere in it, and `validate.ts` checks line 2 against the `Role:` lines
  in USER.md -- an error on a model-scored document, a warning on an
  estimate's.
- **The mailbox is named in `config/mailboxes.json`** (slug to Himalaya
  account), read before the environment. The environment still works.
- **Uploads are checked by their bytes**, a profile holds at most twenty,
  pdftotext has a timeout, and the app container runs as `node`.
- **A two-step code is good once**; `two_factor.last_used_step` records the
  step and a replay is refused. Administrator routes refuse until the admin
  has enrolled.
- **The design tokens live in `dashboard/tailwind.config.js` and
  `dashboard/src/index.css`**, the kit in `dashboard/src/ui/`, and
  `dashboard/test/design-lint.test.ts` holds the rules at zero: no arbitrary
  text sizes, no hex in a className, no undefined brand shade, no
  `window.confirm`/`window.prompt`, no removed focus outline.
- **Unit tests are found by glob** (`server/test/run-unit.mjs`,
  `pipeline/test/run-unit.mjs`), and the count is checked against git.
- **Images are tagged with the git SHA** and `/api/health` reports it. The
  Postgres shadow store was stopped; the desktop app is 0.2.0 (the launchpad bridge, 29 September).

## Code Conventions

- TypeScript: no explicit `any`. Use a named interface; create one if it is missing.
- No emojis in code comments.
- Australian spelling for identifiers you name (`normalise`, not `normalize`).
