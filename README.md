# Seeker — Guarded AI Job-Search Pipeline

> **Clean Public Showcase.** This repository is a sanitised, single-commit snapshot of **Seeker** with all personal records, credentials, and private host details removed. Fictional placeholder data is used in tests and fixtures. Live sign-in portal: [seeker.campsitestudios.net](https://seeker.campsitestudios.net).

## Summary & Architecture

Seeker is a full-stack, autonomous job-search pipeline designed to turn raw job ads into verified, ATS-safe tailored resumes and cover letters **without letting a language model hallucinate**.

### How the pipeline is designed
- **Deterministic code handles everything mechanical:** multi-board ingestion (Playwright DOM scrapers, REST APIs, and employer ATS JSON feeds), title pre-filtering, cross-board deduplication, ATS-safe PDF rendering, contact verification, and structural validation.
- **Language models only handle judgement:** scoring ad fit against a verified career record (`USER.md`), researching employers, and drafting tailored wording.
- **Hard anti-hallucination guardrails ("doors with no bypass"):**
  - Every generated evaluation, resume, and cover letter passes through deterministic validation doors before landing on disk.
  - **Verbatim number checking:** any figure not present in the verified Source of Truth is rejected automatically.
  - **Audit trail:** every claim and talking point cites a stable `source_of_truth_blocks` ID.
  - **Coursework vs employment separation:** university projects and unpaid volunteering are mechanically blocked from rendering under an `EXPERIENCE` heading (Guardrail 8).
- **Multi-provider AI routing:** routes each judgement step cleanly across **Google Antigravity CLI (Gemini)**, **Claude Code / MCP (20 tools)**, an **API key**, a **local model router** (restricted to selecting pre-recorded sentences), or a **zero-model deterministic fallback**. Every artefact records which instrument produced it (`scored_by`, `written_by`).
- **Scale & engineering:** TypeScript monorepo (`pipeline/`, `server/`, `dashboard/`, `mcp/`) running in Docker on a Raspberry Pi, backed by **281+ automated test files** and strict per-account profile ownership enforcement.

---

*Detailed technical documentation and setup instructions follow below.*

---

# Seeker — Job Intelligence Dashboard

An autonomous job-search pipeline. For each **profile** it scrapes SEEK and Jora,
scores every role against that person's verified experience (the "Source of
Truth"), writes a structured evaluation JSON, and generates a tailored
ATS-friendly PDF resume. A React dashboard renders those outputs as a low-stress
table with interview-prep talking points and persistent status tracking.

## Profiles

One codebase, several job searches. A profile is a directory under `profiles/`
holding a `USER.md` (Source of Truth) and a `search.json` (which boards to scrape
and how to pre-filter). Its outputs live in `sync/<slug>/`, so two searches never
share a raw ad, a queue, or a resume filename.

| Slug | Whose | Discipline | Boards |
|---|---|---|---|
| `danny` | the operator | software engineering | SEEK + Jora |

Every command takes `--profile <slug>`, defaulting to `danny`. The dashboard has
a profile switcher in the header.

## How the pipeline is split

Only one step needs a language model. Everything else is code.

| # | Step | Runs on | Reads | Writes |
|---|------|---------|-------|--------|
| 1a | Scrape SEEK | Playwright (DOM) | seek.com.au | `sync/<slug>/raw/<id>.json` |
| 1b | Scrape Jora | Playwright (DOM) | au.jora.com | `sync/<slug>/raw/<id>.json` |
| 1c | Scrape Workforce Australia | `pipeline/src/workforce.ts` (REST API) | workforceaustralia.gov.au | `sync/<slug>/raw/<id>.json` |
| 1d | Ingest employer ATS boards | `pipeline/src/employers.ts` (ATS JSON) | `profiles/<slug>/employers.json` | `sync/<slug>/raw/<id>.json` |
| 2 | Relevance pre-filter | `pipeline/src/prefilter.ts` (title rules) | `sync/<slug>/raw/` | `sync/<slug>/queue.json` |
| 2b | Mark duplicate listings | `pipeline/src/dedupe.ts` | `sync/<slug>/raw/` | `queue.json` `duplicates` |
| 3 | **Score + tailor** | **Claude Code (`seek-intelligence` skill)** | `profiles/<slug>/USER.md`, queue | `sync/<slug>/jobs/<id>.json`, `.../resumes/<id>.txt` |
| 3-alt | Score + tailor, no model | `pipeline/src/score.ts` (deterministic) | same | the same two artefacts |
| 3b | **Write cover letters** | **Claude**, landed by `write-cover-letters.ts` | `USER.md`, evaluations | `.../cover-letters/<id>.json` |
| 4a | Render resume PDF | `pipeline/src/render-resume.ts` | `.../resumes/*.txt` | `.../resumes/<id>.pdf` |
| 4b | Render letter PDF | `pipeline/src/render-cover-letter.ts` (pdflatex) | `.../cover-letters/*.json` + edits | `.../cover-letters/<id>.pdf` |
| 5 | Verify guardrails | `pipeline/src/validate.ts` | everything above | exit code |
| 6 | Find contacts | `pipeline/src/contacts.ts` (DNS + ad parsing) | `sync/<slug>/raw/`, correspondence | `sync/<slug>/contacts/<id>.json` |
| 7 | Plan the application form | `pipeline/src/apply.ts` (ATS form JSON + answer table) | `USER.md`, `sync/<slug>/raw/` | `sync/<slug>/apply-plans/<id>.json` |

Why this way: browser automation driven by a model is slow, costs tokens per page,
and fails unreproducibly — a model never needs to *read* a job board, only to read
the text off one. Rendering is mechanical, so keeping it in code makes the ATS
constraints structural rather than a prompt instruction that can be forgotten. And
because scraped ads land on disk before Claude runs, a failed scoring pass loses
nothing — re-run and it picks up where it stopped.

### Intake without a model, and mostly without a browser

The four intake steps share the tiers in `pipeline/src/extract/`, tried in order
of how much of the work the publisher already did — which is also the order of how
long each survives a redesign. See [docs/vision-free-scraping.md](docs/vision-free-scraping.md)
for what each board actually publishes and how that was established.

| Tier | What it reads | Needs a browser | Used by |
|---|---|---|---|
| `ats-api` | the ATS's public board JSON | no | employer boards (1d) |
| `json-ld` | `schema.org/JobPosting` in the page | no | employer sites, fallback for 1a/1b |
| `dom` | the rendered page text | yes | SEEK, Jora |

Workforce Australia sits outside that table because it has something better: its
Angular client is fed by a plain REST API on the same origin, so step 1c is a few
JSON requests. That replaced a headless-browser scraper which fetched a detail
page per ad. On the 49 ads both versions have seen, the ids are identical, so
nothing was re-filed or scored twice.

Steps 1a and 1b keep a fallback chain under their selectors, because the way a
DOM scraper breaks is invisible: every ad returns an empty body, each is skipped
with a warning, and the run reports success with an empty queue. When a lower tier
answers, the log says which one.

Step 2 is a regex over the ad's title, not a model. It used to call a local
`hermes3:8b` through Ollama, and that never paid for itself: the model rejected
roles on employer industry no matter how the prompt was worded, so a title
allowlist was added to override it, and on the last run it rejected 0 of 122 ads
because Ollama was not running and every call failed open. A rule the operator can
read and tune in `search.json` does the same job without a second inference stack.
It **fails open**: an ad that cannot be read is queued rather than dropped, and
every rejection is recorded in `queue.json` with its reason.

### Running the whole thing without a language model

Step 3 was the only step that needed one. `npm run score` is a second
implementation of it that needs none, so the pipeline degrades instead of
stopping on a machine with no model — scrape, pre-filter, score, tailor, render
and validate all run offline.

```bash
npm run score -- --profile danny              # no model at all
npm run score -- --profile danny --semantic   # + a 45 MB local embedding model
npm run score -- --profile danny --benchmark  # measure it against the skill
```

It is bound by the same guardrails, structurally: every sentence it emits is
quoted from the ad, quoted from a verified block, or fixed scaffolding that says
nothing about the candidate. There is no fourth category, so it has no mechanism
for fabricating one. On a 25-ad trial it produced 18 evaluations and 5 resume
bodies that passed `validate` with 0 errors and 0 warnings.

Calibrated against the 355 evaluations the skill had already written, it agrees
with the skill's shortlist decision with **100% recall on the software profile
and 78% on the creative one**, at 31–35% precision — it shortlists about three
ads for every one the skill did, which is the error the pipeline already prefers
to make. Every evaluation records `scored_by` so the two are never confused.

The skill is still better and still the default. See
[docs/deterministic-scoring.md](docs/deterministic-scoring.md) for the full
calibration, including a measured negative result for the embedding tier.

### Follow-ups and the review queue

Two steps added on 8 October 2026 after reading what employers had written
back. `npm run followups -- --profile <slug>` (step 9f, run by the nightly after
the mailbox) drafts a reply to every employer message that asks for something
and a chase for every named reply gone quiet, into `sync/<slug>/followups.md`;
nothing sends them, and every sentence about the person is the Operator
Profile's sign-off. `npm run review-docs -- --profile <slug> --queue 10` lists
the roles the last autopilot run would have sent had a person read their
documents, in the run's own order, because with `requireReview` on that reading
is what decides how many applications go. `docs/email-signals.md` and
`docs/auto-apply.md` have the details.

### The tailoring threshold

Every ad is scored. Only ads at or above `tailorThreshold` in `config/seeker.json`
(60) get a bespoke resume and a cover letter written for them. On the first full
run of one profile, 111 of 127 resumes were for roles nobody would apply for — that was
the single largest waste in the pipeline.

Below the threshold the operator attaches a **resume variant** instead: a
pre-written body under `profiles/<slug>/resume-variants/<name>.txt`, authored once
from the same Source of Truth and validated by the same rules. Attaching one in
the dashboard copies it to `sync/<slug>/resumes/<id>.txt`, re-renders the PDF, and
records the variant name in `job-meta.json`. It is a snapshot, not a link — fixing
a variant does not reach roles it is already attached to, so re-attach to refresh.

`write-evaluations.ts` and `write-cover-letters.ts` both refuse a batch that
breaks the threshold in either direction: a shortlisted role with no resume is one
you cannot apply for, and a sub-threshold role with one is tokens already spent.

## Layout

```
seeker/
├── CLAUDE.md                  # guardrails, auto-loaded every session
├── .claude/
│   ├── settings.json          # permission allowlist for unattended runs
│   └── skills/seek-intelligence/SKILL.md
├── config/seeker.json         # thresholds + contact-discovery settings
├── profiles/
│   └── <slug>/{USER.md, search.json, resume-variants/*.txt}
├── schema/job.schema.json     # data-handoff contract (pipeline <-> dashboard)
├── pipeline/                  # the deterministic steps
│   └── src/{scrape,jora,prefilter,render-resume,render-cover-letter,validate,
│            audit,pdf,latex,cover-letter,config,sot,profile,types,paths,
│            contacts,contact-sources,contact-verify,contact-provider}.ts
├── scripts/run-nightly.ps1    # orchestrator for Task Scheduler
├── server/                    # Node/Express backend that reads the sync dir
├── dashboard/                 # Vite + React + TS + Tailwind frontend
└── sync/<slug>/               # handoff directory, one per profile
    ├── raw/<id>.json          # scraped ads awaiting evaluation
    ├── queue.json             # pre-filter verdicts
    ├── jobs/<id>.json         # evaluations
    ├── resumes/<id>.{txt,pdf}
    ├── cover-letters/<id>.{json,pdf}
    ├── contacts/<id>.json     # discovery reports, regenerable
    ├── apply-plans/<id>.json  # application fill plans, regenerable
    ├── apply-answers.json     # answers USER.md withholds — dashboard-owned
    ├── apply-authorisations.json  # which applications you approved — dashboard-owned
    ├── apply-accounts.json    # ATS logins (never a password) — dashboard-owned
    ├── status-overrides.json  # owned by the dashboard
    ├── correspondence.json    # owned by the dashboard
    ├── actions.json           # owned by the dashboard
    ├── job-meta.json          # owned by the dashboard
    ├── cover-letter-edits.json # owned by the dashboard
    └── contact-state.json     # owned by the dashboard
```

## Prerequisites

- Node 18+ (built and tested on Node 24)
- Claude Code on `PATH` — the pipeline runs on your Claude subscription via
  `claude -p`, so **no `ANTHROPIC_API_KEY` is needed** and there is no per-ad cost
- A LaTeX distribution providing `pdflatex` on `PATH` (MiKTeX or TeX Live), for
  cover letters only. Without it `render-cover-letters` reports the failure and
  exits 1; nothing else in the pipeline needs it.
- Each profile's real details filled into the bracketed placeholders in its
  `USER.md`. **Until they are filled, the affected blocks are UNAVAILABLE and
  cannot be cited** — the validator enforces this, so a real run fails loudly
  rather than shipping a resume built on placeholders. Check current state with:

  ```bash
  cd pipeline && npm run validate -- --profile <slug>
  ```

## Setup

```bash
cd pipeline  && npm install     # also downloads the Chromium build for scraping
cd ../server && npm install
cd ../dashboard && npm install
```

### Create the first account

Since 19 August 2026 the dashboard has a login. With no accounts configured the
server serves a first-run page and refuses every data endpoint — it does not fall
back to open access, because an install with no user file looks the same whether
it is fresh or whether a bind mount failed to attach, and one of those is a disk
full of somebody's employment history.

```bash
cd server && npm run user -- add --username danny --name "Sam Example" --profile danny
```

Or open the dashboard and use the **first-run code** printed to the server log at
startup. The code changes every restart; it exists so that a bootstrap page on a
LAN does not hand the install to whoever reaches it first.

Then set a service token in `.env` at the repository root, so the pipeline
container can still record authorisations:

```bash
echo "SEEKER_SERVICE_TOKEN=$(openssl rand -hex 32)" >> .env
```

Without it the autopilot's authorisation POST is refused and nothing is sent —
the correct failure, and the app says which state it is in at startup. See
[.env.example](.env.example).

## Running it for more than one person

Each account sees only the profiles listed against it. Being an administrator
means being able to manage accounts; it does **not** grant anybody else's profile.

```bash
cd pipeline && npm run profile-new -- --slug friend --name "Pat Example" --discipline "content and marketing"
cd ../server && npm run user -- add --username friend --name "Pat Example" --profile friend
```

The dashboard does both from **Setup → Accounts**. A password an administrator
sets must be replaced before anything else loads, and removing an account never
deletes the profile files.

New people get a computed setup guide at `#/setup` that says, in order, what still
has to be written before Seeker can generate anything for them. It is built from
`readiness.ts` and has no checkboxes: a step is done when the profile says it is.

[docs/multi-user.md](docs/multi-user.md) records the design, including what a
deploy must never carry between hosts.

## Using your own Claude subscription

Scoring and cover letters are the only steps that need judgement. Rather than an
API key, each person can point their own Claude Code or Claude Desktop at
`mcp/seeker-mcp.mjs` — one file, no dependencies, downloaded from the Setup page
with the configuration pre-filled.

The model never writes to disk. It posts a batch, and the server hands that batch
to the same `write-evaluations.ts` and `write-cover-letters.ts` a person runs by
hand — which check the thresholds, check every number against `USER.md`, check
guardrail 8 placement, and refuse anything on the AI-tells list. A refusal comes
back verbatim and nothing is repaired.

[docs/mcp.md](docs/mcp.md) has the details.

## Running it

### The whole pipeline

```powershell
.\scripts\run-nightly.ps1
```

Logs to `sync/logs/run-<timestamp>.log`. Register it with Task Scheduler for
weekdays at 08:00 — the command is in the header comment of the script.

### One step at a time

```bash
cd pipeline
npm run scrape    -- --profile danny   # SEEK; SCRAPE_MAX_PAGES, SCRAPE_DELAY_MS,
                                       #       SEEK_CLASSIFICATION, SEEK_LOCATION
npm run jora      -- --profile danny   # Jora; JORA_QUERY, JORA_LOCATION; no-ops when
                                       #       disabled in search.json. See the
                                       #       robots.txt caveat before widening use.
npm run workforce -- --profile danny   # Workforce Australia REST API; no browser.
                                       #       WORKFORCE_OCCUPATION_CODES,
                                       #       WORKFORCE_LOCATION_FILTER, --dry-run
npm run employers -- --profile danny   # employers' own ATS boards; no browser.
                                       #       --dry-run to see what it would write
npm run employers -- --discover canva.com   # find a company's board. Prints an entry
                                       #       to paste; never writes employers.json
npm run prefilter -- --profile danny   # title rules from search.json; offline, no model
npm run score     -- --profile danny   # step 3 with no model; --semantic, --dry-run,
                                       #       --benchmark, --rescore
npm run dedupe    -- --profile danny   # mark reposts in queue.json; offline, no model
npm run render    -- --profile danny   # RESUME_TEMPLATE; add a job id for just one
npm run render-cover-letters -- --profile danny   # LETTER_TEMPLATE; needs pdflatex
npm run validate  -- --profile danny   # exit 1 on any guardrail violation
npm run audit     -- --profile danny   # structural check of sync/; --all for every profile
npm run contacts  -- --profile danny <id>   # find who to follow up with; --all for every role
npm run contacts  -- --verify jane@acme.com.au   # just re-check one address
npm run apply     -- --profile danny <id>   # read the application form, build a fill plan
npm run apply     -- --profile danny --answers     # what USER.md answers, as JSON
npm run apply     -- --profile danny --benchmark   # measure the deterministic fill rate
```

Two batch writers land model output without making any judgement about it. Both
carry the ad's own fields across so they cannot drift, and both refuse a batch
whose shape or score is out of contract:

```bash
npm run write-evaluations   -- --profile danny batch.json  # [{ job, resume? }]
npm run write-cover-letters -- --profile danny letters.json # [CoverLetterRecord]
```

Omit `--profile` and it uses `danny`.

SEEK files each role under exactly one classification, so a search spanning
disciplines needs one pass per classification. List the extras in `search.json`:

```json
"seek": {
  "classification": "marketing-communications",
  "extraClassifications": ["advertising-arts-media", "design-architecture"],
  "location": "All-Sydney-NSW"
}
```

Each extra is a separate sweep of the same location; cross-listed roles are
collapsed by URL before any ad body is fetched. `SEEK_CLASSIFICATION` still
overrides the whole set with one slug, which is the quick way to probe whether a
new slug returns anything — a slug SEEK does not recognise logs a warning and
yields nothing rather than failing, so check it before adding it to a profile.

### The scoring step interactively

```bash
claude
> /seek-intelligence
```

Useful when you want to watch the reasoning, re-score a single role, or debug a
score you disagree with.

## Guardrails

`CLAUDE.md` states the rules; `pipeline/src/validate.ts` enforces the ones a
machine can check:

- every `source_of_truth_blocks` id exists in the profile's `USER.md` and has no
  unfilled placeholders
- every `talking_points[*].evidence_block_id` exists, is available, and also
  appears in `source_of_truth_blocks` — an unbroken audit trail
- `talking_points` has exactly three entries; `fitness_score` is an integer 0-100
- `resume_path` matches the job id
- **every number in a generated resume appears verbatim in the profile's `USER.md`** —
  the mechanical form of "numbers are sacred", and what stops an invented metric
  reaching a PDF
- the same number check over every **resume variant** and every generated **cover
  letter**, and every block a letter cites resolves and is available
- a role at or above the tailoring threshold that has no resume body at all — below
  it, a missing resume is the intended state and is not reported

Text the *operator* typed over a cover letter is checked too, but only ever as a
warning. The guardrails bind what Seeker generates; a person writing their own
letter may say things this repo cannot verify. Skipping the check entirely would
be worse, because "0 errors" would quietly mean "0 errors in the half I looked at".

Run `npm run validate -- --profile <slug> --allow-placeholders` to demote the placeholder check to
a warning. That is for the seed data only; never use it on real output.

## Resume layout

`pipeline/src/pdf.ts` is a dependency-free PDF writer. It takes the plain-text
resume body the scoring step wrote and infers the document from the conventions
that step follows: first three lines are the name, target title and contact; an
all-caps line is a section heading; the first line of a group inside a section is
a role, with a trailing `(...)` containing a year or "present" set as a right-
aligned date range; `- ` starts a bullet. Those conventions are documented in the
skill as contract — deviating from them does not fail a run, it silently renders
as flat body copy.

Structure is inferred rather than handed over as JSON on purpose: the layout can
be rewritten without re-scoring a single role, because every existing `.txt`
re-renders under the new design unchanged.

| Template | For |
|---|---|
| `classic` (default) | one page of a normal resume, 10pt body on a 56pt margin |
| `compact` | the same design at tighter metrics, when a resume runs a few lines over |

```bash
RESUME_TEMPLATE=compact npm run render -- --profile danny <job-id>
```

An unknown name exits 1 rather than falling back, so a typo cannot quietly ship
the wrong template across a batch.

ATS safety is structural, not a prompt instruction: one column, no tables, no text
inside graphics, and reading order in the content stream matches visual order —
including the right-aligned dates, which are drawn after the role they belong to.
Nothing splits across a page boundary; a section heading is chained to the role
under it and that role to its first bullet, so a heading can never end up stranded
at the foot of a page.

## Cover letters

A letter is prose on a page, and LaTeX sets prose better than a hand-rolled layout
engine does, so `pipeline/src/render-cover-letter.ts` shells out to `pdflatex`
(MiKTeX or TeX Live — `geometry`, `parskip` and `helvet` only, so nothing has to
be installed on demand). Compilation happens in a system temp directory; only the
finished PDF is copied into `sync/`.

| Template | For |
|---|---|
| `sans` (default) | Helvetica, to sit beside the Helvetica resume |
| `classic` | the same letter in Computer Modern |
| `modern` | sans with a rule under the letterhead and a wider measure |
| `compact` | 10pt on a 2cm margin, when a letter runs over one page |

Ownership is split the same way jobs and status overrides are:

- `sync/<slug>/cover-letters/<id>.json` is **generated**. It cites Source of Truth
  blocks, and every guardrail applies to it.
- `sync/<slug>/cover-letter-edits.json` is the **operator's**, written only by the
  dashboard. Edits win at render.

So regenerating a letter cannot destroy what the operator typed, and editing one
cannot rewrite the evidence trail. The dashboard's cover-letter panel exposes each
field as a text box, marks the ones that differ from the generated text, and offers
"revert to generated" as one click.

Every value that reaches the document is escaped at the point of interpolation.
That is a correctness requirement rather than polish — one raw `&` in "Marketing &
Communications Intern" is a hard compile failure, and that exact title is on the
current shortlist.

## Contacts

An application goes into a queue with several hundred others. A short note to the
person actually hiring is the one lever left, so the **Contacts** panel on each
role finds an address to send it to — and is careful about how sure it is.

The whole design problem is that an address the employer printed in the ad and an
address assembled from `first.last@` are the same twenty characters on screen.
They are not remotely the same claim. So:

- addresses and named contacts are read **verbatim** out of the scraped ad, and
  every row shows the sentence it came from
- the company's mail domain is resolved from what the ad printed, falling back to
  domains constructed from the company name that DNS confirms accept mail
- addresses are constructed from the usual naming conventions — and if the ad
  prints one real address next to its owner's name, the convention is *inferred*
  and the other nine guesses are never generated
- MX lookups drop addresses at domains that cannot receive mail at all. An
  optional SMTP probe (off by default, and honest about `catch_all`) goes further
- Hunter.io is supported as an optional provider, keyed from `HUNTER_API_KEY`

The panel splits results under **Known** and **Guesses** rather than sorting them
into one list. A guess only becomes a contact you have when *you* press Confirm.
An empty result is a real answer — most ads publish no contact, and Seeker will
not manufacture one to fill the panel.

**Follow-up drafts** are assembled by reproducing the evaluation's talking points
verbatim, so every sentence about your experience already cites its Source of
Truth block and the draft carries the list. The scaffolding — greeting, which
role, sign-off — claims nothing. Nothing sends: the draft opens in your own mail
client through a `mailto:` link, and it warns when the address it is pointed at
was constructed rather than published.

Full design, including why the SMTP probe is off by default and what SEEK's
redaction of ad bodies costs: [`docs/contact-discovery.md`](docs/contact-discovery.md).

## Backend and dashboard

```bash
cd server && npm run seed && npm run dev   # http://localhost:4321
cd dashboard && npm run dev                # http://localhost:5173
```

By default the dashboard's dev server proxies `/api` to that local backend, which
reads this checkout's own `sync/`. Set `SEEKER_API_TARGET` in
`dashboard/.env.local` and it proxies to the Pi instead, so the local UI reads and
writes the record on seeker-host — see [Where the record lives](#where-the-record-lives).
Use the tailnet name (`http://seeker-host:8082`); on the original install the LAN
address did not answer on that port (see the section below).
Either way the target is printed on every `npm run dev`.

`npm run seed` writes four sample jobs and PDFs so the dashboard renders before the
pipeline has run. The seed data cites placeholdered blocks by design — it is UI
demo data, not compliant pipeline output, and `npm run validate` will say so.

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | liveness |
| GET | `/api/profiles` | available profiles + the default slug |
| GET | `/api/jobs` | all jobs with a `resume_ready` flag |
| GET | `/api/raw` | distinct roles joined with their pre-filter verdict and scored state |
| GET | `/api/analytics` | response rate, ghost rate, funnel, velocity, company outcomes |
| GET | `/api/jobs/:id` | one role in full: evaluation, ad body, filter verdict, timeline, correspondence |
| PATCH | `/api/jobs/:id/status` | `{ "status": "Applied" }` → updated job |
| PATCH | `/api/jobs/:id/meta` | priority, closing date, notes, rejection reason; `null` clears a field |
| POST | `/api/jobs/:id/correspondence` | `{ direction, at, subject, from?, body? }` → updated detail |
| DELETE | `/api/jobs/:id/correspondence/:entryId` | removes one logged message |
| PUT | `/api/jobs/:id/actions/:actionId` | `{ "state": "done" \| "dismissed" \| "open" }` → updated detail |
| GET | `/api/jobs/:id/contacts` | discovered addresses merged with your verdicts |
| POST | `/api/jobs/:id/contacts/discover` | runs step 6 for this role |
| POST | `/api/jobs/:id/contacts` | `{ email, name?, role_title?, note? }` — one you found yourself |
| PUT | `/api/jobs/:id/contacts/:cid` | `{ "state": "confirmed" \| "rejected" \| "open", note? }` |
| DELETE | `/api/jobs/:id/contacts/:cid` | removes a hand-added address (discovered ones are rejected, not deleted) |
| POST | `/api/jobs/:id/contacts/:cid/verify` | re-checks deliverability for one address |
| GET | `/api/jobs/:id/outreach` | a follow-up draft + `mailto:`; `?contact=<cid>` picks the recipient |
| GET | `/api/apply/answers` | the profile's application-answer bank, derived + supplied |
| PUT | `/api/apply/answers` | `{ key, value }` — 403 for any key USER.md answers |
| GET | `/api/jobs/:id/apply` | fill plan, authorisation, recorded logins |
| POST | `/api/jobs/:id/apply/plan` | runs step 7 for this role |
| POST | `/api/jobs/:id/apply/authorise` | `{ resolutions[], note? }` — 409 unless every gap has a decision |
| DELETE | `/api/jobs/:id/apply/authorise` | withdraws it |
| POST | `/api/jobs/:id/apply/accounts` | `{ host, username, password_location? }` — rejects a `password` key |
| DELETE | `/api/jobs/:id/apply/accounts/:index` | removes one |
| GET | `/api/resumes/:filename.pdf` | serves a PDF from the profile's `resumes/` |

Every data endpoint takes an optional `?profile=<slug>`, defaulting to `danny`.

Status changes persist to `sync/<slug>/status-overrides.json` so the pipeline can
rewrite job JSON without losing the operator's place. Nothing in the pipeline writes to
that file.

The dashboard has three tabs.

**Scored opportunities** is a table with a row of status views over it: All, New,
Applied, Assessment, Interviewing, Offered, Closed. Each row is one role — fitness
ring, title, company, location, priority, closing date, when it was found, its
resume, and an inline status select. The title links to the role's own page; the
row does not, because the row also holds a select and a resume link and a
row-level click target would fight both.

This replaced a Kanban board of cards. Each card carried the full gap-analysis
prose, a chip per missing keyword, a status select, a resume button and an
interview-prep toggle — six columns of that is unreadable at 41 roles and
hopeless at 176. All of it already lives on the role's own page, so a row here
carries only what you scan by. The status views are styled deliberately unlike the
tab bar above them: that row is navigation between three different things, this
row is a filter over one of them.

Columns sort on click — fitness, role, company, closing date, date found — and a
third click returns to the server's own ordering. That default is priority first,
then fitness score, then date found. The score is Seeker's opinion about a role
and the priority is the operator's; where they disagree the operator wins, or
marking something High would do nothing visible. Medium ranks level with unset, so
choosing the neutral option does not shuffle a role above everything untouched.

## Deploying to the Pi

```bash
node scripts/deploy-pi.mjs            # tar the working tree over, build, restart
node scripts/deploy-pi.mjs --help     # the flags, including --push-profiles / --pull-profiles
```

That script is the deploy. It excludes `sync/`, `profiles/`, `config/` and
`.env` -- all four are bind-mounted on the Pi and edited there, so a copy from
the workstation would revert the settings people typed. Do not `mv ~/seeker`
aside by hand: that moves the bind-mounted directories with it.

Images are built as `seeker-app:<git sha>` and `seeker-pipeline:<git sha>`,
and `/api/health` reports the version. To roll back, start the previous tag:

```bash
ssh seeker-host 'cd ~/seeker && SEEKER_VERSION=<previous sha> docker compose up -d seeker'
```

Both the app and the pipeline run in containers; the pipeline image carries
Playwright and its browser, and the app image carries the same browser for
"Find jobs for me". The server has a login (`docs/multi-user.md`); the LAN
port is bound to `0.0.0.0:8082`, and the public hostname goes through the
Cloudflare tunnel in `docker-compose.yml`.

### Where the record lives

The Pi holds it, and only the Pi writes it.

This used to be a sync problem, and it was the wrong shape. Two servers each held
a full copy of `sync/`, both wrote to it, and `sync/` is gitignored so nothing
reconciled them — the records diverged the moment a status was advanced in one
dashboard and not the other. No transport fixes that, because the conflict a
reconciler cannot resolve is exactly the one that matters: two different values
for the same operator-owned field, with no way to tell which is current.

So there is one copy, on the Pi, and the local dashboard is pointed at it:

```bash
# dashboard/.env.local
SEEKER_API_TARGET=http://seeker-host:8082
```

**Use the tailnet name, not `seeker-host.local`.** On the original install the
LAN address reached the machine and not the service, while the tailnet address
(Tailscale MagicDNS) reached both. `seeker-host.local` resolved to that LAN
address — and also to an IPv6 link-local with a zone id, which HTTP will not use
— so it was the one address that could not work. Check which address answers
`/api/health` on your own host before writing it here. `docs/multi-user.md`
argues that binding to the Tailscale address is the stronger position.

`npm run dev` then serves the UI from localhost with hot reload as before, while
every read and every write goes to the Pi's backend over the Vite proxy. Statuses,
notes, correspondence, ticked actions and edited cover letters have one home and
cannot drift, because there is nothing for them to drift from. Unset the variable
and it falls back to `http://localhost:4321` and this checkout's own `sync/` —
which is the offline mode, and a deliberate manual switch rather than automatic
failover. Automatic failover would reintroduce the second writer.

The target is printed on every start, because the two backends serve an identical
UI over different records and advancing a status is a write:

```
  seeker: /api -> http://seeker-host:8082  (remote — writes land there)
```

An unreachable Pi answers `502` with the host in the message rather than a bare
proxy failure.

### Getting the artefacts up there

The pipeline still runs on the workstation, so every ad, evaluation, resume and
letter is born on the machine that no longer serves the dashboard.
`scripts/run-nightly.ps1` therefore ends by pushing them:

```bash
node scripts/sync-pi.mjs status              # read-only comparison
node scripts/sync-pi.mjs push --apply        # local -> seeker-host
node scripts/sync-pi.mjs pull --apply        # seeker-host -> local, for offline use
```

Artefacts only. The six operator-owned files — `status-overrides.json`,
`correspondence.json`, `actions.json`, `job-meta.json`, `cover-letter-edits.json`,
`contact-state.json` — are reported as conflicts and skipped unless `--force`,
which the nightly run never passes and which this box has no business passing: it
is not where those files are written any more. Every mode is a dry run without
`--apply`, and nothing is deleted without `--delete`. Transport is tar over ssh
rather than rsync, which a Windows workstation generally lacks. Host and path come
from `SEEKER_PI_HOST` and `SEEKER_PI_DIR`. `-NoPush` leaves a run's output here.

One trap survives, and is worth knowing before reaching for `--force`. `store.ts`
caches the status overrides per profile and treats that cache as authoritative,
which is sound while the server is the only writer — under the arrangement above,
on the Pi, it is. Move an operator-owned file underneath a running server and it
is not: the process holds the old record in memory over a new file on disk, and
the next status set there writes the stale cache straight back over everything
just transferred. `push --restart` bounces the Pi's container to close that
window; after a `pull`, restart the local dev server before touching a status.

## The application pipeline

Seeker stops short of submitting. Step 7 goes one step further than a rendered
PDF: it reads the employer's published application form and fills what the
profile already answers.

Only Greenhouse publishes its form as data — of the four ATS providers this
pipeline ingests, the other three do not, which is a fact about those boards
rather than a gap here. Where a form is readable, **63% of its answerable fields
fill deterministically** on the software profile and 57% on a marketing one (measured across
30 roles and 411 fields; re-run it with `npm run apply -- --benchmark`, which also
prints which USER.md lines are holding the number down). That costs one HTTP request and no tokens at
all, which is the point: a model driving a browser through the same form costs at
least $0.60 AUD and realistically $1–3, because its context grows with every step
and every step resends it. The arithmetic is in
[`docs/auto-apply.md`](docs/auto-apply.md).

The **Apply** panel on each role shows what filled, groups what did not by *why*,
and takes a decision on each gap — answer it here, defer it to the browser, or
leave it empty. Authorising records the hash of the plan that was on screen; the
endpoint refuses while any gap has no decision, and an authorisation goes stale
the moment the form or an answer moves. Nothing submits: what a driver may do
with an authorisation, and what it may never do, is the contract at the end of
that document.

Seeker never stores a password. A login recorded against a role holds a host, a
username and a note of where the password was filed — the endpoint rejects a body
carrying a `password` key rather than dropping it.

Actually submitting remains a supervised browser activity. See
[`docs/browser-automation.md`](docs/browser-automation.md) for how that is done
with the Claude in Chrome extension — which boards can be applied to on-platform,
the form mechanics worth knowing in advance, and which fields only the operator
may fill.

Nine statuses: `New Match` → `Applied` → `Assessment` → `Interviewing` → `Offered`,
plus the outcomes `Rejected`, `Ghosted`, `Withdrawn` and `Archived`. The scoring
step only ever writes `New Match`; everything after that is the operator's, set
through the dashboard and recorded with a timestamp in `status-overrides.json`.

The outcomes are separate statuses rather than one archive bucket because
otherwise no question about the pipeline is answerable afterwards — a rejection, a
silence, and a role that was never wanted all look the same. `Ghosted` in
particular is a judgement about an employer and is never inferred from elapsed
time; an employer who is slow has not ghosted you, and only the operator can tell
the difference.

The table shows seven views, not ten: the four outcomes share a "Closed" view and
the row's badge says which one. `Offered` keeps its own — burying the result the
tool exists to produce among the rejections would be a strange thing for it to do.

Clicking a card's title opens **the role's own page** at `#/job/<id>` — the full
scraped ad, the score's working, matched requirements and gaps, the blocks cited,
recommended actions, a timeline, and a correspondence log. Routing is a hash, so a
link to a role pasted anywhere opens straight to it with no server rewrite rule.

**Recommended actions** are derived on every read from the role's status, its
status history, whether the PDF exists, and what correspondence is logged — review
the resume, write a cover letter, contact the hiring manager, follow up, keep the
email trail, rehearse the talking points. The contact row counts only addresses
that are published or confirmed — a constructed guess is reported as one, because
"you have a contact" is a claim and a naming convention has not established it.
Only what the operator ticks or dismisses
is stored, in `sync/<slug>/actions.json`. Storing the suggestions themselves would
leave a to-do list that goes stale the moment a status changes, and a stale list
reads as a current one. Some rows complete themselves: logging a sent email after
the application date ticks the follow-up, and those rows have no checkbox, because
unticking an observation is not a thing the operator should be able to do.

The **timeline** carries both directions — ad found, scored, resume written, status
changes and messages behind you; actions that fall due ahead of you, drawn hollow
and labelled upcoming.

**Your notes** holds what only the operator knows: priority, the closing date,
free notes, and — once a role reaches `Rejected` — the stated reason. The closing
date is typed in and never parsed out of the ad. An ad that says "applications
close soon", or quotes a date with no timezone, is exactly the input that produces
a confidently wrong deadline, and a wrong deadline costs an application rather
than a little accuracy. Once set, it drives a colour-coded chip on the card and an
"apply before the closing date" action that turns urgent five days out.

**Analytics** answers what the applications actually did: response rate, ghost
rate, offer rate, median days to a reply, the funnel by stage reached, weekly
velocity, which roles are still waiting, and a company-by-company breakdown. It
also compares the average fitness score of applications that got a reply against
those that did not — the one available check on whether the score predicts
anything.

Every rate is computed from status history and every one of them is nullable. With
no applications sent the page says so rather than drawing 0%, because "0% response
rate" and "nothing has been applied to yet" look identical on a chart and mean
opposite things. Under five applications it still shows the numbers but says
plainly that one outcome moves them a long way. Charts are inline SVG: the
dashboard has two runtime dependencies and a charting library for three simple
shapes would be out of character for the repo.

Three things on that page are deliberately honest about what they do not know.

*Why this score* renders `score_breakdown` — the requirement count, how many were
matched, and the two score components — exactly as the scoring step recorded it.
Where a role was scored before that field existed it says "working not recorded"
and stops. It could compute `matched / (matched + missing) × 60` from the keyword
arrays, and that number would be wrong: a requirement can yield several keywords
or none, so those arrays never summed to the requirement set the scorer divided
by. A fabricated breakdown in a labelled box reads exactly like a real one.

*Correspondence* is typed in by hand. The dashboard has no mailbox access and
asks for none; entries carry `origin: "manual"` and live in
`sync/<slug>/correspondence.json`, in the shape a mail ingestion would produce,
so connecting a real inbox later means adding a producer rather than migrating
the file. Like `status-overrides.json`, it is dashboard-owned and the pipeline
never writes to it.

*"Find and contact the hiring manager"* stays a task and never becomes a name.
Seeker does not extract people out of ad bodies: a wrong name under a helpful
label is the same class of failure as an invented metric. Cover letters were
held back on the same reasoning until a letter could be checked like a resume,
and that is now the case: the pipeline writes one (step 3b) only through
`land/cover-letters.ts`, which refuses a number USER.md does not hold, a block
that does not resolve, an AI tell or a gap statement, and `validate.ts`
number-checks every letter again on each run. The action reads "Write a cover
letter" until one exists and "Review the cover letter" after.

**Scraped ads** is the pipeline inspector — every ad in `sync/<slug>/raw/` with its
pre-filter verdict, the reason for any rejection, and the full ad text on expand.
Filter by verdict, sort (newest, company, title, ad length), group by board,
verdict, or company, and search across the ad bodies.

Rows are distinct *roles*, not ad files. A role reposted under a new listing id,
or carried by both SEEK and Jora, collapses into one row tagged with how many
copies it stands for and a link to each. Nothing is deleted: `raw/` keeps every
file, and each collapsed copy stays reachable by its own id and board link.

The matching rule lives in `pipeline/src/dedupe.ts` and nowhere else. It records
its result in `queue.json` under `duplicates`, which the backend applies and the
scoring step reads to tailor each role once instead of once per listing. So
`/api/raw` reports both `total` (ad files on disk) and `unique` (roles), and
`duplicates_collapsed` between them. Matching needs the company and title to
agree *and* the ad bodies to overlap by at least 90%: hiding a real second role
is a worse failure than showing a repost twice, so the rule errs towards leaving
things apart. Until `npm run dedupe` has run, there is no `duplicates` block and
every ad stands alone.

That second tab exists because a rejected ad never reaches the scored table, so
without it a pre-filter that quietly discards good roles looks exactly like a slow
day on SEEK. If the filter starts making bad calls, this is where you see it — and
it did: the old `hermes3:8b` classifier rejected a *Lifecycle Campaign Advisor* for
being at a vocational education provider, which is why the title allowlist was
introduced to override it, and eventually why the model was dropped altogether. A
rule that culls too hard now shows up as a title in the rejected tab, and the fix
is one regex in that profile's `search.json`.

## What was taken from JobAutoApp, and what was not

Seeker supersedes `job-auto-app`, an
earlier take on the same problem. Its feature set was reviewed and the parts worth
having were rebuilt here rather than ported: the status pipeline, per-job priority,
closing dates with warnings, research notes, rejection reasons, and the analytics
page.

The rest was left out. Four on principle, four on scope.

| Not carried over | Why |
|---|---|
| Glassdoor employer ratings, as JobAutoApp got them | Scraping Glassdoor is against its terms, and an employer rating is a claim about a third party that Seeker would be republishing without being able to stand behind it. **Partly reversed on 20 October 2026:** Glassdoor's own job-alert emails print each employer's rating and each listing's pay, and step 9e (`pipeline/src/employer-ratings.ts`) reads them from the person's mailbox, as step 1e already reads alerts, without fetching a Glassdoor page. The second reason is met by how they are used: shown on a role's page only, quoted with the alert's name and date, matched to a role only on an exact employer key, and never read by a scorer, a writer or a form (a test fails if anything else reads them). Review text stays out; there is no route to it that does not scrape Glassdoor. |
| LinkedIn and Indeed scrapers | Settled against on `robots.txt` and terms — see the table below. |
| Cover letter generation | Not ported. When this table was written a generated letter would have been a second prose artefact with no number check. Seeker later built its own (step 3b), and only once that check existed: every letter lands through `land/cover-letters.ts` and `validate.ts` number-checks it, exactly as it does a resume. |
| Notion sync | Needs an API key and pushes the operator's job search to a third-party service. That is the operator's call to make, not a default. |
| Manual JD ingest (paste a link or raw text) | Would need a second path into scoring that bypasses `raw/` and the pre-filter. Worth building, but it is a pipeline change rather than a dashboard one. |
| Document versioning (a resume per application, kept by version) | Seeker keeps one `.txt` and one `.pdf` per role and re-renders in place. Versioning only earns its keep once resumes are edited by hand after generation. |
| PDF pack export (resume + cover letter + transcript merged) | Not built. The parts exist now (a letter PDF beside the resume, and a transcript can be uploaded to the profile), but nothing merges them. |
| Bulk actions on the board | Deferred, not rejected. With 135 roles queued, "archive everything under 30" is the omission with the clearest practical cost. |

JobAutoApp's `filterService` also carried a deterministic seniority veto
(`senior`, `lead`, `principal`, `staff`, `architect`). It is not enabled here: it
would have rejected the Doshii *Staff Software Engineer* role that scored 57. If
it is ever added it belongs in `search.json` as opt-in, never on by default.

## Caveats

- **SEEK's terms restrict automated access.** This runs at low volume for one
  person's own job search. Keep `SCRAPE_MAX_PAGES` small and `SCRAPE_DELAY_MS`
  generous. Lawful use is the operator's responsibility.
- **`robots.txt` status, checked 31 July 2026 — read this before adding a source.**

  | Site | `robots.txt` says |
  |---|---|
  | `seek.com.au` | empty file; no directives either way. Their *terms* are the binding constraint, not robots. |
  | `au.jora.com` | `User-agent: *` → `Disallow: /`. Named search engines are allowlisted; everything else is disallowed. **`pipeline/src/jora.ts` scrapes it anyway.** |
  | `iworkfor.nsw.gov.au` | allows `*`, but `Disallow: /` for ClaudeBot, GPTBot, CCBot, Bytespider, Google-Extended and other AI agents. Also sets `Content-Signal: ai-train=no`. |
  | `au.indeed.com` | robots permits `/jobs`, but their terms separately prohibit scraping and the site is bot-gated. |

  The Jora row is a live inconsistency, not a hypothetical: that scraper predates
  this check. Decide deliberately whether to keep it, and do not widen its use
  (for example by sweeping many `JORA_QUERY` values) without settling that first.
  `iworkfor.nsw.gov.au` disallows AI agents by name, so it is not a candidate.
- The scraper depends on SEEK's `data-automation` attributes. If a run returns zero
  listings, those selectors have most likely changed — check `pipeline/src/scrape.ts`
  before assuming the site is blocking you.
- The pre-filter is a cost optimisation, not a safety control. It fails open, and
  its rejects are recorded in `sync/queue.json` so you can audit what it dropped.
- **A constructed contact address is a guess and stays labelled as one.** DNS
  confirming that a domain accepts mail says nothing about whether a mailbox
  exists, and the SMTP probe's usual honest answer on Google- and Microsoft-hosted
  domains is "accepts everything", which is not evidence. Confirm an address
  yourself before writing to it — a wrong guess reaches a real stranger. See
  [`docs/contact-discovery.md`](docs/contact-discovery.md).
- **Follow-up drafts are never sent by Seeker.** They open in your own mail client
  through a `mailto:` link. That is deliberate: an automated cold email that turns
  out to have been addressed to a constructed guess cannot be taken back.
- SEEK redacts contact details in ad bodies, so contact discovery finds far fewer
  published addresses there than on Jora or Workforce Australia. Across 1,485
  scraped ads in one profile, 39 published an address and 123 named a person.
