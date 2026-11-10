# Filling an application form

An evaluation and a tailored resume get you to the Apply button. What is on the
other side is twenty to forty questions, most of which you have answered before,
several of which nobody but you can answer, and one or two of which are new.

This is the part that fills them.

```bash
npm run apply -- --profile danny <job-id>            # read the form, build a plan
npm run apply -- --profile danny <job-id> --dry-run  # print it, write nothing
npm run apply -- --profile danny --all               # every scored role above the threshold
npm run apply -- --profile danny --answers           # the answer bank as JSON
npm run apply -- --profile danny --benchmark         # measure the fill rate
```

The dashboard puts the same thing behind an **Apply** panel on each role: read
the form, see what filled and what did not, decide what happens to each gap, and
authorise. Nothing submits.

## Why an agent driving a browser was not the design

The obvious version of this feature is a model with a browser: point it at the
Apply button and let it work. It was priced first, because the brief set a hard
ceiling of a few cents an application, and it does not fit — not by a little.

A browser agent is a loop. Each turn it sends the whole conversation so far and
receives one action back. The conversation only grows, so the cost is quadratic
in the number of steps, not linear. With

- `S` ≈ 4k tokens of system prompt and browser tool schemas,
- `P` ≈ 4k tokens per page observation (text only — a screenshot adds ~1.5k more),
- `A` ≈ 300 tokens of assistant output per turn,

the total input across `N` turns is `N·S + (P+A)·N(N−1)/2`. A Greenhouse
application — navigate, dismiss a banner, fill eleven fields, attach a resume,
review, submit — is about **30 turns**, and that is a *tidy* run with no retries.

| | tokens | Haiku 4.5 |
|---|---|---|
| input, no caching | ~2.0M | $2.00 |
| input, ideal prompt caching | 133k written + 1.86M read | $0.35 |
| output | ~9k | $0.05 |

So the **floor is about $0.40 USD — roughly $0.60 AUD — per application**, and
that assumes perfect cache hits, text-only page reads, the cheapest model, and
nothing going wrong. Screenshots roughly double it. A multi-page ATS, a retry
after a mis-click, or a cache expiry pushes it further. **$1–3 AUD is the honest
working range**, against a budget of a few cents. It is 12–60× over.

Two caveats on that number, both of which matter:

- **These are Anthropic's prices; ChatGPT Browser Use was not priced.** The
  argument is structural rather than about a vendor — any per-step browser agent
  resends its accumulated context, so any of them pays the `N²/2` term. But this
  is not a comparison of the two candidates, and it should not be read as one.
- **It is a floor, not an estimate.** Every assumption above was chosen to make
  the number smaller.

## What is cheap is knowing the answer already

Almost none of that spend buys anything. The twenty questions on a graduate
application form are the same twenty questions every time, and matching "Are you
legally entitled to work in Australia?" to a recorded answer is a table lookup.

So the table does it. Measured across **30 roles and 411 answerable fields** on
seven public Greenhouse boards, against the `danny` profile with no operator
answers supplied:

| | fields | share |
|---|---|---|
| **filled deterministically** | **258** | **63%** |
| no rule covers the question | 112 | 27% |
| only the operator can answer | 23 | 6% |
| the operator has not supplied it yet | 7 | 2% |
| the recorded answer is not one of the choices | 6 | 1% |
| the profile has not established the fact | 5 | 1% |

A second, marketing profile scores 57% on the same forms, and the gap between the two
is entirely down to how much each Operator Profile records — which is the point
of printing the bank's own gaps beside the fill rate.

That last row was 44 fields before 7 August 2026, when both profiles recorded a
preferred name, an employment status, and a current and most-recent employer and
title. Ten points of fill rate for six lines of USER.md is the best return
available anywhere in this system, and it is worth knowing that the benchmark
tells you which lines to write.

Re-run it any time with `--benchmark`. It is a flag on the tool rather than a
script kept beside it, for the reason `score.ts --benchmark` is: the number is a
claim about live job boards, boards reword their questions, and a measurement
nobody can re-run quietly stops being true.

That 63% costs **nothing** — one HTTP request and a regex table. Two of the
remaining categories close without a model too: the 5 and the 7 are facts the
operator records once, in USER.md or in the panel, and the 23 are questions no
system should ever answer for them.

What is genuinely left is the 112, about **three or four questions per form**,
and *that* is what a model call is worth spending on. One call, roughly 3k tokens
in and 400 out, mapping unrecognised questions onto answer keys that already
exist: **about half a US cent, well inside the budget.** The important part of
that design is not the price, it is that the model is asked *which recorded
answer does this question want*, never *what should the answer be*. It selects a
key. It cannot write a sentence, so guardrail 1 holds structurally, exactly as it
does in `score.ts`.

That call is **not built yet.** The panel surfaces the leftovers and the operator
answers them. Everything is in place for it and nothing depends on it.

## Where the answers come from

`profiles/<slug>/USER.md` already answers most of this under **Operator
Profile**, usually with the date it was established and often with a warning
about how to answer it. So the bank reads that file. It does not offer a box to
type a different answer into, because a second place to record work rights is a
second source of truth, and the copy edited last would win without anything
saying so.

The file marks its own answers. These entries bold the answer and leave the
provenance unbolded:

```
- Availability: **Available to start immediately.** Supplied by Sam Example on
  5 August 2026, replacing the previous "one week notice".
```

So where an entry bolds something, the bolded span is the answer and the rest is
apparatus — the same rule the resume builder uses for `(VERIFIED)` markers, and
what makes one parser work across two profiles that share no other conventions.
An entry with no bold falls back to its first sentence, which is how the plain
entries (`Name:`, `Phone:`) read.

Every answer lands in one of three states, and they are kept apart because they
need different things:

- **answered** — there it is, with the line it came from shown verbatim beside it.
- **unanswered** — nothing establishes it. A driver's licence recorded as *still
  unconfirmed*, because it was left blank on a form rather than guessed, stays
  unanswered until the person establishes it. The fix is in USER.md.

  One profile's work rights read `[WORK_RIGHTS]` until 7 August 2026 and were the
  other worked example. Resolving one has a trap worth knowing: the placeholder
  pattern matches **anywhere in the entry**, so a line that resolves a
  placeholder and then mentions the token it replaced goes on reporting itself
  unanswered. That behaviour is right — a token no reader can tell apart from a
  live placeholder should block — so a resolved entry describes the placeholder
  rather than reprinting it.
- **withheld** — USER.md knows the answer exists and deliberately will not carry
  it. Danny's salary band is the case, and the file says why: `validate.ts` treats
  every number in USER.md as achievement-grade evidence, so a salary expectation
  living there would become quotable as a metric in a generated resume. The fix
  is to type it into the dashboard, where nothing renders it into a document.

Only `withheld` and operator-only keys are editable in the dashboard. The
endpoint answers **403** for anything else and names where the answer belongs.
That check exists in three places — the endpoint, the server's read path, and the
pipeline's merge — because a hand-edited `apply-answers.json` must not get past
it either.

### Cautions are shown, not obeyed

A years-of-experience entry can carry instructions, for example:

> Answer a bare "years of experience" question with **N years**, because these
> fields ask about experience rather than employment and the practice is real.
> Never let that become a claim of N years of *employment* as a developer. If
> a form distinguishes professional or commercial experience, the answer there is
> under one year.

The resume builder filters sentences like that out, because there they would
become a bullet. Here they are the operative instruction — which box a number
goes in depends on how the form worded the question — so they are surfaced beside
the answer instead. `years_experience` and `years_experience_professional` are
two separate keys for exactly this reason, and the matcher checks the second
first, so a form that says "professional" or "commercial" or "paid" gets the
under-one-year answer.

### Current and most recent are different questions

A profile may record a current employer of **N/A — between roles**, which
is true. A form asking *"Who is your current or previous employer?"* is not
asking that question: a previous employer plainly exists, and answering N/A there
would be false rather than merely unhelpful.

So `most_recent_employer` and `most_recent_title` are separate keys, and the
matcher checks any question mentioning "previous", "most recent" or "last"
against them **before** the current-employer rules — because "current" appears in
both wordings and whichever rule runs first wins. It is the same ordering
argument work authorisation needs, and it was found the same way: by looking at
what the answer would have been.

### Two derivations, and both say so

Almost everything is copied. Two things are not:

- **A name is split** into given and family parts when a form wants two boxes.
  Right for "Sam Example" and "Pat Example", wrong for a multi-part surname. The
  provenance line reads `split from Name: Sam Example` so the operator can see it
  was assumed rather than written down, and a profile that states `First name:`
  and `Last name:` outright overrides the split entirely.
- **A yes/no question is entailed.** "Australian citizen (no sponsorship
  required)" cannot be copied into a field that takes Yes or No. `ENTAILMENTS` in
  `match.ts` is a fixed, reviewable list of (question shape, value shape) pairs.
  A value that matches none of them leaves the field unresolved rather than
  picking the likelier option.

  Sponsorship is in that list **twice, with opposite polarity**, because "are you
  entitled to work here?" and "do you require sponsorship?" have opposite correct
  answers from the same fact. Getting that backwards is a false statement to an
  employer rather than a blank box, so the two are written as separate rules and
  neither is derived from the other by negation.

## What is never answered

`docs/browser-automation.md` lists what only the operator can decide.
`NEVER_MATCH` is that list made mechanical, and it is checked **before** any
match rule, so a rule added later cannot outrank it:

- restraints of trade, non-competes, post-employment obligations;
- criminal history, clearances, bankruptcy, disciplinary findings;
- anything self-identifying — gender, race, disability, veteran status, pronouns,
  date of birth;
- consent, acknowledgement, terms, electronic signatures, marketing opt-ins;
- interview accommodations and accessibility requests;
- referees, because naming a person commits them to something;
- motivation essays — "Why do you want to join Figma?" — because filling one in
  means writing new prose about why the operator wants the job.

These are not "unsupported yet". A correct answer is still the operator's to
give, so they are held back **even when the bank could supply one**. The panel
labels them *only you can answer this* rather than putting them in with the gaps,
because a reader should not be left thinking a better rule would close them.

Voluntary self-identification questions are counted separately and never planned.
Where a board does not publish that part of its payload the count is reported as
**null rather than zero** — every board sampled returned `null`, and a confident
"0 demographic questions" would be a claim made on the strength of never having
seen one.

## Reading the form is an intake tier, not a scrape

`pipeline/src/extract/` established the rule: read the structured text an
operator of the site publishes, never ask a model to look at a page. The same
rule applies here, and the same survey discipline. Measured on 7 August 2026:

| Provider | Publishes its application form? | How |
|---|---|---|
| **Greenhouse** | **yes** | `/v1/boards/<slug>/jobs/<id>?questions=true` |
| Ashby | no | the posting API answers 401 for `/application-form` |
| Lever | no | the board API lists postings, never their form |
| SmartRecruiters | no | the posting detail carries no form |

One of four. Saying so is the point: a Greenhouse role can be planned completely
and offline, and every other role reports that no form was published rather than
showing an empty plan. An empty plan and a plan with nothing to fill in look
identical, and only one of them means "there is nothing to do here".

Two details that were only found by reading real payloads:

- `location_questions` is a **second list**, and its contents are required. On
  Stripe and Figma it holds a `location` text field plus hidden `latitude` and
  `longitude` that Greenhouse's own autocomplete geocodes. Reading only
  `questions` missed three required fields per form, one of which the bank
  answers. The hidden pair is listed but excluded from the gaps, because they are
  not questions and would otherwise sit unanswerable on every Stripe plan.
- Roles are frequently hosted on the employer's own domain with the id in a
  `gh_jid` parameter — `databricks.com/…/job?gh_jid=6918763002`. The id is there;
  the board slug is not. Those resolve **only** when the caller already knows the
  slug from an `employers.json` entry. Guessing it from the domain is the move
  `ats-detect.ts` refuses to make silently, for the same reason: a board
  answering to a name does not make it theirs.

Because it keys on the URL rather than on which scraper found the ad, a SEEK ad
whose Apply button links out to a Greenhouse board gets a plan too.
`applyability.ts` already records that linking out is the common case.

## Authorisation is a record, not a button press

`docs/browser-automation.md` keeps submission out of the pipeline, and is right
about why: *it happens once, it cannot be undone, and it is visible to a stranger
who is deciding whether to employ you.* Adding an Apply button does not change
that. It changes who is accountable for the click, and the design has to make
that person's decision durable and specific.

So an authorisation is a record with three properties.

**It is refused unless every gap has a decision.** `POST /apply/authorise`
answers 409 and names the fields when any unresolved question has no resolution
attached. Each one must be `supplied` (an answer for this application only),
`deferred` (the operator will type it in the browser) or `skip` (optional, left
empty — and a required field cannot be skipped). An authorisation that did not
have to say anything about the eleven questions with no answer would be
indistinguishable from one over a form that filled completely, and the record is
all that remains afterwards to say which it was.

A one-off answer stays on the authorisation and never joins the bank. "What
attracted you to this role?" typed once is not a standing fact, and promoting it
would put it on the next form that asked something similar.

**It is bound to what was on screen.** It stores the hash of the plan. Change the
form, change an answer, add a line to USER.md, and the hash moves, the
authorisation is reported **stale**, and the operator reviews again. There is no
code path that clears that flag other than authorising the current plan. The hash
deliberately excludes the timestamp, so rebuilding an unchanged plan leaves the
authorisation valid — invalidating on that would train the operator to
re-authorise without reading.

**It says whether a driver may finish the job.** Any `deferred` field sets
`requires_handover`, and a driver that sees it must stop at the review screen.

## Accounts: shown once, never stored

Some systems make you register before applying. The brief asked for output fields
capturing what the login details are, and this is where the design departs from
the literal request, on purpose.

**Seeker does not store passwords and there is no field for one.** A credential
store here would be a hand-rolled password manager whose ciphertext sits in
`sync/`, which replicates to the Pi, next to a key on the same machine, with no
recovery story when the key is lost. The failure mode is that it gets trusted.

What the requirement actually needs is met without any of that: a driver that
creates an account **shows the password once**, and the operator puts it in their
own password manager. What persists is the host, the username, the date, and a
free-text note of *where the password went* — which is what answers "do I already
have a login for this ATS?" six weeks later, and is the only part of that question
a job-search tool has business holding.

`POST /apply/accounts` **rejects a body carrying a `password` key** rather than
dropping it, so no client can believe it saved one.

## The SEEK driver

Built 7 August 2026, at the operator's direction and over the ToS objection
recorded above. It is the only code in Seeker that can send something to an
employer.

```bash
npm run apply -- --profile danny --seek-login          # once; you sign in yourself
npm run apply -- --profile danny --seek-login --auto-code  # no person; code read from mail
npm run apply -- --profile danny <id> --drive          # fill it, stop at review
npm run apply -- --profile danny <id> --drive --submit # fill it and send it
```

**`--submit` is refused** unless an authorisation exists for that role, its
`plan_hash` still matches the current plan, and it does not defer a question to
the operator. Without `--submit` the run fills everything, screenshots the review
screen, and stops.

### It writes every field and reads every one back

SEEK carries screening answers over from the previous application, so a field
left untouched is not empty — it holds somebody else's answer. The driver
therefore sets every planned field explicitly and then re-reads the DOM to
compare. **Any mismatch aborts before submit**, as does any field that never
appeared, any error, and any unrecognised submit label.

The cover-letter method is set even when there is no letter, for the same reason:
"Don't include a cover letter" is a decision, and whatever SEEK remembered is not.

### What the first real runs found

Every one of these was found by running against a live form, and each had
produced a silent wrong answer rather than an error:

- **`document-select` is a radio group of ten, not a `<select>`.** Looking for an
  element with that id found nothing and returned without an error, so the run
  proceeded with whatever document was already selected — the documented
  incident, exactly.
- **`locator.evaluate()` needs a function**, and a function cannot be used under
  tsx (the `__name` helper does not exist in the page). Passing a string threw,
  a `.catch` turned it into an empty tag, and every field silently "was not on
  this screen": six screens, nothing filled, no errors.
- **SEEK's Continue button is `Continue⁠`** with a word joiner (U+2060). Exact
  matching failed and the wizard looked like it had no advance control.
- **Screening field names contain dots** — `questionnaire.AU_Q_6_V_10` — so
  `#id` selectors parse the dot as a class and match nothing.
- **The ten-document cap is real and silent.** On a full account SEEK still
  renders the upload control, accepts the file, and does not add it. The driver
  detects this and refuses rather than falling back to a generic resume.

### SEEK's fill rate, measured

Nine real Quick Apply forms, planned against the danny profile on 7 August 2026:

| | fields | share |
|---|---|---|
| **filled deterministically** | **30** | **93%** |
| nothing on file covers the question | 2 | 7% |

**Eight of the nine plans resolved completely** and need no operator input at all.

It started at 35%, and the climb is the interesting part because none of it was
model work — every step was a question shape that had a recorded answer the
matcher could not reach:

- **"How many years' experience do you have as an X?"** on seven of the nine, with
  a graduated band of options. The profile settles it explicitly — "If a form
  distinguishes professional or commercial experience, the answer there is under
  one year" — so a role-specific question takes the under-a-year band. Never "No
  experience": that is a stronger claim than the record supports, and this rule
  cannot tell which roles he has held.
- **"How much notice are you required to give your current employer?"** was being
  answered with the name of an employer, because the `current_employer` rule
  matched the words "current employer" inside it. Ordering again.
- **Salary as a band** — `$75,000+ per annum` is not one of `$30k, $35k, $40k`.
  Now mapped to the first band at or above the expectation, never below it.
- **Police checks** were being held back as criminal history. "Have you been
  convicted?" and "Do you hold a current National Police Certificate?" are not the
  same question, and the operator had answered the second.
- **Unlabelled controls.** SEEK renders some optional checkboxes with a React id,
  no name and no resolvable label, so the question came out as `id-_r_6o_`.
  Dropped — but only when not required and offering no options, and the count is
  reported. A required control nobody can read should stop an application, not
  vanish from it.

### The filename is part of the application

A rendered resume is called `Sam-Example-Net-Developer-Acme-Credit.pdf`, not
`acme-credit-pty-ltd-net-developer-e8c0db06.pdf`. It is uploaded verbatim and
sits in the recruiter's document list, so it is read before the document is
opened — and an id with a hash on the end says "generated by a script" before
anyone forms a view of the candidate.

The ad id remains the key for everything else. Only this artefact leaves the
machine, so only this one gets a human name, and the name that was written is
recorded on the evaluation's `resume_path` — the driver attaches by that, and
never rebuilds the name.

`validate.ts` used to require `resume_path` to equal `<id>.pdf`. It now checks
the invariant that convention was standing in for, which is the stronger of the
two: the value must be a plain PDF filename with no path separator, and **no two
roles may claim the same file**. A shared name is not cosmetic — the driver
attaches by name, so the second application would upload the first one's resume.

### What it will not do

Fall back to a different document. Press a button whose label it does not
recognise. Submit with an unverified field. Each of those is a way to turn "the
run failed" into "an application went out saying something nobody checked", and
that trade is never worth making.

## The driver contract

Nothing here drives a browser. The user named two candidates — Claude in Chrome
and ChatGPT Browser Use — and picked neither, and building against an unchosen
driver is how you end up with an adapter written against an imagined schema. What
is fixed is the interface, so any of them can be dropped in.

A driver:

1. **Reads** `sync/<slug>/apply-plans/<id>.json` and the matching entry in
   `sync/<slug>/apply-authorisations.json`.
2. **Verifies** the authorisation is current by recomputing the plan hash. If it
   does not match, it stops. A stale authorisation is not a stale cache — it is
   approval for content nobody has read.
3. **Fills** each field by `field_id` with its `value`, and each resolution
   marked `supplied` with the operator's answer. It composes nothing: every
   string it types came from a verified block, from USER.md, or from the operator.
4. **Attaches** `sync/<slug>/resumes/<id>.pdf` and, where one exists,
   `sync/<slug>/cover-letters/<id>.pdf`, for fields typed `attachment`.
5. **Stops at the review screen** when `requires_handover` is true, and hands
   over. Otherwise it may submit.
6. **Writes** its outcome to `sync/<slug>/apply-runs/<id>.json` — a pipeline
   artefact, regenerable, which the dashboard reads and never writes.

It must not write to `apply-answers.json`, `apply-authorisations.json` or
`apply-accounts.json`. Those are the operator's record and this server is their
only writer.

Two constraints on where a driver may be pointed, which are not this system's to
waive: **SEEK's and LinkedIn's terms prohibit automated applications.** Workforce
Australia and employers' own ATS boards are the targets that do not have that
problem, and they are also, not coincidentally, the ones where an application can
be completed end to end.

## Files, and who owns them

| Path | Owner | Regenerable |
|---|---|---|
| `sync/<slug>/apply-plans/<id>.json` | pipeline | yes |
| `sync/<slug>/apply-runs/<id>.json` | driver | yes |
| `sync/<slug>/apply-answers.json` | dashboard | **no** |
| `sync/<slug>/apply-authorisations.json` | dashboard | **no** |
| `sync/<slug>/apply-accounts.json` | dashboard | **no** |

The split is the one `contacts/` and `contact-state.json` already draw, for the
same reason: a plan is rebuilt whenever the form or an answer changes, and the
operator's decision to apply has to survive that without silently transferring to
content they never read.

## Autonomy

Built 8 August 2026, at the operator's direction. The argument above is unchanged
— an authorisation must be durable, specific and bound to the content it approved
— and none of that requires a person to be awake. What it requires is that the
record stays honest about *who* decided and about *what*.

```bash
npm run apply -- --profile danny --autopilot --dry-run   # what it would send
npm run apply -- --profile danny --autopilot             # send it
npm run apply -- --profile danny --heartbeat             # is the session alive?
npm run apply -- --profile danny --import-ledger <path>  # seed the duplicate record
```

`config/auto-apply-policy.json` holds the standing instruction. It ships
`enabled: false`, and every field in it can only ever *stop* an application:
there is no setting that causes one to be sent that would not otherwise have
been.

### A policy is held to a stricter rule than a person

The dashboard lets you resolve a gap by typing a one-off answer, or by deferring
a field to fill in yourself. **A policy may do neither.** Supplying an answer
would be this system composing a claim about somebody's experience; deferring one
hands the form to a person who is asleep. So the only plan a policy can act on is
one that needed nothing:

> If any question on the form has no answer, no policy sends it.

Measured on nine real SEEK forms, eight resolved completely. The strict rule
costs about one role in nine and buys the entire argument. It is enforced in
`policy.ts`, again in `honesty.ts`, and again at the endpoint — which refuses a
`policy` authorisation carrying any resolution other than a skip, so a
hand-rolled client cannot post its way around it.

Every authorisation a policy grants records `authorised_by: "policy"` and the
hash of the policy in force. A policy file edited twice since cannot retroactively
explain a decision it did not make, and a morning report can tell five automated
applications from five considered ones.

### Every unattended application had no cover letter, and nothing said so

Found 9 August 2026, by reading what an autopilot run actually sends rather than
what it decides.

`run-nightly.ps1` had no step that wrote cover letters. Its `claude -p` prompt
asks the skill for evaluations and resume bodies; `render-cover-letters` then ran
against a directory nothing had written to, and reported success, because a
profile with no generated letters is a legitimate state and looks identical to a
profile whose letters failed. The 70 letters on disk were all made by hand in
interactive sessions, months apart.

Downstream of that, `loadCoverLetter` returns `undefined` for a role with no
letter, and the driver reads `undefined` as *this role gets no letter* and
explicitly selects **"Don't include a cover letter"**. That branch is correct and
deliberate — SEEK carries the previous application's choice over, so leaving the
control alone would submit whatever it remembered. But it means the system was
telling employers, on the operator's behalf, that he had chosen not to write one.

It is the same failure shape `letter-text.ts` was extracted to fix on the
supervised path, one layer further back. There the letter existed and was not
passed. Here it was never written.

Two changes, and they are different kinds of fix:

- **`run-nightly.ps1` writes letters**, in a second `claude -p` after scoring. A
  separate invocation rather than a clause on the scoring prompt: scoring writes
  the evaluations everything else is keyed on, and a night where letters fail
  should still leave a scored queue and a working dashboard.
- **The autopilot refuses to send without one.** A candidate at or above
  `coverLetterThreshold` with no letter records `skipped_no_letter` and waits.
  Since `minScore` is 70 and the threshold is 60, *every* candidate is above it,
  so this is not a corner case — it is the gate. Measured on 9 August 2026: 513
  roles above the floor, 30 with a letter, **483 held back**.

The letter step is **capped and ordered by score**, for the reason `apply-plans`
is: 483 letters is not a night's work for one `claude -p`, and
`write-cover-letters` refuses a batch whole, so one tell in the six hundredth
letter would lose the other five hundred and ninety-nine. `-LetterBatch` defaults
to 25 — five nights of applications against a `dailyCap` of 5 — and the backlog
clears over successive nights, highest score first. Raise it for a deliberate
catch-up run.

The guard is in the autopilot only, not in the shared `--drive` path. Supervised,
a person can see the letter is missing; the argument for stopping hard is that
unattended nobody can.

`skipped_no_letter` is its own outcome and not folded into `skipped_honesty`,
because it is the only skip in the list that resolves by waiting. The letter is
written on the workstation, by the skill, and arrives on the next
`sync-pi.mjs push`. That row means *not yet*, where `skipped_honesty` means *not
by this system* and `skipped_no_form` means *not at all*.

The check runs with the local file reads, before the form is read, so a role
waiting on a letter costs no walk through anybody's apply wizard and consumes no
slice of `maxFormReadsPerRun`.

### There is no deterministic cover letter, and that is the finding

The obvious symmetry with `score.ts` is a code path that assembles a letter with
no model, so the Pi degrades rather than stops. It was designed and abandoned,
and the reason is worth recording because it looked right until the data was
read.

`outreach.ts` already establishes the safe construction: reproduce the
evaluation's talking points **verbatim**, and write only scaffolding that says
nothing about the operator. Applied to a letter that gives, from a real
deterministic evaluation:

```
The ad asks for Monitoring. Personal Project — Minishift, workforce management
SaaS (January 2026 – present) — took a university group project on solo after
the course ended and has continued building it as a side business for eight
months.
```

`evaluate.ts` builds a pitch as `role — strongest metric`, which is a resume
bullet, in the third person, with two spaced em dashes. It is exactly right for a
talking-points panel and for the resume it was written for. In a letter it reads
as a machine pasting a CV line under a heading, and the scaffolding around it
("The ad asks for Monitoring.") reads worse.

Making it prose means turning "took a university group project on solo" into "I
took", choosing a connective, and joining two facts into a sentence. That is
composing prose about somebody's experience, which is the single thing the
deterministic paths are built to be structurally incapable of — the property that
makes `score.ts` safe to leave running is that it *has no mechanism* for writing
a sentence, not that it is careful.

So the honest options were a bad letter or no letter, and no letter with a
recorded reason beats a bad letter sent to an employer. Without a model there is
no letter, the autopilot records `skipped_no_letter`, and the role waits for the
workstation.

### What the letter argues is a recorded choice, not a house habit

Until 9 August 2026 the structure of every letter came from one sentence in the
skill: *"Four paragraphs works: an opening that names the role and why it fits,
two built from the strongest talking points, and a close that states the real
gaps plainly."* Good default, wrong shape for a large part of the corpus — and
the corpus already knew it. 34 of one profile's 35 letters run to four paragraphs; 20
of the other's 36 run to five, because that person's strongest evidence is unpaid and student
work that needs a paragraph to place before it can be used at all. The shapes
were varying by feel, per letter, with nothing recorded.

`pipeline/src/letter-shapes.ts` makes them four named structures:

| `shape` | Paragraphs | For |
|---|---|---|
| `direct-match` | 4 | Paid work, same discipline, covers most of the ad. The default. |
| `transferable` | 5 | Paid work in a different industry, stack or function. |
| `early-career` | 4 | Coursework, unpaid or society work, or personal projects. Five until 16 October 2026, when the paid-work paragraph became a clause of the opening. |
| `gap-forward` | 4 | The ad names something plainly missing that the reader will notice at once. |

A shape defines **slots, not sentences**, and that is the whole safety argument.
CLAUDE.md calls a resume variant the riskiest artefact in the system because one
bad line ships to every role it is attached to. A shape is worse: it is shared
across both profiles, so a single candidate-facing sentence in that file would be
a claim about two different people, asserted on every letter either of them ever
sends. So each slot states what it argues, which evidence fills it, and what it
must not do — and the prose is still written per role from verified blocks.

Two of the slot definitions are doing real work rather than describing:

- **`early-career` carries guardrail 8 in its slots.** A brief that said "lead
  with your projects" is one rendering away from a `block:study-*` under an
  EXPERIENCE heading, which is fabrication even when every fact inside is true,
  and which `validate.ts` cannot catch because it cannot see headings. So the
  slot says it: coursework names its course, society work is named unpaid, and
  the sentence *"I built X for Y"* claims employment unless the letter has
  already said what X was.
- **`gap-forward` is a reordering, not a permission.** Every shape already ends
  by naming the gaps, because guardrail 4 requires it. This one moves that to the
  first paragraph so the evidence after it reads as an answer instead of an
  evasion. It licenses nothing extra, and its slot says so — including that the
  natural sentence for it, *"while I have not yet…, I am confident that…"*, is
  rejected by `ai-tells.ts`.

**Selecting a shape stays judgement.** A deterministic selector was designed and
abandoned: the obvious rule keys on the `block:work-*` / `block:study-*` /
`block:extracurricular-*` prefixes, and danny's blocks predate that convention —
123 bare ids against 3 `study` and 1 `extracurricular`. It would read almost no
early-career evidence anywhere in his profile and answer `direct-match` for all of
it, not by judging the roles but because the signal it reads is absent. Absence
passing a check that presence would fail, for the third time in this document.
Nothing needs it, either: the unattended writer is `claude -p`, which can weigh a
role against a profile. It chooses, and records the choice.

`write-cover-letters` refuses a missing shape, an unknown one, or a paragraph
count that does not match the slots. `validate` warns on the last two rather than
erroring, for the reason it warns about model tells: a shape is a label on an
argument, not a claim made to an employer, and this file's exit code stops a
night's applications.

The count is **the only mechanical check available**, and it is worth being exact
about what it buys: it catches a letter written to one shape and labelled
another, which is how the record goes stale. Nothing can verify that a paragraph
argues what its slot says.

All four shapes were written out as real letters and landed through
`write-cover-letters` before this was documented, which is how the `gap-forward`
collision with `structure-confident-that` was found. A shape whose guidance can
only be satisfied by prose the detector rejects is a defect in the shape.

### Reading as model-written is a defect, and it is checked mechanically

`pipeline/src/ai-tells.ts` is a fixed, readable list of the things that make a
letter announce its authorship: "I am writing to express my interest", stated
excitement or confidence, *delve*, *leverage*, *seamless*, *proven track record*,
sentence-initial *Furthermore*, "not only… but also", "it would be a privilege".

The cost of one of these is not that the letter is worse prose. It is that the
reader stops evaluating the application and concludes *he did not write this* —
and then applies that conclusion to the true parts as well. A model call bought
the tailoring; one adverb spends it.

Three callers, three different responses, and the split is the same one `scored_by`
draws:

| Caller | Response | Why |
|---|---|---|
| `write-cover-letters.ts` | **refuses the batch** | the door model-written prose comes in through, where rewriting a sentence costs seconds |
| `validate.ts` | **warns** | style is not a guardrail, and this file's exit code gates the autopilot |
| the skill | states the rules in step 5b | a gate the writer cannot see the reasoning for is a gate that gets worked around |

Warnings in `validate.ts` rather than errors is deliberate and load-bearing. A
wrong number is a false statement to an employer; a stray "furthermore" is
embarrassing. `pi-daily.sh` stops the whole run on a non-zero validate, and
letting one adverb in one letter stop a night's applications would be a
misreading of what that exit code is for.

**Nothing rewrites anything.** A pass that edited generated prose to sound more
human would be precisely the sentence-writing mechanism the deterministic paths
are built to lack, bolted on at the last step, running after every guardrail
check had passed. A regex turning "leveraged" into "used" is harmless; the same
pass reflowing a sentence is where a metric moves.

Calibrated before it was switched on, against the 35 `danny` letters on disk and
both profiles' `USER.md`: one hit (`leverage`), no false positives on verified
block text. "Streamline", "optimise" and "scalable" were considered and left out
because they appear in verified blocks describing what the work was, and a rule
that fires on the Source of Truth is a rule somebody switches off rather than
obeys. Spaced em dashes are reported but never block, because `evaluate.ts` mints
them structurally.

### Two budgets, and the second one is what actually binds

`dailyCap` counts applications sent — read from the submission ledger rather than
from the run, so a run that crashed after three cannot let the next one send five
more.

`maxFormReadsPerRun` counts forms *read*, and it was added after a dry run made
the problem obvious. A role skipped for a local reason costs nothing; a role
skipped because its form turned out to have an unanswerable question costs a full
walk through somebody's apply wizard and consumes no daily slot. With 513 roles
above the score floor and a cap of five, the first version read forms for over
ten minutes without printing a line and would have kept going for hours. That is
a far larger footprint than the five applications it was asked to send.

### The submission ledger

`sync/<slug>/submission-ledger.json`. Keyed on the normalised employer and role,
**not** on the ad id — CLAUDE.md is explicit that a re-scrape mints a new id, so
every other signal in the system sees a reposted role as a new one. Supervised
that gap was covered by a person reading a markdown file; unattended it is a loop
that applies to the same employer every time the ad reappears, and a duplicate
application is visible to the employer in a way a failed run is not.

It was seeded from the hand-kept record at
`<your-vault>/Applications/seeker-submissions.md` — 38 applications, with the
`NOT submitted` section deliberately excluded, because importing those as sent
would permanently suppress applications that were never made.

Append-only, merged by a stable content-derived id, and held back by
`sync-pi.mjs` exactly like an operator-owned file. Overwriting one host's copy
with another's does not lose a file; it re-applies to an employer.

A supervised `--drive` goes through the same shared-ledger step as the
autopilot: with `SEEKER_LEDGER_SYNC` on it pulls the server's record before
driving and pushes each entry as it is written, and it refuses to drive a role
the ledger already holds inside the cooldown unless `--despite-ledger` is
passed. Until 26 September 2026 it did neither, which is how two applications
sent by hand from the workstation on 12 August existed on one host's ledger
and not the other's. `npm run drift-report` (and `node scripts/drift-pi.mjs`
from the workstation) says when the two hosts' ledgers, profiles or apply
limits disagree; it reports and changes nothing.

### Pacing is randomised, not merely slow

A fixed interval is a signature. Five applications spaced at exactly 180 seconds
is a pattern no person produces and it is visible in a request log without any
analysis at all. So the gaps between applications, between fields, and after each
screen load are all drawn uniformly from ranges in the policy, and the systemd
timer adds an hour of jitter to the start so no two days look alike either.

`Math.random` is correct here and a seeded generator would be wrong: the property
being bought is that two nights do not share a timing pattern.

### The apply step runs through the day, not once

The morning run (`seeker-skill-apply.timer`, 10:15) scores, writes, renders
and applies once. `seeker-apply-cycle.timer` then runs
`scripts/pi-apply-cycle.sh` at 13:00, 16:00, 19:00 and 22:00, with ten
minutes of jitter. It is the cheap half of the morning: liveness, the letters
the autopilot is waiting for (`score:ai --letters-only`), a heartbeat, a
sign-in by emailed code only if the heartbeat failed, and the autopilot. It
neither scores nor renders, so an ad posted after the morning run is scored
the next morning and applied for by the first cycle after that.

> **Superseded, and not in the cycle.** The next two paragraphs describe the
> 8 October work, which reached local main only on 29 October 2026. By then
> `--prepare` had replaced the cycle's letters (21 October), and the autopilot
> sends only documents written from the role's current research, so a
> rewritten document would never be sent. The merge left the step out of
> `pi-apply-cycle.sh`; `score:ai --rewrite-failing` remains for a person to run.

Since 8 October 2026 a cycle can also run `score:ai --rewrite-failing --limit
10` before the letters, and since 21 October it does so only when
`SEEKER_REWRITE_FAILING=1` is set. The autopilot skips a role whose resume or letter fails
a rule the landing doors enforce (`skipped_quality`), and nothing on the Pi ever
wrote such a document again: on 7 and 8 October every run held 27 to 31 roles
this way, thirteen of them letters that claimed a quality "through what the work
required" and five resumes over a page. The rewrite discards the old document
whole and lands the new one through the same doors, so it can relax no rule;
`SEEKER_REWRITE_FAILING_LIMIT` sets the per-cycle count.

It is off by default because of what it would spend. Its work list is every
unsent role whose document fails any door rule, not only the ones the last run
skipped, and that includes the letters written before the 16 October rules,
which the autopilot no longer holds at send (`atSend`). On the Pi that is a
backlog of more than 700 letters, so on by default it would be about forty
rewrites a day on the writer model until the backlog cleared, each taking time
from the cycle's two hours before the autopilot. Danny chose to keep it off on
21 October 2026; turning it on is a deliberate cost decision.

Repeating the autopilot is safe because of three things it already does: it
takes a lock and exits 4 if another run holds it; `dailyCap` is counted from
the ledger, so four cycles share one day's budget rather than each getting
one; and a form read once is not read again for fourteen days. A cycle that
worked around any of those would be four chances a day to send twice.

Each cycle records itself in `sync/run-status.json` with `--label "apply
cycle"`, under its own key beside the nightly's rather than over it. Until 26
September 2026 it wrote nothing, so a cycle that found the session dead, hit
the lock, crashed, or considered four roles and sent none left the morning's
sentence on the Today strip. `/api/night` now reads the newest run of either
kind for what happened last and keeps the nightly as `full_run` for the
counts only a full run measures; `blocked_on_questions` lists the form
questions the autopilot refused, grouped by wording, and `npm run refusals`
sorts every refusal on disk by whose job it is.

### An empty plan is a failed read, and it used to pass everything

The worst bug found while building this, and it was found by probing three real
forms rather than by reasoning about the code.

A graduate Business Analyst role, fitness 97, was recorded by a dry run
as ready to send. Probing its form directly:

```
probe 93681261: 1 step(s), 0 field(s), stopped because no control labelled Continue or Next
  step 0 heading="This job is no longer advertised"
```

The ad had closed since it was scraped. SEEK redirects `/job/<id>/apply` to the
job page, which carries no form at all. The reader returned zero fields, the plan
built from it had zero fields — and **a plan with zero fields satisfies every
completeness check vacuously**. `assertAnswerable` looks for a field without a
value and finds none, because there are none. The strictest rule in this document
— "if any question has no answer, no policy sends it" — is silent on a form with
no questions.

Live, that would have driven to the apply page having planned nothing. And
"nothing planned" is not "nothing submitted": SEEK carries screening answers over
from the previous application, which is the whole reason the driver sets every
field explicitly. It would have sent somebody else's answers.

Three lines of defence now, at three levels, because a vacuous pass is the one
failure shape where every downstream check agrees with it:

1. `plan.ts` will not build a plan from a SEEK read with no answerable control,
   and names the closed-ad case explicitly.
2. `honesty.ts` refuses an empty plan with code `empty_plan`.
3. `seek-driver.ts` refuses to submit when nothing was planned.

The general lesson is worth more than the fix: **every check here asks whether
something is wrong with the data, and none of them asked whether there was any
data.** Absence passes tests that presence would fail.

### A form read that times out ends the run

Each role gets six minutes. Playwright's own timeouts cover a navigation and a
selector wait; nothing covered the whole of reading a six-screen wizard, and an
unattended run has nobody to notice it has been on the same form for an hour.

Hitting that ceiling **stops the run** rather than skipping the role, and the
reason is what the first dry run to hit it did next. `Dematic Pty Ltd` exceeded
six minutes; the deadline stopped *waiting*, but it cannot stop the work — the
abandoned page was still open and still attached to the shared browser context.
Every one of the next six roles then failed with
`browserContext.newPage: Target crashed`, reported as *"The SEEK apply flow could
not be read. The session may have expired"*. Six healthy roles recorded as
unreadable, with a message blaming the wrong thing.

Continuing past a timeout means reading every later form through a browser in an
unknown state, and a plan read from a half-broken browser is precisely the
incomplete read that presents as a clean pass. Better to end the run having done
four applications than to do five where the fifth was read through a crashed tab.

### What it still cannot do

- **It cannot fix an expired session by itself, unless told to.** `captureSession`
  needs a person at a browser. `--heartbeat` runs first in the daily script and
  aborts the whole run with exit 2 when the session is gone, because "nothing to
  apply to today" and "signed out four days ago" otherwise produce the same quiet
  morning.

  Since 17 August 2026 `--seek-login --auto-code` can renew a session with nobody
  present: SEEK's login is passwordless, so it types the address from USER.md and
  reads the six-digit code out of the mailbox step 9 already reads. It is opt-in
  per invocation and is **not** wired into the daily script, because turning it on
  is the decision that lets an unattended host keep applying indefinitely — see
  `pipeline/src/apply/seek-otp.ts` for what that changes. The code it accepts must
  have arrived after it asked; a code already sitting in the mailbox is never used.
- **It cannot write its own cover letter.** There is no deterministic letter and
  the section above says why. A night with no model produces no letters, and the
  roles above the threshold wait rather than going out without one.
- **It cannot answer a seniority question.** Nothing in `match.ts` does, so those
  forms land on `no_matching_answer` and are refused. `honesty.ts` re-checks the
  submitted values as a sentinel, so a future match rule cannot quietly turn
  honest applications into overstated ones.
- **It only drives SEEK.** Greenhouse publishes its form and is the obvious next
  driver; the policy's `boards` list is what gates that, and a board absent from
  it is never auto-authorised even when a driver exists.

### Aimed at the roles that reply (8 October 2026)

Every application the `danny` profile had sent by 7 October 2026 was matched
against what employers wrote back (a private outcomes report,
and the Pi's `email-signals.json` and `outcome-lessons.json` on 8 October). Of
126 applications with a known outcome, 9 got past a first screen, and every
one of them was a graduate, junior, trainee, cadet or entry-level role, or an
ad placed by a recruitment agency. Senior, staff and lead titles went 0 of 9.
Ads stating three or more years of experience went 0 of 9. SEEK's own
rejection feedback named the years-of-experience question on 29 of the 33
rejections that carried one, and the salary question on 12. The fitness score
did not predict a reply (75+: 3 of 37; below 55: 3 of 60): the scorer judges
whether the record can do the work, and the first screen judges years, level
and eligibility.

> **Superseded in part on 18 October 2026.** Smarter applications set the
> floor to `max(minScore, tailorThreshold)`, 60 on the Pi, for fewer and
> better applications. When this work reached local main on 29 October the
> merge kept main's committed `config/`, so the `minScore` and
> `tailorThreshold` of 25 below were not carried. The other fields in the table
> are live on the Pi. Read the host's own files for the values in force.

So the committed policy for that profile read, on 8 October:

| Field | Value | Why |
|---|---|---|
| `minScore` | 25 | The floor for an early-career role. Score is a weak signal and level is the strong one, so an early-career ad is worth a slot well below the old 70. |
| `minScoreOtherLevels` | 65 | A role marked neither junior nor senior is sent only when the evidence is strong. It can only raise the bar. |
| `preferEarlyCareer` | true | Early-career roles spend the day's slots and form reads first. Ordering only. |
| `maxYearsGateBeyondRecord` | 2 | Holds ads stating 3+ years (0 of 15 progressed) and still sends 2-year ads (one interview came from one). |
| `holdAdsWithInstructions` | true | One employer rejected the autopilot's form fill for "not following the application instructions". |
| `requireReview` | true | Danny's own request of 7 October: nothing goes without a person having read it. |

`tailorThreshold` in `config/seeker.json` is 25 for the same reason it was 60:
it has to sit at or below `minScore`. A role the policy may send needs a
tailored resume on disk, and a role under the tailoring threshold has none
unless somebody attaches a variant by hand, so a floor of 25 over a threshold
of 60 would have made every early-career role between 25 and 59 unsendable.
`coverLetterThreshold` stays at 60, which means an early-career role between 25
and 59 goes without a letter; lowering it to 25 would make every send carry a
letter at the cost of writing one for each, and that is Danny's call.

Every value here was also the live setting on the Pi when this was written
(`GET /api/settings/policy?profile=danny`, `effectiveDailyCap` 40 there, 5 in
this file). Setting them from a conversation is `PUT /api/settings/policy?profile=danny`
with a personal access token and the body
`{"minScore":25,"minScoreOtherLevels":65,"preferEarlyCareer":true,"maxYearsGateBeyondRecord":2,"holdAdsWithInstructions":true}`;
`enabled` and the consent record are not fields on that route and must not be.

### The review queue is the throughput, so it is listed in the autopilot's order

With `requireReview` on, the Pi's runs of 7 and 8 October 2026 each reached 160
to 216 roles that had cleared every other check and skipped them as
`skipped_unreviewed`; eleven roles had been reviewed, the cap was 40, and 0 to 2
were sent. The number of applications is now the number of documents a person
reads, so the reading has to go where the autopilot will go next.

```bash
npm run review-docs -- --profile danny --queue 10          # the next ten, in the run's order
npm run review-docs -- --profile danny --queue 10 --show   # with their resume and letter
npm run review-docs -- --profile danny --approve <id> --note "what was checked"
```

`--queue` reads the last autopilot run report under `apply-runs/` and lists the
roles it skipped as unreviewed, in the order it reached them: early-career first
under `preferEarlyCareer`, then by score. It rebuilds none of the gates, because
the run already applied every one that comes before the review, and a second
copy of them would drift. A role approved since the run leaves the queue as
soon as its current documents match the review. The run report itself now
carries a note naming the count and this command, so a log that says "sent 2"
under a cap of 40 also says why.

Follow-ups are part of the nightly now too: step 9f (`npm run followups`)
drafts a reply to every employer message that asks for something and a chase
for every named reply gone quiet, into `sync/<slug>/followups.md`, and sends
none of them. `docs/email-signals.md` has the rules.

## Known limits

- **One provider.** Greenhouse. Three of the four ATS adapters publish no form,
  and no amount of work here changes that.
- **53%, not 100%.** About three or four questions per form need the operator or
  the model call that is not built yet.
- **Skills questions are not answered.** "Do you have strong proficiency in at
  least one modern scripting language?" is answerable from USER.md — the
  `profile-index` and `lexicon` modules the deterministic scorer uses already
  read the blocks that would answer it — and it is not wired up. It falls into
  *nothing on file covers this question*, which is the safe direction, and
  `docs/browser-automation.md` states the rule any implementation must follow:
  answer against USER.md, not against the ad. If Django is not in a block, the
  answer is No, whatever it costs.
- **Unattended runs are SEEK only, and SEEK's terms prohibit them.** Recorded
  here rather than glossed: the operator was told, directed it anyway, and it is
  their account. The volume cap is the part worth choosing deliberately — eight
  applications is a footnote and three hundred a month is the whole channel.
- **The daily cap is not a targeting strategy.** Five a day at a score floor of
  70 is a dial, not a plan. What decides whether this finds a job is the score
  floor and the freshness window, and both are guesses until there are outcomes
  to calibrate against.
