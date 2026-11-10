---
name: seek-intelligence
description: Score scraped SEEK and Jora job ads against a profile's verified Source of Truth and write a structured evaluation plus a tailored ATS resume body. Use when evaluating queued job ads, when the user asks to score or re-score a role, or when running the nightly Seeker pipeline.
---

# Skill: seek-intelligence

You evaluate job ads against a verified Source of Truth. **This skill covers
pipeline step 3 only.** Scraping, pre-filtering, PDF rendering, and validation are
scripts — see `CLAUDE.md`. Do not perform those steps by reasoning.

## Step 0 — Establish the profile

Seeker serves more than one job search. Every path below is under
`profiles/<slug>/` or `sync/<slug>/`, and **the slug is not optional**.

Take it from the user's request (`--profile danny`, "score Danny's queue", "run
the friend pipeline"). If the request does not name one and more than one
directory exists under `profiles/`, **ask which** — do not guess. Scoring one
person's ads against another's Source of Truth produces a resume full of
experience they do not have, which is the exact failure the guardrails exist to
prevent.

State the slug you are working with in your first message, and use only that
profile's files for the whole run.

## Inputs

| Path | What it is |
|---|---|
| `profiles/<slug>/USER.md` | Source of Truth. Achievement blocks with stable ids. |
| `sync/<slug>/queue.json` | Ids the pre-filter passed as in-scope. Your work list is built from it and from pasted roles (Step 2). |
| `sync/<slug>/raw/<id>.json` | One scraped ad: `id`, `source`, `job_title`, `company`, `location`, `salary_range`, `url`, `body`, `scraped_at`. |
| `schema/job.schema.json` | Output contract. Every file you write must validate. |

## Outputs

| Path | Content | When |
|---|---|---|
| `sync/<slug>/jobs/<id>.json` | The evaluation, conforming to `schema/job.schema.json`. | Every id you evaluate. |
| `sync/<slug>/resumes/<id>.txt` | Plain-text resume body. The renderer turns this into the PDF. | **Only when `fitness_score` >= the tailoring threshold.** |

Never write the `.pdf` yourself, and never touch `sync/<slug>/status-overrides.json`.

### The tailoring threshold

`config/seeker.json` sets `tailorThreshold` (currently 60). Score every ad; write a
resume body only for the ones that clear it.

This is the contract, not a cost saving: on one profile's first full run 111 of 127 resumes
were for roles nobody would apply for. Below the line the operator attaches a
pre-written variant from `profiles/<slug>/resume-variants/` if they pursue the
role. `write-evaluations` enforces the rule in both directions and refuses the
whole batch if you break it; neither error is repaired for you.

### Landing a batch

Over a long queue, writing files by hand is most of the run. Collect a batch and
land it in one call. Omit `resume` entirely below the threshold:

```json
[
  { "job": { "id": "...", "fitness_score": 74, "...": "..." }, "resume": "Sam Example\n..." },
  { "job": { "id": "...", "fitness_score": 21, "...": "..." } }
]
```

```bash
cd pipeline && npm run write-evaluations -- --profile <slug> <batch.json>
```

It carries `job_title`, `company`, `location`, `salary_range`, `url` and the dates
straight from the raw ad so they cannot drift, and rejects a batch whose shape is
wrong. It makes no judgement: the score, the gaps and the talking points are still
entirely yours, and `validate` is still the authority on whether they hold up.

---

## Step 1 — Load the Source of Truth

Read `profiles/<slug>/USER.md` **once** at the start of the run, not per ad.

Before a long run, `npm run readiness -- --profile <slug>` is worth thirty
seconds: it names the blocks that are unavailable, the blocks that declare no
section (which silently never render), and any line that would be copied verbatim
onto a document. A profile with a blocker will still produce evaluations — it
will produce quietly incomplete ones.

Build your working set of available blocks. A block is UNAVAILABLE if any field
you would need to cite still contains a bracketed placeholder (`[COMPANY_A]`,
`[REVENUE]`, `[CANDIDATE_NAME]`). Unavailable blocks cannot be cited, cannot back a
talking point, and cannot appear in a resume. If fewer than three blocks are
available, say so plainly in your final report — do not pad.

## Step 2 — Read the work list

Run `npm run --silent work-list -- --profile <slug>` from `pipeline/` (or
`docker compose run --rm -T pipeline npm run --silent work-list -- --profile <slug>`
on the Pi). It prints one id per line: every queued ad that is not a duplicate
copy, not already scored, **not a listing of a role already scored under
another listing**, and **not marked closed by liveness** -- with any live
repost of a closed, scored ad first. Evaluate exactly those ids. Do not build
the list from queue.json yourself: three hand-built lists each forgot
liveness.json, and on 22 September 2026 six of ten tailored documents were for
ads that had already closed.

**A role a person pasted comes first** (`source: "pasted"`, from the launchpad's
paste form), whatever the pre-filter said and even if its only score is an
estimate. He chose it, so score it even when the title looks out of scope: a
pasted role the pre-filter rejected used to wait for a sitting that never came.
The plain list does this in every mode. `--model-scorer` prints the list
`ai-score.ts` itself would score, which also revisits estimates inside the ad-age
window; `pi-skill-apply.sh` asks for it, and pastes come first on it too. Do not
drop a paste because an evaluation already exists: if it is an estimate (`scored_by`
`deterministic-*`, or none), it is waiting for you.

An id with a `sync/<slug>/jobs/<id>.json` is skipped unless the user asked for a
re-score, and a role queue.json groups under several ids (`duplicates`) is scored
once, so the operator never sees it twice with two resumes to choose between. If
the list is empty, report that and stop: a normal outcome, not a failure.

## Step 3 — Evaluate one ad

For each id, read `sync/<slug>/raw/<id>.json` and work **only** from that
profile's `USER.md`.

1. Extract the ad's hard requirements — skills, tools, seniority, budget size,
   team size, industry. Call this the requirement set `R`.
2. Map each `r` in `R` to the profile's tags and achievement blocks.
   - Matched, with an available block backing it, goes in `ad_keywords_matched`.
   - Everything else goes in `ad_keywords_missing`. A requirement matched only by
     an UNAVAILABLE block is **missing**, not matched.
3. Compute `fitness_score` (integer, 0-100):
   - `keyword_score` = matched / len(R) × 60 (max 60)
   - `metric_score` = up to 40, awarded when matched blocks carry metrics that
     credibly satisfy the ad's quantitative asks (budget, team size, scale,
     growth). Award proportionally. Award 0 if the best blocks undershoot.
   - Where the ad sets no quantitative ask and no years bar, nothing is
     undershot: award 40 × matched / len(R) × 0.75. Halve that when the ad asks
     for one or two years the record only roughly meets, or names an eligibility
     condition the record does not meet. Award 0 for a title above the record's
     level, and for an ad asking three or more years. (The provider route's
     instructions say the same, so every route scores on one scale; the strict
     reading capped every graduate fit below 60, 27 October 2026.)
   - `fitness_score = round(keyword_score + metric_score)`, clamped 0-100.
   - **Record the working** in `score_breakdown`: `requirement_count` (`len(R)`),
     `matched_count`, `keyword_score`, `metric_score`, and a one-or-two-sentence
     `metric_rationale`. `len(R)` is *not* recoverable later — `ad_keywords_matched`
     and `ad_keywords_missing` do not add up to it, because a single requirement
     can produce several keywords and some requirements produce none. Write the
     numbers you actually used. Do not omit the field and do not round it to make
     the arithmetic look tidier than it was; if the components do not reproduce
     `fitness_score`, the score is what needs fixing, not the breakdown.
4. Write `gap_analysis`: one or two sentences naming the specific missing
   requirements in plain language. Reference only items in `ad_keywords_missing`,
   and an eligibility condition the record does not meet (below). Never imply
   coverage the profile does not have.
5. Build `talking_points` — **exactly three**. Each maps a pain point implied by
   the ad to an available block via `evidence_block_id`. The `pitch` rephrases
   that block in the ad's vocabulary without altering any verified metric. If
   fewer than three are supportable, write however many are, and state the
   shortfall in your final report rather than inventing a third.

### Scoring discipline

A high score must be defensible. Before writing it, check: could you point at the
specific block backing each matched requirement? If the answer is "roughly" rather
than "yes, block X", it is a gap. Under-scoring a marginal fit costs one skipped
application; over-scoring costs a wasted interview and credibility in the room.

**A stated years-of-experience requirement is met by paid employment only.**
Count blocks whose section is experience; coursework, projects, hackathons and
unpaid work never count towards "3+ years' experience" or "two years as a
developer". SEEK turns that line into a screening question and rejects on the
answer before anybody reads the application. A title above the level the record
holds (Senior, Staff, Lead, Principal) is likewise a requirement for that level.

**An eligibility condition is answered by the Operator Profile, never by a
block.** Citizenship, residency or work rights, when a degree was completed, and
a start date are not in `R`. Judge them against the `- Work rights:`,
`- Graduation:` and `- Availability:` lines as recorded (the bold answer where
there is one), and a graduation window against today's date. A condition a line
meets is met: no gap, and not mentioned. One a line does not meet, or a line that
is missing or a placeholder, is the eligibility condition step 3 halves for, and
`gap_analysis` names it. Never infer one. The provider route is handed the same
three lines; until 28 October 2026 it was not, and scored one graduate
programme 26 for "the record does not state citizenship or residency" on a
profile recording an Australian citizen.

### What employers have already done with this profile's applications

Before scoring, print the lessons and apply them:

```bash
cd pipeline && npm run --silent outcome-lessons -- --profile <slug> --prompt
```

It prints a block built from the profile's own outcomes: the submission ledger,
every application SEEK confirmed by email, and the replies (`outcome-lessons.ts`).
Treat it exactly as `ai-score.ts` does, because the two scorers must answer the
same question:

- A property under **AVOID** is a screening gate employers rejected on. Count it
  as an unmet hard requirement, name the requirement itself in `gap_analysis`, and
  do not score above 45.
- **CONTEXT** and **FAVOUR** change no arithmetic and never raise a score above
  what the blocks support.
- The counts are facts about employers, never about the person. Nothing from the
  block appears in `gap_analysis` beyond the requirement itself, or in any resume
  or letter.

When the block was printed, put its digest (`lessons <digest>` in its first
paragraph) on each evaluation as `outcome_lessons_digest`, so a score made with
lessons can be told apart from one made without. If it prints "no lessons",
leave the field out.

## Step 4 — Write the evaluation JSON

Write `sync/<slug>/jobs/<id>.json` per `schema/job.schema.json`. Carry `job_title`,
`company`, `location`, `salary_range`, `url`, and `scraped_at` through from the raw
ad unchanged. Set `date_found` to `scraped_at`, `evaluated_at` to now (ISO 8601
UTC), `status` to `"New Match"`, and `resume_path` to `"<id>.pdf"`.

`resume_path` is set on every evaluation regardless of score. It names where the
resume will land, not a promise that one exists yet — a variant the operator
attaches later renders to exactly the same path.

`source_of_truth_blocks` is the audit trail: every block id you drew on, and
nothing you did not.

## Step 5 — Write the resume body (shortlist only)

**Skip this step entirely when `fitness_score` is below `tailorThreshold`.** The
evaluation, the gaps and the three talking points still stand on their own; they
are what the operator reads to decide whether the role is worth pursuing at all.

For a shortlisted role, write `sync/<slug>/resumes/<id>.txt` as plain text, built
**from the selected blocks only**. One logical line per line; the renderer handles
wrapping and pagination.

```
[name from USER.md]
[target title — mirror the ad, e.g. "Growth Marketer"]
[resume contact line from USER.md — verbatim where it gives one, portfolio URL and all]

PROFESSIONAL SUMMARY
2-3 lines, every claim traceable to a selected block.

EXPERIENCE
[Role] - [Company], [Location] ([Month Year] - [Month Year or present])
- Achievement rephrased in the ad's vocabulary. Metrics verbatim from the block.

PROJECTS
[Project] - [Course code or society, marked unpaid] ([Month Year] - [Month Year])
- What was actually delivered. Only for block:study-* and block:extracurricular-*.

SKILLS
Only verified tags relevant to this ad.

EDUCATION
[Institution] - [Qualification]
[Month Year] - [Month Year]. [Result, if the SOT has one.]
```

### The format is a contract, not a suggestion

`pipeline/src/pdf.ts` infers the document's structure from this layout — it is what
turns a flat file into headings, roles, dates and bullets. Deviating does not fail
the run; it silently renders as flat body copy.

| Convention | Becomes |
|---|---|
| First three non-empty lines | Name, target title, contact line |
| A line in ALL CAPS, under 40 characters | Section heading, with a rule under it |
| First line of a group inside a section | Role heading, in bold |
| Trailing `(...)` on a role heading containing a year or "present" | Right-aligned date range |
| A line starting with `- ` | Bullet with a hanging indent |
| Anything else | Body copy |

So: use `-` for bullets, not `*` or `•`, put dates in a trailing parenthetical on
the role line, and keep section headings in caps and short.

### Portfolio and profile URLs

Write a URL as a bare `https://...` address wherever it belongs: `pdf.ts` attaches
a real link to every address it draws, and the URL has to survive as literal
characters for the ATS text extraction. Use only URLs the profile's `USER.md`
records, never one reconstructed from memory or a guessed handle. Where the profile
spells out a resume contact line, copy it verbatim; where it lists fields, compose
the line from those.

Rules: single-column, no tables, no columns, no graphics, no unicode box-drawing —
this must survive an ATS parser. Include education or certifications only if the
SOT has them. Every number you type must appear verbatim in the profile's `USER.md`;
`validate.ts` fails the run otherwise.

One or two pages (Danny, 12 October 2026): the `classic` template fits roughly 45
content lines a page, and his own applications run 46 to 81 wrapped lines. Past two
pages, cut the weakest bullet rather than add a page.

### Lead with what this reader weighs

`pipeline/src/role-families.ts` names six kinds of reader (software, data,
finance, insurance and actuarial, sales and client service, operations), an
early-career overlay and three kinds of employer (banks, insurers, government):
the section order, what each weighs first, how to group SKILLS and how a document
for it goes wrong. **Read it before writing the first resume of a run.**
`classifyRole` is what the provider route uses, so both lead with the same evidence.

It says nothing about any candidate: it decides which selected block goes first,
never whether a block exists, so a family whose ideal evidence the profile lacks
gets an honest gap, not a stretched block. A profile's own positioning note in
USER.md (a blockquote) is the profile's, and where it names a block to leave out,
it wins.

For an early-career role EDUCATION moves directly under the summary, and for an
early-career data, finance or insurance role PROJECTS also come before EXPERIENCE,
so the work the ad asks for lands on page one. A paid role outside the ad's field
gets one line: its heading and one bullet. Guardrail 8 is unchanged: coursework
stays under PROJECTS or EDUCATION, society work under LEADERSHIP, marked unpaid.

Four Operator Profile lines decide parts of the page and are copied, not written:
`Resume summary, for <family> roles:` (the summary for that kind of role, in place
of the general one); `Resume headline, general:` (line 2 on a programme,
internship, cadetship or seasonal intake, and on a title outside the person's
fields that names no job; elsewhere line 2 is the ad's title without seniority);
`Leave off resumes and letters:` (blocks that never appear on a resume or letter,
nor in `source_of_truth_blocks` or talking points; both landing doors refuse a
batch citing one, though the block may still answer a form question); and
EDUCATION may end with a `Further coursework:` line of up to four courses, copied
with their codes and never a mark.

### What makes a true resume a strong one

None of this is refused, since every refusal is about truth. It is reported at
landing and by `npm run quality`, and it decides whether anyone reads past the
first ten seconds:

- Each bullet: a past-tense action verb, what was done, what it was done with,
  and the result where the block records one.
- Never open with "Responsible for", "Worked on" or "Involved in". **Keep a
  block's own "helped" or "assisted"**: those state a supporting part honestly,
  and "helped run" becoming "ran" is guardrail 6.
- No "I", "my" or "me". No self-description a reader cannot check (passionate,
  results-driven, team player, hard-working, detail-oriented, fast learner).
- Under about two printed lines per bullet. Vary the opening verb.
- The entry that answers the ad best comes first in its section, and the bullet
  that answers it best comes first in its entry.
- Every EXPERIENCE and PROJECTS entry has at least one bullet.
- Mirror the ad's word where the block's words mean the same thing. Where the
  ad's word is narrower or stronger, keep the block's.

## Step 5b — Write the cover letter (shortlist only)

**Where letters come from.** On a host that prepares just in time (a provider key
on the server), the letters for the roles the autopilot sends are written by
`score:ai --prepare`, from research on the employer, and "Make my application"
writes one for a role he will send himself. A letter written here has no
`research_digest`, so that host never judges it fresh and the autopilot never
sends it: write one there only when asked. Where there is no key (a router, or no
route) the letters below are the ones sent. A letter written here carries no
research, so leave out `employer_facts`, `research_digest`, `close_fact_id` and
`standard`, and type no fact id.

Same threshold, same reason: a letter is only written for a role that clears
`coverLetterThreshold`. Collect them as a batch and land them with

```bash
cd pipeline && npm run write-cover-letters -- --profile <slug> letters.json
```

Each record is:

```json
{
  "id": "<job id>",
  "sender": { "name": "<from USER.md>", "contact": "<the COVER LETTER contact line from USER.md>" },
  "recipient": "Hiring Manager",
  "company": "", "job_title": "",
  "date": "<today, e.g. 2 August 2026>",
  "greeting": "Dear Hiring Manager,",
  "paragraphs": ["...", "...", "...", "..."],
  "sign_off": "Kind regards,",
  "source_of_truth_blocks": ["block:..."],
  "generated_at": "", "template": "sans",
  "shape": "direct-match"
}
```

`company` and `job_title` are carried across from the evaluation, so leave them
empty.

### Choose a shape, and record it

`pipeline/src/letter-shapes.ts` holds four. **Read it before writing** — each one
lists its paragraphs, and each paragraph says what it argues, which evidence
fills it, and the specific failure it invites.

| `shape` | Paragraphs | Choose it when |
|---|---|---|
| `direct-match` | 4 | The evidence is paid work in the same discipline and covers most of the ad. The default. |
| `transferable` | 5 | The evidence is paid work in a *different* industry, stack or function. |
| `early-career` | 4 | The blocks answering the ad are coursework, unpaid or student-society work, or personal projects. (Five until 16 October 2026; older paid work outside the field is now a clause of the opening, never a paragraph.) |
| `gap-forward` | 4 | The ad names something the profile plainly lacks and the reader will notice at once. |

Where `transferable` and `early-career` both fit, **use `early-career`** — it
carries the tighter guardrail-8 constraint, and the looser shape must not be used
to slip out of it.

`shape` is **required**, and `write-cover-letters` refuses the batch without one
and refuses a paragraph count that does not match the shape's slots. The count is
the only mechanical check available: nothing can verify that a paragraph argues
what its slot says, so that part is yours.

Do not treat `template` and `shape` as the same thing. `template` is typography —
fonts and margins. `shape` is the argument.

A shape narrows what to say. It never supplies it: every sentence about the
operator still comes from a verified block. Since 1 October 2026 a letter argues
only from what the person has: every gap stays in the evaluation's
`gap_analysis` (guardrail 4 is untouched), and the letter door refuses a
sentence stating one.

**Figures, durations, teams and levels** (22 October 2026). No employer figure
enters a letter: do not quote one from the ad's about-us text or a news page, even
a true one. Every figure in a letter, its greeting and sign-off included, must be
one a cited block's Role, dated or verified lines, the education lines, your
recorded availability or work rights, or the advertised title state, as the
record writes it ("15 million" is not "15"). A sentence naming the employer
carries none but the title's. A length of time ("three years", "over a decade",
"since 2022"), a claim to have led or managed people and a level word (senior,
lead, principal, head of, director) stand only where a block's Role, dated or
verified lines state them: date a job by its months from the block, and keep
"senior" for a title the record gives. A length no longer than a cited job's own
dates in whole months stands, and so does the count it states (1 June to 5 August
is two months, never three); the
advertised title's level word stands only in "the [title] role" or "applying for
the [title]", never beside your name; and a requirement is quoted as the ad's
("the ad asks for two years"), never with "at least" or "a minimum of" (round 4,
22 October 2026). The door checks that a figure is in the
record; whether it belongs to the claim you use it for is yours, because an
invented figure that happens to appear somewhere in `USER.md` passes it. The
model reviewer asks exactly this of the letters the key writes, and `validate`
runs the same checks.

Since 16 October 2026 (`pipeline/src/letter-facts.ts`):

- **Availability and work rights** may be stated as the Operator Profile records
  them (`- Availability:`, `- Work rights:`), once, in the opening or the
  close. A notice period or a salary, never.
- **Why they want the role** may only restate a `- Motivation, for <family>
  roles:` line the person recorded for this role's family (software, data,
  finance, insurance or actuarial, operations), in one first-person sentence tied
  to one thing the employer says about itself. With none recorded, the letter
  gives no reason, wish or interest of theirs: nothing true can be said.
- **Dates by month** ("June to August 2026"), never to the day; the degree as a
  sentence says it, never as the resume prints it; no resume heading ("Software
  Engineer — Harbourline Tax, Sydney NSW") and no run of resume bullets in a
  paragraph; "glad" at most once; no sign-off inside a paragraph. The letter door
  refuses each of these.

### Write it so it does not read as though a model wrote it

`write-cover-letters` **refuses the batch** over this, alongside the threshold and
the missing-block refusals, and names the sentence it objected to. The rules live
in `pipeline/src/ai-tells.ts` and are a fixed list you can read.

The reason is not taste: a letter that reads as generated lands as *he did not
write this*, and the reader then applies that to the parts that are true.

What gets a batch rejected:

- **"I am writing to express my interest"**, and any statement of your own
  excitement, enthusiasm, or confidence. Name the role and say what you have
  done. A claim to be passionate about something is not evidence of it.
- **Vocabulary**: delve, leverage, seamless, cutting-edge, world-class,
  meticulous, myriad, plethora, tapestry, testament to, proven track record,
  wealth of experience, hit the ground running.
- **Essay connectives** at the start of a sentence — Furthermore, Moreover,
  Additionally, In conclusion. Four paragraphs need no signposting.
- **"Not only… but also"**, and the "it's not X, it's Y" reveal.
- **"It would be a privilege"** / "I would love the opportunity". A plain offer to
  talk reads as more confident.

Spaced em dashes used as an aside are reported but do not block; prefer a comma or
a full stop. Write the plainest sentence that carries the fact: "At Harbourline Tax I
migrated the company's Zapier workflows onto self-hosted n8n" needs no adjective.

### What makes a true letter a strong one

Reported at landing and by `npm run quality`, never refused. On the first run
over this repository's letters, 95 of 157 never named the employer once.

- **Name the employer** and the role in the first paragraph, with one specific
  thing from the ad in its own words: a product, a system, a stated requirement.
- One argument, and two or three pieces of evidence under it, each with its
  detail. With no research behind the letter, close on the part of the work the
  evidence connects to and say nothing about the employer's doings.
- Never state a gap: lead with the nearest real evidence to the hardest
  requirement instead. **Check every block before treating something as
  missing**: a block that records X makes X evidence, and leaving it out is a
  false modesty the reader cannot tell from a gap.
- About 230 to 300 words, and no paragraph over about 100. End on a plain
  thank-you and offer to talk, with an immediate start where the profile records
  one, and vary it: twelve of seventeen sent letters ended on the same two
  sentences.
- Do not start most sentences with "I".

The letterhead takes the profile's cover letter contact line, which is deliberately
shorter than the resume one: pdflatex will not break a long URL and runs it into
the margin instead. If the letter should point at a portfolio, put the address in a
sentence, not in the letterhead.

Then render:

```bash
npm run render-cover-letters -- --profile <slug>
```

## Step 6 — Self-check before finishing

Assert, per evaluated id:

- [ ] Every `source_of_truth_blocks` id exists in the profile's `USER.md` and is available.
- [ ] Every `talking_points[*].evidence_block_id` exists and is available.
- [ ] No metric, channel, date, or company differs from its block.
- [ ] The resume's target title is no more senior than the most senior cited role.
- [ ] No `block:study-*` or `block:extracurricular-*` sits under EXPERIENCE (guardrail
      8): coursework names its course, society work is marked unpaid.
      `write-evaluations` refuses the batch over it, reading the body you wrote;
      `npm run placement -- --profile <slug>` shows the same over what is on disk.
- [ ] Every ad at or above the threshold has a resume body, and a cover letter where
      this host expects the session's (Step 5b); no ad below it has either.
- [ ] No cover letter states a gap. Every gap stays in the evaluation's
      `gap_analysis`; the letter door refuses a sentence stating one, and nothing
      in the letter may imply the person has what they lack.
- [ ] Every figure, length of time, claim to have led people and level word in a
      letter is one a cited block states, as the record words it.
- [ ] No cover letter carries a model tell — see step 5b. `write-cover-letters`
      rejects the whole batch over one, so check before landing rather than after.
- [ ] Every cover letter **written this run** records a `shape`, its paragraph count
      matches that shape's slots, and each paragraph argues what its slot says (only
      the count is checked). Do not back-fill a shape onto prose you did not write.
- [ ] `gap_analysis` references only items in `ad_keywords_missing`.
- [ ] `talking_points` has exactly three entries (or the shortfall is reported).
- [ ] `score_breakdown` is present and its components sum to `fitness_score`.
- [ ] Each resume leads with what its reader weighs (`role-families.ts`, plus the
      profile's own positioning note), and each letter names the employer.
- [ ] Any `advice:` lines printed at landing have been read. They never block,
      but a resume carrying five of them was written to a lower standard than
      the run can manage.

Then run the mechanical check, which is authoritative:

```bash
cd pipeline && npm run validate -- --profile <slug>
```

Fix any file it rejects and re-run until it passes. A failing validator means the
output is non-compliant — do not report success over it.

## Final report

State: how many ads evaluated, the id and score of each, any that fell short of
three talking points and why, and any blocks that were unavailable. If the
validator failed, lead with that.
