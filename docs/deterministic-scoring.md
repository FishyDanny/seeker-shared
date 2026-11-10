# Scoring a job ad without a language model

Step 3 was the one step in this pipeline that needed judgement, and therefore the
one step that needed Claude. `pipeline/src/score.ts` is a second implementation of
it that needs neither — the whole pipeline can now run on a machine with no model
at all, or with a 45 MB embedding model that only ever ranks and never writes.

The skill is still there and is still better. This is not a replacement so much as
a floor: the difference between a pipeline that stops when there is no model and
one that degrades.

```bash
npm run score -- --profile danny                  # no model, at all
npm run score -- --profile danny --semantic       # + a small embedding model
npm run score -- --profile danny --dry-run        # print, write nothing
npm run score -- --profile danny --benchmark      # measure against the skill
```

## What it produces, and what it refuses to produce

The same two artefacts as the skill — `sync/<slug>/jobs/<id>.json` and, above the
tailoring threshold, `sync/<slug>/resumes/<id>.txt` — checked by the same
`validate.ts`. On a 25-ad trial **against the creative profile** it produced 18
evaluations and 5 resume bodies with **0 errors and 0 warnings**, and the PDFs
rendered. The software profile declares no resume sections, so it produces
evaluations but no resume bodies until that is fixed — see Known limits.

Enabling `--semantic` was also checked against `gap_analysis` directly, not only
against the score: across 120 creative-profile ads carrying 983 lexical gaps,
**0 gaps were erased** by the semantic tier at its shipped threshold. A
requirement quietly flipping from missing to matched on a cosine similarity would
be a guardrail 4 failure that recall and precision could never show.

Every sentence it emits is one of three things:

- **quoted from the ad** — a `pain_point` is the employer's own line, trimmed;
- **quoted from a verified block** — a `pitch` and every resume bullet;
- **fixed scaffolding** that says nothing about the candidate — the gap analysis
  frame, the section headings.

There is no fourth category, and that is the point. Guardrails 1, 2, 5 and 7 hold
structurally rather than by inspection: there is no code path that can produce a
claim which was not already written down and verified. The pipeline already
applies this rule to generated follow-up emails, which are assembled by
reproducing talking points verbatim and never by rephrasing one.

Two things it will not do:

- **It writes no professional summary.** A summary is new prose about a person.
  If USER.md states one under `Resume summary:` it is copied verbatim; otherwise
  the section is omitted and the run says so.
- **It will not guess a resume section.** Guardrail 8 makes placement a claim in
  its own right. A block with no declared section is not placed, and a profile
  where no block declares one gets no resume at all — one message naming the fix,
  rather than a dozen resumes built on a guess about which jobs were jobs.

## How the score was arrived at

There were already 355 model-written evaluations on disk. That is a benchmark,
and it is what the scorer is calibrated against — reproducible any time with
`--benchmark`, which is a flag on the tool rather than a script that rots.

### The first attempt was wrong, and measuring is what caught it

Inside the model's own `score_breakdown`, `keyword_score` is exactly
`coverage x 60` (mean residual 0.01) and coverage correlates with the final score
at **r = 0.98** on both profiles. That looks like the whole answer: reproduce
coverage, reproduce the score.

It is not, and the error is instructive. The model's coverage is computed over
*the requirement set the model chose*, and choosing that set is already the
judgement. Reproducing the arithmetic without reproducing the judgement scored a
Spearman rank correlation of **0.011** on the software profile — no agreement at
all. Coverage of ads the model scored 60+ averaged 0.49, against 0.45 for
everything else.

### What actually predicts the score

Measured feature by feature against the model's `fitness_score`:

| Feature | Software profile | Creative profile |
|---|---|---|
| junior-sounding title | **+0.45** | +0.21 |
| senior-sounding title | **−0.40** | −0.39 |
| matched skill count | +0.17 | **+0.46** |
| requirement coverage | +0.11 | +0.39 |
| years of experience demanded | −0.07 | −0.24 |

Seniority alignment dominates, and on reflection that is guardrail 6 showing up
in the data rather than a surprise: an early-career profile applying to a Head of
role is a poor fit however many keywords overlap. It is also why the scorer reads
the profile's own `Target roles:` and `Seniority:` lines out of USER.md instead of
hardcoding a discipline — the operator has already written down what they are
aiming at.

### Fitted on the decision, not the number

A least-squares fit to the score gets a respectable MAE of 14 and is useless:
regression toward the mean compresses the predictions and only 8 ads clear 60, so
recall collapses to 22%.

Nothing downstream reads `fitness_score` as a magnitude. What reads it is
`tailorThreshold`, a binary gate. So the model is a class-weighted logistic
regression over the features above, fitted on "is this ad at or above the
threshold", and its probability is mapped piecewise-linearly onto 0–100 so that
`fitness_score >= 60` means exactly `probability >= 0.40`.

### The operating point, and which error it prefers

| | Software | Creative |
|---|---|---|
| agreed shortlist | 23 | 28 |
| extra shortlisted | 42 | 62 |
| **missed shortlist** | **0** | **8** |
| agreed rejection | 38 | 154 |
| recall | 100% | 78% |
| precision | 35% | 31% |

Precision is the honest weakness: it shortlists roughly three ads for every one
the model did. The bias is deliberate and matches the one `prefilter.ts` already
argues for — a wasted evaluation costs a little, a role never seen costs the
application — and it is cheaper here than it was there, because a resume for a
false positive is now assembled by code rather than written by a model.

`scored_by` is recorded on every evaluation for this reason. A 68 from the skill
is a judgement about whether the experience meets the ad; a 68 from here is a
calibrated guess from coverage and title seniority. They share a scale and are not
the same measurement, and nothing else on the record would say which is which.

## The small-model tier, and why it did not help

`--semantic` uses a local embedding model through Ollama — `all-minilm`, 45 MB on
disk and roughly 100 MB resident — to match requirements phrased as outcomes to
blocks phrased as technologies.

**Measured, it does not improve threshold agreement.** At similarity thresholds
from 0.40 to 0.62, on both profiles, matching both cue clauses and lexicon terms
the profile's tags omit, recall and precision did not move; lowering the threshold
only added false positives. The roles that are missed are not missed for want of a
semantic match — they are missed because the score is dominated by title seniority
and requirement volume, which embeddings say nothing about.

It ships anyway, off by default, because it is correct, it fails open, it costs
nothing unused, and the negative result is specific to these two profiles. It is
recorded here so nobody re-derives it, and so nobody describes it as an
improvement it was not.

An embedding model is also worth distinguishing from a chat model on safety
grounds, not just size: it **ranks** and has no generative head, so it cannot emit
a sentence. Enabling it cannot introduce a fabricated claim, because nothing it
produces reaches the output — it only reorders which verified block a verbatim
quote comes from.

```bash
ollama pull all-minilm                      # 45 MB
npm run score -- --profile danny --semantic
```

`all-minilm` holds 256 tokens, which is shorter than a block, so block text is
split on sentence boundaries and a block's similarity is the best of its chunks.
Truncating instead would have made a requirement answered by a block's last
achievement invisible.

## Reading the Source of Truth as data

Most of the work is here, and most of the bugs were here.

**Citable content is marked by the file itself.** A resume bullet may only come
from a field whose key carries `(VERIFIED)` or `(OPERATOR-SUPPLIED, <date>)` —
`Metrics (VERIFIED)`, `Responsibilities (VERIFIED)`, `Delivered work (VERIFIED)`.
Everything unmarked is apparatus for the writer: `Provenance`, `Context`, `Note`,
`Limits`, and a bare `Metrics`. Keying on the file's own marker is what makes one
parser work across two profiles that share no other conventions.

This mattered immediately. The marketing profile's blocks carried lines like
`Metrics: none recorded. Do not imply revenue, traffic or conversion impact.`
The first version of the builder rendered that into a resume as an achievement
bullet. A sentence-level filter now drops prohibitions and meta-commentary even
inside otherwise citable fields, and it errs towards dropping: a dropped sentence
costs one bullet, a kept one puts "Do not imply revenue" in front of an employer.

**Hyphenation was the single largest source of wrong answers.** USER.md writes
tags as `api-integration` and `data-analysis`; the lexicon and job ads write "api
integration" and "data analysis". Matching only the hyphen-preserving form meant
every hyphenated tag failed to match its own lexicon entry, so skills the
candidate demonstrably had were reported as gaps. Both forms are now searched.

**Other conventions that had to be handled rather than assumed:**

- A coursework block names a `Course:` where a job names a `Role:`. Falling back
  to it is both the parse fix and guardrail 8's requirement that the course be
  named wherever the block appears.
- `(VERIFIED as her own account)` is a citable marker with trailing words, so the
  pattern matches a prefix rather than the exact string.
- One job may be split across two blocks so a resume can lead with whichever half
  an ad is about. One profile's Note says "**Never render both as separate
  positions**" — a reader honours that, this cannot read it, but it can notice
  two blocks carrying an identical `Role:` line and merge them, which is the same
  fact the Note states.
- One role produced nineteen verified achievements. All nineteen are true and the
  resume was useless, so bullets are ranked by relevance to the ad, capped at
  five per entry, and restored to the Source of Truth's own order.

## Requirement extraction

Two extractors that disagree usefully:

1. **Lexicon hits** — a known skill, tool or practice named anywhere in the ad.
2. **Cue phrases** — the grammar employers use to state a demand, "experience
   with X", "proficiency in Y".

The second is what stops this being circular. A requirement set built only from
terms the pipeline recognises would omit exactly the demands the candidate cannot
meet, and every ad would score full coverage with an empty gap analysis. An
unrecognised requirement can never be matched, so it lowers the score and surfaces
as a gap — the safe direction to be wrong in.

The profile's own tags extend the lexicon, since `Tags:` is described in USER.md
as being "used for keyword + metric alignment" and is the operator's curated
statement of what a block evidences. Provenance tags — `internship`,
`short-tenure`, `volunteer`, `part-time` — are excluded, because an ad saying
"part-time" matching a tag meaning "this was a part-time job" is coverage of
nothing.

## Known limits

- **Precision.** Roughly three ads shortlisted for every one the skill would.
- **No magnitude judgement.** Whether $60k/mo credibly answers an ad asking for
  $500k/mo is exactly what this cannot do. `metric_rationale` says so on every
  evaluation rather than letting a reader infer a comparison happened.
- **Talking points can fall back.** `validate.ts` errors on any count other than
  three. Where fewer than three blocks answer the ad, the remainder come from the
  profile's strongest available blocks and the shortfall is reported per ad.
- **A verbatim bullet is not always a resume bullet.** One block's verified text
  reads "He published the finished reel on his own Instagram account" — true,
  cited, and about somebody else. Mechanical extraction cannot tell.
- **`profiles/danny/USER.md` declares no sections**, so no resume is built for
  that profile until each block carries a `Section:` line or is renamed to the
  `block:work-*` convention. The evaluations are still written and still useful.
